//! [INPUT]: vector_engine 的 store、providers 与 llama_runtime 模块及合成临时目录/回环 mock HTTP 服务。
//! [OUTPUT]: 覆盖量化误差、20k×512d 扫描、指纹隔离、PM-003 FTS5 一致性、策略纪元竞态、微信读书失效、批次拆分、非对称模板、Ollama 降级、密钥隔离与安全 symlink 的单元测试。
//! [POS]: vector_engine/engine_tests.rs 单元测试集。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbedRole, MemoryAnchor, MemoryCandidate, QueryIntent, SourceKind,
};
use super::llama_runtime::{
    extract_tar_gz_safe_symlinks, is_safe_same_dir_symlink,
};
use super::providers::{
    embed_ollama, embed_openai_compatible, format_embed_input, resolve_key,
};
use super::store::{
    SnapshotRow, VectorSnapshot, VectorStore, dequantize_i8, dot_i8,
    l2_normalize_and_truncate, quantize_i8,
};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use tokio::net::TcpListener;

fn deterministic_vec(seed: u64, dims: usize) -> Vec<f32> {
    let mut s = seed.wrapping_add(0x9e3779b97f4a7c15);
    let mut out = Vec::with_capacity(dims);
    for _ in 0..dims {
        s ^= s >> 12;
        s ^= s << 25;
        s ^= s >> 27;
        let x = s.wrapping_mul(0x2545f4914f6cdd1d);
        let f = ((x >> 40) as f32) / ((1u32 << 24) as f32);
        out.push(f * 2.0 - 1.0);
    }
    l2_normalize_and_truncate(&out, dims, false).expect("valid deterministic vec")
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        dot += (x as f64) * (y as f64);
        na += (x as f64) * (x as f64);
        nb += (y as f64) * (y as f64);
    }
    (dot / (na.sqrt() * nb.sqrt())) as f32
}

fn make_candidate(
    kind: SourceKind,
    source_id: &str,
    chunk_key: &str,
    title: &str,
    snippet: &str,
) -> MemoryCandidate {
    MemoryCandidate {
        source_kind: kind,
        source_id: source_id.to_string(),
        chunk_key: chunk_key.to_string(),
        tier: kind.tier(),
        source_revision: "rev-1".to_string(),
        title: title.to_string(),
        snippet: snippet.to_string(),
        embed_text: format!("{title}\n{snippet}"),
        anchor: MemoryAnchor::default(),
        weight: 1.0,
        created_at: 1_700_000_000_000,
    }
}

#[test]
fn quantization_roundtrip_and_invalid_inputs() {
    let v = deterministic_vec(42, 512);
    let q = quantize_i8(&v).expect("quantize ok");
    let dq = dequantize_i8(&q.data, q.scale);
    let err = (1.0 - cosine(&v, &dq)).abs();
    assert!(err < 0.004, "roundtrip cosine error too high: {err}");

    let dot = dot_i8(&v, &q.data, q.scale);
    assert!((dot - 1.0).abs() < 0.01, "self dot error too high: {dot}");

    assert!(l2_normalize_and_truncate(&[], 512, false).is_err());
    assert!(l2_normalize_and_truncate(&[f32::NAN, 1.0], 2, false).is_err());
    assert!(l2_normalize_and_truncate(&[f32::INFINITY, 1.0], 2, false).is_err());
    assert!(l2_normalize_and_truncate(&[0.0, 0.0, 0.0], 3, false).is_err());
    assert!(l2_normalize_and_truncate(&[1.0, 2.0, 3.0], 5, false).is_err());

    let trunc = l2_normalize_and_truncate(&[3.0, 4.0, 99.0], 2, true).expect("truncate ok");
    assert_eq!(trunc.len(), 2);
    assert!((trunc[0] - 0.6).abs() < 1e-5);
    assert!((trunc[1] - 0.8).abs() < 1e-5);
}

