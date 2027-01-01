//! [INPUT]: 桌面专属 /memory-index/* JSON-RPC 路由；复用 SipState、vector_engine 子模块与本地密钥存储。
//! [OUTPUT]: 返回配置、状态、预设、连接探测、模型下载/移除、重建、暂停、恢复与清空结果；绝不回显原始密钥。
//! [POS]: 仅在 lib.rs 桌面通道挂载，不对通用 router / MCP / 浏览器扩展暴露。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbeddingBackend, IndexErrorInfo, IndexEvent, IndexStatusSnapshot, MANAGED_MODEL_BYTES_Q8,
    MemoryIndexSettings,
};
use super::{llama_runtime, providers};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

struct DownloadActiveGuard(Arc<AtomicBool>);
impl Drop for DownloadActiveGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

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

    let dl_active = state.vectors.download_active.load(Ordering::SeqCst);
    snap.download_active = dl_active;
    if snap.managed_model_ready {
        let dir = llama_runtime::managed_embedding_dir(&state.data_dir);
        let path = dir.join(llama_runtime::model_filename_for_quant(&settings.local_quantization));
        let disk_len = std::fs::metadata(&path).map(|m| m.len()).ok();
        let ready_bytes = snap
            .managed_model_bytes
            .or(disk_len)
            .unwrap_or(MANAGED_MODEL_BYTES_Q8);
        snap.managed_model_bytes = Some(ready_bytes);
        if snap.managed_model_path.is_none() && path.is_file() {
            snap.managed_model_path = Some(path.display().to_string());
        }
        snap.download_done_bytes = ready_bytes;
        snap.download_total_bytes = ready_bytes;
        snap.download_speed_bps = None;
        snap.download_error = None;
    } else if !dl_active {
        let partial =
            llama_runtime::partial_model_bytes(&state.data_dir, &settings.local_quantization);
        snap.download_done_bytes = partial;
        snap.download_total_bytes = MANAGED_MODEL_BYTES_Q8;
        snap.download_speed_bps = None;
        if partial > 0 && snap.download_stage.is_none() {
            snap.download_stage = Some("paused".to_string());
        }
    }

    if dl_active {
        snap.phase = "downloading".to_string();
    } else if !settings.backend.is_enabled() {
        snap.phase = "disabled".to_string();
        snap.pending = 0;
        snap.active_message = None;
    } else if settings.paused {
        snap.phase = "paused".to_string();
    } else if snap.phase == "disabled" || snap.phase == "downloading" {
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
            let settings_now = state.rss_read().get_sip_settings().memory_index;
            if state
                .vectors
                .download_active
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_err()
            {
                return Ok(serde_json::to_string(&json!({
                    "taskId": task_id,
                    "status": build_status(&state, &settings_now),
                }))?);
            }
            state.vectors.download_cancel.store(false, Ordering::SeqCst);
            let q = quant.clone();
            let tid = task_id.clone();
            let partial = llama_runtime::partial_model_bytes(&state.data_dir, &q);
            {
                let mut s = state.vectors.status.lock();
                s.phase = "downloading".to_string();
                s.download_active = true;
                s.download_done_bytes = partial;
                s.download_total_bytes = MANAGED_MODEL_BYTES_Q8;
                s.download_speed_bps = None;
                s.download_stage = Some("connecting".to_string());
                s.download_source = None;
                s.download_error = None;
                s.active_message = Some(if partial > 0 {
                    format!("正在继续下载 Qwen3-Embedding-0.6B ({q})…")
                } else {
                    format!("正在连接下载 Qwen3-Embedding-0.6B ({q})…")
                });
                s.last_error = None;
            }
            let st_task = state.clone();
            let active_flag = state.vectors.download_active.clone();
            let cancel_flag = state.vectors.download_cancel.clone();
            state.rt.spawn(async move {
                let _guard = DownloadActiveGuard(active_flag);
                let res = llama_runtime::download_model_resumable(
                    &st_task.data_dir,
                    &q,
                    &cancel_flag,
                    {
                        let st_prog = st_task.clone();
                        let tid_prog = tid.clone();
                        move |prog| {
                            let frac = if prog.total_bytes > 0 {
                                (prog.done_bytes as f64 / prog.total_bytes as f64).clamp(0.0, 1.0)
                            } else {
                                0.0
                            };
                            {
                                let mut s = st_prog.vectors.status.lock();
                                s.phase = "downloading".to_string();
                                s.download_active = true;
                                s.download_done_bytes = prog.done_bytes;
                                s.download_total_bytes = prog.total_bytes;
                                s.download_speed_bps = prog.speed_bps;
                                s.download_stage = Some(prog.stage.clone());
                                s.download_source = prog.source.clone();
                                s.active_message = Some(prog.message.clone());
                            }
                            st_prog.update_task(
                                &tid_prog,
                                "memory_model",
                                &prog.stage,
                                frac,
                                &prog.message,
                                false,
                                None,
                            );
                        }
                    },
                )
                .await;
                let backend_enabled = st_task.rss_read().get_sip_settings().memory_index.backend.is_enabled();
                st_task.vectors.download_active.store(false, Ordering::SeqCst);
                let mut s = st_task.vectors.status.lock();
                s.download_active = false;
                s.download_speed_bps = None;
                match res {
                    Ok(path) => {
                        let size = std::fs::metadata(&path)
                            .map(|m| m.len())
                            .unwrap_or(MANAGED_MODEL_BYTES_Q8);
                        s.phase = if backend_enabled {
                            "idle".to_string()
                        } else {
                            "disabled".to_string()
                        };
                        s.download_done_bytes = size;
                        s.download_total_bytes = size;
                        s.download_stage = Some("done".to_string());
                        s.download_error = None;
                        s.managed_model_bytes = Some(size);
                        s.managed_model_path = Some(path.display().to_string());
                        s.active_message = None;
                        s.last_error = None;
                        st_task.update_task(
                            &tid,
                            "memory_model",
                            "done",
                            1.0,
                            "模型下载完成",
                            true,
                            None,
                        );
                    }
                    Err(e) => {
                        let msg = format!("{e:#}");
                        let kept = llama_runtime::partial_model_bytes(&st_task.data_dir, &q);
                        s.download_done_bytes = kept;
                        s.download_total_bytes = MANAGED_MODEL_BYTES_Q8;
                        s.active_message = None;
                        if msg.contains(llama_runtime::DOWNLOAD_CANCELLED_ERR) {
                            s.phase = if backend_enabled {
                                "idle".to_string()
                            } else {
                                "disabled".to_string()
                            };
                            s.download_stage = Some("paused".to_string());
                            s.download_error = None;
                            st_task.update_task(
                                &tid,
                                "memory_model",
                                "paused",
                                (kept as f64 / MANAGED_MODEL_BYTES_Q8 as f64).clamp(0.0, 1.0),
                                "已暂停，可继续断点续传",
                                true,
                                None,
                            );
                        } else {
                            s.phase = if backend_enabled {
                                "error".to_string()
                            } else {
                                "disabled".to_string()
                            };
                            s.download_stage = Some("error".to_string());
                            s.download_error = Some(msg.clone());
                            s.last_error = Some(IndexErrorInfo {
                                code: "download_failed".to_string(),
                                message: msg.clone(),
                            });
                            st_task.update_task(
                                &tid,
                                "memory_model",
                                "error",
                                (kept as f64 / MANAGED_MODEL_BYTES_Q8 as f64).clamp(0.0, 1.0),
                                "模型下载失败",
                                true,
                                Some(msg),
                            );
                        }
                    }
                }
            });
            json!({
                "taskId": task_id,
                "status": build_status(&state, &settings_now),
            })
        }
        "/memory-index/model/cancel" => {
            state.vectors.download_cancel.store(true, Ordering::SeqCst);
            let settings = state.rss_read().get_sip_settings().memory_index;
            json!({ "status": build_status(&state, &settings) })
        }
        "/memory-index/model/remove" => {
            let quant = payload
                .get("quantization")
                .and_then(Value::as_str)
                .unwrap_or("Q8_0");
            state.vectors.download_cancel.store(true, Ordering::SeqCst);
            state.vectors.runtime.unload_if_running();
            llama_runtime::remove_model(&state.data_dir, quant)?;
            {
                let mut s = state.vectors.status.lock();
                s.download_done_bytes = 0;
                s.download_speed_bps = None;
                s.download_stage = None;
                s.download_source = None;
                s.download_error = None;
                s.managed_model_bytes = None;
                s.managed_model_path = None;
                s.active_message = None;
            }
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
