//! [INPUT]: contract、store、llama_runtime、crate::http_client 与 SipState。
//! [OUTPUT]: 双轨向量提供商预设、严格同源密钥解析、非对称 Prompt 模板、模型指纹、HTTP/Ollama/Gemini 客户端与探测。
//! [POS]: vector_engine/providers.rs 推理适配层。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    DEFAULT_EMBEDDING_DIMS, DOC_TEMPLATE_VERSION, EmbedBatchResult, EmbedRole, EmbeddingBackend,
    EmbeddingPreset, MANAGED_MODEL_ID, MemoryIndexSettings, NORM_VERSION, ProbeResult,
    QUERY_TEMPLATE_VERSION,
};
use super::store::l2_normalize_and_truncate;
use crate::state::SipState;
use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

struct PresetSpec {
    id: &'static str,
    name: &'static str,
    group: &'static str,
    base_url: &'static str,
    default_model: &'static str,
    models: &'static [&'static str],
    max_batch: usize,
    supports_dimensions: bool,
    default_dimensions: usize,
    env_var: Option<&'static str>,
}

const PRESET_SPECS: &[PresetSpec] = &[
    PresetSpec {
        id: "siliconflow",
        name: "SiliconFlow",
        group: "cloud",
        base_url: "https://api.siliconflow.cn/v1",
        default_model: "Qwen/Qwen3-Embedding-0.6B",
        models: &[
            "Qwen/Qwen3-Embedding-0.6B",
            "BAAI/bge-m3",
            "Qwen/Qwen3-Embedding-4B",
        ],
        max_batch: 32,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("SILICONFLOW_API_KEY"),
    },
    PresetSpec {
        id: "qwen-cn",
        name: "通义千问 (DashScope)",
        group: "cloud",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        default_model: "text-embedding-v4",
        models: &["text-embedding-v4", "text-embedding-v3"],
        max_batch: 10,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("DASHSCOPE_API_KEY"),
    },
    PresetSpec {
        id: "openai",
        name: "OpenAI",
        group: "cloud",
        base_url: "https://api.openai.com/v1",
        default_model: "text-embedding-3-small",
        models: &["text-embedding-3-small", "text-embedding-3-large"],
        max_batch: 64,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("OPENAI_API_KEY"),
    },
    PresetSpec {
        id: "google-gemini",
        name: "Google Gemini",
        group: "cloud",
        base_url: "https://generativelanguage.googleapis.com/v1beta",
        default_model: "gemini-embedding-001",
        models: &["gemini-embedding-001"],
        max_batch: 32,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("GEMINI_API_KEY"),
    },
    PresetSpec {
        id: "zhipu",
        name: "智谱 AI",
        group: "cloud",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        default_model: "embedding-3",
        models: &["embedding-3", "embedding-2"],
        max_batch: 32,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("ZHIPU_API_KEY"),
    },
    PresetSpec {
        id: "openrouter",
        name: "OpenRouter",
        group: "cloud",
        base_url: "https://openrouter.ai/api/v1",
        default_model: "qwen/qwen3-embedding-0.6b",
        models: &["qwen/qwen3-embedding-0.6b", "openai/text-embedding-3-small"],
        max_batch: 32,
        supports_dimensions: true,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: Some("OPENROUTER_API_KEY"),
    },
    PresetSpec {
        id: "custom",
        name: "自定义 OpenAI 兼容",
        group: "cloud",
        base_url: "",
        default_model: "",
        models: &[],
        max_batch: 32,
        supports_dimensions: false,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: None,
    },
    PresetSpec {
        id: "ollama",
        name: "Ollama",
        group: "local_server",
        base_url: "http://127.0.0.1:11434",
        default_model: "qwen3-embedding:0.6b",
        models: &["qwen3-embedding:0.6b", "bge-m3", "nomic-embed-text"],
        max_batch: 32,
        supports_dimensions: false,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: None,
    },
    PresetSpec {
        id: "lmstudio",
        name: "LM Studio",
        group: "local_server",
        base_url: "http://127.0.0.1:1234/v1",
        default_model: "text-embedding-qwen3-embedding-0.6b",
        models: &[],
        max_batch: 32,
        supports_dimensions: false,
        default_dimensions: DEFAULT_EMBEDDING_DIMS,
        env_var: None,
    },
];

