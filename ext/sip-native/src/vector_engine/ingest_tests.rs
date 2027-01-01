//! [INPUT]: vector_engine 的 policy、chunker、epub_text 与 ingest 模块，配合独立临时目录合成 SipState。
//! [OUTPUT]: 覆盖语料准入、微信读书阈值与屏蔽、双语字幕窗口切块、防剧透电子书抽取及隐私策略单元测试。
//! [POS]: vector_engine/ingest_tests.rs。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::chunker::{
    build_assistant_qa_candidate, build_episode_transcript_candidates, build_highlight_candidate,
    build_weread_book_candidate, chunk_markdown_by_heading, chunk_text_with_overlap, content_hash,
};
use super::contract::{
    EmbeddingBackend, MemoryIndexSettings, MemoryPurpose, SourceKind,
};
use super::epub_text::extract_book_passages;
use super::ingest::collect_candidates_snapshot;
use super::policy::{
    allows_query, allows_source, is_weread_blocked, should_index_weread_book, weread_book_weight,
};
use crate::rss_db::HighlightItem;
use crate::test_state::make_test_state;
use rusqlite::{Connection, params};
use std::fs;
use subcast_core::model::Segment;

fn local_enabled_settings() -> MemoryIndexSettings {
    MemoryIndexSettings {
        backend: EmbeddingBackend::ManagedLocal,
        ..Default::default()
    }
}

#[test]
fn policy_enforces_backend_cloud_privacy_and_assistant_isolation() {
    let disabled = MemoryIndexSettings::default();
    assert!(!allows_source(
        &disabled,
        MemoryPurpose::IndexLocal,
        SourceKind::Highlight,
        false
    ));
    assert!(!allows_query(
        &disabled,
        MemoryPurpose::DesktopSearch,
        false
    ));

    let local = local_enabled_settings();
    assert!(allows_source(
        &local,
        MemoryPurpose::IndexLocal,
        SourceKind::AssistantQa,
        false
    ));
    assert!(allows_source(
        &local,
        MemoryPurpose::AssistantRecall,
        SourceKind::AssistantQa,
        false
    ));
    // Private sessions are never allowed.
    assert!(!allows_source(
        &local,
        MemoryPurpose::IndexLocal,
        SourceKind::AssistantQa,
        true
    ));
    assert!(!allows_source(
        &local,
        MemoryPurpose::IndexCloud,
        SourceKind::AssistantQa,
        true
    ));
    assert!(!allows_source(
        &local,
        MemoryPurpose::AssistantRecall,
        SourceKind::AssistantQa,
        true
    ));
    assert!(!allows_source(
        &local,
        MemoryPurpose::InsightDistillation,
        SourceKind::AssistantQa,
        true
    ));
    assert!(!allows_query(
        &local,
        MemoryPurpose::AssistantRecall,
        true
    ));
    assert!(!allows_query(
        &local,
        MemoryPurpose::AmbientRecall,
        true
    ));
    assert!(allows_query(
        &local,
        MemoryPurpose::DesktopSearch,
        true
    ));

    // AssistantQa must never leak to desktop search, MCP search, recommendation, or ambient recall.
    for forbidden in [
        MemoryPurpose::DesktopSearch,
        MemoryPurpose::McpSearch,
        MemoryPurpose::Recommendation,
        MemoryPurpose::AmbientRecall,
    ] {
        assert!(!allows_source(
            &local,
            forbidden,
            SourceKind::AssistantQa,
            false
        ));
    }

    // Cloud requires explicit opt-ins for documents and queries separately.
    let mut cloud = MemoryIndexSettings {
        backend: EmbeddingBackend::Cloud,
        allow_cloud_documents: false,
        allow_cloud_queries: false,
        ..Default::default()
    };
    assert!(!allows_source(
        &cloud,
        MemoryPurpose::IndexCloud,
        SourceKind::Highlight,
        false
    ));
    assert!(!allows_query(
        &cloud,
        MemoryPurpose::DesktopSearch,
        false
    ));

    cloud.allow_cloud_documents = true;
    assert!(allows_source(
        &cloud,
        MemoryPurpose::IndexCloud,
        SourceKind::Highlight,
        false
    ));
    assert!(!allows_query(
        &cloud,
        MemoryPurpose::DesktopSearch,
        false
    ));

    cloud.allow_cloud_queries = true;
    assert!(allows_query(
        &cloud,
        MemoryPurpose::DesktopSearch,
        false
    ));

    // Scope toggles respected.
    let mut scoped = local.clone();
    scoped.scopes.weread = false;
    assert!(!allows_source(
        &scoped,
        MemoryPurpose::IndexLocal,
        SourceKind::WeReadHighlight,
        false
    ));
    assert!(!allows_source(
        &scoped,
        MemoryPurpose::IndexLocal,
        SourceKind::WeReadBook,
        false
    ));
}

