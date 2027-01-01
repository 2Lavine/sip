//! [INPUT]: contract 与 desktop_process，按需拉取 Qwen3-Embedding GGUF 并管理本机 llama-server 子进程。
//! [OUTPUT]: ManagedLlamaRuntime（含 running_pid 与 macOS Homebrew 运行时回退）、LocalMlCoordinator、模型下载校验/清理及安全同目录 symlink 解压辅助函数。
//! [POS]: vector_engine/llama_runtime.rs 本机受管推理运行时。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{MANAGED_MODEL_BYTES_Q8, MANAGED_MODEL_FILE_Q8, MANAGED_MODEL_SHA256_Q8};
use super::store::l2_normalize_and_truncate;
use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const MANAGED_MODEL_URL_HF: &str =
    "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf";
pub const MANAGED_MODEL_URL_MIRROR: &str =
    "https://hf-mirror.com/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf";

const IDLE_REAP_MS: u64 = 90_000;
const HEALTH_POLL_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(150);

static KEY_COUNTER: AtomicU64 = AtomicU64::new(1);

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn managed_embedding_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("engines").join("embedding")
}

pub fn model_filename_for_quant(_quant: &str) -> &'static str {
    MANAGED_MODEL_FILE_Q8
}

pub fn runtime_binary_name() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

pub fn is_safe_same_dir_symlink(target: &Path) -> bool {
    let raw = target.to_string_lossy();
    if raw.is_empty() || raw.contains('/') || raw.contains('\\') || raw.contains('\0') {
        return false;
    }
    let mut comps = target.components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

fn is_safe_relative_archive_path(path: &Path) -> bool {
    let mut has_normal = false;
    for comp in path.components() {
        match comp {
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    has_normal
}

/// Extracts a `.tar.gz` archive into `dest_dir`, allowing ONLY same-directory relative symlinks
/// (such as `libllama.dylib -> libllama.0.dylib`) and rejecting path traversal or absolute symlinks.
pub fn extract_tar_gz_safe_symlinks(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dest_dir)?;
    let canonical_dest = dest_dir
        .canonicalize()
        .with_context(|| format!("failed to canonicalize {}", dest_dir.display()))?;
    let file = File::open(archive_path)
        .with_context(|| format!("failed to open archive {}", archive_path.display()))?;
    let decoder = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);

    for entry_res in archive.entries()? {
        let mut entry = entry_res?;
        let entry_path = entry.path()?.into_owned();
        if !is_safe_relative_archive_path(&entry_path) {
            return Err(anyhow!(
                "unsafe archive entry path rejected: {}",
                entry_path.display()
            ));
        }
        let target_path = canonical_dest.join(&entry_path);
        let entry_type = entry.header().entry_type();

        if entry_type.is_dir() {
            std::fs::create_dir_all(&target_path)?;
            continue;
        }
        if entry_type.is_symlink() {
            let link_target = entry
                .link_name()?
                .ok_or_else(|| anyhow!("symlink missing target: {}", entry_path.display()))?
                .into_owned();
            if !is_safe_same_dir_symlink(&link_target) {
                return Err(anyhow!(
                    "unsafe symlink target rejected: {} -> {}",
                    entry_path.display(),
                    link_target.display()
                ));
            }
            if let Some(parent) = target_path.parent() {
                std::fs::create_dir_all(parent)?;
                let canon_parent = parent.canonicalize()?;
                if !canon_parent.starts_with(&canonical_dest) {
                    return Err(anyhow!(
                        "symlink parent escapes dest_dir: {}",
                        entry_path.display()
                    ));
                }
            }
            if target_path.symlink_metadata().is_ok() {
                let _ = std::fs::remove_file(&target_path);
            }
            #[cfg(unix)]
            std::os::unix::fs::symlink(&link_target, &target_path)?;
            #[cfg(not(unix))]
            {
                let _ = link_target;
            }
            continue;
        }
        if entry_type.is_file() {
            if let Some(parent) = target_path.parent() {
                std::fs::create_dir_all(parent)?;
                let canon_parent = parent.canonicalize()?;
                if !canon_parent.starts_with(&canonical_dest) {
                    return Err(anyhow!(
                        "file parent escapes dest_dir: {}",
                        entry_path.display()
                    ));
                }
            }
            let mut out = File::create(&target_path)?;
            std::io::copy(&mut entry, &mut out)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(mode) = entry.header().mode() {
                    let _ = std::fs::set_permissions(
                        &target_path,
                        std::fs::Permissions::from_mode(mode & 0o777),
                    );
                }
            }
            continue;
        }
        return Err(anyhow!(
            "unsupported archive entry type rejected: {}",
            entry_path.display()
        ));
    }
    Ok(())
}