fn find_preset(id: &str) -> Option<&'static PresetSpec> {
    let trimmed = id.trim();
    PRESET_SPECS.iter().find(|p| p.id == trimmed)
}

pub fn effective_provider_origin(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let scheme = parsed.scheme().to_ascii_lowercase();
    let port = parsed.port_or_known_default()?;
    Some(format!("{scheme}://{host}:{port}"))
}

pub fn same_origin(a: &str, b: &str) -> bool {
    match (effective_provider_origin(a), effective_provider_origin(b)) {
        (Some(oa), Some(ob)) => oa == ob,
        _ => false,
    }
}

pub fn is_loopback_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.trim_start_matches('[').trim_end_matches(']');
    h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1" || h == "::1"
}

fn client_for_url(url: &str, timeout: Duration) -> reqwest::Client {
    if is_loopback_url(url) {
        reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(timeout)
            .build()
            .unwrap_or_else(|_| crate::http_client::direct_client())
    } else {
        crate::http_client::client()
    }
}

pub fn model_allows_mrl_truncate(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    m.contains("qwen3-embedding")
        || m.contains("text-embedding-3-")
        || m.contains("text-embedding-v4")
        || m.contains("text-embedding-v3")
        || m.contains("gemini-embedding")
        || m.contains("embedding-3")
}

pub fn model_supports_dimensions_param(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    if m.contains("bge-m3") || m.contains("nomic-embed") || m.contains("embedding-2") {
        return false;
    }
    model_allows_mrl_truncate(model)
}

pub fn format_embed_input(model: &str, role: EmbedRole, text: &str) -> String {
    let m = model.to_ascii_lowercase();
    if m.contains("qwen3-embedding") {
        return match role {
            EmbedRole::Query(intent) => {
                format!("Instruct: {}\nQuery: {text}", intent.instruction_en())
            }
            EmbedRole::Document => text.to_string(),
        };
    }
    if m.contains("nomic-embed") {
        return match role {
            EmbedRole::Query(_) => format!("search_query: {text}"),
            EmbedRole::Document => format!("search_document: {text}"),
        };
    }
    // Gemini uses native taskType; OpenAI/Qwen-v4/Zhipu/bge-m3 use raw text.
    text.to_string()
}

fn normalized_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

pub fn effective_cloud_base_url(settings: &MemoryIndexSettings) -> String {
    if let Some(custom) = settings
        .cloud_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return normalized_base_url(custom);
    }
    find_preset(&settings.cloud_provider_id)
        .map(|p| p.base_url.to_string())
        .unwrap_or_default()
}

fn effective_local_server_url(settings: &MemoryIndexSettings) -> String {
    let u = settings.local_server_url.trim();
    if !u.is_empty() {
        return normalized_base_url(u);
    }
    find_preset(&settings.local_server_kind)
        .map(|p| p.base_url.to_string())
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
}

fn normalize_endpoint_for_fp(url: &str) -> String {
    if let Ok(parsed) = reqwest::Url::parse(url.trim()) {
        let scheme = parsed.scheme().to_ascii_lowercase();
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        let port = parsed
            .port()
            .map(|p| format!(":{p}"))
            .unwrap_or_default();
        let path = parsed.path().trim_end_matches('/');
        format!("{scheme}://{host}{port}{path}")
    } else {
        url.trim().trim_end_matches('/').to_ascii_lowercase()
    }
}

