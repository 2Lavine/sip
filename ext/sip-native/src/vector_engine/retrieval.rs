//! [INPUT]: contract、store、providers、policy、weread_policy 以及 SipState 三库（rss_db / subcast.db / book_db）。
//! [OUTPUT]: 导出 retrieve_hybrid（双轨向量 + FTS5 + RRF k=30 + 读时实时权限核验与去重）及 retrieve_reading_memory_block（PM-005 严格隔离阅读记忆与聊天摘录）。
//! [POS]: 向量检索与读时安全门禁层，供 learning_assistant、ambient_brain、knowledge_search 与 MCP 共用。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbedRole, INTERACTIVE_QUERY_TIMEOUT_MS, MemoryHit, MemoryIndexSettings, MemoryPurpose,
    MemoryQuery, SourceKind, normalize_weread_book_id,
};
use super::{policy, providers};
use crate::state::SipState;
use rusqlite::{Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const RRF_K: f64 = 30.0;
const DENSE_RRF_WEIGHT: f64 = 1.0;
const FTS_RRF_WEIGHT: f64 = 0.9;

const ALL_NON_ASSISTANT_KINDS: &[SourceKind] = &[
    SourceKind::Highlight,
    SourceKind::WeReadHighlight,
    SourceKind::WeReadBook,
    SourceKind::DocNote,
    SourceKind::Obsidian,
    SourceKind::Article,
    SourceKind::EpisodeSub,
    SourceKind::BookPassage,
];

const ALL_KINDS: &[SourceKind] = &[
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

#[derive(Clone, Debug)]
pub(crate) struct FusedCandidate {
    pub chunk_id: i64,
    pub dense_score: Option<f32>,
    pub dense_rank: Option<usize>,
    pub lexical_rank: Option<usize>,
    pub rrf_score: f64,
}

pub(crate) fn format_timestamp_mmss(sec: f64) -> String {
    let total = if sec.is_finite() && sec > 0.0 {
        sec.floor() as i64
    } else {
        0
    };
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

pub(crate) fn format_hit_sip_link(hit: &MemoryHit) -> String {
    if let Some(link) = hit.anchor.sip_link.as_deref() {
        let trimmed = link.trim();
        if trimmed.starts_with("sip://open/") || trimmed.starts_with("sip://play/") {
            return trimmed.to_string();
        }
    }
    match hit.source_kind {
        SourceKind::Article | SourceKind::Obsidian | SourceKind::DocNote => {
            let aid = hit
                .source_id
                .strip_prefix("docnote:")
                .unwrap_or(&hit.source_id);
            format!("sip://open/article/{aid}")
        }
        SourceKind::EpisodeSub => {
            if let Some(sec) = hit.anchor.start_sec.filter(|v| v.is_finite() && *v >= 0.0) {
                format!("sip://open/media/{}?t={}", hit.source_id, sec.floor() as i64)
            } else {
                format!("sip://open/media/{}", hit.source_id)
            }
        }
        SourceKind::BookPassage => format!("sip://open/book/{}", hit.source_id),
        SourceKind::WeReadBook => {
            let bid = hit
                .anchor
                .local_book_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| normalize_weread_book_id(&hit.source_id));
            format!("sip://open/book/{bid}")
        }
        SourceKind::Highlight | SourceKind::WeReadHighlight => {
            format!("sip://open/highlight/{}", hit.source_id)
        }
        SourceKind::AssistantQa => String::new(),
    }
}

pub(crate) fn fuse_rrf(dense: &[(i64, f32)], fts: &[(i64, f64)]) -> Vec<FusedCandidate> {
    let mut map: HashMap<i64, FusedCandidate> = HashMap::new();
    for (rank, &(chunk_id, score)) in dense.iter().enumerate() {
        let entry = map.entry(chunk_id).or_insert(FusedCandidate {
            chunk_id,
            dense_score: None,
            dense_rank: None,
            lexical_rank: None,
            rrf_score: 0.0,
        });
        let rank_1 = rank + 1;
        entry.dense_score = Some(score);
        entry.dense_rank = Some(rank_1);
        entry.rrf_score += DENSE_RRF_WEIGHT / (RRF_K + rank_1 as f64);
    }
    for (rank, &(chunk_id, _)) in fts.iter().enumerate() {
        let entry = map.entry(chunk_id).or_insert(FusedCandidate {
            chunk_id,
            dense_score: None,
            dense_rank: None,
            lexical_rank: None,
            rrf_score: 0.0,
        });
        let rank_1 = rank + 1;
        entry.lexical_rank = Some(rank_1);
        entry.rrf_score += FTS_RRF_WEIGHT / (RRF_K + rank_1 as f64);
    }
    let mut out: Vec<FusedCandidate> = map.into_values().collect();
    out.sort_by(|a, b| {
        b.rrf_score
            .total_cmp(&a.rrf_score)
            .then_with(|| a.chunk_id.cmp(&b.chunk_id))
    });
    out
}

fn l2_normalize(mut v: Vec<f32>) -> Option<Vec<f32>> {
    if v.is_empty() {
        return None;
    }
    let norm_sq: f32 = v.iter().map(|x| x * x).sum();
    if !norm_sq.is_finite() || norm_sq <= 0.0 {
        return None;
    }
    let norm = norm_sq.sqrt();
    if (norm - 1.0).abs() > 1e-3 {
        for x in &mut v {
            *x /= norm;
        }
    }
    Some(v)
}

pub(crate) fn resolve_allowed_kinds(
    settings: &MemoryIndexSettings,
    query: &MemoryQuery,
) -> Vec<SourceKind> {
    let base: Vec<SourceKind> = if query.allowed_kinds.is_empty() {
        if query.purpose == MemoryPurpose::AssistantRecall {
            ALL_KINDS.to_vec()
        } else {
            ALL_NON_ASSISTANT_KINDS.to_vec()
        }
    } else {
        query.allowed_kinds.clone()
    };

    let mut seen = HashSet::new();
    let mut allowed = Vec::new();
    for kind in base {
        // 严格防越权：AssistantQa 仅允许在 AssistantRecall 目的下检索
        if kind == SourceKind::AssistantQa && query.purpose != MemoryPurpose::AssistantRecall {
            continue;
        }
        if !policy::allows_source(settings, query.purpose, kind, query.active_session_private) {
            continue;
        }
        if seen.insert(kind) {
            allowed.push(kind);
        }
    }
    allowed
}

fn embed_query_interactive(
    state: &SipState,
    settings: &MemoryIndexSettings,
    role: EmbedRole,
    text: &str,
) -> Option<Vec<f32>> {
    let texts = [text.to_string()];
    let fut = async {
        tokio::time::timeout(
            Duration::from_millis(INTERACTIVE_QUERY_TIMEOUT_MS),
            providers::embed_texts(state, settings, role, &texts, None),
        )
        .await
    };

    let res = match tokio::runtime::Handle::try_current() {
        Err(_) => state.rt.block_on(fut),
        Ok(handle) => {
            if matches!(
                handle.runtime_flavor(),
                tokio::runtime::RuntimeFlavor::MultiThread
            ) {
                tokio::task::block_in_place(|| state.rt.block_on(fut))
            } else {
                // current_thread runtime 上禁止阻塞，安全降级到 FTS5
                return None;
            }
        }
    };

    match res {
        Ok(Ok(batch)) => batch.vectors.into_iter().next().and_then(l2_normalize),
        _ => None,
    }
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn is_weread_blocked(conn: &Connection, has_policy_table: bool, raw_id: &str) -> bool {
    if !has_policy_table {
        return false;
    }
    let norm = normalize_weread_book_id(raw_id);
    if norm.is_empty() {
        return false;
    }
    crate::weread_policy::blocked(conn, norm).unwrap_or(false)
}

fn highlight_row_state(
    conn: &Connection,
    has_highlights: bool,
    candidate_id: &str,
) -> Option<(String, String, bool)> {
    if !has_highlights || candidate_id.trim().is_empty() {
        return None;
    }
    conn.query_row(
        "SELECT source_kind, source_id, deleted_at IS NULL FROM highlights WHERE id = ?1 LIMIT 1",
        [candidate_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?)),
    )
    .optional()
    .ok()
    .flatten()
}

fn is_excluded_source(exclude: Option<&str>, hit: &MemoryHit) -> bool {
    let Some(ex) = exclude.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if hit.source_id == ex {
        return true;
    }
    if matches!(
        hit.source_kind,
        SourceKind::WeReadBook | SourceKind::WeReadHighlight
    ) {
        let ex_norm = normalize_weread_book_id(ex);
        if !ex_norm.is_empty() && normalize_weread_book_id(&hit.source_id) == ex_norm {
            return true;
        }
    }
    if hit.source_kind == SourceKind::DocNote {
        let ex_clean = ex.strip_prefix("docnote:").unwrap_or(ex);
        let hit_clean = hit
            .source_id
            .strip_prefix("docnote:")
            .unwrap_or(&hit.source_id);
        if !ex_clean.is_empty() && hit_clean == ex_clean {
            return true;
        }
    }
    false
}

fn canonical_dedup_key(hit: &MemoryHit) -> (&'static str, String) {
    if matches!(hit.source_kind, SourceKind::WeReadBook | SourceKind::BookPassage) {
        if let Some(bid) = hit
            .anchor
            .local_book_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return ("book_canonical", bid.to_string());
        }
    }
    if hit.source_kind == SourceKind::DocNote {
        let aid = hit
            .source_id
            .strip_prefix("docnote:")
            .unwrap_or(&hit.source_id);
        return (hit.source_kind.as_str(), aid.to_string());
    }
    (hit.source_kind.as_str(), hit.source_id.clone())
}

fn load_private_sessions(data_dir: &std::path::Path) -> Option<HashSet<String>> {
    let path = data_dir.join("assistant").join("state.json");
    if !path.exists() {
        return Some(HashSet::new());
    }
    let raw = std::fs::read_to_string(path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let set = val
        .get("privateSessions")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect::<HashSet<_>>()
        })
        .unwrap_or_default();
    Some(set)
}