#[test]
fn snapshot_scan_20k_x_512d_matches_exact_top1() {
    let dims = 512usize;
    let total = 20_000usize;
    let mut vectors = Vec::with_capacity(total * dims);
    let mut scales = Vec::with_capacity(total);
    let mut rows = Vec::with_capacity(total);

    let target_idx = 13_337usize;
    let mut target_vec = Vec::new();
    for i in 0..total {
        let v = deterministic_vec(i as u64 + 1, dims);
        if i == target_idx {
            target_vec = v.clone();
        }
        let q = quantize_i8(&v).unwrap();
        vectors.extend_from_slice(&q.data);
        scales.push(q.scale);
        rows.push(SnapshotRow {
            id: (i + 1) as i64,
            source_kind: SourceKind::Article.to_u8(),
            source_id: format!("art-{i}"),
            tier: 2,
            weight: 1.0,
            created_at: 1_700_000_000_000,
        });
    }

    let snap = VectorSnapshot {
        fingerprint: Some("fp-20k".to_string()),
        generation: 1,
        dimensions: dims,
        vectors,
        scales,
        rows,
    };

    let mut best_id = -1i64;
    let mut best_score = f32::NEG_INFINITY;
    for (idx, row) in snap.rows.iter().enumerate() {
        let s = dot_i8(
            &target_vec,
            &snap.vectors[idx * dims..(idx + 1) * dims],
            snap.scales[idx],
        );
        if s > best_score {
            best_score = s;
            best_id = row.id;
        }
    }
    assert_eq!(best_id, (target_idx + 1) as i64);
    assert!(best_score > 0.99);
}

#[test]
fn fingerprint_isolation_and_stale_policy_epoch_discard() {
    let dir = tempfile::tempdir().unwrap();
    let store = VectorStore::open_or_empty(dir.path());
    let v = deterministic_vec(7, 64);
    let q = quantize_i8(&v).unwrap();

    let items = vec![(
        make_candidate(SourceKind::Highlight, "h-1", "c0", "Rust memory", "Ownership rules"),
        "hash-a".to_string(),
        q.clone(),
    )];
    let written = store.commit_batch(1, "fp-A", 1, 1, &items).unwrap();
    assert_eq!(written, 1);
    assert_eq!(store.active_fingerprint().as_deref(), Some("fp-A"));

    let hits_a = store.search_dense(&v, "fp-A", &[], None, 10);
    assert_eq!(hits_a.len(), 1);
    let hits_b = store.search_dense(&v, "fp-B", &[], None, 10);
    assert!(hits_b.is_empty(), "must never mix different fingerprints");

    // Stale epoch commit must be silently discarded.
    let stale_items = vec![(
        make_candidate(SourceKind::Highlight, "h-2", "c0", "Stale", "Should be ignored"),
        "hash-b".to_string(),
        q,
    )];
    let stale_written = store.commit_batch(1, "fp-A", 1, 2, &stale_items).unwrap();
    assert_eq!(stale_written, 0);
    assert_eq!(store.counts_by_kind().get("highlight").copied(), Some(1));

    // Persisted epoch guard inside transaction.
    store.write_policy_epoch(5).unwrap();
    let stale_tx = store.commit_batch(1, "fp-A", 4, 4, &stale_items).unwrap();
    assert_eq!(stale_tx, 0);
}