#[test]
fn weread_thresholds_and_block_normalization() {
    assert!(!should_index_weread_book(false, 14, 0, 0, false, false));
    assert!(should_index_weread_book(false, 15, 0, 0, false, false));
    assert!(should_index_weread_book(true, 0, 0, 0, false, false));
    assert!(should_index_weread_book(false, 0, 1, 0, false, false));
    assert!(should_index_weread_book(false, 0, 0, 1, false, false));
    assert!(!should_index_weread_book(true, 100, 10, 5, true, false));
    assert!(!should_index_weread_book(true, 100, 10, 5, false, true));

    assert!(weread_book_weight(true, 100, 5, 2) > weread_book_weight(false, 15, 0, 0));

    let conn = Connection::open_in_memory().unwrap();
    crate::weread_policy::init(&conn).unwrap();
    conn.execute(
        "INSERT INTO weread_policy(book_id, mode) VALUES('330001', 'hidden')",
        [],
    )
    .unwrap();
    assert!(is_weread_blocked(&conn, "330001"));
    assert!(is_weread_blocked(&conn, "weread:330001"));
    assert!(is_weread_blocked(&conn, "weread_rev:330001"));
    assert!(is_weread_blocked(&conn, "weread:330001:bm99"));
    assert!(!is_weread_blocked(&conn, "weread:999999"));
}

#[test]
fn weread_highlight_and_book_card_formatting() {
    let hl = HighlightItem {
        id: "hl:wr:1".into(),
        source_kind: "weread".into(),
        source_id: "weread:330001".into(),
        source_title: "置身事内".into(),
        source_author: "兰小欢".into(),
        source_url: "https://weread.qq.com/book/330001".into(),
        quote_orig: "土地财政是理解中国地方政府行为的关键。".into(),
        quote_zh: String::new(),
        note: "和城镇化阶段高度绑定".into(),
        time_label: "微信读书 · 第一章 地方政府的权力".into(),
        timestamp_sec: None,
        created_at: 1_700_000_000_000,
        color: "amber".into(),
        tags: vec![],
        anchor_json: "{}".into(),
        position_order: 1.0,
        external_id: "weread:330001:bm1".into(),
        color_updated_at: 0,
        range_updated_at: 0,
        note_updated_at: 0,
        quote_zh_updated_at: 0,
    };
    let cand = build_highlight_candidate(&hl, Some(("置身事内", "兰小欢", "经济"))).unwrap();
    assert_eq!(cand.source_kind, SourceKind::WeReadHighlight);
    assert!(cand.embed_text.contains("书名：置身事内"));
    assert!(cand.embed_text.contains("作者：兰小欢"));
    assert!(cand.embed_text.contains("章节：第一章 地方政府的权力"));
    assert!(cand.embed_text.contains("原文：土地财政是理解中国地方政府行为的关键。"));
    assert!(cand.embed_text.contains("我的想法：和城镇化阶段高度绑定"));

    let card = build_weread_book_candidate(
        "330001",
        "置身事内",
        "兰小欢",
        "经济管理",
        "解释中国政府与经济发展关系的入门书。",
        "https://weread.qq.com/book/330001",
        false,
        68,
        12,
        3,
        1_700_000_000_000,
    )
    .unwrap();
    assert_eq!(card.source_kind, SourceKind::WeReadBook);
    assert!(card.embed_text.contains("书名：置身事内"));
    assert!(!card.embed_text.contains("68"));
    assert!(!card.embed_text.contains("进度"));
    assert!(card.weight > 1.2);
}