pub(crate) fn verify_hits_live(
    state: &SipState,
    query: &MemoryQuery,
    hits: Vec<MemoryHit>,
) -> Vec<MemoryHit> {
    if hits.is_empty() {
        return Vec::new();
    }

    let need_rss = hits.iter().any(|h| {
        matches!(
            h.source_kind,
            SourceKind::Highlight
                | SourceKind::WeReadHighlight
                | SourceKind::WeReadBook
                | SourceKind::Article
                | SourceKind::Obsidian
                | SourceKind::DocNote
        )
    });
    let need_media = hits.iter().any(|h| h.source_kind == SourceKind::EpisodeSub);
    let need_books = hits.iter().any(|h| h.source_kind == SourceKind::BookPassage);
    let need_assistant = hits.iter().any(|h| h.source_kind == SourceKind::AssistantQa);

    let private_sessions: Option<HashSet<String>> = if need_assistant {
        load_private_sessions(&state.data_dir)
    } else {
        Some(HashSet::new())
    };

    let rss_guard = need_rss.then(|| state.rss_read());
    let (has_policy, has_weread_books, has_highlights, has_articles, has_article_meta) =
        if let Some(db) = rss_guard.as_ref() {
            let conn = db.conn();
            (
                table_exists(conn, "weread_policy"),
                table_exists(conn, "weread_books"),
                table_exists(conn, "highlights"),
                table_exists(conn, "articles"),
                table_exists(conn, "article_meta"),
            )
        } else {
            (false, false, false, false, false)
        };

    // 预检 media / book 时避免在持有 rss_read 锁时嵌套拿其它锁
    let media_ok: HashSet<String> = if need_media {
        let conn = state.subcast.db.lock();
        if table_exists(&conn, "episodes") {
            let mut ok = HashSet::new();
            for h in hits.iter().filter(|h| h.source_kind == SourceKind::EpisodeSub) {
                let exists = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM episodes WHERE id = ?1)",
                        [&h.source_id],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false);
                if exists {
                    ok.insert(h.source_id.clone());
                }
            }
            ok
        } else {
            hits.iter()
                .filter(|h| h.source_kind == SourceKind::EpisodeSub)
                .map(|h| h.source_id.clone())
                .collect()
        }
    } else {
        HashSet::new()
    };

    let books_ok: HashSet<String> = if need_books {
        let conn = state.book_db.lock();
        let all_books = conn.list_books().unwrap_or_default();
        all_books.into_iter().map(|b| b.id).collect()
    } else {
        HashSet::new()
    };

    let mut verified = Vec::with_capacity(hits.len());
    for hit in hits {
        let allowed = match hit.source_kind {
            SourceKind::WeReadBook => {
                let Some(db) = rss_guard.as_ref() else {
                    continue;
                };
                let conn = db.conn();
                let norm = normalize_weread_book_id(&hit.source_id);
                if is_weread_blocked(conn, has_policy, norm) {
                    false
                } else if let Some(local_bid) = hit.anchor.local_book_id.as_deref() {
                    if is_weread_blocked(conn, has_policy, local_bid) {
                        false
                    } else if has_weread_books {
                        conn.query_row(
                            "SELECT EXISTS(SELECT 1 FROM weread_books WHERE book_id = ?1)",
                            [norm],
                            |r| r.get::<_, bool>(0),
                        )
                        .unwrap_or(false)
                    } else {
                        true
                    }
                } else if has_weread_books {
                    conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM weread_books WHERE book_id = ?1)",
                        [norm],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false)
                } else {
                    true
                }
            }
            SourceKind::WeReadHighlight => {
                let Some(db) = rss_guard.as_ref() else {
                    continue;
                };
                let conn = db.conn();
                // 无论 source_id 存的是书号还是划线号，先拦截被隐藏/暂停的微信读书书号
                if is_weread_blocked(conn, has_policy, &hit.source_id) {
                    false
                } else if hit
                    .anchor
                    .local_book_id
                    .as_deref()
                    .is_some_and(|bid| is_weread_blocked(conn, has_policy, bid))
                {
                    false
                } else if !has_highlights {
                    false
                } else {
                    let row = highlight_row_state(conn, has_highlights, &hit.source_id).or_else(
                        || {
                            let ck = hit.chunk_key.strip_prefix("hl:").unwrap_or(&hit.chunk_key);
                            highlight_row_state(conn, has_highlights, ck)
                        },
                    );
                    match row {
                        Some((_sk, row_source_id, alive)) => {
                            alive && !is_weread_blocked(conn, has_policy, &row_source_id)
                        }
                        None => false,
                    }
                }
            }
            SourceKind::Highlight => {
                let Some(db) = rss_guard.as_ref() else {
                    continue;
                };
                let conn = db.conn();
                let row = highlight_row_state(conn, has_highlights, &hit.source_id).or_else(|| {
                    let ck = hit.chunk_key.strip_prefix("hl:").unwrap_or(&hit.chunk_key);
                    highlight_row_state(conn, has_highlights, ck)
                });
                match row {
                    Some((sk, row_source_id, alive)) => {
                        alive
                            && (sk != "weread"
                                || !is_weread_blocked(conn, has_policy, &row_source_id))
                    }
                    None => false,
                }
            }
            SourceKind::Article | SourceKind::Obsidian => {
                let Some(db) = rss_guard.as_ref() else {
                    continue;
                };
                let conn = db.conn();
                if has_articles {
                    conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM articles WHERE id = ?1)",
                        [&hit.source_id],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false)
                } else {
                    true
                }
            }
            SourceKind::DocNote => {
                let Some(db) = rss_guard.as_ref() else {
                    continue;
                };
                let conn = db.conn();
                let aid = hit
                    .source_id
                    .strip_prefix("docnote:")
                    .unwrap_or(&hit.source_id);
                let art_exists = if has_articles {
                    conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM articles WHERE id = ?1)",
                        [aid],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false)
                } else {
                    true
                };
                if !art_exists {
                    false
                } else if has_article_meta {
                    conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM article_meta WHERE article_id = ?1 AND TRIM(doc_note) <> '')",
                        [aid],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(false)
                } else {
                    true
                }
            }
            SourceKind::AssistantQa => {
                if query.purpose != MemoryPurpose::AssistantRecall || query.active_session_private {
                    false
                } else {
                    let sid = hit
                        .anchor
                        .session_id
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or(&hit.source_id);
                    match &private_sessions {
                        Some(set) => !set.contains(sid),
                        None => false,
                    }
                }
            }
            SourceKind::EpisodeSub => media_ok.contains(&hit.source_id),
            SourceKind::BookPassage => books_ok.contains(&hit.source_id),
        };
        if allowed {
            verified.push(hit);
        }
    }
    verified
}