#[test]
fn fts_pm003_consistency_and_short_cjk_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let store = VectorStore::open_or_empty(dir.path());
    let q = quantize_i8(&deterministic_vec(1, 32)).unwrap();

    let item1 = (
        make_candidate(
            SourceKind::DocNote,
            "doc-1",
            "c0",
            "量子计算入门",
            "理解量子纠缠与量子比特的基础概念",
        ),
        "h1".to_string(),
        q.clone(),
    );
    store.commit_batch(1, "fp-1", 0, 0, &[item1]).unwrap();

    // Trigram search (>= 3 chars)
    let trigram_hits = store.search_fts("量子计算", 5);
    assert_eq!(trigram_hits.len(), 1);

    // Short 2-char CJK LIKE fallback
    let short_hits = store.search_fts("比特", 5);
    assert_eq!(short_hits.len(), 1);

    // Replace existing chunk by (gen, kind, source_id, chunk_key) — PM-003 delete old FTS row first.
    let item1_updated = (
        make_candidate(
            SourceKind::DocNote,
            "doc-1",
            "c0",
            "经典力学概论",
            "牛顿运动定律和能量守恒",
        ),
        "h2".to_string(),
        q,
    );
    store.commit_batch(1, "fp-1", 0, 0, &[item1_updated]).unwrap();
    assert!(store.search_fts("量子计算", 5).is_empty());
    let new_hits = store.search_fts("牛顿运动", 5);
    assert_eq!(new_hits.len(), 1);

    let hydrated = store.hydrate_hits(&[new_hits[0].0]);
    assert_eq!(hydrated.len(), 1);
    assert_eq!(hydrated[0].title, "经典力学概论");

    // Invalidate removes from both memory_chunks and memory_fts cleanly.
    assert_eq!(store.invalidate_source(SourceKind::DocNote, "doc-1").unwrap(), 1);
    assert!(store.search_fts("牛顿运动", 5).is_empty());
    assert!(store.search_fts("力学", 5).is_empty());
    assert_eq!(store.gc_orphan_vectors().unwrap(), 2);
}

#[test]
fn invalidate_weread_book_matches_all_canonical_prefixes() {
    let dir = tempfile::tempdir().unwrap();
    let store = VectorStore::open_or_empty(dir.path());
    let q = quantize_i8(&deterministic_vec(9, 16)).unwrap();

    let items = vec![
        (
            make_candidate(SourceKind::WeReadBook, "weread:330001", "c0", "A", "a"),
            "ha".to_string(),
            q.clone(),
        ),
        (
            make_candidate(SourceKind::WeReadHighlight, "weread_rev:330001", "c0", "B", "b"),
            "hb".to_string(),
            q.clone(),
        ),
        (
            make_candidate(SourceKind::WeReadBook, "330001", "c0", "C", "c"),
            "hc".to_string(),
            q.clone(),
        ),
        (
            make_candidate(SourceKind::WeReadBook, "weread:3300010", "c0", "Keep", "should stay"),
            "hd".to_string(),
            q,
        ),
    ];
    store.commit_batch(1, "fp-w", 0, 0, &items).unwrap();

    let removed = store.invalidate_weread_book("330001").unwrap();
    assert_eq!(removed, 3);
    let remaining = store.list_source_ids(SourceKind::WeReadBook);
    assert_eq!(remaining, vec!["weread:3300010".to_string()]);
}

#[test]
fn asymmetric_prompt_templates_match_model_family() {
    let q_qwen = format_embed_input(
        "Qwen/Qwen3-Embedding-0.6B",
        EmbedRole::Query(QueryIntent::AssistantRecall),
        "rust ownership",
    );
    assert!(q_qwen.starts_with("Instruct: "));
    assert!(q_qwen.ends_with("\nQuery: rust ownership"));

    let d_qwen = format_embed_input(
        "Qwen/Qwen3-Embedding-0.6B",
        EmbedRole::Document,
        "rust ownership",
    );
    assert_eq!(d_qwen, "rust ownership");

    assert_eq!(
        format_embed_input("text-embedding-3-small", EmbedRole::Query(QueryIntent::KnowledgeSearch), "hello"),
        "hello"
    );
    assert_eq!(
        format_embed_input("BAAI/bge-m3", EmbedRole::Query(QueryIntent::KnowledgeSearch), "hello"),
        "hello"
    );
    assert_eq!(
        format_embed_input("nomic-embed-text", EmbedRole::Query(QueryIntent::KnowledgeSearch), "hello"),
        "search_query: hello"
    );
    assert_eq!(
        format_embed_input("nomic-embed-text", EmbedRole::Document, "hello"),
        "search_document: hello"
    );
}

