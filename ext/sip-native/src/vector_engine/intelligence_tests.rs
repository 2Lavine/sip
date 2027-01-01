//! [INPUT]: Isolated tempfile test dir, SipState, weread_policy, highlights, weread_books, and in-process loopback mock /api/embed server.
//! [OUTPUT]: Unit & integration tests for multi-peak K-Means clustering, cross-source semantic deduplication (zero DB writes), bilingual contrast detection, and weread_policy enforcement in find_contrast_memory.
//! [POS]: vector_engine/intelligence_tests.rs.
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbeddingBackend, MemoryAnchor, MemoryCandidate, QuantizedVector, SourceKind,
};
use super::{intelligence, providers};
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use crate::test_state::make_test_state;
use anyhow::Result;
use rusqlite::params;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

fn normalize(mut v: Vec<f32>) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-8);
    for x in &mut v {
        *x /= norm;
    }
    v
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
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

fn enable_local_vector_settings(state: &SipState, url: &str, dims: usize) -> Result<String> {
    let mut settings = state.rss_db.lock().get_sip_settings();
    settings.memory_index.backend = EmbeddingBackend::LocalServer;
    settings.memory_index.local_server_kind = "ollama".to_string();
    settings.memory_index.local_server_url = url.to_string();
    settings.memory_index.local_server_model = "mock-embed".to_string();
    settings.memory_index.dimensions = dims;
    state.rss_db.lock().save_sip_settings(&settings)?;
    Ok(providers::compute_fingerprint(&settings.memory_index))
}

