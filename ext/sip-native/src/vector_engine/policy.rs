//! [INPUT]: contract（MemoryIndexSettings、MemoryPurpose、SourceKind、normalize_weread_book_id）与 weread_policy。
//! [OUTPUT]: 导出 allows_source、allows_query、is_weread_blocked、should_index_weread_book 与 weread_book_weight，守卫私密会话、云端授权与微信读书屏蔽策略。
//! [POS]: vector_engine/policy.rs，个人记忆准入与隐私边界唯一判定层。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    MemoryIndexSettings, MemoryPurpose, SourceKind, normalize_weread_book_id,
};

pub fn allows_source(
    settings: &MemoryIndexSettings,
    purpose: MemoryPurpose,
    source_kind: SourceKind,
    is_private_session: bool,
) -> bool {
    if !settings.backend.is_enabled() {
        return false;
    }
    if is_private_session {
        return false;
    }
    if matches!(purpose, MemoryPurpose::IndexCloud) && !settings.allow_cloud_documents {
        return false;
    }
    if matches!(source_kind, SourceKind::AssistantQa)
        && !matches!(
            purpose,
            MemoryPurpose::IndexLocal
                | MemoryPurpose::IndexCloud
                | MemoryPurpose::AssistantRecall
        )
    {
        return false;
    }
    source_kind.scope_enabled(&settings.scopes)
}

pub fn allows_query(
    settings: &MemoryIndexSettings,
    purpose: MemoryPurpose,
    active_session_private: bool,
) -> bool {
    if !settings.backend.is_enabled() {
        return false;
    }
    if settings.backend.is_cloud() && !settings.allow_cloud_queries {
        return false;
    }
    if active_session_private
        && matches!(
            purpose,
            MemoryPurpose::AssistantRecall | MemoryPurpose::AmbientRecall
        )
    {
        return false;
    }
    true
}

/// Normalizes `"weread:<id>"`, `"weread_rev:<id>"`, `"weread:<id>:<ext>"` or bare `<id>`
/// before checking `weread_policy`. Missing policy table degrades cleanly to `false`.
pub fn is_weread_blocked(conn: &rusqlite::Connection, raw_source_or_book_id: &str) -> bool {
    let stripped = normalize_weread_book_id(raw_source_or_book_id);
    let book_id = stripped.split(':').next().unwrap_or(stripped).trim();
    if book_id.is_empty() {
        return false;
    }
    crate::weread_policy::blocked(conn, book_id).unwrap_or(false)
}

pub fn should_index_weread_book(
    finish_reading: bool,
    reading_progress: i64,
    note_count: i64,
    review_count: i64,
    blocked: bool,
    has_local_book_match: bool,
) -> bool {
    if blocked || has_local_book_match {
        return false;
    }
    finish_reading || reading_progress >= 15 || (note_count + review_count) > 0
}

/// Computes a bounded ranking weight for a WeRead book card.
/// Numeric progress and note counts stay here and are NEVER embedded as semantic text.
pub fn weread_book_weight(
    finish_reading: bool,
    reading_progress: i64,
    note_count: i64,
    review_count: i64,
) -> f32 {
    let mut w = 1.0_f32;
    if finish_reading {
        w += 0.35;
    }
    w += (reading_progress.clamp(0, 100) as f32 / 100.0) * 0.25;
    w += ((note_count + review_count).max(0) as f32).ln_1p() * 0.15;
    w.clamp(0.5, 2.5)
}
