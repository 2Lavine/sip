//! [INPUT]: contract 类型、rusqlite WAL 连接池与内存量化快照。
//! [OUTPUT]: 独立 sip-vectors.db 存储、PM-003 严格 rowid 同步 FTS5、i8 量化与连续内存 VectorSnapshot 扫描。
//! [POS]: vector_engine/store.rs 核心存储层。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{
    MemoryAnchor, MemoryCandidate, MemoryHit, QuantizedVector, SourceKind,
    normalize_weread_book_id,
};
use anyhow::{Result, anyhow};
use parking_lot::{Mutex, RwLock};
use rusqlite::{Connection, OpenFlags, params, params_from_iter};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub const VECTORS_DB_FILENAME: &str = "sip-vectors.db";

const META_POLICY_EPOCH: &str = "policy_epoch";
const META_ACTIVE_FINGERPRINT: &str = "active_fingerprint";
const META_ACTIVE_GENERATION: &str = "active_generation";
const META_LAST_INDEXED_AT: &str = "last_indexed_at";

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS memory_chunks (
  id INTEGER PRIMARY KEY,
  generation INTEGER NOT NULL,
  model_fingerprint TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  chunk_key TEXT NOT NULL,
  tier INTEGER NOT NULL,
  source_revision TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  snippet TEXT NOT NULL,
  anchor_json TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(generation, source_kind, source_id, chunk_key)
);
CREATE INDEX IF NOT EXISTS idx_memory_chunks_source ON memory_chunks(source_kind, source_id);
CREATE INDEX IF NOT EXISTS idx_memory_chunks_fp ON memory_chunks(generation, model_fingerprint);
CREATE TABLE IF NOT EXISTS memory_vectors (
  model_fingerprint TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  scale REAL NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY(model_fingerprint, content_hash)
) WITHOUT ROWID;
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  title, snippet, content='memory_chunks', content_rowid='id', tokenize='trigram'
);
CREATE TABLE IF NOT EXISTS memory_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

#[derive(Clone, Debug)]
pub struct SnapshotRow {
    pub id: i64,
    pub source_kind: u8,
    pub source_id: String,
    pub tier: u8,
    pub weight: f32,
    pub created_at: i64,
}

#[derive(Clone, Debug, Default)]
pub struct VectorSnapshot {
    pub fingerprint: Option<String>,
    pub generation: u64,
    pub dimensions: usize,
    pub vectors: Vec<i8>,
    pub scales: Vec<f32>,
    pub rows: Vec<SnapshotRow>,
}

struct StoreInner {
    db_path: PathBuf,
    writer: Mutex<Connection>,
    reader: Mutex<Connection>,
}

pub struct VectorStore {
    inner: Option<StoreInner>,
    snapshot: Arc<RwLock<VectorSnapshot>>,
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn configure_connection(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA busy_timeout=5000;
         PRAGMA foreign_keys=OFF;",
    )?;
    Ok(())
}

pub fn l2_normalize_and_truncate(
    raw: &[f32],
    target_dims: usize,
    allow_truncate: bool,
) -> Result<Vec<f32>> {
    if raw.is_empty() {
        return Err(anyhow!("embedding vector is empty"));
    }
    if raw.iter().any(|v| !v.is_finite()) {
        return Err(anyhow!("embedding vector contains NaN or Inf"));
    }
    let slice = if allow_truncate && target_dims > 0 && raw.len() > target_dims {
        &raw[..target_dims]
    } else if target_dims > 0 && raw.len() != target_dims {
        return Err(anyhow!(
            "embedding dimension mismatch: got {}, expected {}",
            raw.len(),
            target_dims
        ));
    } else {
        raw
    };
    let mut sum_sq = 0.0f64;
    for &v in slice {
        let vf = v as f64;
        sum_sq += vf * vf;
    }
    let norm = sum_sq.sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return Err(anyhow!("embedding vector has zero norm"));
    }
    let inv = (1.0 / norm) as f32;
    Ok(slice.iter().map(|&v| v * inv).collect())
}