#[test]
fn key_resolution_priority_and_origin_isolation() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_state::make_test_state(dir.path());

    state
        .local_keys
        .lock()
        .insert("openai".to_string(), "sk-shared-openai".to_string());

    // Shared key allowed on exact default origin.
    let (k, src) = resolve_key(&state, "openai", "https://api.openai.com/v1", None);
    assert_eq!(k.as_deref(), Some("sk-shared-openai"));
    assert_eq!(src, "ai");

    // NEVER forward shared key to modified origin or custom provider!
    let (k_evil, src_evil) = resolve_key(&state, "openai", "https://evil.example.com/v1", None);
    assert!(k_evil.is_none());
    assert_eq!(src_evil, "none");
    let (k_custom, src_custom) = resolve_key(&state, "custom", "https://api.openai.com/v1", None);
    assert!(k_custom.is_none());
    assert_eq!(src_custom, "none");

    // Dedicated key beats shared key.
    state
        .local_keys
        .lock()
        .insert("embed.openai".to_string(), "sk-dedicated-embed".to_string());
    let (k_ded, src_ded) = resolve_key(&state, "openai", "https://api.openai.com/v1", None);
    assert_eq!(k_ded.as_deref(), Some("sk-dedicated-embed"));
    assert_eq!(src_ded, "dedicated");

    // Override beats dedicated key.
    let (k_ovr, src_ovr) = resolve_key(
        &state,
        "openai",
        "https://api.openai.com/v1",
        Some("sk-override"),
    );
    assert_eq!(k_ovr.as_deref(), Some("sk-override"));
    assert_eq!(src_ovr, "dedicated");
}

#[test]
fn safe_symlink_validation_and_tar_extraction() {
    assert!(is_safe_same_dir_symlink(Path::new("libllama.0.dylib")));
    assert!(!is_safe_same_dir_symlink(Path::new("../evil")));
    assert!(!is_safe_same_dir_symlink(Path::new("/abs/evil")));
    assert!(!is_safe_same_dir_symlink(Path::new("sub/lib.dylib")));
    assert!(!is_safe_same_dir_symlink(Path::new("")));

    let dir = tempfile::tempdir().unwrap();
    let bad_tar = dir.path().join("bad.tar.gz");
    {
        let f = std::fs::File::create(&bad_tar).unwrap();
        let enc = flate2::write::GzEncoder::new(f, flate2::Compression::fast());
        let mut builder = tar::Builder::new(enc);
        let mut hdr = tar::Header::new_gnu();
        hdr.set_entry_type(tar::EntryType::Symlink);
        hdr.set_size(0);
        hdr.set_mode(0o777);
        hdr.set_cksum();
        builder
            .append_link(&mut hdr, "evil_link", "../secret")
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap();
    }
    assert!(extract_tar_gz_safe_symlinks(&bad_tar, &dir.path().join("out_bad")).is_err());

    let good_tar = dir.path().join("good.tar.gz");
    {
        let f = std::fs::File::create(&good_tar).unwrap();
        let enc = flate2::write::GzEncoder::new(f, flate2::Compression::fast());
        let mut builder = tar::Builder::new(enc);
        let content = b"lib-bytes";
        let mut fhdr = tar::Header::new_gnu();
        fhdr.set_size(content.len() as u64);
        fhdr.set_mode(0o644);
        fhdr.set_cksum();
        builder
            .append_data(&mut fhdr, "libllama.0.dylib", &content[..])
            .unwrap();
        let mut lhdr = tar::Header::new_gnu();
        lhdr.set_entry_type(tar::EntryType::Symlink);
        lhdr.set_size(0);
        lhdr.set_mode(0o777);
        lhdr.set_cksum();
        builder
            .append_link(&mut lhdr, "libllama.dylib", "libllama.0.dylib")
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap();
    }
    let out_good = dir.path().join("out_good");
    extract_tar_gz_safe_symlinks(&good_tar, &out_good).unwrap();
    assert!(out_good.join("libllama.0.dylib").is_file());
    #[cfg(unix)]
    {
        let target = std::fs::read_link(out_good.join("libllama.dylib")).unwrap();
        assert_eq!(target, Path::new("libllama.0.dylib"));
    }
}

