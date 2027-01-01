//! [INPUT]: SipState 提供 data_dir、三库与本地密钥。各子模块按职责拆分存储、推理、策略、切块、入库、检索与桌面 RPC。
//! [OUTPUT]: 导出 VectorEngine 容器与全局安全通知钩子（notify_event / shutdown），未启用或无头 CLI 时零开销降级。
//! [POS]: 双轨 Embedding 引擎与个人记忆向量层（记忆与索引）入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub mod book_page;
pub mod chunker;
pub mod contract;
pub mod epub_text;
pub mod ingest;
pub mod intelligence;
pub mod llama_runtime;
pub mod policy;
pub mod providers;
pub mod retrieval;
pub mod rpc;
pub mod store;

#[cfg(test)]
mod engine_tests;
#[cfg(test)]
mod ingest_tests;
#[cfg(test)]
mod intelligence_tests;
#[cfg(test)]
mod retrieval_tests;

pub use contract::{
    EmbeddingBackend, EmbeddingPreset, IndexErrorInfo, IndexEvent, IndexStatusSnapshot,
    MemoryAnchor, MemoryCandidate, MemoryHit, MemoryIndexSettings, MemoryPurpose, MemoryQuery,
    MemoryScopeFlags, ProbeResult, QueryIntent, SourceKind, normalize_weread_book_id,
};

use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::mpsc;

pub type CentroidCacheEntry = (Option<String>, u64, usize, Vec<intelligence::InterestCentroid>);

pub struct VectorEngine {
    pub data_dir: PathBuf,
    pub store: Arc<store::VectorStore>,
    pub runtime: Arc<llama_runtime::ManagedLlamaRuntime>,
    pub coordinator: Arc<llama_runtime::LocalMlCoordinator>,
    pub policy_epoch: Arc<AtomicU64>,
    pub revision: Arc<AtomicU64>,
    pub cleared_hold: Arc<AtomicBool>,
    pub download_active: Arc<AtomicBool>,
    pub download_cancel: Arc<AtomicBool>,
    pub status: Arc<Mutex<IndexStatusSnapshot>>,
    pub pending_book_pages: Mutex<VecDeque<MemoryCandidate>>,
    pub centroid_cache: Mutex<Option<CentroidCacheEntry>>,
    pub ephemeral_embed_cache: Mutex<(HashMap<String, Vec<f32>>, VecDeque<String>)>,
    event_tx: Mutex<Option<mpsc::UnboundedSender<IndexEvent>>>,
}

impl VectorEngine {
    pub fn open(data_dir: &Path) -> Self {
        let store = Arc::new(store::VectorStore::open_or_empty(data_dir));
        let coordinator = Arc::new(llama_runtime::LocalMlCoordinator::new());
        let runtime = Arc::new(llama_runtime::ManagedLlamaRuntime::new(
            data_dir.to_path_buf(),
            coordinator.clone(),
        ));
        let initial_epoch = store.read_policy_epoch();
        let initial_status = IndexStatusSnapshot {
            phase: "disabled".to_string(),
            key_source: "none".to_string(),
            ..Default::default()
        };
        Self {
            data_dir: data_dir.to_path_buf(),
            store,
            runtime,
            coordinator,
            policy_epoch: Arc::new(AtomicU64::new(initial_epoch)),
            revision: Arc::new(AtomicU64::new(1)),
            cleared_hold: Arc::new(AtomicBool::new(false)),
            download_active: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
            status: Arc::new(Mutex::new(initial_status)),
            pending_book_pages: Mutex::new(VecDeque::new()),
            centroid_cache: Mutex::new(None),
            ephemeral_embed_cache: Mutex::new((HashMap::new(), VecDeque::new())),
            event_tx: Mutex::new(None),
        }
    }

    pub fn drain_pending_book_pages(&self) -> Vec<MemoryCandidate> {
        self.pending_book_pages.lock().drain(..).collect()
    }

    pub fn set_event_sender(&self, tx: mpsc::UnboundedSender<IndexEvent>) {
        *self.event_tx.lock() = Some(tx);
    }

    pub fn bump_policy_epoch(&self) -> u64 {
        let next = self.policy_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = self.store.write_policy_epoch(next);
        next
    }

    pub fn current_policy_epoch(&self) -> u64 {
        self.policy_epoch.load(Ordering::SeqCst)
    }

    pub fn bump_revision(&self) -> u64 {
        self.revision.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn current_revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    pub fn notify_event(&self, event: IndexEvent) {
        match &event {
            IndexEvent::DeleteSource {
                source_kind,
                source_id,
            } => {
                self.bump_policy_epoch();
                let _ = self.store.invalidate_source(*source_kind, source_id);
            }
            IndexEvent::DeleteScope(kind) => {
                self.bump_policy_epoch();
                if *kind == SourceKind::BookPassage {
                    self.pending_book_pages.lock().clear();
                }
                let _ = self.store.invalidate_scope(*kind);
            }
            IndexEvent::WeReadPolicyChanged(raw_id) => {
                let norm = normalize_weread_book_id(raw_id);
                self.bump_policy_epoch();
                let _ = self.store.invalidate_weread_book(norm);
            }
            IndexEvent::Clear { .. } => {
                self.bump_policy_epoch();
                self.cleared_hold.store(true, Ordering::SeqCst);
                self.pending_book_pages.lock().clear();
                *self.centroid_cache.lock() = None;
                let _ = self.store.clear_all();
            }
            IndexEvent::Rebuild => {
                self.cleared_hold.store(false, Ordering::SeqCst);
            }
            _ => {}
        }
        if let Some(tx) = self.event_tx.lock().as_ref() {
            let _ = tx.send(event);
        }
    }

    pub fn notify_asr_active(&self, active: bool) {
        self.coordinator.set_asr_active(active);
        if active {
            self.runtime.unload_if_running();
        }
    }

    pub fn shutdown(&self) {
        self.runtime.shutdown();
    }
}
