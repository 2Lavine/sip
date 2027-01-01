//! [INPUT]: VectorStore personal vector snapshot, ephemeral_embed_cache, providers::embed_texts, and retrieval::retrieve_hybrid.
//! [OUTPUT]: Multi-peak K-Means interest clusters, cross-source semantic deduplication, and bilingual contrast/contradiction radar.
//! [POS]: vector_engine/intelligence.rs Phase 2 vector intelligence layer.
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    EmbedRole, INTERACTIVE_QUERY_TIMEOUT_MS, MemoryPurpose, MemoryQuery, QueryIntent,
};
use super::{providers, retrieval};
use crate::state::SipState;
use chrono::{Local, TimeZone};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const EPHEMERAL_CACHE_CAP: usize = 512;
const MAX_CLUSTER_VECTORS: usize = 512;
const MAX_SCORE_ITEMS: usize = 48;
const MAX_DEDUP_ITEMS: usize = 64;
const KMEANS_ITERS: usize = 10;
const DAY_MS: f64 = 86_400_000.0;

#[derive(Clone, Debug)]
pub struct InterestCentroid {
    pub center: Vec<f32>,
    pub weight: f32,
    pub count: usize,
}

#[derive(Clone, Debug)]
pub struct ContrastMemory {
    pub title: String,
    pub quote: String,
    pub note: String,
    pub date_label: String,
    pub sip_link: Option<String>,
    pub similarity: f32,
    pub contrast_score: f32,
}

fn l2_normalize(v: &[f32]) -> Option<Vec<f32>> {
    if v.is_empty() {
        return None;
    }
    let mut sum_sq = 0.0_f64;
    for &x in v {
        if !x.is_finite() {
            return None;
        }
        let xf = x as f64;
        sum_sq += xf * xf;
    }
    if !sum_sq.is_finite() || sum_sq <= 1e-12 {
        return None;
    }
    let inv = (1.0 / sum_sq.sqrt()) as f32;
    Some(v.iter().map(|&x| x * inv).collect())
}

#[inline]
fn dot_unit(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return 0.0;
    }
    let mut acc = 0.0_f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        acc += x * y;
    }
    if acc.is_finite() { acc } else { 0.0 }
}

fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

struct WeightedVec {
    vec: Vec<f32>,
    weight: f32,
}

fn run_kmeans_pass(items: &[WeightedVec], dims: usize, init_centers: Vec<Vec<f32>>) -> (Vec<Vec<f32>>, Vec<usize>) {
    let k = init_centers.len();
    let mut centers = init_centers;
    let mut assignments = vec![0usize; items.len()];

    for _ in 0..KMEANS_ITERS {
        let mut changed = false;
        for (i, item) in items.iter().enumerate() {
            let mut best_c = 0usize;
            let mut best_sim = f32::NEG_INFINITY;
            for (c_idx, center) in centers.iter().enumerate() {
                let sim = dot_unit(&item.vec, center);
                if sim > best_sim {
                    best_sim = sim;
                    best_c = c_idx;
                }
            }
            if assignments[i] != best_c {
                assignments[i] = best_c;
                changed = true;
            }
        }

        let mut sums = vec![vec![0.0_f64; dims]; k];
        let mut counts = vec![0usize; k];
        for (item, &c_idx) in items.iter().zip(assignments.iter()) {
            counts[c_idx] += 1;
            let w = item.weight as f64;
            for (d, &val) in item.vec.iter().enumerate() {
                sums[c_idx][d] += (val as f64) * w;
            }
        }

        for c_idx in 0..k {
            if counts[c_idx] == 0 {
                continue;
            }
            let norm_sq: f64 = sums[c_idx].iter().map(|v| v * v).sum();
            if norm_sq.is_finite() && norm_sq > 1e-12 {
                let inv = 1.0 / norm_sq.sqrt();
                centers[c_idx] = sums[c_idx].iter().map(|&v| (v * inv) as f32).collect();
            }
        }

        if !changed {
            break;
        }
    }

    (centers, assignments)
}

