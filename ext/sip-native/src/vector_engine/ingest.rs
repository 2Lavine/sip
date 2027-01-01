//! [INPUT]: SipState（三库与本地文件）、contract、policy、chunker、epub_text、store 与 providers。
//! [OUTPUT]: 导出 spawn_worker、collect_candidates_snapshot、reconcile_deleted_and_blocked、quantize_i8_l2 与 process_batch_with_embedder，负责高信号分级入库与后台单飞调度。
//! [POS]: vector_engine/ingest.rs，严格遵守锁顺序（先释放 DB 锁再做文件抽取/异步推理）与隐私准入红线。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::chunker::{
    build_article_candidates, build_assistant_qa_candidate, build_doc_note_candidate,
    build_episode_transcript_candidates, build_highlight_candidate, build_obsidian_candidates,
    build_weread_book_candidate, content_hash,
};
use super::contract::{
    EmbedBatchResult, EmbedRole, EmbeddingBackend, IndexErrorInfo, IndexEvent, MemoryCandidate,
    MemoryIndexSettings, MemoryPurpose, QuantizedVector, SourceKind, normalize_weread_book_id,
};
use super::epub_text::extract_book_passages;
use super::policy::{allows_source, is_weread_blocked, should_index_weread_book};
use super::providers;
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use anyhow::Result;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use subcast_core::model::Segment;
use tokio::sync::mpsc;

const MAX_BOOK_CHUNKS: usize = 120;
const MAX_ACTIVE_BOOKS: usize = 60;
const MAX_CONSUMED_ARTICLES: i64 = 500;
const MAX_HIGHLIGHTS: i64 = 5_000;
const MAX_DOC_NOTES: i64 = 2_000;
const MAX_OBSIDIAN_NOTES: i64 = 1_000;
const MAX_ASSISTANT_FILE_BYTES: u64 = 3 * 1024 * 1024;
const LOCAL_BATCH_SIZE: usize = 16;
const CLOUD_BATCH_SIZE: usize = 32;
const LOCAL_BATCH_SLEEP_MS: u64 = 150;
const DEBOUNCE_MS: u64 = 800;

struct WeReadBookRow {
    book_id: String,
    title: String,
    author: String,
    category: String,
    reader_link: String,
    note_count: i64,
    review_count: i64,
    reading_progress: i64,
    finish_reading: bool,
    read_update_time: i64,
    local_book_id: Option<String>,
}

struct ArticleRow {
    id: String,
    title: String,
    source_name: String,
    link: String,
    body: String,
    published_at: i64,
    is_bookmark: bool,
    is_clip: bool,
}

struct DocNoteRow {
    article_id: String,
    title: String,
    source_name: String,
    link: String,
    note: String,
    updated_at: i64,
}

struct EpisodeRow {
    id: String,
    show_name: String,
    title: String,
    link: String,
    published_at: i64,
    segments_json: String,
    zh_json: Option<String>,
}

struct LocalBookCandidate {
    id: String,
    file_path: PathBuf,
    format: String,
    title: String,
    author: String,
    progress_fraction: f64,
}

#[derive(Deserialize)]
struct AssistantStateJson {
    #[serde(default, rename = "privateSessions")]
    private_sessions: Vec<String>,
}

#[derive(Deserialize)]
struct AssistantSessionEntryJson {
    id: String,
    #[serde(default, alias = "private", alias = "isPrivate")]
    is_private: bool,
}

#[derive(Deserialize)]
struct AssistantSessionsIndexJson {
    #[serde(default)]
    active: String,
    #[serde(default)]
    others: Vec<AssistantSessionEntryJson>,
}

#[derive(Deserialize)]
struct AssistantMsgJson {
    id: String,
    role: String,
    content: String,
    #[serde(default, rename = "createdAt")]
    created_at: i64,
    #[serde(default, rename = "memoryDiff")]
    memory_diff: Option<serde_json::Value>,
}

/// Normalizes to unit L2 length and symmetrically quantizes into signed int8.
pub fn quantize_i8_l2(vec: &[f32]) -> QuantizedVector {
    let dimensions = vec.len();
    if dimensions == 0 {
        return QuantizedVector {
            dimensions: 0,
            scale: 1.0,
            data: Vec::new(),
        };
    }
    let norm_sq: f64 = vec.iter().map(|&v| (v as f64) * (v as f64)).sum();
    let norm = norm_sq.sqrt();
    let inv = if norm > 1e-12 && norm.is_finite() {
        1.0 / norm
    } else {
        0.0
    };
    let normed: Vec<f32> = vec
        .iter()
        .map(|&v| if v.is_finite() { (v as f64 * inv) as f32 } else { 0.0 })
        .collect();
    let max_abs = normed
        .iter()
        .fold(0.0_f32, |acc, &v| acc.max(v.abs()))
        .max(1e-12);
    let scale = max_abs / 127.0;
    let data = normed
        .into_iter()
        .map(|v| (v / scale).round().clamp(-127.0, 127.0) as i8)
        .collect();
    QuantizedVector {
        dimensions,
        scale,
        data,
    }
}