/// On macOS, clears `com.apple.quarantine` and ensures executable permission on a downloaded binary.
pub fn prepare_macos_binary(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            let mode = perms.mode() | 0o755;
            perms.set_mode(mode);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = crate::desktop_process::command("xattr")
            .args(["-dr", "com.apple.quarantine"])
            .arg(path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    Ok(())
}

pub fn sha256_file_hex(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub const DOWNLOAD_CANCELLED_ERR: &str = "DOWNLOAD_CANCELLED";

#[derive(Clone, Debug)]
pub struct DownloadProgress {
    pub done_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: Option<u64>,
    pub stage: String, // "connecting" | "downloading" | "verifying" | "done"
    pub source: Option<String>,
    pub message: String,
}

/// Returns the byte length of any existing `.part` file when the final model file is not yet ready.
pub fn partial_model_bytes(data_dir: &Path, quant: &str) -> u64 {
    let dir = managed_embedding_dir(data_dir);
    let filename = model_filename_for_quant(quant);
    if dir.join(filename).is_file() {
        return 0;
    }
    let part_path = dir.join(format!("{filename}.part"));
    std::fs::metadata(part_path).map(|m| m.len()).unwrap_or(0)
}

/// Downloads the managed `Qwen3-Embedding-0.6B-Q8_0.gguf` model with `.part` HTTP Range resume,
/// HF mirror fallback, SHA-256 verification, and atomic rename.
pub async fn download_model(
    data_dir: &Path,
    quant: &str,
    progress_cb: impl Fn(u64, u64) + Send + Sync,
) -> Result<PathBuf> {
    download_model_with_stage(data_dir, quant, move |done, total, _stage| {
        progress_cb(done, total.unwrap_or(MANAGED_MODEL_BYTES_Q8));
    })
    .await
}

/// Same as [`download_model`], but also reports human-readable stage labels.
pub async fn download_model_with_stage(
    data_dir: &Path,
    quant: &str,
    progress_cb: impl Fn(u64, Option<u64>, &str) + Send + Sync,
) -> Result<PathBuf> {
    let cancel = AtomicBool::new(false);
    download_model_resumable(data_dir, quant, &cancel, move |p| {
        progress_cb(p.done_bytes, Some(p.total_bytes), &p.message);
    })
    .await
}

/// Downloads the managed model with structured progress, cooperative pause/cancel (`.part` kept),
/// premature-EOF `.part` preservation, HTTP Range validation, mirror fallback, and SHA-256 verification.
pub async fn download_model_resumable(
    data_dir: &Path,
    quant: &str,
    cancel: &AtomicBool,
    progress_cb: impl Fn(DownloadProgress) + Send + Sync,
) -> Result<PathBuf> {
    let dir = managed_embedding_dir(data_dir);
    let filename = model_filename_for_quant(quant);
    let urls = [
        ("Hugging Face", MANAGED_MODEL_URL_HF),
        ("HF 镜像", MANAGED_MODEL_URL_MIRROR),
    ];
    download_model_from_urls(
        &dir,
        filename,
        MANAGED_MODEL_BYTES_Q8,
        MANAGED_MODEL_SHA256_Q8,
        &urls,
        cancel,
        &progress_cb,
    )
    .await
}

pub(crate) async fn download_model_from_urls(
    dir: &Path,
    filename: &str,
    expected_bytes: u64,
    expected_sha256: &str,
    urls: &[(&str, &str)],
    cancel: &AtomicBool,
    progress_cb: &(impl Fn(DownloadProgress) + Send + Sync),
) -> Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let final_path = dir.join(filename);
    if final_path.is_file() {
        let len = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
        if len > 0 {
            let hash = sha256_file_hex(&final_path)?;
            if hash.eq_ignore_ascii_case(expected_sha256) {
                progress_cb(DownloadProgress {
                    done_bytes: len,
                    total_bytes: len,
                    speed_bps: None,
                    stage: "done".to_string(),
                    source: None,
                    message: "模型已就绪".to_string(),
                });
                return Ok(final_path);
            }
            let _ = std::fs::remove_file(&final_path);
        }
    }

    let part_path = dir.join(format!("{filename}.part"));
    if expected_bytes > 0 {
        let existing_len = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        if existing_len > expected_bytes {
            let _ = std::fs::remove_file(&part_path);
        } else if existing_len == expected_bytes {
            progress_cb(DownloadProgress {
                done_bytes: existing_len,
                total_bytes: expected_bytes,
                speed_bps: None,
                stage: "verifying".to_string(),
                source: None,
                message: "正在校验模型 SHA-256…".to_string(),
            });
            let digest = sha256_file_hex(&part_path)?;
            if digest.eq_ignore_ascii_case(expected_sha256) {
                std::fs::rename(&part_path, &final_path)?;
                progress_cb(DownloadProgress {
                    done_bytes: existing_len,
                    total_bytes: expected_bytes,
                    speed_bps: None,
                    stage: "done".to_string(),
                    source: None,
                    message: "模型校验完成".to_string(),
                });
                return Ok(final_path);
            }
            let _ = std::fs::remove_file(&part_path);
        }
    }

    let mut last_err = anyhow!("model download failed");
    for (source_label, url) in urls {
        if cancel.load(Ordering::SeqCst) {
            return Err(anyhow!(DOWNLOAD_CANCELLED_ERR));
        }
        match download_single_url(
            url,
            &part_path,
            &final_path,
            source_label,
            expected_bytes,
            expected_sha256,
            cancel,
            progress_cb,
        )
        .await
        {
            Ok(()) => return Ok(final_path),
            Err(err) => {
                if err.to_string().contains(DOWNLOAD_CANCELLED_ERR) {
                    return Err(err);
                }
                last_err = err;
            }
        }
    }
    Err(last_err)
}

#[allow(clippy::too_many_arguments)]
async fn download_single_url(
    url: &str,
    part_path: &Path,
    final_path: &Path,
    source_label: &str,
    expected_bytes: u64,
    expected_sha256: &str,
    cancel: &AtomicBool,
    progress_cb: &(impl Fn(DownloadProgress) + Send + Sync),
) -> Result<()> {
    if cancel.load(Ordering::SeqCst) {
        return Err(anyhow!(DOWNLOAD_CANCELLED_ERR));
    }
    let client = crate::http_client::stream_client();
    let existing_len = std::fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
    let fallback_total = if expected_bytes > 0 {
        expected_bytes
    } else {
        MANAGED_MODEL_BYTES_Q8
    };

    progress_cb(DownloadProgress {
        done_bytes: existing_len,
        total_bytes: fallback_total.max(existing_len),
        speed_bps: None,
        stage: "connecting".to_string(),
        source: Some(source_label.to_string()),
        message: format!("正在连接 {source_label}…"),
    });

    let mut req = client.get(url);
    if existing_len > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
    }
    let mut resp = req
        .send()
        .await
        .with_context(|| format!("failed connecting to {source_label}"))?;

    let status = resp.status();
    let mut expected_total = expected_bytes;
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        if expected_bytes > 0 && existing_len >= expected_bytes {
            // Possibly already fully downloaded in .part; fall through to verify hash.
        } else {
            let _ = std::fs::remove_file(part_path);
            return Err(anyhow!(
                "{source_label} returned HTTP 416 before reaching expected size"
            ));
        }
    } else if !status.is_success() {
        return Err(anyhow!("{source_label} returned HTTP {status}"));
    } else {
        let range_matches = if status == reqwest::StatusCode::PARTIAL_CONTENT && existing_len > 0 {
            match resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
            {
                Some(cr) => cr
                    .trim()
                    .starts_with(&format!("bytes {existing_len}-")),
                None => true,
            }
        } else {
            false
        };
        let resume = range_matches;
        let total_from_header = resp
            .content_length()
            .map(|c| if resume { existing_len + c } else { c });
        let total = total_from_header.unwrap_or(fallback_total);
        if total_from_header.is_some() && expected_total == 0 {
            expected_total = total;
        }
        let mut downloaded = if resume { existing_len } else { 0 };
        let mut file = if resume {
            std::fs::OpenOptions::new().append(true).open(part_path)?
        } else {
            File::create(part_path)?
        };
        progress_cb(DownloadProgress {
            done_bytes: downloaded,
            total_bytes: total.max(downloaded),
            speed_bps: None,
            stage: "downloading".to_string(),
            source: Some(source_label.to_string()),
            message: format!("正在从 {source_label} 下载模型…"),
        });

        let mut last_emit = Instant::now();
        let mut last_bytes = downloaded;
        let mut smoothed_speed: Option<f64> = None;
        while let Some(chunk) = resp.chunk().await? {
            if cancel.load(Ordering::SeqCst) {
                file.flush()?;
                return Err(anyhow!(DOWNLOAD_CANCELLED_ERR));
            }
            file.write_all(&chunk)?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);
            let elapsed = last_emit.elapsed();
            if elapsed >= Duration::from_millis(250) {
                let delta_bytes = downloaded.saturating_sub(last_bytes);
                let inst = delta_bytes as f64 / elapsed.as_secs_f64().max(0.001);
                smoothed_speed = Some(match smoothed_speed {
                    Some(prev) => prev * 0.65 + inst * 0.35,
                    None => inst,
                });
                last_emit = Instant::now();
                last_bytes = downloaded;
                progress_cb(DownloadProgress {
                    done_bytes: downloaded,
                    total_bytes: total.max(downloaded),
                    speed_bps: smoothed_speed.map(|v| v.max(0.0).round() as u64),
                    stage: "downloading".to_string(),
                    source: Some(source_label.to_string()),
                    message: format!("正在从 {source_label} 下载模型…"),
                });
            }
        }
        file.flush()?;
    }

    let actual_len = std::fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
    if expected_total > 0 && actual_len < expected_total {
        // Keep .part intact on premature EOF so mirror fallback or user retry resumes via Range.
        return Err(anyhow!(
            "下载中断（已保留 {actual_len} / {expected_total} 字节），可继续断点续传"
        ));
    }

    progress_cb(DownloadProgress {
        done_bytes: actual_len,
        total_bytes: expected_total.max(actual_len),
        speed_bps: None,
        stage: "verifying".to_string(),
        source: Some(source_label.to_string()),
        message: "正在校验模型 SHA-256…".to_string(),
    });
    let digest = sha256_file_hex(part_path)?;
    if !digest.eq_ignore_ascii_case(expected_sha256) {
        let _ = std::fs::remove_file(part_path);
        return Err(anyhow!(
            "model SHA-256 mismatch (got {digest}, expected {expected_sha256})"
        ));
    }

    std::fs::rename(part_path, final_path)?;
    let size = std::fs::metadata(final_path).map(|m| m.len()).unwrap_or(0);
    progress_cb(DownloadProgress {
        done_bytes: size,
        total_bytes: size,
        speed_bps: None,
        stage: "done".to_string(),
        source: Some(source_label.to_string()),
        message: "模型校验完成".to_string(),
    });
    Ok(())
}