fn deterministic_kmeans_pp(items: &[WeightedVec], k: usize) -> Vec<Vec<f32>> {
    let mut centers: Vec<Vec<f32>> = Vec::with_capacity(k);
    if items.is_empty() || k == 0 {
        return centers;
    }
    // Highest-weight item first (items are already sorted descending by weight).
    centers.push(items[0].vec.clone());

    while centers.len() < k {
        let mut best_idx: Option<usize> = None;
        let mut best_score = 0.0_f32;
        for (i, item) in items.iter().enumerate() {
            let max_sim = centers
                .iter()
                .map(|c| dot_unit(&item.vec, c))
                .fold(f32::NEG_INFINITY, f32::max);
            let dist = (1.0 - max_sim).max(0.0);
            let score = item.weight * dist;
            if score > best_score {
                best_score = score;
                best_idx = Some(i);
            }
        }
        match best_idx {
            Some(idx) if best_score > 1e-6 => centers.push(items[idx].vec.clone()),
            _ => break,
        }
    }
    centers
}

/// Computes deterministic recency-weighted multi-peak interest centroids using cosine K-Means.
pub fn compute_interest_centroids(
    vectors: &[(&[f32], f32, i64)],
    now_ms: i64,
) -> Vec<InterestCentroid> {
    let mut dims: Option<usize> = None;
    let mut items: Vec<WeightedVec> = Vec::with_capacity(vectors.len().min(MAX_CLUSTER_VECTORS));

    for &(raw_vec, raw_weight, created_at) in vectors {
        let Some(norm_vec) = l2_normalize(raw_vec) else {
            continue;
        };
        match dims {
            None => dims = Some(norm_vec.len()),
            Some(d) if d != norm_vec.len() => continue,
            _ => {}
        }
        let days_ago = (now_ms.saturating_sub(created_at).max(0) as f64) / DAY_MS;
        let base_w = if raw_weight.is_finite() {
            raw_weight.max(0.1) as f64
        } else {
            0.1
        };
        let eff_w = (base_w * (-0.015 * days_ago).exp()) as f32;
        if eff_w.is_finite() && eff_w > 0.0 {
            items.push(WeightedVec {
                vec: norm_vec,
                weight: eff_w,
            });
        }
    }

    let Some(dims) = dims else {
        return Vec::new();
    };
    if items.is_empty() {
        return Vec::new();
    }

    items.sort_by(|a, b| b.weight.total_cmp(&a.weight));
    items.truncate(MAX_CLUSTER_VECTORS);

    let n = items.len();
    let k = if n >= 6 { (n / 12).clamp(2, 6) } else { 1 };
    let mut init_centers = deterministic_kmeans_pp(&items, k);
    let (mut centers, mut assignments) = run_kmeans_pass(&items, dims, init_centers.clone());

    // Split clearly bimodal/multi-peak clusters when k < 6 so distinct orthogonal peaks
    // (e.g., 3 topics × 8 items = 24 items) are not merged into a single average centroid.
    while centers.len() < 6 && n >= 6 {
        let cur_k = centers.len();
        let mut sim_sum = vec![0.0_f64; cur_k];
        let mut counts = vec![0usize; cur_k];
        let mut worst_member: Vec<(f32, Option<usize>)> = vec![(f32::INFINITY, None); cur_k];

        for (i, item) in items.iter().enumerate() {
            let c_idx = assignments[i];
            let sim = dot_unit(&item.vec, &centers[c_idx]);
            sim_sum[c_idx] += sim as f64;
            counts[c_idx] += 1;
            if sim < worst_member[c_idx].0 {
                worst_member[c_idx] = (sim, Some(i));
            }
        }

        let mut split_seed: Option<usize> = None;
        let mut lowest_avg = 0.75_f64;
        for c_idx in 0..cur_k {
            if counts[c_idx] < 4 {
                continue;
            }
            let avg_sim = sim_sum[c_idx] / counts[c_idx] as f64;
            if avg_sim < lowest_avg {
                if let Some(member_idx) = worst_member[c_idx].1 {
                    let max_existing = centers
                        .iter()
                        .map(|c| dot_unit(&items[member_idx].vec, c))
                        .fold(f32::NEG_INFINITY, f32::max);
                    if 1.0 - max_existing > 0.15 {
                        lowest_avg = avg_sim;
                        split_seed = Some(member_idx);
                    }
                }
            }
        }

        let Some(seed_idx) = split_seed else {
            break;
        };
        init_centers = centers;
        init_centers.push(items[seed_idx].vec.clone());
        let (next_centers, next_assignments) = run_kmeans_pass(&items, dims, init_centers);
        centers = next_centers;
        assignments = next_assignments;
    }

    let final_k = centers.len();
    let mut weights = vec![0.0_f32; final_k];
    let mut counts = vec![0usize; final_k];
    for (item, &c_idx) in items.iter().zip(assignments.iter()) {
        weights[c_idx] += item.weight;
        counts[c_idx] += 1;
    }

    let mut out: Vec<InterestCentroid> = centers
        .into_iter()
        .enumerate()
        .filter_map(|(i, center)| {
            if counts[i] == 0 {
                return None;
            }
            Some(InterestCentroid {
                center,
                weight: weights[i],
                count: counts[i],
            })
        })
        .collect();

    out.sort_by(|a, b| {
        b.weight
            .total_cmp(&a.weight)
            .then_with(|| b.count.cmp(&a.count))
    });
    out
}