#[test]
fn chunker_handles_utf8_overlap_and_markdown_headings() {
    let para = "人工智能正在重塑软件工程流程。".repeat(80);
    let chunks = chunk_text_with_overlap(&para, 500, 700, 80);
    assert!(chunks.len() >= 2);
    for c in &chunks {
        assert!(c.chars().count() <= 700);
        assert!(!c.is_empty());
    }
    assert_eq!(content_hash("abc").len(), 64);

    let md = "# 引言\n第一段关于本地向量检索的动机。\n\n## 架构\n```bash\n# 这不是标题\necho hi\n```\n第二段描述双轨存储和快照扫描。";
    let sections = chunk_markdown_by_heading("设计文档", md);
    assert_eq!(sections.len(), 2);
    assert_eq!(sections[0].0.as_deref(), Some("引言"));
    assert_eq!(sections[1].0.as_deref(), Some("架构"));
}

#[test]
fn podcast_transcript_windows_merge_45_to_90s_with_zh_pairing() {
    let segments = vec![
        Segment {
            start: 0.0,
            end: 20.0,
            text: "First we explore why local embeddings matter.".into(),
            words: None,
            speaker: None,
        },
        Segment {
            start: 20.5,
            end: 50.0,
            text: "Privacy and offline speed are both crucial.".into(),
            words: None,
            speaker: None,
        },
        Segment {
            start: 52.0,
            end: 80.0,
            text: "Now let us talk about quantization trade-offs.".into(),
            words: None,
            speaker: None,
        },
    ];
    let zh = vec![
        Some("首先我们探讨为什么本地向量很重要。".into()),
        Some("隐私和离线速度都非常关键。".into()),
        Some("接下来我们聊聊量化的权衡。".into()),
    ];
    let windows = build_episode_transcript_candidates(
        "ep-1",
        "Next Token",
        "Local AI",
        "https://nexttoken.tv/ep1",
        &segments,
        &zh,
        1_700_000_000_000,
    );
    assert_eq!(windows.len(), 2);
    assert_eq!(windows[0].anchor.start_sec, Some(0.0));
    assert_eq!(windows[0].anchor.end_sec, Some(50.0));
    assert_eq!(
        windows[0].anchor.sip_link.as_deref(),
        Some("sip://open/media/ep-1?t=0")
    );
    assert!(windows[0].embed_text.contains("首先我们探讨为什么本地向量很重要。"));
    assert_eq!(windows[1].anchor.start_sec, Some(52.0));
    assert_eq!(windows[1].anchor.end_sec, Some(80.0));
    assert_eq!(
        windows[1].anchor.sip_link.as_deref(),
        Some("sip://open/media/ep-1?t=52")
    );
}