fn make_highlight(
    id: &str,
    source_kind: &str,
    source_id: &str,
    title: &str,
    quote: &str,
    note: &str,
    created_at: i64,
) -> HighlightItem {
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
        created_at,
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

struct MockEmbedServer {
    url: String,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl Drop for MockEmbedServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let addr = self.url.trim_start_matches("http://");
        let _ = std::net::TcpStream::connect(addr);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn spawn_mock_embed_server(
    handler: impl Fn(&str) -> Vec<f32> + Send + Sync + 'static,
) -> MockEmbedServer {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock server");
    let addr = listener.local_addr().expect("local addr");
    let url = format!("http://{addr}");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);
    let handler = Arc::new(handler);

    let handle = thread::spawn(move || {
        while !stop_flag.load(Ordering::SeqCst) {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if stop_flag.load(Ordering::SeqCst) {
                break;
            }
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let mut buf = vec![0u8; 65_536];
            let mut total = 0usize;
            let mut header_end = None;
            let mut content_len = 0usize;
            loop {
                let Ok(n) = stream.read(&mut buf[total..]) else {
                    break;
                };
                if n == 0 {
                    break;
                }
                total += n;
                if header_end.is_none() {
                    if let Some(pos) = buf[..total].windows(4).position(|w| w == b"\r\n\r\n") {
                        let he = pos + 4;
                        header_end = Some(he);
                        let headers = String::from_utf8_lossy(&buf[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse::<usize>().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(he) = header_end {
                    if total >= he + content_len {
                        break;
                    }
                }
            }
            let Some(he) = header_end else {
                continue;
            };
            let body_slice = &buf[he..total.min(he + content_len)];
            let req_json: Value = serde_json::from_slice(body_slice).unwrap_or_else(|_| json!({}));
            let inputs: Vec<String> = req_json
                .get("input")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let embeddings: Vec<Vec<f32>> = inputs.iter().map(|t| handler(t)).collect();
            let resp_body = serde_json::to_string(&json!({ "embeddings": embeddings }))
                .unwrap_or_else(|_| "{\"embeddings\":[]}".to_string());
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                resp_body.len(),
                resp_body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    MockEmbedServer {
        url,
        stop,
        handle: Some(handle),
    }
}

#[test]
fn multi_peak_kmeans_separates_three_orthogonal_clusters() {
    let dims = 16;
    let now_ms = 1_750_000_000_000_i64;
    let axes = [0usize, 5usize, 11usize]; // AI / fishing / history orthogonal peaks
    let mut storage: Vec<Vec<f32>> = Vec::new();
    let mut metas: Vec<(f32, i64)> = Vec::new();

    for (cluster_idx, &axis) in axes.iter().enumerate() {
        for j in 0..8usize {
            let mut v = vec![0.0_f32; dims];
            v[axis] = 1.0;
            // Small deterministic jitter on a disjoint non-peak slot
            let jitter_dim = (axis + 1 + (j % 3)) % dims;
            v[jitter_dim] = 0.05 * ((j as f32) - 3.5);
            storage.push(normalize(v));
            metas.push((1.0 + (cluster_idx as f32) * 0.1, now_ms - (j as i64) * 3_600_000));
        }
    }

    let refs: Vec<(&[f32], f32, i64)> = storage
        .iter()
        .zip(metas.iter())
        .map(|(v, &(w, ts))| (v.as_slice(), w, ts))
        .collect();

    let centroids = intelligence::compute_interest_centroids(&refs, now_ms);
    assert_eq!(
        centroids.len(),
        3,
        "expected 3 orthogonal interest centroids, got {}",
        centroids.len()
    );

    // Naive single average vector across all 24 items
    let mut naive = vec![0.0_f32; dims];
    for v in &storage {
        for (d, &val) in v.iter().enumerate() {
            naive[d] += val;
        }
    }
    let naive = normalize(naive);

    // A new query near ANY of the 3 peaks must score > 0.90 against max centroid,
    // while scoring < 0.60 against a single naive average vector.
    for &axis in &axes {
        let mut probe = vec![0.0_f32; dims];
        probe[axis] = 1.0;
        probe[(axis + 2) % dims] = 0.08;
        let probe = normalize(probe);

        let max_sim = centroids
            .iter()
            .map(|c| dot(&probe, &c.center))
            .fold(0.0_f32, f32::max);
        let naive_sim = dot(&probe, &naive);

        assert!(
            max_sim > 0.90,
            "expected max centroid sim > 0.90 for axis {axis}, got {max_sim}"
        );
        assert!(
            naive_sim < 0.60,
            "expected naive average sim < 0.60 for axis {axis}, got {naive_sim}"
        );
    }

    // Determinism check
    let centroids_2 = intelligence::compute_interest_centroids(&refs, now_ms);
    assert_eq!(centroids.len(), centroids_2.len());
    for (a, b) in centroids.iter().zip(centroids_2.iter()) {
        assert!((dot(&a.center, &b.center) - 1.0).abs() < 1e-5);
    }
}

#[test]
fn semantic_dedup_collapses_paraphrases_and_keeps_distinct_topics_without_writing_db() -> Result<()> {
    // Pure vector dedup: v0 and v1 have cos ~ 0.96 (>= 0.84), v2 is orthogonal (< 0.70), v3 ~ v2 (cos ~ 0.90).
    let v0 = normalize(vec![1.0, 0.0, 0.0, 0.0]);
    let v1 = normalize(vec![0.96, 0.28, 0.0, 0.0]); // cos with v0 = 0.96
    let v2 = normalize(vec![0.0, 0.0, 1.0, 0.0]); // cos with v0 = 0.0
    let v3 = normalize(vec![0.0, 0.0, 0.90, 0.436]); // cos with v2 = 0.90
    let v4 = normalize(vec![0.5, 0.5, 0.5, 0.5]); // cos with v0=0.5, v2=0.5 (< 0.70)

    let kept = intelligence::semantic_dedup_indices(
        &[Some(&v0), Some(&v1), Some(&v2), Some(&v3), Some(&v4), None],
        0.84,
    );
    assert_eq!(kept, vec![0, 2, 4, 5]);

    // End-to-end dedup_briefing_candidates uses ephemeral cache and writes 0 rows to sip-vectors.db.
    let server = spawn_mock_embed_server(|text| {
        if text.contains("大模型发布") || text.contains("LLM 推出") {
            normalize(vec![1.0, 0.05, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])
        } else if text.contains("路亚拟饵") {
            normalize(vec![0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0])
        } else {
            normalize(vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0])
        }
    });
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    enable_local_vector_settings(&state, &server.url, 8)?;

    let candidates = vec![
        ("重磅大模型发布".to_string(), "厂商宣布开源新模型".to_string()),
        ("某厂商新 LLM 推出".to_string(), "参数更小速度更快".to_string()),
        ("秋季路亚拟饵技巧".to_string(), "溪流标点选择".to_string()),
        ("宋代茶器审美考".to_string(), "建盏釉色演变".to_string()),
    ];
    let dups = intelligence::dedup_briefing_candidates(&state, &candidates, 0.84);
    assert!(dups.contains(&1), "expected paraphrased item 1 to be dropped");
    assert!(!dups.contains(&0));
    assert!(!dups.contains(&2));
    assert!(!dups.contains(&3));

    let (_, _, _, chunk_count) = state.vectors.store.snapshot_stats();
    assert_eq!(
        chunk_count, 0,
        "ephemeral briefing dedup must never persist rows into sip-vectors.db"
    );
    Ok(())
}

#[test]
fn has_contrast_signal_detects_zh_and_en_opposition_and_ignores_aligned() {
    // Positive ZH: opposing stance + contrast marker
    let zh_score = intelligence::has_contrast_signal(
        "AI 编程工具非常高效，大幅提升开发速度，非常值得推荐。",
        "然而过度依赖 AI 编程工具的误区很大，忽视基础架构反而带来长期代价和风险。",
    );
    assert!(zh_score >= 0.5, "expected strong ZH contrast, got {zh_score}");

    // Positive EN: opposing stance + contrast marker
    let en_score = intelligence::has_contrast_signal(
        "This agent framework is great and essential for fast software engineering success.",
        "However, the framework is overrated and fails in production with severe pitfalls.",
    );
    assert!(en_score >= 0.5, "expected strong EN contrast, got {en_score}");

    // Negative ZH: aligned / neutral
    let zh_aligned = intelligence::has_contrast_signal(
        "Rust 的所有权机制让并发编程更可靠。",
        "Rust 的借用检查器帮助开发者编写更稳定的系统代码。",
    );
    assert_eq!(zh_aligned, 0.0);

    // Negative EN: aligned / neutral + substring trap ("button", "attribute")
    let en_aligned = intelligence::has_contrast_signal(
        "The UI button attribute looks clean and useful for desktop apps.",
        "This design pattern is useful and works nicely across screens.",
    );
    assert_eq!(en_aligned, 0.0);
}

#[test]
fn find_contrast_memory_respects_weread_policy_hiding() -> Result<()> {
    let dims = 8;
    let shared_vec = normalize(vec![1.0, 0.2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    let server_vec = shared_vec.clone();
    let server = spawn_mock_embed_server(move |_| server_vec.clone());

    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let fp = enable_local_vector_settings(&state, &server.url, dims)?;
    crate::weread_sync::ensure_weread_tables(&state)?;

    let book_id = "wr_contrast_book";
    let hl_id = "hl_contrast_1";
    let now_ms = chrono::Utc::now().timestamp_millis();
    let thirty_days_ago_ms = now_ms - 30 * 86_400_000;
    let now_sec = chrono::Utc::now().timestamp();

    {
        let db = state.rss_db.lock();
        db.conn().execute(
            "INSERT OR REPLACE INTO weread_books(book_id, title, author, category, note_count, review_count, reading_progress, finish_reading, read_update_time, synced_at)
             VALUES(?1, '技术狂热与冷思考', '陈工', '科技', 3, 1, 80, 0, ?2, ?2)",
            params![book_id, now_sec],
        )?;
        db.insert_highlight(&make_highlight(
            hl_id,
            "weread",
            book_id,
            "技术狂热与冷思考",
            "然而过度追捧自动化代理存在严重误区，忽视边界条件会付出高昂代价和风险。",
            "提醒自己保持怀疑",
            thirty_days_ago_ms,
        ))?;
    }

    let cand = MemoryCandidate {
        source_kind: SourceKind::WeReadHighlight,
        source_id: hl_id.to_string(),
        chunk_key: format!("hl:{hl_id}"),
        tier: 1,
        source_revision: "r1".to_string(),
        title: "技术狂热与冷思考".to_string(),
        snippet: "然而过度追捧自动化代理存在严重误区，忽视边界条件会付出高昂代价和风险。".to_string(),
        embed_text: "技术狂热与冷思考 然而过度追捧自动化代理存在严重误区".to_string(),
        anchor: MemoryAnchor {
            sip_link: Some(format!("sip://open/highlight/{hl_id}")),
            local_book_id: Some(book_id.to_string()),
            author: Some("陈工".to_string()),
            ..Default::default()
        },
        weight: 1.0,
        created_at: thirty_days_ago_ms,
    };

    let epoch = state.vectors.current_policy_epoch();
    state.vectors.store.commit_batch(
        1,
        &fp,
        epoch,
        epoch,
        &[(cand, "hash_contrast_1".to_string(), quantize_unit(&shared_vec))],
    )?;

    let query = "自动化代理非常高效，是提升研发效率的最佳突破，值得全面推荐。";
    let before = intelligence::find_contrast_memory(&state, query, 7, now_ms);
    assert!(
        before.is_some(),
        "expected contrasting WeRead memory before hiding book"
    );
    let mem = before.unwrap();
    assert_eq!(mem.title, "技术狂热与冷思考");
    assert!(mem.sip_link.as_deref().is_some_and(|l| l.starts_with("sip://")));
    assert!(mem.similarity >= 0.52);
    assert!(mem.contrast_score > 0.0);

    // Hide the WeRead book via weread_policy -> find_contrast_memory must return None immediately.
    crate::weread_policy::set(&state, &json!({ "bookId": book_id, "mode": "hidden" }))?;
    let after = intelligence::find_contrast_memory(&state, query, 7, now_ms);
    assert!(
        after.is_none(),
        "expected None after hiding WeRead book via weread_policy"
    );
    Ok(())
}