/// Returns cached multi-peak interest centroids for the active personal vector snapshot.
pub fn get_or_compute_centroids(state: &SipState, now_ms: i64) -> Vec<InterestCentroid> {
    let (fp, chunk_count, vecs) = state.vectors.store.export_personal_vectors(MAX_CLUSTER_VECTORS);
    if fp.is_none() || vecs.is_empty() {
        return Vec::new();
    }
    let epoch = state.vectors.current_policy_epoch();
    {
        let cache = state.vectors.centroid_cache.lock();
        if let Some((ref c_fp, c_epoch, c_count, ref centroids)) = *cache {
            if *c_fp == fp && c_epoch == epoch && c_count == chunk_count {
                return centroids.clone();
            }
        }
    }

    let refs: Vec<(&[f32], f32, i64)> = vecs
        .iter()
        .map(|(v, w, ts)| (v.as_slice(), *w, *ts))
        .collect();
    let centroids = compute_interest_centroids(&refs, now_ms);
    *state.vectors.centroid_cache.lock() = Some((fp, epoch, chunk_count, centroids.clone()));
    centroids
}

fn embed_texts_ephemeral_with_timeout(
    state: &SipState,
    settings: &super::contract::MemoryIndexSettings,
    texts: &[String],
) -> Option<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Some(Vec::new());
    }
    let fut = async {
        tokio::time::timeout(
            Duration::from_millis(INTERACTIVE_QUERY_TIMEOUT_MS),
            providers::embed_texts(state, settings, EmbedRole::Document, texts, None),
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
                // Never block on a current_thread tokio runtime.
                return None;
            }
        }
    };

    match res {
        Ok(Ok(batch)) if batch.vectors.len() == texts.len() => Some(batch.vectors),
        _ => None,
    }
}

