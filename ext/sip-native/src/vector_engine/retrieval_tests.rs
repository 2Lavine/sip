//! [INPUT]: 独立 tempfile 测试目录、SipState、weread_policy、highlights、weread_books 与向量存储冻结 API。
//! [OUTPUT]: 覆盖微信读书隐藏实时拦截、软删除划线读时过滤、AssistantQa 越权防护、禁用引擎零回归、RRF 融合与 ReadingProfile 微信读书数值加权测试。
//! [POS]: vector_engine 检索与消费端集成测试（无网络依赖）。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbeddingBackend, MemoryAnchor, MemoryCandidate, MemoryHit, MemoryPurpose, MemoryQuery,
    QuantizedVector, QueryIntent, SourceKind,
};
use super::{providers, retrieval};
use crate::book_db::BookItem;
use crate::reading_profile::ReadingProfile;
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use crate::test_state::make_test_state;
use anyhow::Result;
use rusqlite::params;
use serde_json::json;

fn normalized_unit_vec(dims: usize, hot_idx: usize) -> Vec<f32> {
    let mut v = vec![0.0_f32; dims];
    v[hot_idx % dims] = 1.0;
    v
}

fn quantize_unit(vec: &[f32]) -> QuantizedVector {
    let max_abs = vec.iter().fold(0.0_f32, |m, &x| m.max(x.abs())).max(1e-6);
    let scale = max_abs / 127.0;
    let data = vec
        .iter()
        .map(|&x| (x / scale).round().clamp(-127.0, 127.0) as i8)
        .collect();
    QuantizedVector {
        dimensions: vec.len(),
        scale,
        data,
    }
}

fn enable_local_vector_settings(state: &SipState, dims: usize) -> Result<String> {
    let mut settings = state.rss_db.lock().get_sip_settings();
    settings.memory_index.backend = EmbeddingBackend::LocalServer;
    settings.memory_index.dimensions = dims;
    settings.memory_index.local_server_url = "http://127.0.0.1:1".to_string();
    state.rss_db.lock().save_sip_settings(&settings)?;
    Ok(providers::compute_fingerprint(&settings.memory_index))
}

fn make_highlight(id: &str, source_kind: &str, source_id: &str, title: &str, quote: &str, note: &str) -> HighlightItem {
    HighlightItem {
        id: id.to_string(),
        source_kind: source_kind.to_string(),
        source_id: source_id.to_string(),
        source_title: title.to_string(),
        source_author: "测试作者".to_string(),
        source_url: String::new(),
        quote_orig: quote.to_string(),
        quote_zh: String::new(),
        note: note.to_string(),
        time_label: String::new(),
        timestamp_sec: None,
        created_at: chrono::Utc::now().timestamp_millis(),
        color: "amber".to_string(),
        tags: Vec::new(),
        anchor_json: "{}".to_string(),
        position_order: 0.0,
        external_id: String::new(),
        color_updated_at: 0,
        range_updated_at: 0,
        note_updated_at: 0,
        quote_zh_updated_at: 0,
    }
}

fn make_synthetic_hit(
    chunk_id: i64,
    source_kind: SourceKind,
    source_id: &str,
    title: &str,
    snippet: &str,
    anchor: MemoryAnchor,
) -> MemoryHit {
    MemoryHit {
        chunk_id,
        source_kind,
        source_id: source_id.to_string(),
        chunk_key: format!("hl:{source_id}"),
        source_revision: "rev-1".to_string(),
        title: title.to_string(),
        snippet: snippet.to_string(),
        anchor,
        weight: 1.0,
        created_at: chrono::Utc::now().timestamp_millis(),
        dense_score: Some(0.95),
        dense_rank: Some(1),
        lexical_rank: Some(1),
        rrf_score: 0.06,
    }
}

fn make_local_book(id: &str, title: &str, author: &str) -> BookItem {
    BookItem {
        id: id.to_string(),
        file_path: format!("/tmp/{id}.epub"),
        file_name: format!("{id}.epub"),
        format: "epub".to_string(),
        file_size: 1024,
        file_hash: id.to_string(),
        title: title.to_string(),
        author: author.to_string(),
        language: "zh".to_string(),
        cover_path: None,
        status: "reading".to_string(),
        progress_fraction: 0.5,
        last_cfi: String::new(),
        last_page: 10,
        total_pages: 100,
        current_chapter: "第一章".to_string(),
        reading_seconds: 900,
        is_starter: false,
        starter_id: None,
        linked_only: false,
        source_tag: "local".to_string(),
        added_at: chrono::Utc::now().timestamp_millis(),
        last_read_at: chrono::Utc::now().timestamp_millis(),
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
    }
}