pub fn quantize_i8(norm_vec: &[f32]) -> Result<QuantizedVector> {
    if norm_vec.is_empty() {
        return Err(anyhow!("cannot quantize empty vector"));
    }
    if norm_vec.iter().any(|v| !v.is_finite()) {
        return Err(anyhow!("cannot quantize vector with NaN or Inf"));
    }
    let max_abs = norm_vec
        .iter()
        .fold(0.0f32, |acc, &v| acc.max(v.abs()));
    if !max_abs.is_finite() || max_abs <= 1e-12 {
        return Err(anyhow!("cannot quantize zero-norm vector"));
    }
    let scale = max_abs / 127.0;
    let inv = 1.0 / scale;
    let data = norm_vec
        .iter()
        .map(|&v| (v * inv).round().clamp(-127.0, 127.0) as i8)
        .collect();
    Ok(QuantizedVector {
        dimensions: norm_vec.len(),
        scale,
        data,
    })
}

pub fn dequantize_i8(q: &[i8], scale: f32) -> Vec<f32> {
    q.iter().map(|&v| (v as f32) * scale).collect()
}

#[inline]
pub fn dot_i8(query: &[f32], q: &[i8], scale: f32) -> f32 {
    if query.len() != q.len() || !scale.is_finite() {
        return 0.0;
    }
    let mut acc = 0.0f32;
    for (&a, &b) in query.iter().zip(q.iter()) {
        acc += a * (b as f32);
    }
    acc * scale
}

fn i8_slice_to_bytes(data: &[i8]) -> Vec<u8> {
    data.iter().map(|&v| v as u8).collect()
}

fn bytes_to_i8_vec(bytes: &[u8]) -> Vec<i8> {
    bytes.iter().map(|&b| b as i8).collect()
}

fn delete_chunk_by_id_tx(tx: &rusqlite::Transaction<'_>, id: i64, title: &str, snippet: &str) -> Result<()> {
    // PM-003: always remove from external-content FTS5 strictly by integer rowid BEFORE deleting row.
    tx.execute(
        "INSERT INTO memory_fts(memory_fts, rowid, title, snippet) VALUES('delete', ?1, ?2, ?3)",
        params![id, title, snippet],
    )?;
    tx.execute("DELETE FROM memory_chunks WHERE id = ?1", params![id])?;
    Ok(())
}