fn get_or_embed_ephemeral(
    state: &SipState,
    settings: &super::contract::MemoryIndexSettings,
    fp: &str,
    texts: &[String],
    max_items: usize,
) -> Vec<Option<Vec<f32>>> {
    let limit = texts.len().min(max_items);
    let mut results: Vec<Option<Vec<f32>>> = vec![None; texts.len()];
    let mut missing_keys: Vec<String> = Vec::new();
    let mut missing_texts: Vec<String> = Vec::new();
    let mut missing_pos: HashMap<String, Vec<usize>> = HashMap::new();

    {
        let mut cache = state.vectors.ephemeral_embed_cache.lock();
        let (map, order) = &mut *cache;
        for (idx, text) in texts.iter().take(limit).enumerate() {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = format!("{fp}:{}", sha256_hex(trimmed));
            if let Some(vec) = map.get(&key).cloned() {
                if let Some(pos) = order.iter().position(|k| k == &key) {
                    order.remove(pos);
                }
                order.push_back(key);
                results[idx] = Some(vec);
            } else {
                let slots = missing_pos.entry(key.clone()).or_default();
                if slots.is_empty() {
                    missing_keys.push(key);
                    missing_texts.push(trimmed.to_string());
                }
                slots.push(idx);
            }
        }
    }

    if !missing_texts.is_empty() {
        if let Some(embedded) = embed_texts_ephemeral_with_timeout(state, settings, &missing_texts)
        {
            let mut cache = state.vectors.ephemeral_embed_cache.lock();
            let (map, order) = &mut *cache;
            for (key, raw_vec) in missing_keys.into_iter().zip(embedded.into_iter()) {
                let Some(norm_vec) = l2_normalize(&raw_vec) else {
                    continue;
                };
                if let Some(slots) = missing_pos.get(&key) {
                    for &slot in slots {
                        results[slot] = Some(norm_vec.clone());
                    }
                }
                if let Some(pos) = order.iter().position(|k| k == &key) {
                    order.remove(pos);
                }
                map.insert(key.clone(), norm_vec);
                order.push_back(key);
                while order.len() > EPHEMERAL_CACHE_CAP {
                    if let Some(oldest) = order.pop_front() {
                        map.remove(&oldest);
                    }
                }
            }
        }
    }

    results
}

/// Scores unread/candidate blurbs against the user's multi-peak interest centroids using an
/// ephemeral in-memory LRU cache (never written to `sip-vectors.db`).
pub fn score_candidates_semantic(state: &SipState, items: &[String], now_ms: i64) -> Vec<f32> {
    if items.is_empty() {
        return Vec::new();
    }
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled()
        || (settings.backend.is_cloud() && !settings.allow_cloud_queries)
    {
        return vec![0.0; items.len()];
    }
    let centroids = get_or_compute_centroids(state, now_ms);
    if centroids.is_empty() {
        return vec![0.0; items.len()];
    }
    let fp = providers::compute_fingerprint(&settings);
    let embedded = get_or_embed_ephemeral(state, &settings, &fp, items, MAX_SCORE_ITEMS);

    embedded
        .into_iter()
        .map(|opt_vec| {
            let Some(v) = opt_vec else {
                return 0.0;
            };
            centroids
                .iter()
                .map(|c| dot_unit(&v, &c.center))
                .fold(0.0_f32, f32::max)
                .clamp(0.0, 1.0)
        })
        .collect()
}

/// Greedy keep-first semantic deduplication: returns indices to KEEP, dropping any later index
/// whose cosine similarity to ANY kept representative is `>= threshold`.
pub fn semantic_dedup_indices(vectors: &[Option<&[f32]>], threshold: f32) -> Vec<usize> {
    let mut kept_indices: Vec<usize> = Vec::with_capacity(vectors.len());
    let mut kept_vecs: Vec<Vec<f32>> = Vec::new();

    for (idx, opt_vec) in vectors.iter().enumerate() {
        let Some(norm_vec) = opt_vec.and_then(l2_normalize) else {
            kept_indices.push(idx);
            continue;
        };
        let is_dup = kept_vecs
            .iter()
            .any(|rep| dot_unit(&norm_vec, rep) >= threshold);
        if !is_dup {
            kept_indices.push(idx);
            kept_vecs.push(norm_vec);
        }
    }
    kept_indices
}