#[test]
fn golden_weread_policy_hides_hit_immediately_without_rebuilding_index() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let dims = 16;
    let fp = enable_local_vector_settings(&state, dims)?;
    crate::weread_sync::ensure_weread_tables(&state)?;

    let book_id = "wr_book_consensus";
    let hl_id = "hl_wr_consensus_1";
    let now_sec = chrono::Utc::now().timestamp();
    {
        let db = state.rss_db.lock();
        db.conn().execute(
            "INSERT OR REPLACE INTO weread_books(book_id, title, author, category, note_count, review_count, reading_progress, finish_reading, read_update_time, synced_at)
             VALUES(?1, '分布式系统心法', '林工', '计算机', 4, 2, 100, 1, ?2, ?2)",
            params![book_id, now_sec],
        )?;
        db.insert_highlight(&make_highlight(
            hl_id,
            "weread",
            book_id,
            "分布式系统心法",
            "法定人数写入与读修复决定了强一致性的尾延迟边界",
            "值得结合 Raft 日志复制对比",
        ))?;
    }

    let q_vec = normalized_unit_vec(dims, 3);
    let q_quant = quantize_unit(&q_vec);
    let cand_hl = MemoryCandidate {
        source_kind: SourceKind::WeReadHighlight,
        source_id: hl_id.to_string(),
        chunk_key: format!("hl:{hl_id}"),
        tier: 1,
        source_revision: "r1".to_string(),
        title: "分布式系统心法".to_string(),
        snippet: "法定人数写入与读修复决定了强一致性的尾延迟边界".to_string(),
        embed_text: "法定人数写入与读修复决定了强一致性的尾延迟边界 值得结合 Raft 日志复制对比".to_string(),
        anchor: MemoryAnchor {
            sip_link: Some(format!("sip://open/highlight/{hl_id}")),
            local_book_id: Some(book_id.to_string()),
            author: Some("林工".to_string()),
            ..Default::default()
        },
        weight: 1.0,
        created_at: chrono::Utc::now().timestamp_millis(),
    };
    let cand_book = MemoryCandidate {
        source_kind: SourceKind::WeReadBook,
        source_id: book_id.to_string(),
        chunk_key: format!("book:{book_id}"),
        tier: 1,
        source_revision: "r1".to_string(),
        title: "分布式系统心法".to_string(),
        snippet: "法定人数写入与读修复".to_string(),
        embed_text: "分布式系统心法 法定人数写入与读修复".to_string(),
        anchor: MemoryAnchor {
            sip_link: Some(format!("sip://open/book/{book_id}")),
            author: Some("林工".to_string()),
            ..Default::default()
        },
        weight: 1.0,
        created_at: chrono::Utc::now().timestamp_millis(),
    };

    let epoch = state.vectors.current_policy_epoch();
    let _ = state.vectors.store.commit_batch(
        1,
        &fp,
        epoch,
        epoch,
        &[
            (cand_hl, "hash_hl_consensus_1".to_string(), q_quant.clone()),
            (cand_book, "hash_book_consensus_1".to_string(), q_quant),
        ],
    )?;

    let mut q = MemoryQuery::new(
        "法定人数",
        MemoryPurpose::DesktopSearch,
        QueryIntent::KnowledgeSearch,
    );
    q.limit = 8;

    // 1. 读时权限核验单元测试（不依赖 store 占位实现）
    let synthetic = vec![
        make_synthetic_hit(
            1,
            SourceKind::WeReadHighlight,
            hl_id,
            "分布式系统心法",
            "法定人数写入与读修复决定了强一致性的尾延迟边界",
            MemoryAnchor {
                sip_link: Some(format!("sip://open/highlight/{hl_id}")),
                local_book_id: Some(book_id.to_string()),
                ..Default::default()
            },
        ),
        make_synthetic_hit(
            2,
            SourceKind::WeReadBook,
            book_id,
            "分布式系统心法",
            "法定人数写入与读修复",
            MemoryAnchor {
                sip_link: Some(format!("sip://open/book/{book_id}")),
                ..Default::default()
            },
        ),
    ];
    let before = retrieval::verify_hits_live(&state, &q, synthetic.clone());
    assert_eq!(before.len(), 2);
    assert!(retrieval::format_hit_sip_link(&before[0]).starts_with("sip://open/highlight/"));
    assert!(retrieval::format_hit_sip_link(&before[1]).starts_with("sip://open/book/"));

    // 若真实 VectorStore 已接入，验证完整端到端 retrieve_hybrid_with_vec
    let store_live = state.vectors.store.active_fingerprint().is_some();
    if store_live {
        let e2e_before = retrieval::retrieve_hybrid_with_vec(&state, &q, Some(&q_vec));
        assert!(
            !e2e_before.is_empty(),
            "expected matching WeRead hit before hiding book"
        );
        assert!(
            e2e_before
                .iter()
                .all(|h| retrieval::format_hit_sip_link(h).starts_with("sip://"))
        );
    }

    // 2. 隐藏该微信读书书籍（不重建向量索引）
    crate::weread_policy::set(&state, &json!({ "bookId": book_id, "mode": "hidden" }))?;

    let after = retrieval::verify_hits_live(&state, &q, synthetic);
    assert!(
        after.is_empty(),
        "hidden WeRead book must yield 0 hits at read time even without rebuilding index"
    );
    if store_live {
        let e2e_after = retrieval::retrieve_hybrid_with_vec(&state, &q, Some(&q_vec));
        assert!(
            e2e_after.is_empty(),
            "hidden WeRead book must yield 0 hits from retrieve_hybrid without rebuilding index"
        );
    }
    Ok(())
}