pub fn resolve_key(
    state: &SipState,
    provider_id: &str,
    effective_base_url: &str,
    override_key: Option<&str>,
) -> (Option<String>, String) {
    if let Some(k) = override_key.map(str::trim).filter(|s| !s.is_empty()) {
        return (Some(k.to_string()), "dedicated".to_string());
    }

    let dedicated_id = format!("embed.{provider_id}");
    if let Some(k) = state
        .local_keys
        .lock()
        .get(&dedicated_id)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return (Some(k), "dedicated".to_string());
    }

    // NEVER forward a shared AI key or env key to custom or modified-origin endpoints.
    if provider_id == "custom" {
        return (None, "none".to_string());
    }
    let Some(preset) = find_preset(provider_id) else {
        return (None, "none".to_string());
    };
    if preset.base_url.is_empty() || !same_origin(effective_base_url, preset.base_url) {
        return (None, "none".to_string());
    }

    if let Some(k) = state
        .local_keys
        .lock()
        .get(provider_id)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return (Some(k), "ai".to_string());
    }

    if let Some(k) = subcast_core::llm::get_key(provider_id).filter(|s| !s.trim().is_empty()) {
        let src = if subcast_core::llm::key_source(provider_id) == Some("env") {
            "env"
        } else {
            "ai"
        };
        return (Some(k), src.to_string());
    }

    if let Some(env_name) = preset.env_var {
        if let Ok(v) = std::env::var(env_name) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return (Some(trimmed.to_string()), "env".to_string());
            }
        }
    }

    (None, "none".to_string())
}

pub fn list_presets(state: &SipState) -> Vec<EmbeddingPreset> {
    PRESET_SPECS
        .iter()
        .map(|spec| {
            let dedicated_id = format!("embed.{}", spec.id);
            let has_dedicated_key = state
                .local_keys
                .lock()
                .get(&dedicated_id)
                .is_some_and(|k| !k.trim().is_empty());
            let has_shared_key = spec.id != "custom"
                && spec.group == "cloud"
                && (state
                    .local_keys
                    .lock()
                    .get(spec.id)
                    .is_some_and(|k| !k.trim().is_empty())
                    || subcast_core::llm::get_key(spec.id)
                        .is_some_and(|k| !k.trim().is_empty())
                    || spec
                        .env_var
                        .and_then(|e| std::env::var(e).ok())
                        .is_some_and(|k| !k.trim().is_empty()));
            let key_source = if has_dedicated_key {
                "dedicated".to_string()
            } else if spec.group == "cloud" && spec.id != "custom" {
                resolve_key(state, spec.id, spec.base_url, None).1
            } else {
                "none".to_string()
            };
            EmbeddingPreset {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                group: spec.group.to_string(),
                base_url: spec.base_url.to_string(),
                default_model: spec.default_model.to_string(),
                models: spec.models.iter().map(|s| (*s).to_string()).collect(),
                max_batch: spec.max_batch,
                supports_dimensions: spec.supports_dimensions,
                default_dimensions: spec.default_dimensions,
                key_source,
                has_shared_key,
                has_dedicated_key,
            }
        })
        .collect()
}

pub fn resolve_key_source(state: &SipState, settings: &MemoryIndexSettings) -> String {
    match settings.backend {
        EmbeddingBackend::Disabled | EmbeddingBackend::ManagedLocal | EmbeddingBackend::LocalServer => {
            "none".to_string()
        }
        EmbeddingBackend::Cloud => {
            let base = effective_cloud_base_url(settings);
            resolve_key(state, &settings.cloud_provider_id, &base, None).1
        }
    }
}

pub fn compute_fingerprint(settings: &MemoryIndexSettings) -> String {
    let (backend, endpoint, model, quant, pooling) = match settings.backend {
        EmbeddingBackend::Disabled => return "disabled".to_string(),
        EmbeddingBackend::ManagedLocal => (
            "managed_local",
            "local://managed".to_string(),
            MANAGED_MODEL_ID.to_string(),
            settings.local_quantization.trim().to_ascii_uppercase(),
            "last",
        ),
        EmbeddingBackend::LocalServer => (
            "local_server",
            normalize_endpoint_for_fp(&effective_local_server_url(settings)),
            settings.local_server_model.trim().to_string(),
            String::new(),
            "default",
        ),
        EmbeddingBackend::Cloud => (
            "cloud",
            normalize_endpoint_for_fp(&effective_cloud_base_url(settings)),
            settings.cloud_model.trim().to_string(),
            String::new(),
            "default",
        ),
    };
    let mut hasher = Sha256::new();
    for part in [
        backend,
        &endpoint,
        &model,
        &quant,
        pooling,
        &settings.dimensions.to_string(),
        NORM_VERSION,
        QUERY_TEMPLATE_VERSION,
        DOC_TEMPLATE_VERSION,
    ] {
        hasher.update(part.as_bytes());
        hasher.update([0x1f]);
    }
    hex::encode(hasher.finalize())
}