fn table_exists(conn: &rusqlite::Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn index_purpose_for(settings: &MemoryIndexSettings) -> MemoryPurpose {
    if settings.backend.is_cloud() {
        MemoryPurpose::IndexCloud
    } else {
        MemoryPurpose::IndexLocal
    }
}

fn is_asr_busy(state: &SipState) -> bool {
    if state.vectors.coordinator.is_asr_busy() {
        return true;
    }
    state
        .tasks
        .lock()
        .values()
        .any(|t| !t.done && t.id.starts_with("transcribe:") && t.stage != "paused")
}

fn assistant_session_dir(data_dir: &Path, session_id: &str) -> PathBuf {
    let base = data_dir.join("assistant");
    if session_id == "main" {
        base
    } else {
        base.join("sessions").join(session_id)
    }
}

fn collect_assistant_qa_candidates(data_dir: &Path) -> Vec<MemoryCandidate> {
    let assistant_dir = data_dir.join("assistant");
    let mut private_ids: HashSet<String> = HashSet::new();
    if let Ok(raw) = std::fs::read_to_string(assistant_dir.join("state.json")) {
        if let Ok(cfg) = serde_json::from_str::<AssistantStateJson>(&raw) {
            for id in cfg.private_sessions {
                private_ids.insert(id);
            }
        }
    }

    let mut candidate_sessions: Vec<String> = Vec::new();
    let mut seen_sessions: HashSet<String> = HashSet::new();
    let mut push_session = |id: &str, marked_private: bool| {
        let trimmed = id.trim();
        if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains("..") {
            return;
        }
        if marked_private {
            private_ids.insert(trimmed.to_string());
            return;
        }
        if private_ids.contains(trimmed) || !seen_sessions.insert(trimmed.to_string()) {
            return;
        }
        candidate_sessions.push(trimmed.to_string());
    };

    if let Ok(raw) = std::fs::read_to_string(assistant_dir.join("sessions.json")) {
        if let Ok(idx) = serde_json::from_str::<AssistantSessionsIndexJson>(&raw) {
            for entry in idx.others {
                push_session(&entry.id, entry.is_private);
            }
            push_session(&idx.active, false);
        }
    }
    push_session("main", false);
    push_session("0", false);

    let mut out = Vec::new();
    for session_id in candidate_sessions {
        if private_ids.contains(&session_id) {
            continue;
        }
        let msg_path = assistant_session_dir(data_dir, &session_id).join("messages.json");
        let Ok(meta) = std::fs::metadata(&msg_path) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_ASSISTANT_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&msg_path) else {
            continue;
        };
        let Ok(messages) = serde_json::from_slice::<Vec<AssistantMsgJson>>(&bytes) else {
            continue;
        };
        for pair in messages.windows(2) {
            let user = &pair[0];
            let assistant = &pair[1];
            if user.role != "user" || assistant.role != "assistant" {
                continue;
            }
            if user.memory_diff.is_some() || assistant.memory_diff.is_some() {
                continue;
            }
            if let Some(cand) = build_assistant_qa_candidate(
                &session_id,
                &user.id,
                &user.content,
                &assistant.content,
                assistant.created_at.max(user.created_at),
            ) {
                out.push(cand);
            }
        }
    }
    out
}