pub(crate) fn retrieve_hybrid_with_vec(
    state: &SipState,
    query: &MemoryQuery,
    query_vec: Option<&[f32]>,
) -> Vec<MemoryHit> {
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled() {
        return Vec::new();
    }
    let clean_text = query.text.trim();
    if clean_text.is_empty() && query_vec.is_none() {
        return Vec::new();
    }
    if query.active_session_private
        && matches!(
            query.purpose,
            MemoryPurpose::AssistantRecall | MemoryPurpose::AmbientRecall
        )
    {
        return Vec::new();
    }

    let allowed_kinds = resolve_allowed_kinds(&settings, query);
    if allowed_kinds.is_empty() {
        return Vec::new();
    }
    let allowed_set: HashSet<SourceKind> = allowed_kinds.iter().copied().collect();

    let limit = query.limit.clamp(1, 64);
    let fetch_cap = limit.saturating_mul(4).clamp(16, 128);

    let fp = providers::compute_fingerprint(&settings);
    let fp_matches = state.vectors.store.active_fingerprint().as_deref() == Some(fp.as_str());

    let dense_hits: Vec<(i64, f32)> = match query_vec {
        Some(vec) if fp_matches && !vec.is_empty() => state.vectors.store.search_dense(
            vec,
            &fp,
            &allowed_kinds,
            query.exclude_source_id.as_deref(),
            fetch_cap,
        ),
        _ => Vec::new(),
    };

    let fts_hits: Vec<(i64, f64)> = if !clean_text.is_empty() {
        state.vectors.store.search_fts(clean_text, fetch_cap)
    } else {
        Vec::new()
    };

    if dense_hits.is_empty() && fts_hits.is_empty() {
        return Vec::new();
    }

    let fused = fuse_rrf(&dense_hits, &fts_hits);
    let ids: Vec<i64> = fused.iter().take(fetch_cap).map(|f| f.chunk_id).collect();
    let fused_map: HashMap<i64, &FusedCandidate> =
        fused.iter().map(|f| (f.chunk_id, f)).collect();

    let hydrated = state.vectors.store.hydrate_hits(&ids);
    let mut ranked_candidates: Vec<MemoryHit> = Vec::with_capacity(hydrated.len());
    for mut hit in hydrated {
        if !allowed_set.contains(&hit.source_kind) {
            continue;
        }
        if hit.source_kind == SourceKind::AssistantQa
            && query.purpose != MemoryPurpose::AssistantRecall
        {
            continue;
        }
        if is_excluded_source(query.exclude_source_id.as_deref(), &hit) {
            continue;
        }
        if let Some(f) = fused_map.get(&hit.chunk_id) {
            hit.dense_score = f.dense_score;
            hit.dense_rank = f.dense_rank;
            hit.lexical_rank = f.lexical_rank;
            hit.rrf_score = f.rrf_score;
        }
        ranked_candidates.push(hit);
    }

    ranked_candidates.sort_by(|a, b| {
        b.rrf_score
            .total_cmp(&a.rrf_score)
            .then_with(|| a.chunk_id.cmp(&b.chunk_id))
    });

    // 读时实时权限核验（P0）：拦截隐藏/暂停的微信读书书籍、软删除划线、私密会话与已删文章/剧集/书籍
    let verified = verify_hits_live(state, query, ranked_candidates);

    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(limit.min(verified.len()));
    for hit in verified {
        if seen.insert(canonical_dedup_key(&hit)) {
            out.push(hit);
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

pub fn retrieve_hybrid(state: &SipState, query: MemoryQuery) -> Vec<MemoryHit> {
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled() {
        return Vec::new();
    }
    let clean_text = query.text.trim();
    if clean_text.is_empty() {
        return Vec::new();
    }
    if query.active_session_private
        && matches!(
            query.purpose,
            MemoryPurpose::AssistantRecall | MemoryPurpose::AmbientRecall
        )
    {
        return Vec::new();
    }

    let allowed_kinds = resolve_allowed_kinds(&settings, &query);
    if allowed_kinds.is_empty() {
        return Vec::new();
    }

    let allow_cloud_dense = !(settings.backend.is_cloud() && !settings.allow_cloud_queries);
    let fp = providers::compute_fingerprint(&settings);
    let fp_matches = state.vectors.store.active_fingerprint().as_deref() == Some(fp.as_str());

    let query_vec = if allow_cloud_dense && fp_matches {
        let role = if query.use_symmetric_embed {
            EmbedRole::Document
        } else {
            EmbedRole::Query(query.intent)
        };
        embed_query_interactive(state, &settings, role, clean_text)
    } else {
        None
    };

    retrieve_hybrid_with_vec(state, &query, query_vec.as_deref())
}

/// PM-005 严格隔离：仅返回过往阅读记忆（划线/微信读书/笔记/文章/播客字幕/书籍），绝不包含聊天会话摘录。
pub fn retrieve_reading_memory_block(
    state: &SipState,
    question: &str,
    active_session_private: bool,
    limit: usize,
) -> Option<(String, Vec<(String, String)>)> {
    let clean_q = question.trim();
    if active_session_private || clean_q.chars().count() < 2 {
        return None;
    }
    let mut query = MemoryQuery::new(
        clean_q,
        MemoryPurpose::AssistantRecall,
        super::contract::QueryIntent::AssistantRecall,
    );
    query.allowed_kinds = ALL_NON_ASSISTANT_KINDS.to_vec();
    query.active_session_private = active_session_private;
    query.limit = limit.clamp(1, 12);
    query.policy_epoch = state.vectors.current_policy_epoch();

    let hits = retrieve_hybrid(state, query);
    format_reading_memory_block(&hits)
}

pub(crate) fn format_reading_memory_block(
    hits: &[MemoryHit],
) -> Option<(String, Vec<(String, String)>)> {
    let mut lines = Vec::new();
    let mut links = Vec::new();
    for hit in hits {
        if hit.source_kind == SourceKind::AssistantQa {
            continue;
        }
        let sip_link = format_hit_sip_link(hit);
        if sip_link.is_empty() {
            continue;
        }
        let title_raw = if hit.title.trim().is_empty() {
            match hit.source_kind {
                SourceKind::WeReadHighlight | SourceKind::WeReadBook => "微信读书",
                SourceKind::Highlight => "划线摘录",
                SourceKind::DocNote => "文章笔记",
                SourceKind::Obsidian => "Obsidian 笔记",
                SourceKind::Article => "文章",
                SourceKind::EpisodeSub => "播客/视频",
                SourceKind::BookPassage => "电子书",
                SourceKind::AssistantQa => continue,
            }
        } else {
            hit.title.trim()
        };
        let title = title_raw.replace(['[', ']'], "");
        let snippet_raw: String = hit
            .snippet
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();
        let snippet = if hit.source_kind == SourceKind::EpisodeSub {
            if let Some(sec) = hit.anchor.start_sec.filter(|v| v.is_finite() && *v >= 0.0) {
                format!("[{}] {}", format_timestamp_mmss(sec), snippet_raw)
            } else {
                snippet_raw
            }
        } else {
            snippet_raw
        };
        let kind_label = match hit.source_kind {
            SourceKind::WeReadHighlight | SourceKind::WeReadBook => "微信读书",
            SourceKind::Highlight => "划线",
            SourceKind::DocNote => "笔记",
            SourceKind::Obsidian => "Obsidian",
            SourceKind::Article => "文章",
            SourceKind::EpisodeSub => "音视频",
            SourceKind::BookPassage => "书籍",
            SourceKind::AssistantQa => continue,
        };
        if snippet.is_empty() {
            lines.push(format!("- ({kind_label}) [{title}]({sip_link})"));
        } else {
            lines.push(format!("- ({kind_label}) [{title}]({sip_link})：{snippet}"));
        }
        links.push((title, sip_link));
    }
    if lines.is_empty() {
        return None;
    }
    Some((format!("【过往阅读记忆】\n{}", lines.join("\n")), links))
}