#[derive(Serialize)]
struct OpenAiEmbedReq<'a> {
    model: &'a str,
    input: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    dimensions: Option<usize>,
}

#[derive(Deserialize)]
struct OpenAiEmbedResp {
    data: Vec<OpenAiEmbedItem>,
}

#[derive(Deserialize)]
struct OpenAiEmbedItem {
    embedding: Vec<f32>,
    #[serde(default)]
    index: usize,
}

#[derive(Serialize)]
struct OllamaEmbedReq<'a> {
    model: &'a str,
    input: &'a [String],
    truncate: bool,
}

#[derive(Deserialize)]
struct OllamaEmbedResp {
    embeddings: Vec<Vec<f32>>,
}

#[derive(Serialize)]
struct GeminiBatchReq<'a> {
    requests: Vec<GeminiSingleReq<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GeminiSingleReq<'a> {
    model: String,
    content: GeminiContent<'a>,
    task_type: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_dimensionality: Option<usize>,
}

#[derive(Serialize)]
struct GeminiContent<'a> {
    parts: [GeminiPart<'a>; 1],
}

#[derive(Serialize)]
struct GeminiPart<'a> {
    text: &'a str,
}

#[derive(Deserialize)]
struct GeminiBatchResp {
    embeddings: Vec<GeminiEmbedding>,
}

#[derive(Deserialize)]
struct GeminiEmbedding {
    values: Vec<f32>,
}

fn openai_embeddings_endpoint(base_url: &str) -> String {
    let b = normalized_base_url(base_url);
    if b.ends_with("/embeddings") {
        b
    } else if b.ends_with("/v1") || b.ends_with("/v4") {
        format!("{b}/embeddings")
    } else {
        format!("{b}/v1/embeddings")
    }
}

fn ollama_root_url(base_url: &str) -> String {
    let b = normalized_base_url(base_url);
    b.strip_suffix("/v1")
        .map(|s| s.trim_end_matches('/').to_string())
        .unwrap_or(b)
}

pub async fn embed_openai_compatible(
    base_url: &str,
    model: &str,
    api_key: Option<&str>,
    inputs: &[String],
    target_dims: usize,
    max_batch: usize,
    send_dimensions: bool,
) -> Result<Vec<Vec<f32>>> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let endpoint = openai_embeddings_endpoint(base_url);
    let client = client_for_url(&endpoint, Duration::from_secs(30));
    let batch_size = max_batch.max(1);
    let allow_mrl = model_allows_mrl_truncate(model);
    let mut use_dims_param = send_dimensions && target_dims > 0 && model_supports_dimensions_param(model);

    let mut all_vectors = Vec::with_capacity(inputs.len());
    for chunk in inputs.chunks(batch_size) {
        let mut chunk_vecs = match send_openai_chunk(
            &client,
            &endpoint,
            model,
            api_key,
            chunk,
            if use_dims_param { Some(target_dims) } else { None },
        )
        .await
        {
            Ok(v) => v,
            Err(err) => {
                let msg = err.to_string().to_ascii_lowercase();
                if use_dims_param && msg.contains("dimension") {
                    use_dims_param = false;
                    send_openai_chunk(&client, &endpoint, model, api_key, chunk, None).await?
                } else if chunk.len() > 1 && (msg.contains("batch") || msg.contains("input") || msg.contains("400")) {
                    // Fallback to single-item requests if server rejects array batches.
                    let mut single_out = Vec::with_capacity(chunk.len());
                    for item in chunk {
                        let mut one = send_openai_chunk(
                            &client,
                            &endpoint,
                            model,
                            api_key,
                            std::slice::from_ref(item),
                            if use_dims_param { Some(target_dims) } else { None },
                        )
                        .await?;
                        single_out.push(one.remove(0));
                    }
                    single_out
                } else {
                    return Err(err);
                }
            }
        };

        for raw in chunk_vecs.drain(..) {
            let norm = l2_normalize_and_truncate(&raw, target_dims, allow_mrl)?;
            all_vectors.push(norm);
        }
    }
    Ok(all_vectors)
}

