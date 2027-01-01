//! [INPUT]: 来自 WKWebView book-engine 经桌面 /memory-index/ingest-book-page 推送的停留页面文本。
//! [OUTPUT]: build_book_page_candidates 与 enqueue_book_page，完成过滤、分块、去重并投递至 pending_book_pages 队列。
//! [POS]: vector_engine/book_page.rs PDF/MOBI/AZW3 增量停留页入库。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::chunker::{chunk_text_with_overlap, content_hash, non_empty, truncate_chars};
use super::contract::{IndexEvent, MemoryAnchor, MemoryCandidate, SourceKind};
use crate::state::SipState;
use anyhow::Result;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

const MIN_DWELL_MS: u64 = 15_000;
const MIN_TEXT_CHARS: usize = 80;
const MAX_TEXT_CHARS: usize = 24_000;
const MAX_PENDING_QUEUE: usize = 512;
const CHUNK_TARGET_CHARS: usize = 500;
const CHUNK_MAX_CHARS: usize = 700;
const CHUNK_OVERLAP_CHARS: usize = 80;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookPageIngestRequest {
    pub book_id: String,
    #[serde(default)]
    pub book_title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub page: usize,
    #[serde(default)]
    pub cfi: String,
    #[serde(default)]
    pub chapter: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub dwell_ms: u64,
}

fn short_hash_12(input: &str) -> String {
    content_hash(input).chars().take(12).collect()
}

fn normalize_whitespace(raw: &str) -> String {
    let unified = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current: Vec<String> = Vec::new();

    for line in unified.split('\n') {
        let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            if !current.is_empty() {
                paragraphs.push(current.join(" "));
                current.clear();
            }
        } else {
            current.push(collapsed);
        }
    }
    if !current.is_empty() {
        paragraphs.push(current.join(" "));
    }
    paragraphs.join("\n\n")
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn build_book_page_candidates(req: &BookPageIngestRequest) -> Vec<MemoryCandidate> {
    let source_id = req.book_id.trim();
    if source_id.is_empty() || req.dwell_ms < MIN_DWELL_MS {
        return Vec::new();
    }

    let normalized = normalize_whitespace(&req.text);
    if normalized.chars().count() < MIN_TEXT_CHARS {
        return Vec::new();
    }
    let capped = truncate_chars(&normalized, MAX_TEXT_CHARS);
    let chunks = chunk_text_with_overlap(
        &capped,
        CHUNK_TARGET_CHARS,
        CHUNK_MAX_CHARS,
        CHUNK_OVERLAP_CHARS,
    );
    if chunks.is_empty() {
        return Vec::new();
    }

    let book_title = req.book_title.trim();
    let chapter = req.chapter.trim();
    let chapter_suffix = if chapter.is_empty() {
        String::new()
    } else {
        format!(" · {chapter}")
    };
    let prefix = match (book_title.is_empty(), chapter.is_empty()) {
        (false, _) => format!("《{book_title}》{chapter_suffix}\n"),
        (true, false) => format!("{chapter}\n"),
        (true, true) => String::new(),
    };
    let display_title = if !book_title.is_empty() {
        book_title.to_string()
    } else if !chapter.is_empty() {
        chapter.to_string()
    } else {
        "书籍正文".to_string()
    };

    let is_pdf = req.format.trim().eq_ignore_ascii_case("pdf");
    let cfi_or_chapter = if !req.cfi.trim().is_empty() {
        req.cfi.trim()
    } else {
        chapter
    };
    let loc_hash = if is_pdf {
        String::new()
    } else {
        short_hash_12(cfi_or_chapter)
    };
    let source_revision = short_hash_12(&capped);
    let created_at = now_unix_ms();

    chunks
        .into_iter()
        .enumerate()
        .map(|(idx, chunk)| {
            let chunk_key = if is_pdf {
                format!("pdf:p{}:c{idx}", req.page)
            } else {
                format!("page:p{}:{loc_hash}:c{idx}", req.page)
            };
            let embed_text = format!("{prefix}{chunk}");
            MemoryCandidate {
                source_kind: SourceKind::BookPassage,
                source_id: source_id.to_string(),
                chunk_key,
                tier: 2,
                source_revision: source_revision.clone(),
                title: display_title.clone(),
                snippet: truncate_chars(&chunk, 360),
                embed_text,
                anchor: MemoryAnchor {
                    sip_link: Some(format!("sip://open/book/{source_id}")),
                    cfi: non_empty(&req.cfi),
                    chapter: non_empty(&req.chapter),
                    local_book_id: Some(source_id.to_string()),
                    author: non_empty(&req.author),
                    ..Default::default()
                },
                weight: 1.2,
                created_at,
            }
        })
        .collect()
}