#[test]
fn epub_text_slices_to_progress_without_spoilers_and_skips_pdf() {
    let tmp = tempfile::tempdir().unwrap();
    let txt_path = tmp.path().join("book.txt");
    let spoiler = "最终章绝密结局剧透内容";
    let body = format!("{}{}", "开头章节的普通背景叙述文字。".repeat(200), spoiler);
    fs::write(&txt_path, &body).unwrap();

    let early = extract_book_passages(&txt_path, "txt", "b1", "测试书", "作者", 0.10, 120);
    assert!(!early.is_empty());
    assert!(early.iter().all(|c| !c.embed_text.contains(spoiler)));

    let finished = extract_book_passages(&txt_path, "txt", "b1", "测试书", "作者", 1.0, 120);
    assert!(finished.iter().any(|c| c.embed_text.contains(spoiler)));

    let md_path = tmp.path().join("notes.md");
    fs::write(&md_path, "# 第一节\n这里是 Markdown 章节内容。").unwrap();
    let md_chunks = extract_book_passages(&md_path, "md", "b2", "笔记", "", 1.0, 10);
    assert_eq!(md_chunks.len(), 1);
    assert_eq!(md_chunks[0].anchor.chapter.as_deref(), Some("第一节"));

    let html_path = tmp.path().join("page.html");
    fs::write(
        &html_path,
        "<html><head><script>alert(1)</script></head><body><h1>标题</h1><p>正文段落内容。</p></body></html>",
    )
    .unwrap();
    let html_chunks = extract_book_passages(&html_path, "html", "b3", "网页书", "", 1.0, 10);
    assert_eq!(html_chunks.len(), 1);
    assert!(html_chunks[0].embed_text.contains("正文段落内容"));
    assert!(!html_chunks[0].embed_text.contains("alert(1)"));

    let pdf_path = tmp.path().join("paper.pdf");
    fs::write(&pdf_path, b"%PDF-1.4 fake content").unwrap();
    assert!(extract_book_passages(&pdf_path, "pdf", "b4", "论文", "", 1.0, 10).is_empty());
}

#[test]
fn assistant_qa_skips_refusals_and_private_sessions() {
    assert!(
        build_assistant_qa_candidate("s1", "u1", "别提这个话题了", "好的，我不再提。", 100)
            .is_none()
    );
    let ok = build_assistant_qa_candidate(
        "s1",
        "u2",
        "什么是混合检索？",
        "混合检索把向量语义相似度与关键词 BM25 结合起来。",
        200,
    )
    .unwrap();
    assert_eq!(ok.source_kind, SourceKind::AssistantQa);
    assert_eq!(ok.anchor.session_id.as_deref(), Some("s1"));
    assert_eq!(ok.anchor.message_id.as_deref(), Some("u2"));
}