async fn send_openai_chunk(
    client: &reqwest::Client,
    endpoint: &str,
    model: &str,
    api_key: Option<&str>,
    inputs: &[String],
    dimensions: Option<usize>,
) -> Result<Vec<Vec<f32>>> {
    let body = OpenAiEmbedReq {
        model,
        input: inputs,
        dimensions,
    };
    let mut attempt = 0u32;
    loop {
        let mut req = client.post(endpoint).json(&body);
        if let Some(k) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.bearer_auth(k);
        }
        let resp = req
            .send()
            .await
            .with_context(|| format!("embedding request failed: {endpoint}"))?;
        let status = resp.status();
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < 2 {
            attempt += 1;
            let delay_ms = 350u64 * (1u64 << attempt);
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            continue;
        }
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(anyhow!("embedding HTTP {status}: {text}"));
        }
        let parsed: OpenAiEmbedResp = resp
            .json()
            .await
            .context("invalid OpenAI-compatible embedding response")?;
        if parsed.data.len() != inputs.len() {
            return Err(anyhow!(
                "embedding cardinality mismatch: got {}, expected {}",
                parsed.data.len(),
                inputs.len()
            ));
        }
        let mut items = parsed.data;
        if items.iter().enumerate().any(|(i, item)| item.index != i) {
            items.sort_by_key(|item| item.index);
        }
        return Ok(items.into_iter().map(|i| i.embedding).collect());
    }
}

pub async fn embed_ollama(
    base_url: &str,
    model: &str,
    inputs: &[String],
    target_dims: usize,
    max_batch: usize,
) -> Result<Vec<Vec<f32>>> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let root = ollama_root_url(base_url);
    let native_url = format!("{root}/api/embed");
    let client = client_for_url(&native_url, Duration::from_secs(60));
    let batch_size = max_batch.max(1);
    let allow_mrl = model_allows_mrl_truncate(model);
    let mut all_vectors = Vec::with_capacity(inputs.len());

    for chunk in inputs.chunks(batch_size) {
        let req_body = OllamaEmbedReq {
            model,
            input: chunk,
            truncate: false,
        };
        let resp = client
            .post(&native_url)
            .json(&req_body)
            .send()
            .await
            .with_context(|| format!("Ollama request failed: {native_url}"))?;
        let status = resp.status();
        if status == reqwest::StatusCode::NOT_FOUND
            || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
            || status == reqwest::StatusCode::NOT_IMPLEMENTED
        {
            // Fallback to OpenAI-compatible /v1/embeddings on older Ollama builds.
            let mut fallback_vecs =
                embed_openai_compatible(&root, model, None, chunk, target_dims, batch_size, false)
                    .await?;
            all_vectors.append(&mut fallback_vecs);
            continue;
        }
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(anyhow!("Ollama /api/embed HTTP {status}: {text}"));
        }
        let parsed: OllamaEmbedResp = resp
            .json()
            .await
            .context("invalid Ollama /api/embed response")?;
        if parsed.embeddings.len() != chunk.len() {
            return Err(anyhow!(
                "Ollama returned {} embeddings for {} inputs",
                parsed.embeddings.len(),
                chunk.len()
            ));
        }
        for raw in parsed.embeddings {
            all_vectors.push(l2_normalize_and_truncate(&raw, target_dims, allow_mrl)?);
        }
    }
    Ok(all_vectors)
}

