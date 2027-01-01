//! [INPUT]: 供双轨向量引擎、存储、入库策略、检索消费端、RPC 与前端设置页共用的契约类型。
//! [OUTPUT]: 导出 EmbeddingBackend、MemoryIndexSettings、SourceKind、QueryIntent、MemoryPurpose、MemoryAnchor、MemoryCandidate、MemoryHit、IndexStatusSnapshot、ProbeResult、EmbeddingPreset 与 IndexEvent。
//! [POS]: vector_engine 的冻结协议层；修改字段时须同步更新 src/types.ts 与各消费端。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const DEFAULT_EMBEDDING_DIMS: usize = 512;
pub const DEFAULT_LOCAL_QUANT: &str = "Q8_0";
pub const DEFAULT_LOCAL_SERVER_KIND: &str = "ollama";
pub const DEFAULT_LOCAL_SERVER_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_LOCAL_SERVER_MODEL: &str = "qwen3-embedding:0.6b";
pub const DEFAULT_CLOUD_PROVIDER_ID: &str = "siliconflow";
pub const DEFAULT_CLOUD_MODEL: &str = "Qwen/Qwen3-Embedding-0.6B";
pub const MANAGED_MODEL_ID: &str = "qwen3-embedding-0.6b";
pub const MANAGED_MODEL_FILE_Q8: &str = "Qwen3-Embedding-0.6B-Q8_0.gguf";
pub const MANAGED_MODEL_SHA256_Q8: &str =
    "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439";
pub const MANAGED_MODEL_BYTES_Q8: u64 = 639_446_688;
pub const NORM_VERSION: &str = "l2-v1";
pub const QUERY_TEMPLATE_VERSION: &str = "qwen3-instruct-v1";
pub const DOC_TEMPLATE_VERSION: &str = "raw-ctx-v1";
pub const INTERACTIVE_QUERY_TIMEOUT_MS: u64 = 800;