#[test]
fn snapshot_respects_high_signal_gates_and_weread_local_match() {
    let tmp = tempfile::tempdir().unwrap();
    let state = make_test_state(tmp.path());
    let settings = local_enabled_settings();

    // Seed RSS DB: unread, bulk mark-read, consumed article, WeRead books & highlights.
    {
        let db = state.rss_db.lock();
        let conn = db.conn();
        crate::weread_policy::init(conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS weread_books (
                book_id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT '',
                author TEXT NOT NULL DEFAULT '',
                cover TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT '',
                reader_link TEXT NOT NULL DEFAULT '',
                deep_link TEXT NOT NULL DEFAULT '',
                note_count INTEGER NOT NULL DEFAULT 0,
                review_count INTEGER NOT NULL DEFAULT 0,
                bookmark_count INTEGER NOT NULL DEFAULT 0,
                reading_progress INTEGER NOT NULL DEFAULT 0,
                finish_reading INTEGER NOT NULL DEFAULT 0,
                read_update_time INTEGER NOT NULL DEFAULT 0,
                local_book_id TEXT,
                synced_at INTEGER NOT NULL DEFAULT 0
            );",
        )
        .unwrap();

        // 1. Unread RSS article (must NOT enter corpus)
        conn.execute(
            "INSERT INTO articles(id, source_id, source_name, origin, title, summary, content_html, published_ts, fetched_at)
             VALUES('art-unread', 's1', 'Feed', 'rss', 'Unread', 'Unread summary text long enough', '<p>Unread body text long enough to chunk properly.</p>', 1000, 1000)",
            [],
        )
        .unwrap();

        // 2. Bulk-marked-read articles (must NOT enter corpus)
        for i in 0..5 {
            let aid = format!("art-bulk-{i}");
            conn.execute(
                "INSERT INTO articles(id, source_id, source_name, origin, title, summary, content_html, published_ts, fetched_at)
                 VALUES(?1, 's1', 'Feed', 'rss', 'Bulk Read', 'Bulk summary long enough', '<p>Bulk marked read body should never be indexed.</p>', 1000, 1000)",
                [&aid],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO read_state(article_id, read_at) VALUES(?1, 999999)",
                [&aid],
            )
            .unwrap();
        }

        // 3. Genuinely read article via study_pulse >= 15s (MUST enter corpus)
        conn.execute(
            "INSERT INTO articles(id, source_id, source_name, origin, title, summary, content_html, published_ts, fetched_at)
             VALUES('art-read', 's1', 'Feed', 'rss', 'Deep Read', 'Deep read summary', '<p>Genuinely consumed article discussing retrieval architectures in detail.</p>', 2000, 2000)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO study_pulse(day, hour, modality, item_id, seconds) VALUES('2026-01-01', 10, 'article', 'art-read', 42.0)",
            [],
        )
        .unwrap();

        // WeRead books:
        // wr-low: progress=14, finish=0, notes=0 -> EXCLUDED
        // wr-blocked: blocked -> EXCLUDED (card + highlight)
        // wr-local: matches local book title -> card EXCLUDED, highlight KEPT
        // wr-good: progress=15 -> INCLUDED
        conn.execute(
            "INSERT INTO weread_books(book_id, title, author, category, reading_progress, finish_reading, note_count, review_count, read_update_time)
             VALUES('wr-low', '低进度书', '甲', '社科', 14, 0, 0, 0, 100),
                   ('wr-blocked', '屏蔽书', '乙', '社科', 90, 1, 5, 2, 200),
                   ('wr-local', '本地同名书', '丙', '技术', 80, 1, 3, 0, 300),
                   ('wr-good', '刚达标书', '丁', '历史', 15, 0, 0, 0, 400)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO weread_policy(book_id, mode) VALUES('wr-blocked', 'hidden')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlights(id, source_kind, source_id, source_title, source_author, quote_orig, note, time_label, created_at)
             VALUES('hl-wr-blocked', 'weread', 'weread:wr-blocked', '屏蔽书', '乙', '不应被索引的屏蔽划线', '', '微信读书', 500),
                   ('hl-wr-local', 'weread', 'weread:wr-local', '本地同名书', '丙', '本地书匹配时微信读书划线仍应保留', '好观点', '微信读书 · 第2章', 600)",
            [],
        )
        .unwrap();
    }

    // Seed local book matching '本地同名书'
    {
        let db = state.book_db.lock();
        let book = crate::book_db::BookItem {
            id: "local-b1".into(),
            file_path: String::new(),
            file_name: "local.epub".into(),
            format: "epub".into(),
            file_size: 100,
            file_hash: "h1".into(),
            title: "本地同名书".into(),
            author: "丙".into(),
            language: "zh".into(),
            cover_path: None,
            status: "reading".into(),
            progress_fraction: 0.2,
            last_cfi: String::new(),
            last_page: 1,
            total_pages: 10,
            current_chapter: String::new(),
            reading_seconds: 300,
            is_starter: false,
            starter_id: None,
            linked_only: false,
            source_tag: "local".into(),
            added_at: 100,
            last_read_at: 200,
            highlight_count: 0,
            description: String::new(),
            tags: String::new(),
            publisher: String::new(),
            isbn: String::new(),
            rating: 0.0,
            audio_path: String::new(),
            sync_status: String::new(),
            remote_path: String::new(),
            meta_updated_at: 0,
            serial_meta: None,
        };
        let _ = db.upsert_book(&book);
    }

    // Seed SubCast DB: unplayed episode (excluded) + watched episode with transcript (included).
    {
        let conn = state.subcast.db.lock();
        conn.execute(
            "INSERT INTO shows(id, kind, title, feed_url) VALUES('sh1', 'podcast', 'Tech Show', 'https://example.com/feed')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO episodes(id, show_id, guid, title, published, progress)
             VALUES('ep-unplayed', 'sh1', 'g1', 'Unplayed Episode', 100, 10.0),
                   ('ep-played', 'sh1', 'g2', 'Played Episode', 200, 120.0)",
            [],
        )
        .unwrap();
        let segs = serde_json::to_string(&vec![Segment {
            start: 0.0,
            end: 30.0,
            text: "Hello from transcript.".into(),
            words: None,
            speaker: None,
        }])
        .unwrap();
        conn.execute(
            "INSERT INTO transcripts(episode_id, source, language, segments, created_at)
             VALUES('ep-unplayed', 'rss', 'en', ?1, 100),
                   ('ep-played', 'rss', 'en', ?1, 200)",
            params![segs],
        )
        .unwrap();
    }

    // Seed Assistant sessions: 1 public, 1 private.
    {
        let adir = tmp.path().join("assistant");
        let s_pub = adir.join("sessions").join("100");
        let s_priv = adir.join("sessions").join("200");
        fs::create_dir_all(&s_pub).unwrap();
        fs::create_dir_all(&s_priv).unwrap();
        fs::write(adir.join("state.json"), r#"{"privateSessions":["200"]}"#).unwrap();
        fs::write(
            adir.join("sessions.json"),
            r#"{"active":"100","others":[{"id":"200"}]}"#,
        )
        .unwrap();
        fs::write(
            s_pub.join("messages.json"),
            r#"[
                {"id":"u1","role":"user","content":"推荐一个本地向量模型？","createdAt":100},
                {"id":"a1","role":"assistant","content":"可以使用 Qwen3 Embedding 0.6B 进行本地向量化。","createdAt":101}
            ]"#,
        )
        .unwrap();
        fs::write(
            s_priv.join("messages.json"),
            r#"[
                {"id":"pu1","role":"user","content":"这是私密会话里的内容","createdAt":200},
                {"id":"pa1","role":"assistant","content":"这条私密回答绝不应该被索引到任何地方。","createdAt":201}
            ]"#,
        )
        .unwrap();
    }

    let cands = collect_candidates_snapshot(&state, &settings);

    // No unread RSS or bulk mark-read.
    assert!(!cands.iter().any(|c| c.source_id == "art-unread"));
    assert!(!cands.iter().any(|c| c.source_id.starts_with("art-bulk-")));
    // Genuinely read article included.
    assert!(cands.iter().any(|c| c.source_id == "art-read" && c.source_kind == SourceKind::Article));

    // WeRead rules.
    assert!(!cands.iter().any(|c| c.source_id == "weread:wr-low"));
    assert!(!cands.iter().any(|c| c.source_id == "weread:wr-blocked"));
    assert!(!cands.iter().any(|c| c.chunk_key == "hl-wr-blocked"));
    assert!(cands.iter().any(|c| c.source_id == "weread:wr-good" && c.source_kind == SourceKind::WeReadBook));
    assert!(!cands.iter().any(|c| c.source_id == "weread:wr-local" && c.source_kind == SourceKind::WeReadBook));
    assert!(cands.iter().any(|c| c.chunk_key == "hl-wr-local" && c.source_kind == SourceKind::WeReadHighlight));

    // Podcast rules.
    assert!(!cands.iter().any(|c| c.source_id == "ep-unplayed"));
    assert!(cands.iter().any(|c| c.source_id == "ep-played" && c.source_kind == SourceKind::EpisodeSub));

    // Assistant rules.
    assert!(cands.iter().any(|c| c.source_id == "100" && c.source_kind == SourceKind::AssistantQa));
    assert!(!cands.iter().any(|c| c.source_id == "200"));

    // Tier ordering: all T1 before all T2.
    let first_t2 = cands.iter().position(|c| c.tier == 2);
    if let Some(pos) = first_t2 {
        assert!(cands[..pos].iter().all(|c| c.tier == 1));
        assert!(cands[pos..].iter().all(|c| c.tier == 2));
    }
}