pub async fn embed_gemini_native(
    base_url: &str,
    model: &str,
    api_key: &str,
    role: EmbedRole,
    inputs: &[String],
    target_dims: usize,
    max_batch: usize,
) -> Result<Vec<Vec<f32>>> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let b = normalized_base_url(base_url);
    let endpoint = format!("{b}/models/{clean_model}:batchEmbedContents");
    let client = client_for_url(&endpoint, Duration::from_secs(30));
    let task_type = match role {
        EmbedRole::Query(_) => "RETRIEVAL_QUERY",
        EmbedRole::Document => "RETRIEVAL_DOCUMENT",
    };
    let batch_size = max_batch.max(1);
    let full_model = format!("models/{clean_model}");
    let out_dims = if target_dims > 0 {
        Some(target_dims)
    } else {
        None
    };

    let mut all_vectors = Vec::with_capacity(inputs.len());
    for chunk in inputs.chunks(batch_size) {
        let requests = chunk
            .iter()
            .map(|text| GeminiSingleReq {
                model: full_model.clone(),
                content: GeminiContent {
                    parts: [GeminiPart { text }],
                },
                task_type,
                output_dimensionality: out_dims,
            })
            .collect();
        let req_body = GeminiBatchReq { requests };
        let resp = client
            .post(&endpoint)
            .header("x-goog-api-key", api_key)
            .json(&req_body)
            .send()
            .await
            .with_context(|| format!("Gemini embedding request failed: {endpoint}"))?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(anyhow!("Gemini embedding HTTP {status}: {text}"));
        }
        let parsed: GeminiBatchResp = resp
            .json()
            .await
            .context("invalid Gemini batchEmbedContents response")?;
        if parsed.embeddings.len() != chunk.len() {
            return Err(anyhow!(
                "Gemini returned {} embeddings for {} inputs",
                parsed.embeddings.len(),
                chunk.len()
            ));
        }
        for emb in parsed.embeddings {
            all_vectors.push(l2_normalize_and_truncate(&emb.values, target_dims, true)?);
        }
    }
    Ok(all_vectors)
}

#[derive(Deserialize)]
struct OllamaTagsResp {
    #[serde(default)]
    models: Vec<OllamaTagItem>,
}

#[derive(Deserialize)]
struct OllamaTagItem {
    name: String,
}

#[derive(Deserialize)]
struct OpenAiModelsResp {
    #[serde(default)]
    data: Vec<OpenAiModelItem>,
}

#[derive(Deserialize)]
struct OpenAiModelItem {
    id: String,
}

pub async fn discover_local_models(base_url: &str, kind: &str) -> Result<Vec<String>> {
    let b = normalized_base_url(base_url);
    if b.is_empty() {
        return Ok(Vec::new());
    }
    let client = client_for_url(&b, Duration::from_secs(5));
    if kind.eq_ignore_ascii_case("ollama") {
        let root = ollama_root_url(&b);
        let tags_url = format!("{root}/api/tags");
        if let Ok(resp) = client.get(&tags_url).send().await {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<OllamaTagsResp>().await {
                    let mut names: Vec<String> = parsed
                        .models
                        .into_iter()
                        .map(|m| m.name)
                        .filter(|n| !n.trim().is_empty())
                        .collect();
                    names.sort();
                    names.dedup();
                    return Ok(names);
                }
            }
        }
    }

    let models_url = if b.ends_with("/models") {
        b
    } else if b.ends_with("/v1") {
        format!("{b}/models")
    } else {
        format!("{b}/v1/models")
    };
    let resp = client
        .get(&models_url)
        .send()
        .await
        .with_context(|| format!("failed to list local models at {models_url}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!("model list returned HTTP {}", resp.status()));
    }
    let parsed: OpenAiModelsResp = resp.json().await?;
    let mut ids: Vec<String> = parsed
        .data
        .into_iter()
        .map(|m| m.id)
        .filter(|id| !id.trim().is_empty())
        .collect();
    ids.sort();
    ids.dedup();
    Ok(ids)
}

