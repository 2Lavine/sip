//! [INPUT]: 桌面专属 /memory-index/* JSON-RPC 路由；复用 SipState、vector_engine 子模块与本地密钥存储。
//! [OUTPUT]: 返回配置、状态、预设、连接探测、模型下载/移除、重建、暂停、恢复与清空结果；绝不回显原始密钥。
//! [POS]: 仅在 lib.rs 桌面通道挂载，不对通用 router / MCP / 浏览器扩展暴露。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbeddingBackend, IndexErrorInfo, IndexEvent, IndexStatusSnapshot, MemoryIndexSettings,
};
use super::{llama_runtime, providers};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};

fn build_status(state: &SipState, settings: &MemoryIndexSettings) -> IndexStatusSnapshot {
    let mut snap = state.vectors.status.lock().clone();
    snap.revision = state.vectors.current_revision();
    snap.indexed_by_kind = state.vectors.store.counts_by_kind();
    snap.total_indexed = snap.indexed_by_kind.values().sum();
    snap.database_bytes = state.vectors.store.database_bytes();
    snap.fingerprint = state.vectors.store.active_fingerprint();
    snap.key_source = providers::resolve_key_source(state, settings);
    snap.managed_model_ready = state
        .vectors
        .runtime
        .model_ready(&settings.local_quantization, settings.local_model_dir.as_deref());
    snap.managed_runtime_ready = state
        .vectors
        .runtime
        .runtime_ready(settings.local_model_dir.as_deref());
    if !settings.backend.is_enabled() {
        snap.phase = "disabled".to_string();
        snap.pending = 0;
        snap.active_message = None;
    } else if settings.paused {
        snap.phase = "paused".to_string();
    } else if snap.phase == "disabled" {
        snap.phase = if snap.total_indexed > 0 {
            "ready".to_string()
        } else {
            "idle".to_string()
        };
    }
    snap
}

fn build_payload(state: &SipState, settings: &MemoryIndexSettings) -> Value {
    let presets = providers::list_presets(state);
    let status = build_status(state, settings);
    json!({
        "config": settings,
        "status": status,
        "presets": presets,
    })
}

fn check_expected_revision(state: &SipState, body: &Value) -> Result<()> {
    if let Some(expected) = body.get("expectedRevision").and_then(Value::as_u64) {
        let actual = state.vectors.current_revision();
        if expected != actual {
            return Err(anyhow!(
                "配置已被其他操作更新，请刷新后重试（expected={expected}, current={actual}）"
            ));
        }
    }
    Ok(())
}