/// Returns indices of semantic duplicate briefing candidates to collapse using the ephemeral
/// in-memory cache (800ms timeout; returns empty set when disabled, unavailable, or cloud-blocked).
pub fn dedup_briefing_candidates(
    state: &SipState,
    candidates: &[(String, String)],
    threshold: f32,
) -> HashSet<usize> {
    if candidates.len() <= 1 {
        return HashSet::new();
    }
    let settings = state.rss_read().get_sip_settings().memory_index;
    if !settings.backend.is_enabled()
        || (settings.backend.is_cloud() && !settings.allow_cloud_queries)
    {
        return HashSet::new();
    }
    let texts: Vec<String> = candidates
        .iter()
        .map(|(title, summary)| {
            format!("{} {}", title.trim(), summary.trim())
                .trim()
                .chars()
                .take(240)
                .collect()
        })
        .collect();
    let fp = providers::compute_fingerprint(&settings);
    let embedded = get_or_embed_ephemeral(state, &settings, &fp, &texts, MAX_DEDUP_ITEMS);
    if embedded.iter().all(|v| v.is_none()) {
        return HashSet::new();
    }
    let refs: Vec<Option<&[f32]>> = embedded.iter().map(|v| v.as_deref()).collect();
    let kept: HashSet<usize> = semantic_dedup_indices(&refs, threshold).into_iter().collect();
    (0..candidates.len())
        .filter(|idx| !kept.contains(idx))
        .collect()
}