pub async fn embed_texts(
    state: &SipState,
    settings: &MemoryIndexSettings,
    role: EmbedRole,
    texts: &[String],
    api_key_override: Option<&str>,
) -> Result<EmbedBatchResult> {
    if texts.is_empty() {
        return Ok(EmbedBatchResult {
            vectors: Vec::new(),
            dimensions: settings.dimensions,
            fingerprint: compute_fingerprint(settings),
        });
    }

    let fingerprint = compute_fingerprint(settings);
    let target_dims = settings.dimensions;

    let vectors = match settings.backend {
        EmbeddingBackend::Disabled => {
            return Err(anyhow!("embedding engine is disabled"));
        }
        EmbeddingBackend::ManagedLocal => {
            let formatted: Vec<String> = texts
                .iter()
                .map(|t| format_embed_input(MANAGED_MODEL_ID, role, t))
                .collect();
            state
                .vectors
                .runtime
                .ensure_running_and_embed(
                    &settings.local_quantization,
                    settings.local_model_dir.as_deref(),
                    &formatted,
                    target_dims,
                    Duration::from_secs(30),
                )
                .await?
        }
        EmbeddingBackend::LocalServer => {
            let base_url = effective_local_server_url(settings);
            let model = settings.local_server_model.trim();
            if model.is_empty() {
                return Err(anyhow!("local server embedding model is empty"));
            }
            let formatted: Vec<String> = texts
                .iter()
                .map(|t| format_embed_input(model, role, t))
                .collect();
            if settings.local_server_kind.eq_ignore_ascii_case("ollama") {
                embed_ollama(&base_url, model, &formatted, target_dims, 32).await?
            } else {
                embed_openai_compatible(
                    &base_url,
                    model,
                    api_key_override,
                    &formatted,
                    target_dims,
                    32,
                    false,
                )
                .await?
            }
        }
        EmbeddingBackend::Cloud => {
            let provider_id = settings.cloud_provider_id.trim();
            let base_url = effective_cloud_base_url(settings);
            if base_url.is_empty() {
                return Err(anyhow!("cloud embedding base URL is empty"));
            }
            let model = settings.cloud_model.trim();
            if model.is_empty() {
                return Err(anyhow!("cloud embedding model is empty"));
            }
            let (api_key, _src) = resolve_key(state, provider_id, &base_url, api_key_override);
            let key_str = api_key
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow!("missing API key for embedding provider {provider_id}"))?;
            let preset = find_preset(provider_id);
            let max_batch = preset.map(|p| p.max_batch).unwrap_or(32);
            let supports_dims = preset.is_some_and(|p| p.supports_dimensions);

            if provider_id == "google-gemini" {
                embed_gemini_native(
                    &base_url,
                    model,
                    key_str,
                    role,
                    texts,
                    target_dims,
                    max_batch,
                )
                .await?
            } else {
                let formatted: Vec<String> = texts
                    .iter()
                    .map(|t| format_embed_input(model, role, t))
                    .collect();
                embed_openai_compatible(
                    &base_url,
                    model,
                    Some(key_str),
                    &formatted,
                    target_dims,
                    max_batch,
                    supports_dims,
                )
                .await?
            }
        }
    };

    let dims = vectors.first().map(|v| v.len()).unwrap_or(target_dims);
    Ok(EmbedBatchResult {
        vectors,
        dimensions: dims,
        fingerprint,
    })
}

pub async fn probe_provider(
    state: &SipState,
    settings: &MemoryIndexSettings,
    api_key_override: Option<&str>,
) -> ProbeResult {
    let model = match settings.backend {
        EmbeddingBackend::Disabled => None,
        EmbeddingBackend::ManagedLocal => Some(MANAGED_MODEL_ID.to_string()),
        EmbeddingBackend::LocalServer => Some(settings.local_server_model.clone()),
        EmbeddingBackend::Cloud => Some(settings.cloud_model.clone()),
    };
    let probes = vec![
        "space exploration rockets".to_string(),
        "chinese tea brewing".to_string(),
    ];
    let started = Instant::now();
    match embed_texts(state, settings, EmbedRole::Document, &probes, api_key_override).await {
        Ok(res) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let ok = res.vectors.len() == 2
                && res.vectors.iter().all(|v| {
                    !v.is_empty()
                        && v.iter().all(|x| x.is_finite())
                        && v.iter().map(|x| x * x).sum::<f32>() > 1e-6
                });
            ProbeResult {
                ok,
                dimensions: if ok { Some(res.dimensions) } else { None },
                batch_supported: res.vectors.len() == 2,
                latency_ms,
                model,
                error: if ok {
                    None
                } else {
                    Some("probe returned invalid or empty vectors".to_string())
                },
            }
        }
        Err(err) => ProbeResult {
            ok: false,
            dimensions: None,
            batch_supported: false,
            latency_ms: started.elapsed().as_millis() as u64,
            model,
            error: Some(err.to_string()),
        },
    }
}