#[test]
fn deleted_highlight_filtered_at_read_time() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let _fp = enable_local_vector_settings(&state, 16)?;

    let hl_id = "hl_soft_deleted_1";
    state.rss_db.lock().insert_highlight(&make_highlight(
        hl_id,
        "article",
        "art-1",
        "测试文章",
        "软删除的划线绝对不能再被向量检索召回",
        "笔记",
    ))?;

    let q = MemoryQuery::new(
        "软删除",
        MemoryPurpose::DesktopSearch,
        QueryIntent::KnowledgeSearch,
    );
    let hits = vec![make_synthetic_hit(
        10,
        SourceKind::Highlight,
        hl_id,
        "测试文章",
        "软删除的划线绝对不能再被向量检索召回",
        MemoryAnchor::default(),
    )];
    assert_eq!(retrieval::verify_hits_live(&state, &q, hits.clone()).len(), 1);

    state.rss_db.lock().delete_highlight(hl_id)?;
    let after = retrieval::verify_hits_live(&state, &q, hits);
    assert!(
        after.is_empty(),
        "soft-deleted highlight must return 0 hits at read time"
    );
    Ok(())
}

#[test]
fn assistant_qa_never_returned_for_search_or_private_session() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let _fp = enable_local_vector_settings(&state, 16)?;
    let settings = state.rss_read().get_sip_settings().memory_index;

    for purpose in [
        MemoryPurpose::DesktopSearch,
        MemoryPurpose::McpSearch,
        MemoryPurpose::AmbientRecall,
        MemoryPurpose::Recommendation,
    ] {
        let mut q = MemoryQuery::new("秘密问答", purpose, QueryIntent::KnowledgeSearch);
        q.allowed_kinds = vec![SourceKind::AssistantQa, SourceKind::Highlight];
        let allowed = retrieval::resolve_allowed_kinds(&settings, &q);
        assert!(
            !allowed.contains(&SourceKind::AssistantQa),
            "AssistantQa must never be allowed for {purpose:?}"
        );
    }

    let mut private_q = MemoryQuery::new(
        "秘密问答",
        MemoryPurpose::AssistantRecall,
        QueryIntent::AssistantRecall,
    );
    private_q.active_session_private = true;
    private_q.allowed_kinds = vec![SourceKind::AssistantQa, SourceKind::Highlight];
    assert!(
        retrieval::retrieve_hybrid(&state, private_q).is_empty(),
        "private session must return empty immediately"
    );

    let qa_hit = make_synthetic_hit(
        99,
        SourceKind::AssistantQa,
        "sess-1",
        "历史对话",
        "不能混入过往阅读记忆",
        MemoryAnchor {
            session_id: Some("sess-1".to_string()),
            ..Default::default()
        },
    );
    let ep_hit = make_synthetic_hit(
        100,
        SourceKind::EpisodeSub,
        "ep-42",
        "系统设计播客",
        "背压机制可以防止消费者雪崩",
        MemoryAnchor {
            start_sec: Some(125.0),
            ..Default::default()
        },
    );
    let (block, links) = retrieval::format_reading_memory_block(&[qa_hit, ep_hit])
        .expect("episode hit should remain");
    assert!(block.starts_with("【过往阅读记忆】"));
    assert!(!block.contains("不能混入过往阅读记忆"));
    assert!(block.contains("[02:05] 背压机制"));
    assert!(block.contains("sip://open/media/ep-42?t=125"));
    assert_eq!(links.len(), 1);
    Ok(())
}