async fn spawn_mock_server(
    handler: impl Fn(String, Value) -> (StatusCode, Value) + Send + Sync + 'static,
) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    let task = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let io = TokioIo::new(stream);
            let h = handler.clone();
            tokio::spawn(async move {
                let svc = service_fn(move |req: Request<hyper::body::Incoming>| {
                    let h = h.clone();
                    async move {
                        let path = req.uri().path().to_string();
                        let body_bytes = req
                            .into_body()
                            .collect()
                            .await
                            .map(|c| c.to_bytes())
                            .unwrap_or_default();
                        let json_val: Value = serde_json::from_slice(&body_bytes)
                            .unwrap_or_else(|_| json!({}));
                        let (status, resp_json) = h(path, json_val);
                        let resp_bytes = Bytes::from(serde_json::to_vec(&resp_json).unwrap());
                        Ok::<_, hyper::Error>(
                            Response::builder()
                                .status(status)
                                .header("content-type", "application/json")
                                .body(Full::new(resp_bytes))
                                .unwrap(),
                        )
                    }
                });
                let _ = http1::Builder::new().serve_connection(io, svc).await;
            });
        }
    });
    (format!("http://127.0.0.1:{}", addr.port()), task)
}

#[tokio::test]
async fn qwen_cn_splits_25_texts_into_batches_of_10_10_5() {
    let batch_sizes = Arc::new(Mutex::new(Vec::<usize>::new()));
    let bs = batch_sizes.clone();
    let (base_url, handle) = spawn_mock_server(move |path, body| {
        assert_eq!(path, "/v1/embeddings");
        let inputs = body["input"].as_array().cloned().unwrap_or_default();
        bs.lock().push(inputs.len());
        let data: Vec<Value> = inputs
            .iter()
            .enumerate()
            .map(|(i, _)| {
                json!({
                    "index": i,
                    "embedding": [1.0, 0.0, 0.0, 0.0]
                })
            })
            .collect();
        (StatusCode::OK, json!({ "data": data }))
    })
    .await;

    let texts: Vec<String> = (0..25).map(|i| format!("text-{i}")).collect();
    let vecs = embed_openai_compatible(
        &base_url,
        "text-embedding-v4",
        Some("test-key"),
        &texts,
        4,
        10,
        true,
    )
    .await
    .unwrap();
    handle.abort();

    assert_eq!(vecs.len(), 25);
    assert_eq!(*batch_sizes.lock(), vec![10, 10, 5]);
}

#[tokio::test]
async fn ollama_native_embed_uses_truncate_false_and_falls_back() {
    let saw_native = Arc::new(Mutex::new(false));
    let sn = saw_native.clone();
    let (native_url, h1) = spawn_mock_server(move |path, body| {
        assert_eq!(path, "/api/embed");
        assert_eq!(body["truncate"].as_bool(), Some(false));
        *sn.lock() = true;
        (
            StatusCode::OK,
            json!({
                "embeddings": [[0.6, 0.8, 0.0, 0.0]]
            }),
        )
    })
    .await;

    let out = embed_ollama(
        &native_url,
        "qwen3-embedding:0.6b",
        &["hello".to_string()],
        4,
        32,
    )
    .await
    .unwrap();
    h1.abort();
    assert!(*saw_native.lock());
    assert_eq!(out.len(), 1);

    let saw_fallback = Arc::new(Mutex::new(false));
    let sf = saw_fallback.clone();
    let (fb_url, h2) = spawn_mock_server(move |path, _body| {
        if path == "/api/embed" {
            return (StatusCode::NOT_FOUND, json!({ "error": "not found" }));
        }
        assert_eq!(path, "/v1/embeddings");
        *sf.lock() = true;
        (
            StatusCode::OK,
            json!({
                "data": [{ "index": 0, "embedding": [0.0, 0.0, 3.0, 4.0] }]
            }),
        )
    })
    .await;

    let out_fb = embed_ollama(
        &fb_url,
        "qwen3-embedding:0.6b",
        &["hello".to_string()],
        4,
        32,
    )
    .await
    .unwrap();
    h2.abort();
    assert!(*saw_fallback.lock());
    assert_eq!(out_fb.len(), 1);
    assert!((out_fb[0][2] - 0.6).abs() < 1e-5);
}