pub fn enqueue_book_page(state: &SipState, req: BookPageIngestRequest) -> Result<Value> {
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled()
        || !settings.scopes.books
        || (settings.backend.is_cloud() && !settings.allow_cloud_documents)
    {
        return Ok(json!({ "ok": true, "accepted": 0, "reason": "disabled" }));
    }

    if state.vectors.cleared_hold.load(Ordering::SeqCst) {
        return Ok(json!({ "ok": true, "accepted": 0, "reason": "cleared_hold" }));
    }

    let candidates = build_book_page_candidates(&req);
    if candidates.is_empty() {
        return Ok(json!({ "ok": true, "accepted": 0, "reason": "filtered" }));
    }

    let active_fp = state.vectors.store.active_fingerprint();
    let fresh: Vec<MemoryCandidate> = match active_fp.as_deref() {
        Some(fp) => candidates
            .into_iter()
            .filter(|c| {
                !state.vectors.store.has_content_hash(
                    fp,
                    c.source_kind,
                    &c.source_id,
                    &c.chunk_key,
                    &content_hash(&c.embed_text),
                    &c.source_revision,
                )
            })
            .collect(),
        None => candidates,
    };

    let accepted = fresh.len();
    if accepted > 0 {
        {
            let mut queue = state.vectors.pending_book_pages.lock();
            for cand in fresh {
                queue.retain(|item| {
                    !(item.source_id == cand.source_id && item.chunk_key == cand.chunk_key)
                });
                queue.push_back(cand);
            }
            while queue.len() > MAX_PENDING_QUEUE {
                queue.pop_front();
            }
        }
        state.vectors.notify_event(IndexEvent::UpsertSource {
            source_kind: SourceKind::BookPassage,
            source_id: req.book_id.trim().to_string(),
        });
    }

    Ok(json!({ "ok": true, "accepted": accepted }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use crate::vector_engine::contract::{EmbeddingBackend, QuantizedVector};

    fn sample_text(repeat: usize) -> String {
        let base = "深度学习与知识管理结合的关键在于持续的语义索引和上下文关联，它让分散在电子书、播客与网页里的观点能够随时被召回。";
        std::iter::repeat_n(base, repeat).collect::<Vec<_>>().join(" ")
    }

    fn base_req(format: &str) -> BookPageIngestRequest {
        BookPageIngestRequest {
            book_id: "book-123".to_string(),
            book_title: "深度阅读".to_string(),
            author: "张三".to_string(),
            format: format.to_string(),
            page: 42,
            cfi: if format.eq_ignore_ascii_case("pdf") {
                "pdf-page:42".to_string()
            } else {
                "epubcfi(/6/4!/4/2)".to_string()
            },
            chapter: "第三章".to_string(),
            text: sample_text(4),
            dwell_ms: 18_000,
        }
    }

    fn enable_local_books(state: &SipState) {
        let mut s = state.rss_db.lock().get_sip_settings();
        s.memory_index.backend = EmbeddingBackend::LocalServer;
        s.memory_index.scopes.books = true;
        s.memory_index.allow_cloud_documents = false;
        state.rss_db.lock().save_sip_settings(&s).unwrap();
    }

    #[test]
    fn rejects_short_dwell_and_short_text() {
        let mut req = base_req("pdf");
        req.dwell_ms = 14_999;
        assert!(build_book_page_candidates(&req).is_empty());

        let mut req = base_req("pdf");
        req.text = "   很短的文本不足八十个字符。   ".to_string();
        assert!(build_book_page_candidates(&req).is_empty());

        let mut req = base_req("pdf");
        req.book_id = "   ".to_string();
        assert!(build_book_page_candidates(&req).is_empty());
    }

    #[test]
    fn deterministic_chunk_keys_and_anchors_for_pdf_and_azw3() {
        let pdf_req = base_req("PDF");
        let pdf_cands = build_book_page_candidates(&pdf_req);
        assert!(!pdf_cands.is_empty());
        assert_eq!(pdf_cands[0].chunk_key, "pdf:p42:c0");
        assert_eq!(pdf_cands[0].source_kind, SourceKind::BookPassage);
        assert_eq!(pdf_cands[0].tier, 2);
        assert!((pdf_cands[0].weight - 1.2).abs() < f32::EPSILON);
        assert_eq!(
            pdf_cands[0].anchor.sip_link.as_deref(),
            Some("sip://open/book/book-123")
        );
        assert_eq!(
            pdf_cands[0].anchor.local_book_id.as_deref(),
            Some("book-123")
        );
        assert_eq!(pdf_cands[0].anchor.author.as_deref(), Some("张三"));
        assert_eq!(pdf_cands[0].anchor.chapter.as_deref(), Some("第三章"));
        assert!(pdf_cands[0].embed_text.starts_with("《深度阅读》 · 第三章\n"));

        let azw_req = base_req("azw3");
        let azw_first = build_book_page_candidates(&azw_req);
        let azw_second = build_book_page_candidates(&azw_req);
        assert!(!azw_first.is_empty());
        assert_eq!(azw_first[0].chunk_key, azw_second[0].chunk_key);
        assert_eq!(azw_first[0].source_revision, azw_second[0].source_revision);
        assert!(azw_first[0].chunk_key.starts_with("page:p42:"));
        assert!(azw_first[0].chunk_key.ends_with(":c0"));
        assert_eq!(
            azw_first[0].anchor.cfi.as_deref(),
            Some("epubcfi(/6/4!/4/2)")
        );
    }

    #[test]
    fn respects_disabled_scope_cloud_consent_and_cleared_hold() {
        let _dir = tempfile::tempdir().unwrap();
        let state = make_test_state(_dir.path());

        // Disabled by default
        let res = enqueue_book_page(&state, base_req("pdf")).unwrap();
        assert_eq!(res["accepted"], 0);
        assert_eq!(res["reason"], "disabled");

        // Books scope off
        {
            let mut s = state.rss_db.lock().get_sip_settings();
            s.memory_index.backend = EmbeddingBackend::LocalServer;
            s.memory_index.scopes.books = false;
            state.rss_db.lock().save_sip_settings(&s).unwrap();
        }
        let res = enqueue_book_page(&state, base_req("pdf")).unwrap();
        assert_eq!(res["accepted"], 0);
        assert_eq!(res["reason"], "disabled");

        // Cloud without allow_cloud_documents
        {
            let mut s = state.rss_db.lock().get_sip_settings();
            s.memory_index.backend = EmbeddingBackend::Cloud;
            s.memory_index.scopes.books = true;
            s.memory_index.allow_cloud_documents = false;
            state.rss_db.lock().save_sip_settings(&s).unwrap();
        }
        let res = enqueue_book_page(&state, base_req("pdf")).unwrap();
        assert_eq!(res["accepted"], 0);
        assert_eq!(res["reason"], "disabled");

        // Cleared hold blocks enqueue
        enable_local_books(&state);
        state.vectors.cleared_hold.store(true, Ordering::SeqCst);
        let res = enqueue_book_page(&state, base_req("pdf")).unwrap();
        assert_eq!(res["accepted"], 0);
        assert_eq!(res["reason"], "cleared_hold");
    }

    #[test]
    fn deduplicates_already_indexed_and_queued_pages() {
        let _dir = tempfile::tempdir().unwrap();
        let state = make_test_state(_dir.path());
        enable_local_books(&state);

        let req = base_req("pdf");
        let expected = build_book_page_candidates(&req);
        assert!(!expected.is_empty());

        // First enqueue adds all chunks
        let res1 = enqueue_book_page(&state, req.clone()).unwrap();
        assert_eq!(res1["accepted"].as_u64().unwrap() as usize, expected.len());
        assert_eq!(state.vectors.pending_book_pages.lock().len(), expected.len());

        // Second enqueue replaces same (source_id, chunk_key) instead of duplicating in queue
        let res2 = enqueue_book_page(&state, req.clone()).unwrap();
        assert_eq!(res2["accepted"].as_u64().unwrap() as usize, expected.len());
        assert_eq!(state.vectors.pending_book_pages.lock().len(), expected.len());

        // Drain and commit into store, then verify unchanged page is skipped
        let drained = state.vectors.drain_pending_book_pages();
        let fp = "fp-test-book-page";
        let qv = QuantizedVector {
            dimensions: 4,
            scale: 1.0,
            data: vec![1, 0, 0, 0],
        };
        let batch: Vec<_> = drained
            .into_iter()
            .map(|c| {
                let h = content_hash(&c.embed_text);
                (c, h, qv.clone())
            })
            .collect();
        state
            .vectors
            .store
            .commit_batch(1, fp, 0, 0, &batch)
            .unwrap();

        let res3 = enqueue_book_page(&state, req).unwrap();
        assert_eq!(res3["accepted"], 0);
        assert!(state.vectors.pending_book_pages.lock().is_empty());
    }
}