fn escape_like_pattern(term: &str) -> String {
    let mut out = String::with_capacity(term.len() + 4);
    for ch in term.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn escape_fts_phrase(term: &str) -> String {
    let mut out = String::with_capacity(term.len() + 2);
    out.push('"');
    for ch in term.chars() {
        if ch == '"' {
            out.push('"');
            out.push('"');
        } else {
            out.push(ch);
        }
    }
    out.push('"');
    out
}

impl VectorStore {
    pub fn open_or_empty(data_dir: &Path) -> Self {
        let store = match Self::try_open(data_dir) {
            Ok(s) => s,
            Err(_) => Self {
                inner: None,
                snapshot: Arc::new(RwLock::new(VectorSnapshot::default())),
            },
        };
        let _ = store.refresh_snapshot();
        store
    }

    fn try_open(data_dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(data_dir)?;
        let db_path = data_dir.join(VECTORS_DB_FILENAME);
        let writer = Connection::open(&db_path)?;
        configure_connection(&writer)?;
        writer.execute_batch(SCHEMA_SQL)?;
        let reader = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let _ = reader.execute_batch("PRAGMA busy_timeout=5000;");
        Ok(Self {
            inner: Some(StoreInner {
                db_path,
                writer: Mutex::new(writer),
                reader: Mutex::new(reader),
            }),
            snapshot: Arc::new(RwLock::new(VectorSnapshot::default())),
        })
    }

    pub fn is_available(&self) -> bool {
        self.inner.is_some()
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.inner.as_ref().map(|i| i.db_path.as_path())
    }

    pub fn snapshot(&self) -> Arc<RwLock<VectorSnapshot>> {
        self.snapshot.clone()
    }

    pub fn snapshot_stats(&self) -> (Option<String>, u64, usize, usize) {
        let snap = self.snapshot.read();
        (
            snap.fingerprint.clone(),
            snap.generation,
            snap.dimensions,
            snap.rows.len(),
        )
    }

    pub fn get_meta(&self, key: &str) -> Option<String> {
        let inner = self.inner.as_ref()?;
        let conn = inner.reader.lock();
        conn.query_row(
            "SELECT value FROM memory_meta WHERE key = ?1",
            params![key],
            |r| r.get::<_, String>(0),
        )
        .ok()
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(());
        };
        let conn = inner.writer.lock();
        conn.execute(
            "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn read_policy_epoch(&self) -> u64 {
        self.get_meta(META_POLICY_EPOCH)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    }

    pub fn write_policy_epoch(&self, epoch: u64) -> Result<()> {
        self.set_meta(META_POLICY_EPOCH, &epoch.to_string())
    }

    pub fn active_fingerprint(&self) -> Option<String> {
        self.get_meta(META_ACTIVE_FINGERPRINT)
            .filter(|s| !s.trim().is_empty())
    }

    /// Exports dequantized personal vectors (excluding `AssistantQa`) from the active in-memory
    /// snapshot for multi-peak K-Means interest clustering.
    pub fn export_personal_vectors(
        &self,
        max_items: usize,
    ) -> (Option<String>, usize, Vec<(Vec<f32>, f32, i64)>) {
        let snap = self.snapshot.read();
        let fp = snap.fingerprint.clone();
        let total = snap.rows.len();
        let dims = snap.dimensions;
        if fp.is_none() || dims == 0 || total == 0 || max_items == 0 {
            return (fp, total, Vec::new());
        }
        let assistant_code = SourceKind::AssistantQa.to_u8();
        let mut indices: Vec<usize> = snap
            .rows
            .iter()
            .enumerate()
            .filter(|(_, r)| r.source_kind != assistant_code)
            .map(|(i, _)| i)
            .collect();
        indices.sort_by(|&a, &b| {
            let ra = &snap.rows[a];
            let rb = &snap.rows[b];
            rb.created_at
                .cmp(&ra.created_at)
                .then_with(|| rb.weight.total_cmp(&ra.weight))
        });
        indices.truncate(max_items);
        let mut out = Vec::with_capacity(indices.len());
        for idx in indices {
            let start = idx * dims;
            let end = start + dims;
            if end > snap.vectors.len() || idx >= snap.scales.len() {
                continue;
            }
            let scale = snap.scales[idx];
            let vec_f32: Vec<f32> = snap.vectors[start..end]
                .iter()
                .map(|&q| q as f32 * scale)
                .collect();
            let row = &snap.rows[idx];
            out.push((vec_f32, row.weight, row.created_at));
        }
        (fp, total, out)
    }

    pub fn active_generation(&self) -> u64 {
        self.get_meta(META_ACTIVE_GENERATION)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    }

    pub fn last_indexed_at(&self) -> Option<i64> {
        self.get_meta(META_LAST_INDEXED_AT)
            .and_then(|s| s.parse::<i64>().ok())
    }

    pub fn set_active_generation(&self, generation: u64, fingerprint: &str) -> Result<()> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(());
        };
        {
            let conn = inner.writer.lock();
            conn.execute(
                "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_ACTIVE_GENERATION, generation.to_string()],
            )?;
            conn.execute(
                "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_ACTIVE_FINGERPRINT, fingerprint],
            )?;
        }
        self.refresh_snapshot()
    }

    pub fn refresh_snapshot(&self) -> Result<()> {
        let Some(inner) = self.inner.as_ref() else {
            *self.snapshot.write() = VectorSnapshot::default();
            return Ok(());
        };
        let (fp, generation) = {
            let conn = inner.reader.lock();
            let fp = conn
                .query_row(
                    "SELECT value FROM memory_meta WHERE key = ?1",
                    params![META_ACTIVE_FINGERPRINT],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .filter(|s| !s.trim().is_empty());
            let generation = conn
                .query_row(
                    "SELECT value FROM memory_meta WHERE key = ?1",
                    params![META_ACTIVE_GENERATION],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            (fp, generation)
        };

        let Some(active_fp) = fp else {
            *self.snapshot.write() = VectorSnapshot::default();
            return Ok(());
        };

        let mut next = VectorSnapshot {
            fingerprint: Some(active_fp.clone()),
            generation,
            dimensions: 0,
            vectors: Vec::new(),
            scales: Vec::new(),
            rows: Vec::new(),
        };

        {
            let conn = inner.reader.lock();
            let mut stmt = conn.prepare(
                "SELECT c.id, c.source_kind, c.source_id, c.tier, c.weight, c.created_at,
                        v.dimensions, v.scale, v.vector
                 FROM memory_chunks c
                 JOIN memory_vectors v
                   ON v.model_fingerprint = c.model_fingerprint
                  AND v.content_hash = c.content_hash
                 WHERE c.generation = ?1 AND c.model_fingerprint = ?2
                 ORDER BY c.id ASC",
            )?;
            let mut rows = stmt.query(params![generation as i64, active_fp])?;
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                let kind_str: String = row.get(1)?;
                let Some(kind) = SourceKind::from_str_code(&kind_str) else {
                    continue;
                };
                let source_id: String = row.get(2)?;
                let tier: i64 = row.get(3)?;
                let weight: f64 = row.get(4)?;
                let created_at: i64 = row.get(5)?;
                let dims: i64 = row.get(6)?;
                let scale: f64 = row.get(7)?;
                let blob: Vec<u8> = row.get(8)?;
                if dims <= 0 || blob.len() != dims as usize || !scale.is_finite() {
                    continue;
                }
                let dims_u = dims as usize;
                if next.dimensions == 0 {
                    next.dimensions = dims_u;
                } else if next.dimensions != dims_u {
                    // Never mix mismatched vector dimensions in the flat arena.
                    continue;
                }
                next.vectors.extend(bytes_to_i8_vec(&blob));
                next.scales.push(scale as f32);
                next.rows.push(SnapshotRow {
                    id,
                    source_kind: kind.to_u8(),
                    source_id,
                    tier: tier.clamp(0, 255) as u8,
                    weight: weight as f32,
                    created_at,
                });
            }
        }

        *self.snapshot.write() = next;
        Ok(())
    }

    pub fn commit_batch(
        &self,
        generation: u64,
        fingerprint: &str,
        expected_policy_epoch: u64,
        current_policy_epoch: u64,
        items: &[(MemoryCandidate, String, QuantizedVector)],
    ) -> Result<usize> {
        if expected_policy_epoch != current_policy_epoch {
            return Ok(0);
        }
        if fingerprint.trim().is_empty() || items.is_empty() {
            return Ok(0);
        }
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        for (_, content_hash, qv) in items {
            if content_hash.trim().is_empty() {
                return Err(anyhow!("content_hash must not be empty"));
            }
            if qv.dimensions == 0 || qv.data.len() != qv.dimensions || !qv.scale.is_finite() {
                return Err(anyhow!("invalid quantized vector in commit_batch"));
            }
        }

        let ts = now_unix_ms();
        let written = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;

            // Re-check persisted epoch inside the write transaction to prevent stale races.
            let persisted_epoch = tx
                .query_row(
                    "SELECT value FROM memory_meta WHERE key = ?1",
                    params![META_POLICY_EPOCH],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            if persisted_epoch > expected_policy_epoch {
                return Ok(0);
            }

            let mut count = 0usize;
            for (cand, content_hash, qv) in items {
                let kind_code = cand.source_kind.as_str();
                // PM-003: remove existing chunk from FTS5 by integer rowid before deleting.
                let existing: Option<(i64, String, String)> = tx
                    .query_row(
                        "SELECT id, title, snippet FROM memory_chunks
                         WHERE generation = ?1 AND source_kind = ?2 AND source_id = ?3 AND chunk_key = ?4",
                        params![generation as i64, kind_code, cand.source_id, cand.chunk_key],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .ok();
                if let Some((old_id, old_title, old_snippet)) = existing {
                    delete_chunk_by_id_tx(&tx, old_id, &old_title, &old_snippet)?;
                }

                let anchor_json = serde_json::to_string(&cand.anchor)
                    .unwrap_or_else(|_| "{}".to_string());
                let created_at = if cand.created_at > 0 { cand.created_at } else { ts };

                tx.execute(
                    "INSERT INTO memory_chunks(
                       generation, model_fingerprint, source_kind, source_id, chunk_key,
                       tier, source_revision, content_hash, title, snippet, anchor_json,
                       weight, created_at, updated_at
                     ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        generation as i64,
                        fingerprint,
                        kind_code,
                        cand.source_id,
                        cand.chunk_key,
                        cand.tier as i64,
                        cand.source_revision,
                        content_hash,
                        cand.title,
                        cand.snippet,
                        anchor_json,
                        cand.weight as f64,
                        created_at,
                        ts,
                    ],
                )?;
                let rowid = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO memory_fts(rowid, title, snippet) VALUES(?1, ?2, ?3)",
                    params![rowid, cand.title, cand.snippet],
                )?;

                let blob = i8_slice_to_bytes(&qv.data);
                tx.execute(
                    "INSERT OR IGNORE INTO memory_vectors(
                       model_fingerprint, content_hash, dimensions, scale, vector
                     ) VALUES(?1, ?2, ?3, ?4, ?5)",
                    params![
                        fingerprint,
                        content_hash,
                        qv.dimensions as i64,
                        qv.scale as f64,
                        blob,
                    ],
                )?;
                count += 1;
            }

            tx.execute(
                "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_ACTIVE_FINGERPRINT, fingerprint],
            )?;
            tx.execute(
                "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_ACTIVE_GENERATION, generation.to_string()],
            )?;
            tx.execute(
                "INSERT INTO memory_meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![META_LAST_INDEXED_AT, ts.to_string()],
            )?;

            tx.commit()?;
            count
        };

        self.refresh_snapshot()?;
        Ok(written)
    }

    pub fn has_content_hash(
        &self,
        fingerprint: &str,
        source_kind: SourceKind,
        source_id: &str,
        chunk_key: &str,
        content_hash: &str,
        source_revision: &str,
    ) -> bool {
        let Some(inner) = self.inner.as_ref() else {
            return false;
        };
        let conn = inner.reader.lock();
        conn.query_row(
            "SELECT 1 FROM memory_chunks c
             JOIN memory_vectors v
               ON v.model_fingerprint = c.model_fingerprint
              AND v.content_hash = c.content_hash
             WHERE c.model_fingerprint = ?1
               AND c.source_kind = ?2
               AND c.source_id = ?3
               AND c.chunk_key = ?4
               AND c.content_hash = ?5
               AND c.source_revision = ?6
             LIMIT 1",
            params![
                fingerprint,
                source_kind.as_str(),
                source_id,
                chunk_key,
                content_hash,
                source_revision,
            ],
            |_| Ok(()),
        )
        .is_ok()
    }

    pub fn remove_stale_chunks_for_source(
        &self,
        source_kind: SourceKind,
        source_id: &str,
        keep_keys: &[String],
    ) -> Result<usize> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        let keep: HashSet<&str> = keep_keys.iter().map(|s| s.as_str()).collect();
        let removed = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;
            let to_delete: Vec<(i64, String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, chunk_key, title, snippet FROM memory_chunks
                     WHERE source_kind = ?1 AND source_id = ?2",
                )?;
                let mut rows = stmt.query(params![source_kind.as_str(), source_id])?;
                let mut out = Vec::new();
                while let Some(r) = rows.next()? {
                    let id: i64 = r.get(0)?;
                    let ck: String = r.get(1)?;
                    if !keep.contains(ck.as_str()) {
                        let title: String = r.get(2)?;
                        let snippet: String = r.get(3)?;
                        out.push((id, title, snippet));
                    }
                }
                out
            };
            let count = to_delete.len();
            for (id, title, snippet) in to_delete {
                delete_chunk_by_id_tx(&tx, id, &title, &snippet)?;
            }
            tx.commit()?;
            count
        };
        if removed > 0 {
            self.refresh_snapshot()?;
        }
        Ok(removed)
    }

    pub fn list_source_ids(&self, source_kind: SourceKind) -> Vec<String> {
        let Some(inner) = self.inner.as_ref() else {
            return Vec::new();
        };
        let conn = inner.reader.lock();
        let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT source_id FROM memory_chunks WHERE source_kind = ?1",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![source_kind.as_str()], |r| r.get::<_, String>(0))
        else {
            return Vec::new();
        };
        rows.filter_map(|r| r.ok()).collect()
    }

    pub fn invalidate_source(&self, kind: SourceKind, source_id: &str) -> Result<usize> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        let removed = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;
            let to_delete: Vec<(i64, String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, title, snippet FROM memory_chunks
                     WHERE source_kind = ?1 AND source_id = ?2",
                )?;
                let rows = stmt.query_map(params![kind.as_str(), source_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let count = to_delete.len();
            for (id, title, snippet) in to_delete {
                delete_chunk_by_id_tx(&tx, id, &title, &snippet)?;
            }
            tx.commit()?;
            count
        };
        if removed > 0 {
            self.refresh_snapshot()?;
        }
        Ok(removed)
    }

    pub fn invalidate_scope(&self, kind: SourceKind) -> Result<usize> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        let removed = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;
            let to_delete: Vec<(i64, String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, title, snippet FROM memory_chunks WHERE source_kind = ?1",
                )?;
                let rows = stmt.query_map(params![kind.as_str()], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let count = to_delete.len();
            for (id, title, snippet) in to_delete {
                delete_chunk_by_id_tx(&tx, id, &title, &snippet)?;
            }
            tx.commit()?;
            count
        };
        if removed > 0 {
            self.refresh_snapshot()?;
        }
        Ok(removed)
    }

    pub fn invalidate_weread_book(&self, book_id: &str) -> Result<usize> {
        let bare = normalize_weread_book_id(book_id);
        if bare.is_empty() {
            return Ok(0);
        }
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        let with_weread = format!("weread:{bare}");
        let with_rev = format!("weread_rev:{bare}");
        let with_weread_prefix = format!("{}:%", escape_like_pattern(&with_weread));
        let with_rev_prefix = format!("{}:%", escape_like_pattern(&with_rev));

        let removed = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;
            let to_delete: Vec<(i64, String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, title, snippet FROM memory_chunks
                     WHERE source_id IN (?1, ?2, ?3)
                        OR (source_kind IN ('weread_highlight', 'weread_book')
                            AND (source_id LIKE ?4 ESCAPE '\\' OR source_id LIKE ?5 ESCAPE '\\'))",
                )?;
                let rows = stmt.query_map(
                    params![bare, with_weread, with_rev, with_weread_prefix, with_rev_prefix],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let count = to_delete.len();
            for (id, title, snippet) in to_delete {
                delete_chunk_by_id_tx(&tx, id, &title, &snippet)?;
            }
            tx.commit()?;
            count
        };
        if removed > 0 {
            self.refresh_snapshot()?;
        }
        Ok(removed)
    }

    pub fn clear_all(&self) -> Result<usize> {
        let Some(inner) = self.inner.as_ref() else {
            *self.snapshot.write() = VectorSnapshot::default();
            return Ok(0);
        };
        let removed = {
            let mut conn = inner.writer.lock();
            let tx = conn.transaction()?;
            let count: i64 = tx
                .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
                .unwrap_or(0);
            // PM-003: clear external-content FTS5 via delete-all before clearing content table.
            tx.execute("INSERT INTO memory_fts(memory_fts) VALUES('delete-all')", [])?;
            tx.execute("DELETE FROM memory_chunks", [])?;
            tx.execute("DELETE FROM memory_vectors", [])?;
            tx.execute(
                "DELETE FROM memory_meta WHERE key IN (?1, ?2, ?3)",
                params![META_ACTIVE_FINGERPRINT, META_ACTIVE_GENERATION, META_LAST_INDEXED_AT],
            )?;
            tx.commit()?;
            count.max(0) as usize
        };
        *self.snapshot.write() = VectorSnapshot::default();
        Ok(removed)
    }

    pub fn gc_orphan_vectors(&self) -> Result<usize> {
        let Some(inner) = self.inner.as_ref() else {
            return Ok(0);
        };
        let conn = inner.writer.lock();
        let deleted = conn.execute(
            "DELETE FROM memory_vectors
             WHERE NOT EXISTS (
               SELECT 1 FROM memory_chunks c
               WHERE c.model_fingerprint = memory_vectors.model_fingerprint
                 AND c.content_hash = memory_vectors.content_hash
             )",
            [],
        )?;
        Ok(deleted)
    }

    pub fn counts_by_kind(&self) -> BTreeMap<String, usize> {
        let mut map = BTreeMap::new();
        let Some(inner) = self.inner.as_ref() else {
            return map;
        };
        let conn = inner.reader.lock();
        let active_gen = conn
            .query_row(
                "SELECT value FROM memory_meta WHERE key = ?1",
                params![META_ACTIVE_GENERATION],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| s.parse::<i64>().ok());
        let active_fp = conn
            .query_row(
                "SELECT value FROM memory_meta WHERE key = ?1",
                params![META_ACTIVE_FINGERPRINT],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .filter(|s| !s.trim().is_empty());

        let (Some(active_generation), Some(fp)) = (active_gen, active_fp) else {
            return map;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT source_kind, COUNT(*) FROM memory_chunks
             WHERE generation = ?1 AND model_fingerprint = ?2
             GROUP BY source_kind",
        ) else {
            return map;
        };
        if let Ok(rows) = stmt.query_map(params![active_generation, fp], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for r in rows.flatten() {
                if r.1 > 0 {
                    map.insert(r.0, r.1 as usize);
                }
            }
        }
        map
    }

    pub fn database_bytes(&self) -> u64 {
        let Some(inner) = self.inner.as_ref() else {
            return 0;
        };
        let mut total = 0u64;
        for suffix in ["", "-wal", "-shm"] {
            let p = if suffix.is_empty() {
                inner.db_path.clone()
            } else {
                let mut os = inner.db_path.as_os_str().to_os_string();
                os.push(suffix);
                PathBuf::from(os)
            };
            if let Ok(meta) = std::fs::metadata(p) {
                total = total.saturating_add(meta.len());
            }
        }
        total
    }

    pub fn search_dense(
        &self,
        query_vec: &[f32],
        fingerprint: &str,
        allowed_kinds: &[SourceKind],
        exclude_source_id: Option<&str>,
        limit: usize,
    ) -> Vec<(i64, f32)> {
        if limit == 0 || fingerprint.trim().is_empty() || query_vec.is_empty() {
            return Vec::new();
        }
        if query_vec.iter().any(|v| !v.is_finite()) {
            return Vec::new();
        }
        let snap = self.snapshot.read();
        // Strict fingerprint isolation: NEVER mix vectors from different fingerprints.
        if snap.fingerprint.as_deref() != Some(fingerprint) {
            return Vec::new();
        }
        let dims = snap.dimensions;
        if dims == 0 || query_vec.len() != dims || snap.rows.is_empty() {
            return Vec::new();
        }

        let mut allowed_mask = 0u16;
        let filter_kinds = !allowed_kinds.is_empty();
        if filter_kinds {
            for &k in allowed_kinds {
                allowed_mask |= 1u16 << (k.to_u8() as u16);
            }
        }

        let mut top: Vec<(i64, f32)> = Vec::with_capacity(limit.min(snap.rows.len()) + 1);
        for (idx, row) in snap.rows.iter().enumerate() {
            if filter_kinds && (allowed_mask & (1u16 << (row.source_kind as u16))) == 0 {
                continue;
            }
            if let Some(ex) = exclude_source_id {
                if row.source_id == ex {
                    continue;
                }
            }
            let start = idx * dims;
            let end = start + dims;
            let Some(vec_slice) = snap.vectors.get(start..end) else {
                break;
            };
            let Some(&scale) = snap.scales.get(idx) else {
                break;
            };
            let score = dot_i8(query_vec, vec_slice, scale);
            if !score.is_finite() {
                continue;
            }
            if top.len() < limit {
                let pos = top.partition_point(|&(id, s)| {
                    s > score || (s == score && id < row.id)
                });
                top.insert(pos, (row.id, score));
            } else if let Some(&(last_id, last_score)) = top.last() {
                if score > last_score || (score == last_score && row.id < last_id) {
                    let pos = top.partition_point(|&(id, s)| {
                        s > score || (s == score && id < row.id)
                    });
                    top.insert(pos, (row.id, score));
                    top.pop();
                }
            }
        }
        top
    }

    pub fn search_fts(&self, query: &str, limit: usize) -> Vec<(i64, f64)> {
        if limit == 0 {
            return Vec::new();
        }
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let Some(inner) = self.inner.as_ref() else {
            return Vec::new();
        };
        let terms: Vec<&str> = trimmed.split_whitespace().filter(|t| !t.is_empty()).collect();
        if terms.is_empty() {
            return Vec::new();
        }
        let all_trigram_ready = terms.iter().all(|t| t.chars().count() >= 3);
        let conn = inner.reader.lock();

        if all_trigram_ready {
            let match_expr = terms
                .iter()
                .map(|t| escape_fts_phrase(t))
                .collect::<Vec<_>>()
                .join(" ");
            let sql = "SELECT c.id, bm25(memory_fts) AS score
                       FROM memory_fts
                       JOIN memory_chunks c ON c.id = memory_fts.rowid
                       WHERE memory_fts MATCH ?1
                       ORDER BY score ASC, c.id ASC
                       LIMIT ?2";
            if let Ok(mut stmt) = conn.prepare(sql) {
                if let Ok(rows) = stmt.query_map(params![match_expr, limit as i64], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
                }) {
                    let res: Vec<(i64, f64)> = rows.flatten().collect();
                    if !res.is_empty() {
                        return res;
                    }
                }
            }
        }

        // Safe parameterized LIKE fallback for 1–2 char CJK/short terms (or empty FTS fallback).
        let like_pattern = format!("%{}%", escape_like_pattern(trimmed));
        let sql = "SELECT id,
                          CASE WHEN title LIKE ?1 ESCAPE '\\' THEN -2.0 ELSE -1.0 END AS score
                   FROM memory_chunks
                   WHERE title LIKE ?1 ESCAPE '\\' OR snippet LIKE ?1 ESCAPE '\\'
                   ORDER BY score ASC, updated_at DESC, id ASC
                   LIMIT ?2";
        let Ok(mut stmt) = conn.prepare(sql) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![like_pattern, limit as i64], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
        }) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    pub fn hydrate_hits(&self, ids: &[i64]) -> Vec<MemoryHit> {
        if ids.is_empty() {
            return Vec::new();
        }
        let Some(inner) = self.inner.as_ref() else {
            return Vec::new();
        };
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT id, source_kind, source_id, chunk_key, source_revision,
                    title, snippet, anchor_json, weight, created_at
             FROM memory_chunks
             WHERE id IN ({placeholders})"
        );
        let conn = inner.reader.lock();
        let Ok(mut stmt) = conn.prepare(&sql) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params_from_iter(ids.iter().copied()), |r| {
            let id: i64 = r.get(0)?;
            let kind_code: String = r.get(1)?;
            let source_id: String = r.get(2)?;
            let chunk_key: String = r.get(3)?;
            let source_revision: String = r.get(4)?;
            let title: String = r.get(5)?;
            let snippet: String = r.get(6)?;
            let anchor_json: String = r.get(7)?;
            let weight: f64 = r.get(8)?;
            let created_at: i64 = r.get(9)?;
            Ok((
                id,
                kind_code,
                source_id,
                chunk_key,
                source_revision,
                title,
                snippet,
                anchor_json,
                weight as f32,
                created_at,
            ))
        }) else {
            return Vec::new();
        };

        let mut by_id: HashMap<i64, MemoryHit> = HashMap::with_capacity(ids.len());
        for row in rows.flatten() {
            let Some(kind) = SourceKind::from_str_code(&row.1) else {
                continue;
            };
            let anchor: MemoryAnchor =
                serde_json::from_str(&row.7).unwrap_or_default();
            by_id.insert(
                row.0,
                MemoryHit {
                    chunk_id: row.0,
                    source_kind: kind,
                    source_id: row.2,
                    chunk_key: row.3,
                    source_revision: row.4,
                    title: row.5,
                    snippet: row.6,
                    anchor,
                    weight: row.8,
                    created_at: row.9,
                    dense_score: None,
                    dense_rank: None,
                    lexical_rank: None,
                    rrf_score: 0.0,
                },
            );
        }

        ids.iter()
            .filter_map(|id| by_id.remove(id))
            .collect()
    }
}