pub fn dispatch(route: &str, body: &str) -> Result<String> {
    let state = SipState::global()?;
    let payload: Value = if body.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(body).unwrap_or_else(|_| json!({}))
    };

    let out = match route {
        "/memory-index/get" => {
            let settings = state.rss_read().get_sip_settings().memory_index;
            build_payload(&state, &settings)
        }
        "/memory-index/status" => {
            let settings = state.rss_read().get_sip_settings().memory_index;
            serde_json::to_value(build_status(&state, &settings))?
        }
        "/memory-index/configure" => {
            check_expected_revision(&state, &payload)?;
            let new_cfg: MemoryIndexSettings = serde_json::from_value(
                payload
                    .get("config")
                    .cloned()
                    .ok_or_else(|| anyhow!("missing config"))?,
            )?;
            let old_cfg = state.rss_read().get_sip_settings().memory_index;
            if let Some(raw_key) = payload
                .get("apiKey")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let pid = if new_cfg.cloud_provider_id.trim().is_empty() {
                    "custom"
                } else {
                    new_cfg.cloud_provider_id.trim()
                };
                state.set_local_api_key(&format!("embed.{pid}"), raw_key)?;
            }
            {
                let db = state.rss_db.lock();
                let mut full = db.get_sip_settings();
                full.memory_index = new_cfg.clone();
                db.save_sip_settings(&full)?;
            }
            let prev_fp = providers::compute_fingerprint(&old_cfg);
            let next_fp = providers::compute_fingerprint(&new_cfg);
            let backend_revoked = old_cfg.backend.is_enabled() && !new_cfg.backend.is_enabled()
                || (old_cfg.backend.is_cloud() && !new_cfg.allow_cloud_documents);
            if prev_fp != next_fp || backend_revoked || old_cfg.scopes != new_cfg.scopes {
                state.vectors.bump_policy_epoch();
            }
            if !matches!(new_cfg.backend, EmbeddingBackend::ManagedLocal) {
                state.vectors.runtime.unload_if_running();
            }
            if new_cfg.scopes.highlights != old_cfg.scopes.highlights && !new_cfg.scopes.highlights {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::Highlight));
            }
            if new_cfg.scopes.weread != old_cfg.scopes.weread && !new_cfg.scopes.weread {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::WeReadHighlight));
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::WeReadBook));
            }
            if new_cfg.scopes.assistant != old_cfg.scopes.assistant && !new_cfg.scopes.assistant {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::AssistantQa));
            }
            if new_cfg.scopes.doc_notes != old_cfg.scopes.doc_notes && !new_cfg.scopes.doc_notes {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::DocNote));
            }
            if new_cfg.scopes.obsidian != old_cfg.scopes.obsidian && !new_cfg.scopes.obsidian {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::Obsidian));
            }
            if new_cfg.scopes.articles != old_cfg.scopes.articles && !new_cfg.scopes.articles {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::Article));
            }
            if new_cfg.scopes.episodes != old_cfg.scopes.episodes && !new_cfg.scopes.episodes {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::EpisodeSub));
            }
            if new_cfg.scopes.books != old_cfg.scopes.books && !new_cfg.scopes.books {
                state
                    .vectors
                    .notify_event(IndexEvent::DeleteScope(super::SourceKind::BookPassage));
            }
            state.vectors.bump_revision();
            state.vectors.notify_event(IndexEvent::SettingsChanged);
            build_payload(&state, &new_cfg)
        }
        "/memory-index/probe" => {
            let probe_cfg: MemoryIndexSettings = if let Some(c) = payload.get("config") {
                serde_json::from_value(c.clone())?
            } else {
                state.rss_read().get_sip_settings().memory_index
            };
            let api_key_override = payload
                .get("apiKey")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let result = state
                .rt
                .block_on(providers::probe_provider(&state, &probe_cfg, api_key_override));
            serde_json::to_value(result)?
        }
        "/memory-index/model/download" => {
            let quant = payload
                .get("quantization")
                .and_then(Value::as_str)
                .unwrap_or("Q8_0")
                .to_string();
            let task_id = "memory:model-download".to_string();
            let q = quant.clone();
            let tid = task_id.clone();
            {
                let mut s = state.vectors.status.lock();
                s.phase = "downloading".to_string();
                s.active_message = Some(format!("正在下载 Qwen3-Embedding-0.6B ({q})…"));
                s.last_error = None;
            }
            let st_task = state.clone();
            state.rt.spawn(async move {
                let res = llama_runtime::download_model(&st_task.data_dir, &q, {
                    let st_prog = st_task.clone();
                    let q_prog = q.clone();
                    move |done, total| {
                        let pct = if total > 0 {
                            (done as f64 / total as f64 * 100.0).round() as u32
                        } else {
                            0
                        };
                        let mut s = st_prog.vectors.status.lock();
                        s.phase = "downloading".to_string();
                        s.active_message = Some(format!(
                            "正在下载 Qwen3-Embedding-0.6B ({q_prog}) · {pct}%"
                        ));
                    }
                })
                .await;
                let mut s = st_task.vectors.status.lock();
                match res {
                    Ok(_) => {
                        s.phase = "idle".to_string();
                        s.active_message = None;
                        s.last_error = None;
                        st_task.update_task(&tid, "memory_model", "done", 1.0, "模型下载完成", true, None);
                    }
                    Err(e) => {
                        let msg = format!("{e:#}");
                        s.phase = "error".to_string();
                        s.active_message = None;
                        s.last_error = Some(IndexErrorInfo {
                            code: "download_failed".to_string(),
                            message: msg.clone(),
                        });
                        st_task.update_task(&tid, "memory_model", "error", 0.0, "模型下载失败", true, Some(msg));
                    }
                }
            });
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({
                "taskId": task_id,
                "status": build_status(&state, &settings),
            })
        }
        "/memory-index/model/remove" => {
            let quant = payload
                .get("quantization")
                .and_then(Value::as_str)
                .unwrap_or("Q8_0");
            state.vectors.runtime.unload_if_running();
            llama_runtime::remove_model(&state.data_dir, quant)?;
            state.vectors.bump_revision();
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({ "status": build_status(&state, &settings) })
        }
        "/memory-index/rebuild" => {
            check_expected_revision(&state, &payload)?;
            {
                let mut s = state.vectors.status.lock();
                s.last_error = None;
                s.phase = "indexing".to_string();
                s.active_message = Some("准备重建个人记忆索引…".to_string());
            }
            state.vectors.bump_revision();
            state.vectors.notify_event(IndexEvent::Rebuild);
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({ "status": build_status(&state, &settings) })
        }
        "/memory-index/pause" => {
            {
                let db = state.rss_db.lock();
                let mut full = db.get_sip_settings();
                full.memory_index.paused = true;
                db.save_sip_settings(&full)?;
            }
            state.vectors.bump_revision();
            state.vectors.notify_event(IndexEvent::Pause);
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({ "status": build_status(&state, &settings) })
        }
        "/memory-index/resume" => {
            {
                let db = state.rss_db.lock();
                let mut full = db.get_sip_settings();
                full.memory_index.paused = false;
                db.save_sip_settings(&full)?;
            }
            state.vectors.bump_revision();
            state.vectors.notify_event(IndexEvent::Resume);
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({ "status": build_status(&state, &settings) })
        }
        "/memory-index/clear" => {
            check_expected_revision(&state, &payload)?;
            let disable = payload
                .get("disable")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let removed = state.vectors.store.clear_all().unwrap_or(0);
            state.vectors.notify_event(IndexEvent::Clear { disable });
            if disable {
                let db = state.rss_db.lock();
                let mut full = db.get_sip_settings();
                full.memory_index.backend = EmbeddingBackend::Disabled;
                full.memory_index.paused = false;
                db.save_sip_settings(&full)?;
                state.vectors.runtime.unload_if_running();
            }
            {
                let mut s = state.vectors.status.lock();
                s.pending = 0;
                s.failed = 0;
                s.active_message = None;
                s.last_error = None;
            }
            state.vectors.bump_revision();
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({
                "status": build_status(&state, &settings),
                "removedChunks": removed,
            })
        }
        "/memory-index/ingest-book-page" => {
            let req: super::book_page::BookPageIngestRequest = serde_json::from_value(payload)?;
            super::book_page::enqueue_book_page(&state, req)?
        }
        _ => return Err(anyhow!("unknown memory-index route: {route}")),
    };

    Ok(serde_json::to_string(&out)?)
}