/// Collects a strictly gated snapshot of high-signal personal memory candidates.
/// DB locks are acquired one at a time and released BEFORE file extraction or JSON parsing.
pub fn collect_candidates_snapshot(
    state: &SipState,
    settings: &MemoryIndexSettings,
) -> Vec<MemoryCandidate> {
    let purpose = index_purpose_for(settings);
    if !settings.backend.is_enabled() {
        return Vec::new();
    }
    if matches!(purpose, MemoryPurpose::IndexCloud) && !settings.allow_cloud_documents {
        return Vec::new();
    }

    let allow_hl = allows_source(settings, purpose, SourceKind::Highlight, false);
    let allow_wr_hl = allows_source(settings, purpose, SourceKind::WeReadHighlight, false);
    let allow_wr_book = allows_source(settings, purpose, SourceKind::WeReadBook, false);
    let allow_doc_note = allows_source(settings, purpose, SourceKind::DocNote, false);
    let allow_obsidian = allows_source(settings, purpose, SourceKind::Obsidian, false);
    let allow_assistant = allows_source(settings, purpose, SourceKind::AssistantQa, false);
    let allow_article = allows_source(settings, purpose, SourceKind::Article, false);
    let allow_episode = allows_source(settings, purpose, SourceKind::EpisodeSub, false);
    let allow_book = allows_source(settings, purpose, SourceKind::BookPassage, false);

    // Phase 1: RSS DB snapshot (lock -> read -> drop).
    let mut weread_books: Vec<WeReadBookRow> = Vec::new();
    let mut weread_blocked_ids: HashSet<String> = HashSet::new();
    let mut highlights: Vec<HighlightItem> = Vec::new();
    let mut doc_notes: Vec<DocNoteRow> = Vec::new();
    let mut obsidian_rows: Vec<ArticleRow> = Vec::new();
    let mut article_rows: Vec<ArticleRow> = Vec::new();
    let mut media_highlight_ids: HashSet<String> = HashSet::new();

    {
        let db = state.rss_read();
        let conn = db.conn();

        if table_exists(conn, "weread_policy") {
            if let Ok(mut stmt) = conn.prepare("SELECT book_id FROM weread_policy") {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for id in rows.flatten() {
                        weread_blocked_ids.insert(id);
                    }
                }
            }
        }

        if table_exists(conn, "weread_books") && (allow_wr_book || allow_wr_hl) {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT book_id, title, author, category, reader_link,
                        note_count, review_count, reading_progress,
                        finish_reading, read_update_time, local_book_id
                 FROM weread_books
                 ORDER BY (note_count + review_count) DESC, read_update_time DESC",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok(WeReadBookRow {
                        book_id: r.get(0)?,
                        title: r.get(1)?,
                        author: r.get(2)?,
                        category: r.get(3)?,
                        reader_link: r.get(4)?,
                        note_count: r.get(5)?,
                        review_count: r.get(6)?,
                        reading_progress: r.get(7)?,
                        finish_reading: r.get::<_, i32>(8)? != 0,
                        read_update_time: r.get(9)?,
                        local_book_id: r.get(10)?,
                    })
                }) {
                    weread_books = rows.flatten().collect();
                }
            }
        }

        if table_exists(conn, "highlights") && (allow_hl || allow_wr_hl || allow_episode) {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                        quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                        COALESCE(anchor_json, '{}'), COALESCE(external_id, '')
                 FROM highlights
                 WHERE deleted_at IS NULL
                 ORDER BY created_at DESC
                 LIMIT ?1",
            ) {
                if let Ok(rows) = stmt.query_map([MAX_HIGHLIGHTS], |r| {
                    Ok(HighlightItem {
                        id: r.get(0)?,
                        source_kind: r.get(1)?,
                        source_id: r.get(2)?,
                        source_title: r.get(3)?,
                        source_author: r.get(4)?,
                        source_url: r.get(5)?,
                        quote_orig: r.get(6)?,
                        quote_zh: r.get(7)?,
                        note: r.get(8)?,
                        time_label: r.get(9)?,
                        timestamp_sec: r.get(10)?,
                        created_at: r.get(11)?,
                        color: String::new(),
                        tags: Vec::new(),
                        anchor_json: r.get(12)?,
                        position_order: 0.0,
                        external_id: r.get(13)?,
                        color_updated_at: 0,
                        range_updated_at: 0,
                        note_updated_at: 0,
                        quote_zh_updated_at: 0,
                    })
                }) {
                    for hl in rows.flatten() {
                        if hl.source_kind == "media" && !hl.source_id.trim().is_empty() {
                            media_highlight_ids.insert(hl.source_id.trim().to_string());
                        }
                        if hl.source_kind == "weread" {
                            let blocked_by_src = is_weread_blocked(conn, &hl.source_id);
                            let blocked_by_ext =
                                !hl.external_id.is_empty() && is_weread_blocked(conn, &hl.external_id);
                            if blocked_by_src || blocked_by_ext {
                                continue;
                            }
                            if allow_wr_hl {
                                highlights.push(hl);
                            }
                        } else if allow_hl {
                            highlights.push(hl);
                        }
                    }
                }
            }
        }

        if allow_doc_note && table_exists(conn, "article_meta") && table_exists(conn, "articles") {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT a.id, a.title, a.source_name, a.link, m.doc_note, m.updated_at
                 FROM article_meta m
                 JOIN articles a ON a.id = m.article_id
                 WHERE TRIM(m.doc_note) != ''
                 ORDER BY m.updated_at DESC
                 LIMIT ?1",
            ) {
                if let Ok(rows) = stmt.query_map([MAX_DOC_NOTES], |r| {
                    Ok(DocNoteRow {
                        article_id: r.get(0)?,
                        title: r.get(1)?,
                        source_name: r.get(2)?,
                        link: r.get(3)?,
                        note: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                }) {
                    doc_notes = rows.flatten().collect();
                }
            }
        }

        if allow_obsidian && table_exists(conn, "articles") {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, title, source_name, link,
                        COALESCE(NULLIF(TRIM(translation_md), ''), NULLIF(TRIM(rewrite_body), ''), NULLIF(TRIM(content_html), ''), summary),
                        COALESCE(NULLIF(published_ts, 0), fetched_at, 0)
                 FROM articles
                 WHERE origin = 'obsidian'
                 ORDER BY COALESCE(NULLIF(published_ts, 0), fetched_at, 0) DESC
                 LIMIT ?1",
            ) {
                if let Ok(rows) = stmt.query_map([MAX_OBSIDIAN_NOTES], |r| {
                    Ok(ArticleRow {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        source_name: r.get(2)?,
                        link: r.get(3)?,
                        body: r.get(4)?,
                        published_at: r.get(5)?,
                        is_bookmark: false,
                        is_clip: false,
                    })
                }) {
                    obsidian_rows = rows.flatten().collect();
                }
            }
        }

        if allow_article && table_exists(conn, "articles") {
            let has_bm = table_exists(conn, "bookmarks");
            let has_sp = table_exists(conn, "study_pulse");
            let has_be = table_exists(conn, "behavior_events");

            let mut clauses = vec!["a.origin = 'web_clip'".to_string()];
            if has_bm {
                clauses.push("EXISTS (SELECT 1 FROM bookmarks bm WHERE bm.article_id = a.id)".to_string());
            }
            if has_sp {
                clauses.push(
                    "EXISTS (SELECT 1 FROM study_pulse sp WHERE sp.item_id = a.id AND sp.seconds >= 15.0)"
                        .to_string(),
                );
            }
            if has_be {
                clauses.push(
                    "EXISTS (SELECT 1 FROM behavior_events be WHERE be.item_id = a.id AND ((be.event_type = 'dwell' AND be.value >= 15.0) OR be.event_type IN ('complete', 'bookmark', 'highlight', 'tts', 'more_like')))"
                        .to_string(),
                );
            }
            let bm_expr = if has_bm {
                "CASE WHEN EXISTS (SELECT 1 FROM bookmarks bm WHERE bm.article_id = a.id) THEN 1 ELSE 0 END"
            } else {
                "0"
            };
            let sql = format!(
                "SELECT a.id, a.title, a.source_name, a.link,
                        COALESCE(NULLIF(TRIM(a.translation_md), ''), NULLIF(TRIM(a.rewrite_body), ''), NULLIF(TRIM(a.content_html), ''), a.summary),
                        COALESCE(NULLIF(a.published_ts, 0), a.fetched_at, 0),
                        {bm_expr},
                        CASE WHEN a.origin = 'web_clip' THEN 1 ELSE 0 END
                 FROM articles a
                 WHERE a.origin != 'obsidian' AND ({})
                 ORDER BY COALESCE(NULLIF(a.published_ts, 0), a.fetched_at, 0) DESC
                 LIMIT ?1",
                clauses.join(" OR ")
            );
            if let Ok(mut stmt) = conn.prepare(&sql) {
                if let Ok(rows) = stmt.query_map([MAX_CONSUMED_ARTICLES], |r| {
                    Ok(ArticleRow {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        source_name: r.get(2)?,
                        link: r.get(3)?,
                        body: r.get(4)?,
                        published_at: r.get(5)?,
                        is_bookmark: r.get::<_, i32>(6)? != 0,
                        is_clip: r.get::<_, i32>(7)? != 0,
                    })
                }) {
                    article_rows = rows.flatten().collect();
                }
            }
        }
    } // rss_read lock released

    // Phase 2: Book DB snapshot (lock -> read -> drop).
    let mut local_title_index: HashMap<String, Option<String>> = HashMap::new();
    let mut local_books_to_extract: Vec<LocalBookCandidate> = Vec::new();
    if allow_wr_book || allow_book {
        let books = state.book_db.lock().list_books().unwrap_or_default();
        for b in &books {
            let key = crate::weread_sync::normalize_book_title_key(&b.title);
            if key.chars().count() >= 2 {
                local_title_index
                    .entry(key)
                    .and_modify(|slot| *slot = None)
                    .or_insert_with(|| Some(b.id.clone()));
            }
        }
        if allow_book {
            for b in books {
                let qualifies = matches!(b.status.as_str(), "reading" | "finished")
                    || b.reading_seconds >= 180
                    || b.progress_fraction > 0.05;
                if !qualifies || b.file_path.trim().is_empty() {
                    continue;
                }
                local_books_to_extract.push(LocalBookCandidate {
                    id: b.id,
                    file_path: PathBuf::from(b.file_path),
                    format: b.format,
                    title: b.title,
                    author: b.author,
                    progress_fraction: b.progress_fraction,
                });
                if local_books_to_extract.len() >= MAX_ACTIVE_BOOKS {
                    break;
                }
            }
        }
    } // book_db lock released

    // Phase 3: SubCast DB snapshot (lock -> read -> drop).
    let mut episode_rows: Vec<EpisodeRow> = Vec::new();
    if allow_episode {
        let conn = state.subcast.db.lock();
        if table_exists(&conn, "episodes") && table_exists(&conn, "transcripts") {
            let has_blobs = table_exists(&conn, "blobs");
            let has_shows = table_exists(&conn, "shows");
            let has_favs = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name='episode_favorites')",
                    [],
                    |r| r.get::<_, bool>(0),
                )
                .unwrap_or(false)
                || conn.prepare("SELECT 1 FROM episode_favorites LIMIT 0").is_ok();

            let show_join = if has_shows {
                "LEFT JOIN shows s ON s.id = e.show_id"
            } else {
                ""
            };
            let show_col = if has_shows { "COALESCE(s.title, '')" } else { "''" };
            let zh_join = if has_blobs {
                "LEFT JOIN blobs bz ON bz.episode_id = e.id AND bz.kind = 'zh'"
            } else {
                ""
            };
            let zh_col = if has_blobs { "bz.data" } else { "NULL" };
            let blob_clause = if has_blobs {
                "OR EXISTS (SELECT 1 FROM blobs bg WHERE bg.episode_id = e.id AND bg.kind IN ('guide', 'article', 'qiaomu-deep'))"
            } else {
                ""
            };
            let fav_clause = if has_favs {
                "OR EXISTS (SELECT 1 FROM episode_favorites ef WHERE ef.episode_id = e.id)"
            } else {
                ""
            };

            let sql = format!(
                "SELECT e.id, {show_col}, e.title, COALESCE(e.link, ''),
                        COALESCE(e.published, 0), t.segments, {zh_col}
                 FROM episodes e
                 JOIN transcripts t ON t.episode_id = e.id
                 {show_join}
                 {zh_join}
                 WHERE e.progress >= 60.0
                    OR e.watched_override IN ('done', 'watched')
                    {fav_clause}
                    {blob_clause}
                 ORDER BY COALESCE(e.published, 0) DESC
                 LIMIT 400"
            );
            let mut seen_ep = HashSet::new();
            if let Ok(mut stmt) = conn.prepare(&sql) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok(EpisodeRow {
                        id: r.get(0)?,
                        show_name: r.get(1)?,
                        title: r.get(2)?,
                        link: r.get(3)?,
                        published_at: r.get(4)?,
                        segments_json: r.get(5)?,
                        zh_json: r.get(6)?,
                    })
                }) {
                    for ep in rows.flatten() {
                        seen_ep.insert(ep.id.clone());
                        episode_rows.push(ep);
                    }
                }
            }
            // Also include any episode that has highlights even if progress < 60s.
            for hid in &media_highlight_ids {
                if seen_ep.contains(hid) {
                    continue;
                }
                let q = format!(
                    "SELECT e.id, {show_col}, e.title, COALESCE(e.link, ''),
                            COALESCE(e.published, 0), t.segments, {zh_col}
                     FROM episodes e
                     JOIN transcripts t ON t.episode_id = e.id
                     {show_join}
                     {zh_join}
                     WHERE e.id = ?1"
                );
                if let Ok(ep) = conn.query_row(&q, [hid], |r| {
                    Ok(EpisodeRow {
                        id: r.get(0)?,
                        show_name: r.get(1)?,
                        title: r.get(2)?,
                        link: r.get(3)?,
                        published_at: r.get(4)?,
                        segments_json: r.get(5)?,
                        zh_json: r.get(6)?,
                    })
                }) {
                    seen_ep.insert(ep.id.clone());
                    episode_rows.push(ep);
                }
            }
        }
    } // subcast.db lock released

    // Phase 4: Build candidates strictly outside all DB locks.
    let mut weread_meta: HashMap<String, (String, String, String)> = HashMap::new();
    for b in &weread_books {
        weread_meta.insert(
            b.book_id.clone(),
            (b.title.clone(), b.author.clone(), b.category.clone()),
        );
    }

    let mut candidates: Vec<MemoryCandidate> = Vec::new();

    // T1: Highlights & WeRead highlights
    for hl in &highlights {
        let meta = if hl.source_kind == "weread" {
            let norm = normalize_weread_book_id(&hl.source_id);
            let bid = norm.split(':').next().unwrap_or(norm);
            weread_meta
                .get(bid)
                .map(|(t, a, c)| (t.as_str(), a.as_str(), c.as_str()))
        } else {
            None
        };
        if let Some(cand) = build_highlight_candidate(hl, meta) {
            candidates.push(cand);
        }
    }

    // T1: WeRead book cards (only if not blocked, no unambiguous local book match, and passes threshold)
    if allow_wr_book {
        for b in &weread_books {
            let blocked = weread_blocked_ids.contains(&b.book_id);
            let key = crate::weread_sync::normalize_book_title_key(&b.title);
            let title_matched = local_title_index
                .get(&key)
                .and_then(|opt| opt.as_ref())
                .is_some();
            let has_local_match = b.local_book_id.as_deref().is_some_and(|s| !s.is_empty())
                || title_matched;
            if !should_index_weread_book(
                b.finish_reading,
                b.reading_progress,
                b.note_count,
                b.review_count,
                blocked,
                has_local_match,
            ) {
                continue;
            }
            if let Some(cand) = build_weread_book_candidate(
                &b.book_id,
                &b.title,
                &b.author,
                &b.category,
                "",
                &b.reader_link,
                b.finish_reading,
                b.reading_progress,
                b.note_count,
                b.review_count,
                b.read_update_time,
            ) {
                candidates.push(cand);
            }
        }
    }

    // T1: Doc notes
    for dn in &doc_notes {
        if let Some(cand) = build_doc_note_candidate(
            &dn.article_id,
            &dn.title,
            &dn.source_name,
            &dn.link,
            &dn.note,
            dn.updated_at,
        ) {
            candidates.push(cand);
        }
    }

    // T1: Obsidian notes
    for obs in &obsidian_rows {
        candidates.extend(build_obsidian_candidates(
            &obs.id,
            &obs.title,
            &obs.source_name,
            &obs.link,
            &obs.body,
            obs.published_at,
        ));
    }

    // T1: Assistant Q&A (non-private sessions only)
    if allow_assistant {
        candidates.extend(collect_assistant_qa_candidates(&state.data_dir));
    }

    // T2: Genuinely consumed articles
    for art in &article_rows {
        let w = if art.is_bookmark || art.is_clip { 1.15 } else { 1.0 };
        candidates.extend(build_article_candidates(
            &art.id,
            &art.title,
            &art.source_name,
            &art.link,
            &art.body,
            art.published_at,
            w,
        ));
    }

    // T2: Podcast / media transcripts with optional bilingual zh pairing
    for ep in &episode_rows {
        let Ok(segments) = serde_json::from_str::<Vec<Segment>>(&ep.segments_json) else {
            continue;
        };
        let zh_lines: Vec<Option<String>> = ep
            .zh_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Vec<Option<String>>>(raw).ok())
            .unwrap_or_default();
        candidates.extend(build_episode_transcript_candidates(
            &ep.id,
            &ep.show_name,
            &ep.title,
            &ep.link,
            &segments,
            &zh_lines,
            ep.published_at,
        ));
    }

    // T2: Active local ebook passages (progress-bounded, pure-Rust only)
    for book in local_books_to_extract {
        candidates.extend(extract_book_passages(
            &book.file_path,
            &book.format,
            &book.id,
            &book.title,
            &book.author,
            book.progress_fraction,
            MAX_BOOK_CHUNKS,
        ));
    }

    // Order T1 before T2; newest first within each tier.
    candidates.sort_by(|a, b| {
        a.tier
            .cmp(&b.tier)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });

    candidates
}