pub fn remove_model(data_dir: &Path, quant: &str) -> Result<bool> {
    let dir = managed_embedding_dir(data_dir);
    let filename = model_filename_for_quant(quant);
    let mut removed = false;
    for path in [dir.join(filename), dir.join(format!("{filename}.part"))] {
        if path.exists() {
            std::fs::remove_file(&path)?;
            removed = true;
        }
    }
    Ok(removed)
}

pub struct InteractiveBudgetGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for InteractiveBudgetGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct LocalMlCoordinator {
    asr_active: AtomicBool,
    interactive_count: Arc<AtomicUsize>,
}

impl Default for LocalMlCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalMlCoordinator {
    pub fn new() -> Self {
        Self {
            asr_active: AtomicBool::new(false),
            interactive_count: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn set_asr_active(&self, active: bool) {
        self.asr_active.store(active, Ordering::SeqCst);
    }

    pub fn is_asr_busy(&self) -> bool {
        self.asr_active.load(Ordering::SeqCst)
    }

    pub fn interactive_active(&self) -> bool {
        self.interactive_count.load(Ordering::SeqCst) > 0
    }

    pub fn acquire_interactive_budget(&self) -> Option<InteractiveBudgetGuard> {
        if self.is_asr_busy() {
            return None;
        }
        self.interactive_count.fetch_add(1, Ordering::SeqCst);
        Some(InteractiveBudgetGuard {
            counter: self.interactive_count.clone(),
        })
    }
}

struct RunningServer {
    child: Child,
    port: u16,
    api_key: String,
    model_path: PathBuf,
    last_used_ms: Arc<AtomicU64>,
    in_flight: Arc<AtomicUsize>,
    reaper_stop: Arc<AtomicBool>,
}

impl RunningServer {
    fn stop_and_reap(mut self) {
        self.reaper_stop.store(true, Ordering::SeqCst);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct InFlightGuard {
    in_flight: Arc<AtomicUsize>,
    last_used_ms: Arc<AtomicU64>,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.last_used_ms.store(now_unix_ms(), Ordering::SeqCst);
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Serialize)]
struct LlamaEmbedRequest<'a> {
    model: &'a str,
    input: &'a [String],
}

#[derive(Deserialize)]
struct LlamaEmbedResponse {
    data: Vec<LlamaEmbedItem>,
}

#[derive(Deserialize)]
struct LlamaEmbedItem {
    embedding: Vec<f32>,
    #[serde(default)]
    index: usize,
}

fn find_in_path(bin_name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(bin_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn pick_free_loopback_port() -> Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

fn generate_ephemeral_key() -> String {
    let seq = KEY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let ptr_addr = (&seq as *const u64) as usize;
    let mut hasher = Sha256::new();
    hasher.update(pid.to_le_bytes());
    hasher.update(seq.to_le_bytes());
    hasher.update(ts.to_le_bytes());
    hasher.update(ptr_addr.to_le_bytes());
    hex::encode(hasher.finalize())
}

pub struct ManagedLlamaRuntime {
    pub data_dir: PathBuf,
    pub coordinator: Arc<LocalMlCoordinator>,
    server: Arc<Mutex<Option<RunningServer>>>,
}

impl Drop for ManagedLlamaRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl ManagedLlamaRuntime {
    pub fn new(data_dir: PathBuf, coordinator: Arc<LocalMlCoordinator>) -> Self {
        Self {
            data_dir,
            coordinator,
            server: Arc::new(Mutex::new(None)),
        }
    }

    pub fn resolve_model_path(&self, quant: &str, custom_dir: Option<&str>) -> Option<PathBuf> {
        let filename = model_filename_for_quant(quant);
        if let Some(dir) = custom_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let p = Path::new(dir);
            if p.is_file() {
                return Some(p.to_path_buf());
            }
            let cand = p.join(filename);
            if cand.is_file() {
                return Some(cand);
            }
        }
        let managed = managed_embedding_dir(&self.data_dir).join(filename);
        if managed.is_file() {
            return Some(managed);
        }
        None
    }

    pub fn resolve_runtime_path(&self, custom_dir: Option<&str>) -> Option<PathBuf> {
        let bin = runtime_binary_name();
        if let Some(dir) = custom_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let p = Path::new(dir);
            let cand = if p.is_file() {
                p.parent().map(|par| par.join(bin))
            } else {
                Some(p.join(bin))
            };
            if let Some(c) = cand {
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        let managed = managed_embedding_dir(&self.data_dir).join(bin);
        if managed.is_file() {
            return Some(managed);
        }
        if let Some(p) = find_in_path(bin) {
            return Some(p);
        }
        #[cfg(target_os = "macos")]
        {
            for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
                let candidate = Path::new(dir).join(bin);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        None
    }

    pub fn managed_model_bytes(&self, quant: &str, custom_dir: Option<&str>) -> Option<u64> {
        let p = self.resolve_model_path(quant, custom_dir)?;
        std::fs::metadata(p).ok().map(|m| m.len())
    }

    pub fn model_ready(&self, quant: &str, custom_dir: Option<&str>) -> bool {
        self.resolve_model_path(quant, custom_dir).is_some()
    }

    pub fn runtime_ready(&self, custom_dir: Option<&str>) -> bool {
        self.resolve_runtime_path(custom_dir).is_some()
    }

    pub fn running_pid(&self) -> Option<u32> {
        let mut guard = self.server.lock();
        if let Some(srv) = guard.as_mut() {
            if let Ok(None) = srv.child.try_wait() {
                return Some(srv.child.id());
            }
            if let Some(dead) = guard.take() {
                dead.stop_and_reap();
            }
        }
        None
    }

    pub fn is_running(&self) -> bool {
        self.running_pid().is_some()
    }

    pub fn unload_if_running(&self) {
        let old = self.server.lock().take();
        if let Some(srv) = old {
            srv.stop_and_reap();
        }
    }

    pub fn shutdown(&self) {
        self.unload_if_running();
    }

    fn spawn_reaper(
        server: Arc<Mutex<Option<RunningServer>>>,
        coordinator: Arc<LocalMlCoordinator>,
        last_used_ms: Arc<AtomicU64>,
        in_flight: Arc<AtomicUsize>,
        stop_flag: Arc<AtomicBool>,
        expected_port: u16,
    ) {
        let _ = std::thread::Builder::new()
            .name("sip-llama-reaper".to_string())
            .spawn(move || {
                while !stop_flag.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_secs(1));
                    if stop_flag.load(Ordering::SeqCst) {
                        break;
                    }
                    let idle = now_unix_ms().saturating_sub(last_used_ms.load(Ordering::SeqCst));
                    let should_reap = coordinator.is_asr_busy()
                        || (in_flight.load(Ordering::SeqCst) == 0 && idle >= IDLE_REAP_MS);
                    if should_reap {
                        let taken = {
                            let mut guard = server.lock();
                            if guard.as_ref().is_some_and(|s| s.port == expected_port) {
                                guard.take()
                            } else {
                                None
                            }
                        };
                        if let Some(srv) = taken {
                            srv.stop_and_reap();
                        }
                        break;
                    }
                }
            });
    }

    async fn ensure_started(
        &self,
        quant: &str,
        custom_dir: Option<&str>,
    ) -> Result<(u16, String, InFlightGuard)> {
        if self.coordinator.is_asr_busy() {
            return Err(anyhow!("本机语音转写正在运行，向量模型已暂避"));
        }
        let model_path = self
            .resolve_model_path(quant, custom_dir)
            .ok_or_else(|| anyhow!("未找到本机向量模型，请先下载或指定模型目录"))?;
        let bin_path = self
            .resolve_runtime_path(custom_dir)
            .ok_or_else(|| anyhow!("未找到 llama-server 运行时"))?;

        let existing = {
            let mut guard = self.server.lock();
            let valid = match guard.as_mut() {
                Some(srv) => {
                    srv.model_path == model_path
                        && matches!(srv.child.try_wait(), Ok(None))
                }
                None => false,
            };
            if valid {
                let srv = guard.as_mut().expect("checked");
                srv.in_flight.fetch_add(1, Ordering::SeqCst);
                srv.last_used_ms.store(now_unix_ms(), Ordering::SeqCst);
                Some((
                    srv.port,
                    srv.api_key.clone(),
                    InFlightGuard {
                        in_flight: srv.in_flight.clone(),
                        last_used_ms: srv.last_used_ms.clone(),
                    },
                ))
            } else {
                if let Some(old) = guard.take() {
                    old.stop_and_reap();
                }
                None
            }
        };
        if let Some(pair) = existing {
            return Ok(pair);
        }

        #[cfg(target_os = "macos")]
        let is_system_brew =
            bin_path.starts_with("/opt/homebrew/") || bin_path.starts_with("/usr/local/");
        #[cfg(not(target_os = "macos"))]
        let is_system_brew = false;
        if !is_system_brew {
            let _ = prepare_macos_binary(&bin_path);
        }
        let port = pick_free_loopback_port()?;
        let api_key = generate_ephemeral_key();
        let child = crate::desktop_process::command(&bin_path)
            .args([
                "--model",
                model_path.to_string_lossy().as_ref(),
                "--embeddings",
                "--pooling",
                "last",
                "--ctx-size",
                "4096",
                "--batch-size",
                "4096",
                "--ubatch-size",
                "2048",
                "--parallel",
                "1",
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--no-webui",
                "--api-key",
                &api_key,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("failed to spawn {}", bin_path.display()))?;

        let last_used_ms = Arc::new(AtomicU64::new(now_unix_ms()));
        let in_flight = Arc::new(AtomicUsize::new(1));
        let reaper_stop = Arc::new(AtomicBool::new(false));

        {
            let mut guard = self.server.lock();
            if let Some(old) = guard.take() {
                old.stop_and_reap();
            }
            *guard = Some(RunningServer {
                child,
                port,
                api_key: api_key.clone(),
                model_path,
                last_used_ms: last_used_ms.clone(),
                in_flight: in_flight.clone(),
                reaper_stop: reaper_stop.clone(),
            });
        }

        Self::spawn_reaper(
            self.server.clone(),
            self.coordinator.clone(),
            last_used_ms.clone(),
            in_flight.clone(),
            reaper_stop,
            port,
        );

        let guard = InFlightGuard {
            in_flight,
            last_used_ms,
        };

        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(2))
            .build()?;
        let health_url = format!("http://127.0.0.1:{port}/health");
        let deadline = Instant::now() + HEALTH_POLL_TIMEOUT;

        loop {
            if self.coordinator.is_asr_busy() {
                drop(guard);
                self.unload_if_running();
                return Err(anyhow!("本机语音转写已启动，向量模型已释放"));
            }
            let exited = {
                let mut g = self.server.lock();
                match g.as_mut() {
                    Some(s) if s.port == port => !matches!(s.child.try_wait(), Ok(None)),
                    _ => true,
                }
            };
            if exited {
                return Err(anyhow!("llama-server 启动后提前退出"));
            }
            if let Ok(resp) = client
                .get(&health_url)
                .bearer_auth(&api_key)
                .send()
                .await
            {
                match resp.status() {
                    reqwest::StatusCode::OK => break,
                    reqwest::StatusCode::SERVICE_UNAVAILABLE => {
                        // Model is still loading; keep polling until HEALTH_POLL_TIMEOUT.
                    }
                    _ => {}
                }
            }
            if Instant::now() >= deadline {
                drop(guard);
                self.unload_if_running();
                return Err(anyhow!("llama-server 健康检查超时"));
            }
            tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
        }

        Ok((port, api_key, guard))
    }

    pub async fn ensure_running_and_embed(
        &self,
        quant: &str,
        custom_dir: Option<&str>,
        texts: &[String],
        target_dims: usize,
        timeout: Duration,
    ) -> Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let (port, api_key, _guard) = self.ensure_started(quant, custom_dir).await?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(timeout)
            .build()?;
        let url = format!("http://127.0.0.1:{port}/v1/embeddings");
        let req_body = LlamaEmbedRequest {
            model: "qwen3-embedding-0.6b",
            input: texts,
        };
        let resp = client
            .post(&url)
            .bearer_auth(&api_key)
            .json(&req_body)
            .send()
            .await
            .context("llama-server embedding request failed")?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(anyhow!("llama-server returned HTTP {status}: {text}"));
        }
        let parsed: LlamaEmbedResponse = resp
            .json()
            .await
            .context("invalid llama-server embedding response")?;
        if parsed.data.len() != texts.len() {
            return Err(anyhow!(
                "llama-server returned {} embeddings for {} inputs",
                parsed.data.len(),
                texts.len()
            ));
        }
        let mut items = parsed.data;
        if items.iter().enumerate().any(|(i, item)| item.index != i) {
            items.sort_by_key(|item| item.index);
        }
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            out.push(l2_normalize_and_truncate(&item.embedding, target_dims, true)?);
        }
        Ok(out)
    }
}