fn default_true() -> bool {
    true
}
fn default_dims() -> usize {
    DEFAULT_EMBEDDING_DIMS
}
fn default_quant() -> String {
    DEFAULT_LOCAL_QUANT.to_string()
}
fn default_local_server_kind() -> String {
    DEFAULT_LOCAL_SERVER_KIND.to_string()
}
fn default_local_server_url() -> String {
    DEFAULT_LOCAL_SERVER_URL.to_string()
}
fn default_local_server_model() -> String {
    DEFAULT_LOCAL_SERVER_MODEL.to_string()
}
fn default_cloud_provider() -> String {
    DEFAULT_CLOUD_PROVIDER_ID.to_string()
}
fn default_cloud_model() -> String {
    DEFAULT_CLOUD_MODEL.to_string()
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmbeddingBackend {
    #[default]
    Disabled,
    ManagedLocal,
    LocalServer,
    Cloud,
}

impl EmbeddingBackend {
    pub fn is_enabled(self) -> bool {
        !matches!(self, Self::Disabled)
    }
    pub fn is_cloud(self) -> bool {
        matches!(self, Self::Cloud)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MemoryScopeFlags {
    #[serde(default = "default_true")]
    pub highlights: bool,
    #[serde(default = "default_true")]
    pub weread: bool,
    #[serde(default = "default_true")]
    pub assistant: bool,
    #[serde(default = "default_true")]
    pub doc_notes: bool,
    #[serde(default = "default_true")]
    pub obsidian: bool,
    #[serde(default = "default_true")]
    pub articles: bool,
    #[serde(default = "default_true")]
    pub episodes: bool,
    #[serde(default = "default_true")]
    pub books: bool,
}

impl Default for MemoryScopeFlags {
    fn default() -> Self {
        Self {
            highlights: true,
            weread: true,
            assistant: true,
            doc_notes: true,
            obsidian: true,
            articles: true,
            episodes: true,
            books: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MemoryIndexSettings {
    #[serde(default)]
    pub backend: EmbeddingBackend,
    #[serde(default = "default_quant")]
    pub local_quantization: String,
    #[serde(default)]
    pub local_model_dir: Option<String>,
    #[serde(default = "default_local_server_kind")]
    pub local_server_kind: String,
    #[serde(default = "default_local_server_url")]
    pub local_server_url: String,
    #[serde(default = "default_local_server_model")]
    pub local_server_model: String,
    #[serde(default = "default_cloud_provider")]
    pub cloud_provider_id: String,
    #[serde(default = "default_cloud_model")]
    pub cloud_model: String,
    #[serde(default)]
    pub cloud_base_url: Option<String>,
    #[serde(default = "default_dims")]
    pub dimensions: usize,
    #[serde(default)]
    pub scopes: MemoryScopeFlags,
    #[serde(default)]
    pub allow_cloud_documents: bool,
    #[serde(default)]
    pub allow_cloud_queries: bool,
    #[serde(default)]
    pub paused: bool,
}

impl Default for MemoryIndexSettings {
    fn default() -> Self {
        Self {
            backend: EmbeddingBackend::Disabled,
            local_quantization: default_quant(),
            local_model_dir: None,
            local_server_kind: default_local_server_kind(),
            local_server_url: default_local_server_url(),
            local_server_model: default_local_server_model(),
            cloud_provider_id: default_cloud_provider(),
            cloud_model: default_cloud_model(),
            cloud_base_url: None,
            dimensions: default_dims(),
            scopes: MemoryScopeFlags::default(),
            allow_cloud_documents: false,
            allow_cloud_queries: false,
            paused: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueryIntent {
    AssistantRecall,
    AmbientConnect,
    KnowledgeSearch,
    Recommendation,
}

impl QueryIntent {
    pub fn instruction_en(self) -> &'static str {
        match self {
            Self::AssistantRecall => {
                "Retrieve personal reading passages, notes and conversations relevant to the user's question."
            }
            Self::AmbientConnect => {
                "Retrieve previously read highlights, notes and episodes conceptually connected to this passage."
            }
            Self::KnowledgeSearch => {
                "Retrieve relevant articles, highlights, books and podcast segments matching the query."
            }
            Self::Recommendation => {
                "Retrieve items matching the reader's recent interests and reading themes."
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmbedRole {
    Query(QueryIntent),
    Document,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MemoryPurpose {
    IndexLocal,
    IndexCloud,
    AssistantRecall,
    AmbientRecall,
    DesktopSearch,
    McpSearch,
    Recommendation,
    InsightDistillation,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Highlight,
    WeReadHighlight,
    WeReadBook,
    AssistantQa,
    DocNote,
    Obsidian,
    Article,
    EpisodeSub,
    BookPassage,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Highlight => "highlight",
            Self::WeReadHighlight => "weread_highlight",
            Self::WeReadBook => "weread_book",
            Self::AssistantQa => "assistant_qa",
            Self::DocNote => "doc_note",
            Self::Obsidian => "obsidian",
            Self::Article => "article",
            Self::EpisodeSub => "episode_sub",
            Self::BookPassage => "book_passage",
        }
    }

    pub fn from_str_code(s: &str) -> Option<Self> {
        match s {
            "highlight" => Some(Self::Highlight),
            "weread_highlight" => Some(Self::WeReadHighlight),
            "weread_book" => Some(Self::WeReadBook),
            "assistant_qa" => Some(Self::AssistantQa),
            "doc_note" => Some(Self::DocNote),
            "obsidian" => Some(Self::Obsidian),
            "article" => Some(Self::Article),
            "episode_sub" => Some(Self::EpisodeSub),
            "book_passage" => Some(Self::BookPassage),
            _ => None,
        }
    }

    pub fn to_u8(self) -> u8 {
        match self {
            Self::Highlight => 1,
            Self::WeReadHighlight => 2,
            Self::WeReadBook => 3,
            Self::AssistantQa => 4,
            Self::DocNote => 5,
            Self::Obsidian => 6,
            Self::Article => 7,
            Self::EpisodeSub => 8,
            Self::BookPassage => 9,
        }
    }

    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            1 => Some(Self::Highlight),
            2 => Some(Self::WeReadHighlight),
            3 => Some(Self::WeReadBook),
            4 => Some(Self::AssistantQa),
            5 => Some(Self::DocNote),
            6 => Some(Self::Obsidian),
            7 => Some(Self::Article),
            8 => Some(Self::EpisodeSub),
            9 => Some(Self::BookPassage),
            _ => None,
        }
    }

    pub fn tier(self) -> u8 {
        match self {
            Self::Highlight
            | Self::WeReadHighlight
            | Self::WeReadBook
            | Self::AssistantQa
            | Self::DocNote
            | Self::Obsidian => 1,
            Self::Article | Self::EpisodeSub | Self::BookPassage => 2,
        }
    }

    pub fn scope_enabled(self, scopes: &MemoryScopeFlags) -> bool {
        match self {
            Self::Highlight => scopes.highlights,
            Self::WeReadHighlight | Self::WeReadBook => scopes.weread,
            Self::AssistantQa => scopes.assistant,
            Self::DocNote => scopes.doc_notes,
            Self::Obsidian => scopes.obsidian,
            Self::Article => scopes.articles,
            Self::EpisodeSub => scopes.episodes,
            Self::BookPassage => scopes.books,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryAnchor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sip_link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cfi: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_book_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
}

#[derive(Clone, Debug)]
pub struct MemoryCandidate {
    pub source_kind: SourceKind,
    pub source_id: String,
    pub chunk_key: String,
    pub tier: u8,
    pub source_revision: String,
    pub title: String,
    pub snippet: String,
    pub embed_text: String,
    pub anchor: MemoryAnchor,
    pub weight: f32,
    pub created_at: i64,
}

#[derive(Clone, Debug)]
pub struct MemoryQuery {
    pub text: String,
    pub purpose: MemoryPurpose,
    pub intent: QueryIntent,
    pub allowed_kinds: Vec<SourceKind>,
    pub exclude_source_id: Option<String>,
    pub active_session_private: bool,
    pub limit: usize,
    pub policy_epoch: u64,
    pub use_symmetric_embed: bool,
}

impl MemoryQuery {
    pub fn new(text: impl Into<String>, purpose: MemoryPurpose, intent: QueryIntent) -> Self {
        Self {
            text: text.into(),
            purpose,
            intent,
            allowed_kinds: Vec::new(),
            exclude_source_id: None,
            active_session_private: false,
            limit: 16,
            policy_epoch: 0,
            use_symmetric_embed: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHit {
    pub chunk_id: i64,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub chunk_key: String,
    pub source_revision: String,
    pub title: String,
    pub snippet: String,
    pub anchor: MemoryAnchor,
    pub weight: f32,
    pub created_at: i64,
    pub dense_score: Option<f32>,
    pub dense_rank: Option<usize>,
    pub lexical_rank: Option<usize>,
    pub rrf_score: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingPreset {
    pub id: String,
    pub name: String,
    pub group: String, // "cloud" | "local_server"
    pub base_url: String,
    pub default_model: String,
    pub models: Vec<String>,
    pub max_batch: usize,
    pub supports_dimensions: bool,
    pub default_dimensions: usize,
    pub key_source: String, // "dedicated" | "ai" | "env" | "none"
    pub has_shared_key: bool,
    pub has_dedicated_key: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexErrorInfo {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatusSnapshot {
    pub revision: u64,
    pub phase: String, // "disabled" | "idle" | "downloading" | "indexing" | "paused" | "ready" | "error"
    pub indexed_by_kind: BTreeMap<String, usize>,
    pub total_indexed: usize,
    pub pending: usize,
    pub failed: usize,
    pub database_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<usize>,
    pub key_source: String,
    pub managed_model_ready: bool,
    pub managed_runtime_ready: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub managed_model_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub managed_model_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_indexed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<IndexErrorInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_message: Option<String>,
    #[serde(default)]
    pub download_active: bool,
    #[serde(default)]
    pub download_done_bytes: u64,
    #[serde(default)]
    pub download_total_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_speed_bps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_stage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<usize>,
    pub batch_supported: bool,
    pub latency_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug)]
pub enum IndexEvent {
    UpsertSource {
        source_kind: SourceKind,
        source_id: String,
    },
    DeleteSource {
        source_kind: SourceKind,
        source_id: String,
    },
    DeleteScope(SourceKind),
    WeReadPolicyChanged(String),
    SyncReconcile,
    Rebuild,
    Pause,
    Resume,
    Clear {
        disable: bool,
    },
    SettingsChanged,
}

#[derive(Clone, Debug)]
pub struct EmbedBatchResult {
    pub vectors: Vec<Vec<f32>>,
    pub dimensions: usize,
    pub fingerprint: String,
}

#[derive(Clone, Debug)]
pub struct QuantizedVector {
    pub dimensions: usize,
    pub scale: f32,
    pub data: Vec<i8>,
}

pub fn normalize_weread_book_id(raw: &str) -> &str {
    raw.trim()
        .strip_prefix("weread_rev:")
        .or_else(|| raw.trim().strip_prefix("weread:"))
        .unwrap_or_else(|| raw.trim())
}