fn contains_ascii_word(haystack: &str, word: &str) -> bool {
    let bytes = haystack.as_bytes();
    let needle = word.as_bytes();
    let mut start = 0usize;
    while let Some(rel) = haystack[start..].find(word) {
        let pos = start + rel;
        let end = pos + needle.len();
        let left_ok = pos == 0 || !bytes[pos - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = pos + needle.len();
    }
    false
}

fn count_cues(lower: &str, zh_cues: &[&str], en_cues: &[&str]) -> usize {
    let mut hits = 0usize;
    for &cue in zh_cues {
        if lower.contains(cue) {
            hits += 1;
        }
    }
    for &cue in en_cues {
        if contains_ascii_word(lower, cue) {
            hits += 1;
        }
    }
    hits
}

/// Bilingual stance/contrast cue detector combining explicit contrast markers and opposing
/// polarity cues between two texts. Returns `0.0` when no contrast signal exists, else `(0.0, 1.0]`.
pub fn has_contrast_signal(text_a: &str, text_b: &str) -> f32 {
    const STRONG_ZH: &[&str] = &[
        "相反", "误区", "反思", "警惕", "并非", "未必", "过度", "弊端", "代价", "陷阱", "反驳",
        "质疑", "其实不", "恰恰相反",
    ];
    const STRONG_EN: &[&str] = &[
        "contrary",
        "myth",
        "flaw",
        "trap",
        "overrated",
        "pitfall",
        "fails",
        "skeptical",
        "critique",
        "caveat",
        "wrong",
        "disagree",
    ];
    const SOFT_ZH: &[&str] = &["但是", "然而"];
    const SOFT_EN: &[&str] = &["but", "however", "instead", "risk"];

    const POS_ZH: &[&str] = &[
        "值得", "推荐", "高效", "优势", "成功", "有效", "突破", "利好", "看好", "实用", "最佳",
        "正确", "强大", "必须", "提升", "领先", "可靠",
    ];
    const POS_EN: &[&str] = &[
        "great",
        "best",
        "effective",
        "works",
        "success",
        "essential",
        "breakthrough",
        "recommend",
        "bullish",
        "strong",
        "useful",
        "worth",
        "better",
        "win",
        "proven",
        "reliable",
    ];
    const NEG_ZH: &[&str] = &[
        "失败", "泡沫", "风险", "局限", "无效", "亏损", "过时", "危险", "问题", "缺陷", "谨慎",
        "不值", "夸大", "衰退", "昂贵", "糟糕", "不要", "反对",
    ];
    const NEG_EN: &[&str] = &[
        "fail",
        "failed",
        "bubble",
        "risky",
        "limited",
        "ineffective",
        "loss",
        "outdated",
        "dangerous",
        "broken",
        "overhyped",
        "expensive",
        "worse",
        "avoid",
        "against",
        "weak",
        "bad",
        "slow",
        "myth",
        "flaw",
        "wrong",
        "overrated",
        "disagree",
        "skeptical",
    ];

    let a = text_a.to_lowercase();
    let b = text_b.to_lowercase();

    let strong_hits = count_cues(&a, STRONG_ZH, STRONG_EN) + count_cues(&b, STRONG_ZH, STRONG_EN);
    let soft_hits = count_cues(&a, SOFT_ZH, SOFT_EN) + count_cues(&b, SOFT_ZH, SOFT_EN);
    let total_markers = strong_hits + soft_hits;

    let pos_a = count_cues(&a, POS_ZH, POS_EN) > 0;
    let neg_a = count_cues(&a, NEG_ZH, NEG_EN) > 0;
    let pos_b = count_cues(&b, POS_ZH, POS_EN) > 0;
    let neg_b = count_cues(&b, NEG_ZH, NEG_EN) > 0;
    let opposing = (pos_a && neg_b && !neg_a)
        || (neg_a && pos_b && !pos_a)
        || (pos_a && !neg_a && neg_b)
        || (neg_a && !pos_a && pos_b);

    if total_markers == 0 && !opposing {
        return 0.0;
    }

    let score = if opposing {
        0.55 + (total_markers as f32 * 0.12).min(0.45)
    } else if strong_hits >= 1 {
        0.52 + ((total_markers.saturating_sub(1)) as f32 * 0.12).min(0.43)
    } else {
        0.35 + ((soft_hits.saturating_sub(1)) as f32 * 0.15).min(0.35)
    };
    score.clamp(0.0, 1.0)
}

/// Searches authorized personal memories for an older semantically similar item carrying a
/// contrasting stance relative to `query_text`.
pub fn find_contrast_memory(
    state: &SipState,
    query_text: &str,
    min_age_days: i64,
    now_ms: i64,
) -> Option<ContrastMemory> {
    let clean_q = query_text.trim();
    if clean_q.chars().count() < 4 {
        return None;
    }
    if !state.rss_read().get_sip_settings().memory_index.backend.is_enabled() {
        return None;
    }

    let mut mq = MemoryQuery::new(
        clean_q,
        MemoryPurpose::AmbientRecall,
        QueryIntent::AmbientConnect,
    );
    mq.use_symmetric_embed = true;
    mq.limit = 16;
    mq.policy_epoch = state.vectors.current_policy_epoch();

    let hits = retrieval::retrieve_hybrid(state, mq);
    let min_age_ms = min_age_days.max(0).saturating_mul(86_400_000);

    let mut best: Option<(f32, ContrastMemory)> = None;
    for hit in hits {
        if hit.created_at <= 0 || now_ms.saturating_sub(hit.created_at) < min_age_ms {
            continue;
        }
        let sim = hit.dense_score.unwrap_or(0.0);
        if sim < 0.52 {
            continue;
        }
        let contrast = has_contrast_signal(clean_q, &hit.snippet);
        if contrast <= 0.0 {
            continue;
        }
        let rank_score = sim * contrast;
        let replace = best
            .as_ref()
            .is_none_or(|(best_score, _)| rank_score > *best_score);
        if replace {
            let days_ago = now_ms.saturating_sub(hit.created_at) / 86_400_000;
            let date_str = Local
                .timestamp_millis_opt(hit.created_at)
                .single()
                .map(|dt| dt.format("%Y-%m-%d").to_string())
                .unwrap_or_default();
            let date_label = if date_str.is_empty() {
                format!("{days_ago} 天前")
            } else {
                format!("{days_ago} 天前（{date_str}）")
            };
            let link = retrieval::format_hit_sip_link(&hit);
            best = Some((
                rank_score,
                ContrastMemory {
                    title: if hit.title.trim().is_empty() {
                        "旧读物".to_string()
                    } else {
                        hit.title.trim().to_string()
                    },
                    quote: hit.snippet.trim().to_string(),
                    note: String::new(),
                    date_label,
                    sip_link: (!link.is_empty()).then_some(link),
                    similarity: sim,
                    contrast_score: contrast,
                },
            ));
        }
    }

    best.map(|(_, mem)| mem)
}