/// Purges chunks belonging to disabled scopes, blocked WeRead books, or private assistant sessions.
pub fn reconcile_deleted_and_blocked(state: &SipState, settings: &MemoryIndexSettings) {
    let all_kinds = [
        SourceKind::Highlight,
        SourceKind::WeReadHighlight,
        SourceKind::WeReadBook,
        SourceKind::AssistantQa,
        SourceKind::DocNote,
        SourceKind::Obsidian,
        SourceKind::Article,
        SourceKind::EpisodeSub,
        SourceKind::BookPassage,
    ];
    for kind in all_kinds {
        if !kind.scope_enabled(&settings.scopes) {
            let _ = state.vectors.store.invalidate_scope(kind);
        }
    }

    let blocked_weread: Vec<String> = {
        let db = state.rss_read();
        let conn = db.conn();
        if table_exists(conn, "weread_policy") {
            conn.prepare("SELECT book_id FROM weread_policy")
                .ok()
                .and_then(|mut s| {
                    s.query_map([], |r| r.get::<_, String>(0))
                        .ok()
                        .map(|rows| rows.flatten().collect())
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        }
    };
    for book_id in blocked_weread {
        let _ = state.vectors.store.invalidate_weread_book(&book_id);
    }

    if let Ok(raw) = std::fs::read_to_string(state.data_dir.join("assistant").join("state.json")) {
        if let Ok(cfg) = serde_json::from_str::<AssistantStateJson>(&raw) {
            for sid in cfg.private_sessions {
                let _ = state
                    .vectors
                    .store
                    .invalidate_source(SourceKind::AssistantQa, &sid);
            }
        }
    }
}

/// Processes a slice of candidates in bounded batches using a pluggable async embedder.
/// Checks `policy_epoch` and `cleared_hold` before every commit so clears/revocations win cleanly.
pub async fn process_batch_with_embedder<F, Fut>(
    state: &SipState,
    settings: &MemoryIndexSettings,
    fingerprint: &str,
    generation: u64,
    candidates: &[MemoryCandidate],
    mut embed_fn: F,
) -> Result<usize>
where
    F: FnMut(Vec<String>) -> Fut,
    Fut: Future<Output = Result<EmbedBatchResult>>,
{
    let batch_size = if matches!(settings.backend, EmbeddingBackend::Cloud) {
        CLOUD_BATCH_SIZE
    } else {
        LOCAL_BATCH_SIZE
    };
    let expected_epoch = state.vectors.current_policy_epoch();
    let total = candidates.len();
    let mut committed = 0usize;
    let mut failed = 0usize;

    {
        let mut st = state.vectors.status.lock();
        st.phase = "indexing".to_string();
        st.pending = total;
        st.failed = 0;
        st.active_message = if total == 0 {
            None
        } else {
            Some(format!("正在索引 0/{total}"))
        };
    }

    for (batch_idx, slice) in candidates.chunks(batch_size).enumerate() {
        if state.vectors.cleared_hold.load(std::sync::atomic::Ordering::SeqCst)
            || state.vectors.current_policy_epoch() != expected_epoch
        {
            break;
        }
        if matches!(settings.backend, EmbeddingBackend::ManagedLocal) && is_asr_busy(state) {
            let mut st = state.vectors.status.lock();
            st.phase = "paused".to_string();
            st.active_message = Some("转写进行中，已临时让路".to_string());
            break;
        }

        let texts: Vec<String> = slice.iter().map(|c| c.embed_text.clone()).collect();
        let res = match embed_fn(texts).await {
            Ok(r) => r,
            Err(e) => {
                failed += slice.len();
                let mut st = state.vectors.status.lock();
                st.failed = failed;
                st.last_error = Some(IndexErrorInfo {
                    code: "embed_failed".to_string(),
                    message: format!("{e:#}"),
                });
                continue;
            }
        };

        let cur_epoch = state.vectors.current_policy_epoch();
        if state.vectors.cleared_hold.load(std::sync::atomic::Ordering::SeqCst)
            || cur_epoch != expected_epoch
        {
            break;
        }

        let mut items: Vec<(MemoryCandidate, String, QuantizedVector)> =
            Vec::with_capacity(slice.len());
        for (cand, vec) in slice.iter().zip(res.vectors.iter()) {
            let h = content_hash(&cand.embed_text);
            items.push((cand.clone(), h, quantize_i8_l2(vec)));
        }

        if let Ok(n) = state
            .vectors
            .store
            .commit_batch(generation, fingerprint, expected_epoch, cur_epoch, &items)
        {
            committed += n;
        }

        let done = ((batch_idx + 1) * batch_size).min(total);
        {
            let mut st = state.vectors.status.lock();
            st.pending = total.saturating_sub(done);
            st.active_message = Some(format!("正在索引 {done}/{total}"));
        }

        if !matches!(settings.backend, EmbeddingBackend::Cloud) && done < total {
            tokio::time::sleep(Duration::from_millis(LOCAL_BATCH_SLEEP_MS)).await;
        }
    }

    {
        let mut st = state.vectors.status.lock();
        if !state.vectors.cleared_hold.load(std::sync::atomic::Ordering::SeqCst)
            && state.vectors.current_policy_epoch() == expected_epoch
            && st.phase != "paused"
        {
            st.pending = 0;
            st.failed = failed;
            st.phase = if failed > 0 && committed == 0 {
                "error".to_string()
            } else {
                "ready".to_string()
            };
            st.active_message = None;
            st.last_indexed_at = Some(chrono::Utc::now().timestamp_millis());
        }
    }
    state.vectors.bump_revision();
    Ok(committed)
}

async fn run_scan_once(
    state: &Arc<SipState>,
    generation: u64,
    seen_hashes: &mut HashMap<(SourceKind, String, String), (String, String)>,
) {
    if state.vectors.cleared_hold.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled() {
        let mut st = state.vectors.status.lock();
        st.phase = "disabled".to_string();
        st.pending = 0;
        st.active_message = None;
        return;
    }
    if settings.paused {
        let mut st = state.vectors.status.lock();
        st.phase = "paused".to_string();
        st.active_message = None;
        return;
    }
    if settings.backend.is_cloud() && !settings.allow_cloud_documents {
        let mut st = state.vectors.status.lock();
        st.phase = "idle".to_string();
        st.pending = 0;
        st.active_message = Some("未授权向云端发送文档".to_string());
        return;
    }
    if matches!(settings.backend, EmbeddingBackend::ManagedLocal) && is_asr_busy(state) {
        let mut st = state.vectors.status.lock();
        st.phase = "paused".to_string();
        st.active_message = Some("转写进行中，已临时让路".to_string());
        return;
    }

    reconcile_deleted_and_blocked(state, &settings);

    let fp = providers::compute_fingerprint(&settings);
    let snapshot_state = Arc::clone(state);
    let snapshot_settings = settings.clone();
    let mut all_candidates = state.vectors.drain_pending_book_pages();
    let scanned_candidates = tokio::task::spawn_blocking(move || {
        collect_candidates_snapshot(&snapshot_state, &snapshot_settings)
    })
    .await
    .unwrap_or_default();
    all_candidates.extend(scanned_candidates);

    // Filter unchanged chunks within this worker session to avoid redundant embedding calls.
    let pending: Vec<MemoryCandidate> = all_candidates
        .into_iter()
        .filter(|c| {
            let key = (c.source_kind, c.source_id.clone(), c.chunk_key.clone());
            let hash = content_hash(&c.embed_text);
            !matches!(
                seen_hashes.get(&key),
                Some((prev_fp, prev_hash)) if prev_fp == &fp && prev_hash == &hash
            )
        })
        .collect();

    if pending.is_empty() {
        let mut st = state.vectors.status.lock();
        st.pending = 0;
        st.phase = "ready".to_string();
        st.active_message = None;
        return;
    }

    let state_for_embed = Arc::clone(state);
    let cfg_for_embed = settings.clone();
    let res = process_batch_with_embedder(
        state,
        &settings,
        &fp,
        generation,
        &pending,
        move |texts| {
            let s = Arc::clone(&state_for_embed);
            let c = cfg_for_embed.clone();
            async move {
                providers::embed_texts(&s, &c, EmbedRole::Document, &texts, None).await
            }
        },
    )
    .await;

    if res.is_ok()
        && !state.vectors.cleared_hold.load(std::sync::atomic::Ordering::SeqCst)
    {
        for c in pending {
            let key = (c.source_kind, c.source_id, c.chunk_key);
            seen_hashes.insert(key, (fp.clone(), content_hash(&c.embed_text)));
        }
    }
}

/// Starts the single-flight background ingestion worker.
/// Immediately returns a no-op in headless CLI mode and unit tests.
pub fn spawn_worker(state: Arc<SipState>) {
    if crate::state::is_headless_cli_mode() || cfg!(test) {
        return;
    }
    let (tx, mut rx) = mpsc::unbounded_channel::<IndexEvent>();
    state.vectors.set_event_sender(tx);

    let worker_state = Arc::clone(&state);
    state.rt.spawn(async move {
        let mut generation: u64 = 1;
        let mut seen_hashes: HashMap<(SourceKind, String, String), (String, String)> =
            HashMap::new();

        while let Some(ev) = rx.recv().await {
            let mut should_scan = false;
            let mut immediate = false;

            let handle_event = |e: IndexEvent,
                                should_scan: &mut bool,
                                immediate: &mut bool,
                                seen_hashes: &mut HashMap<
                (SourceKind, String, String),
                (String, String),
            >| {
                match e {
                    IndexEvent::Rebuild => {
                        seen_hashes.clear();
                        *should_scan = true;
                        *immediate = true;
                    }
                    IndexEvent::Clear { .. } => {
                        seen_hashes.clear();
                        *should_scan = false;
                        *immediate = false;
                    }
                    IndexEvent::Pause => {
                        let mut st = worker_state.vectors.status.lock();
                        st.phase = "paused".to_string();
                        st.active_message = None;
                        *should_scan = false;
                    }
                    IndexEvent::Resume
                    | IndexEvent::SettingsChanged
                    | IndexEvent::SyncReconcile
                    | IndexEvent::UpsertSource { .. } => {
                        *should_scan = true;
                    }
                    IndexEvent::DeleteSource {
                        source_kind,
                        source_id,
                    } => {
                        seen_hashes.retain(|(k, sid, _), _| !(*k == source_kind && sid == &source_id));
                    }
                    IndexEvent::DeleteScope(scope) => {
                        seen_hashes.retain(|(k, _, _), _| *k != scope);
                    }
                    IndexEvent::WeReadPolicyChanged(raw_id) => {
                        let norm = normalize_weread_book_id(&raw_id);
                        let bid = norm.split(':').next().unwrap_or(norm);
                        let prefixed = format!("weread:{bid}");
                        seen_hashes.retain(|(_, sid, _), _| sid != &prefixed && sid != bid);
                    }
                }
            };

            handle_event(ev, &mut should_scan, &mut immediate, &mut seen_hashes);

            if should_scan && !immediate {
                let deadline = tokio::time::Instant::now() + Duration::from_millis(DEBOUNCE_MS);
                loop {
                    match tokio::time::timeout_at(deadline, rx.recv()).await {
                        Ok(Some(next_ev)) => {
                            handle_event(
                                next_ev,
                                &mut should_scan,
                                &mut immediate,
                                &mut seen_hashes,
                            );
                            if immediate {
                                break;
                            }
                        }
                        _ => break,
                    }
                }
            }

            if should_scan {
                generation = generation.wrapping_add(1);
                run_scan_once(&worker_state, generation, &mut seen_hashes).await;
            }
        }
    });
}