#[test]
fn disabled_engine_returns_empty_and_preserves_consumers() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    assert!(!state.rss_read().get_sip_settings().memory_index.backend.is_enabled());

    state.rss_db.lock().insert_highlight(&make_highlight(
        "hl_disabled_1",
        "weread",
        "bk_disabled",
        "专注力笔记",
        "深度工作要求保护连续大块时间",
        "无干扰环境",
    ))?;

    let q = MemoryQuery::new(
        "深度工作",
        MemoryPurpose::DesktopSearch,
        QueryIntent::KnowledgeSearch,
    );
    assert!(retrieval::retrieve_hybrid(&state, q).is_empty());
    assert!(retrieval::retrieve_reading_memory_block(&state, "深度工作", false, 4).is_none());

    let ks = crate::ambient_brain::hybrid_search_knowledge(&state, "深度工作", None, 10)?;
    assert!(
        ks["hits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["id"].as_str() == Some("hl_disabled_1"))
    );
    let amb = crate::ambient_brain::find_ambient_connections(&state, None, Some("深度工作"), 5)?;
    assert!(
        amb["connections"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["highlightId"].as_str() == Some("hl_disabled_1"))
    );
    Ok(())
}

#[test]
fn reading_profile_weights_weread_books_and_excludes_unread_and_blocked() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    crate::weread_sync::ensure_weread_tables(&state)?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let now_sec = now_ms / 1000;
    {
        let db = state.rss_db.lock();
        db.conn().execute(
            "INSERT INTO weread_books(book_id, title, author, category, note_count, review_count, reading_progress, finish_reading, read_update_time, local_book_id, synced_at)
             VALUES
               ('wr_finished', '量子纠错码导论', '陈老师', '物理学', 6, 2, 100, 1, ?1, NULL, ?1),
               ('wr_unread', '阳台多肉养护大全', '王园丁', '园艺', 0, 0, 0, 0, ?1, NULL, ?1),
               ('wr_hidden', '冷门密码协议秘籍', '张博士', '密码学', 12, 5, 100, 1, ?1, NULL, ?1),
               ('wr_dup', '本地已关联编译原理', '龙书作者', '编译器', 1, 0, 50, 0, ?1, 'local-compiler', ?1)",
            params![now_sec],
        )?;
    }
    crate::weread_policy::set(&state, &json!({ "bookId": "wr_hidden", "mode": "hidden" }))?;

    let local_books = vec![make_local_book(
        "local-compiler",
        "本地已关联编译原理",
        "龙书作者",
    )];
    let profile = ReadingProfile::load(&state, &local_books, now_ms);

    assert!(
        profile.user_profile.contains_key("量子")
            || profile.user_profile.contains_key("纠错")
            || profile.user_profile.contains_key("物理学"),
        "finished WeRead book should contribute to profile: {:?}",
        profile.top_topics
    );
    assert!(
        !profile.user_profile.contains_key("多肉")
            && !profile.user_profile.contains_key("园艺"),
        "unread WeRead book (progress=0, notes=0) must be ignored"
    );
    assert!(
        !profile.user_profile.contains_key("密码")
            && !profile.user_profile.contains_key("秘籍"),
        "hidden WeRead book must be excluded"
    );
    // local-compiler 计 1 次 + wr_finished 计 1 次（wr_unread 忽略、wr_hidden 排除、wr_dup 去重）
    assert_eq!(profile.signal_count, 2);
    Ok(())
}

#[test]
fn rrf_fusion_and_timestamp_formatting() {
    let fused = retrieval::fuse_rrf(&[(1, 0.9), (2, 0.8)], &[(2, -5.0), (3, -2.0)]);
    assert_eq!(fused[0].chunk_id, 2);
    assert_eq!(fused[0].dense_rank, Some(2));
    assert_eq!(fused[0].lexical_rank, Some(1));
    let expected = 1.0 / 32.0 + 0.9 / 31.0;
    assert!((fused[0].rrf_score - expected).abs() < 1e-9);
    assert_eq!(retrieval::format_timestamp_mmss(75.0), "01:15");
    assert_eq!(retrieval::format_timestamp_mmss(3725.0), "1:02:05");
}
