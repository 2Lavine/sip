/**
 * [INPUT]: clap, serde_json, crate::plugins::{registry, sandbox, schema, security}, crate::state::SipState
 * [OUTPUT]: Agent-First `sip plugin` subcommands (skill, init, validate, test, install, list, remove, pack, publish)
 * [POS]: CLI developer loop inside ext/sip-native/src/cli/cmd/plugin.rs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cli::exit::CliError;
use crate::cli::output::Out;
use crate::plugins::registry::{install_plugin, read_local_plugin_bundle, uninstall_plugin};
use crate::plugins::sandbox::{execute_js_action, MemoryKv, SandboxEnv};
use crate::plugins::schema::SettingFieldKind;
use crate::plugins::storage::list_installed_plugins;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

const PLUGIN_SKILL_MD: &str =
    include_str!("../../../../../plugins-marketplace/skills/sip-plugin-dev/SKILL.md");

#[derive(Subcommand)]
pub enum PluginCommand {
    /// Print the official Agent Skill guide (sip-plugin-dev SKILL.md)
    Skill,
    /// Scaffold a new sip-plugin/v2 plugin directory
    Init(InitArgs),
    /// Statically validate manifest.json, permissions, JS safety rules, and compute SHA-256
    Validate(PathArgs),
    /// Execute a plugin inside Sip's real Boa JS sandbox with realistic fixtures
    Test(TestArgs),
    /// Compute SHA-256 and emit bundle + registryEntry + sip:// install URL
    Pack(PackArgs),
    /// Generate (or open via gh CLI) a community registry PR with responsibility checklist
    Publish(PublishArgs),
    /// Install a plugin from a local directory, plugin ID, or HTTPS manifest URL
    Install(InstallArgs),
    /// List installed sip-plugin/v2 plugins
    List,
    /// Uninstall an installed plugin by ID
    Remove { id: String },
}

#[derive(Args)]
pub struct InitArgs {
    /// Plugin ID (lowercase alphanumeric, hyphen, underscore; 2-48 chars)
    pub id: String,
    /// Capability kind: exporter | catalog | feed | importer | sync
    #[arg(long, default_value = "exporter")]
    pub kind: String,
    /// Output parent directory (defaults to current working directory)
    #[arg(long)]
    pub dir: Option<PathBuf>,
}

#[derive(Args)]
pub struct PathArgs {
    /// Path to plugin directory containing manifest.json
    pub path: PathBuf,
}

#[derive(Args)]
pub struct TestArgs {
    /// Path to plugin directory containing manifest.json
    pub path: PathBuf,
    /// Hook method to invoke (defaults to testConnection)
    #[arg(long, default_value = "testConnection")]
    pub action: String,
    /// Input JSON string or path to a JSON file
    #[arg(long)]
    pub input: Option<String>,
    /// Plugin settings JSON string
    #[arg(long)]
    pub config: Option<String>,
    /// Authorized directory path for plugins declaring user-picked-dir
    #[arg(long)]
    pub user_dir: Option<PathBuf>,
    /// Allow real HTTP requests to declared domains (defaults to true unless --offline is set)
    #[arg(long)]
    pub offline: bool,
}

#[derive(Args)]
pub struct PackArgs {
    /// Path to plugin directory containing manifest.json
    pub path: PathBuf,
    /// Optional pinned repository (owner/repo) for generating URLs
    #[arg(long)]
    pub repo: Option<String>,
    /// Optional immutable release tag (e.g. v1.0.0)
    #[arg(long, default_value = "v1.0.0")]
    pub tag: String,
}

#[derive(Args)]
pub struct PublishArgs {
    /// Path to plugin directory
    pub path: PathBuf,
    /// GitHub repo hosting the plugin (owner/repo)
    #[arg(long)]
    pub repo: Option<String>,
    /// Immutable git tag (e.g. v1.0.0)
    #[arg(long, default_value = "v1.0.0")]
    pub tag: String,
    /// Target community registry repo (owner/repo)
    #[arg(long, default_value = "joeseesun/sip")]
    pub registry_repo: String,
    /// Print commands and PR payload without opening gh PR
    #[arg(long)]
    pub dry_run: bool,
}

#[derive(Args)]
pub struct InstallArgs {
    /// Local directory path, official plugin ID, or HTTPS manifest.json URL
    pub source: String,
    /// Automatically confirm Safe Mode opt-in when installing on a fresh data dir
    #[arg(long)]
    pub consent: bool,
}

/// Fast zero-DB execution path for developer commands. Returns true if handled and should exit.
pub fn try_run_instant(cmd: &PluginCommand, out: Out) -> Option<Result<()>> {
    match cmd {
        PluginCommand::Skill => {
            println!("{PLUGIN_SKILL_MD}");
            Some(Ok(()))
        }
        PluginCommand::Init(args) => Some(run_init(args, out)),
        PluginCommand::Validate(args) => Some(run_validate(&args.path, out)),
        PluginCommand::Test(args) => Some(run_test(args, out)),
        PluginCommand::Pack(args) => Some(run_pack(args, out)),
        PluginCommand::Publish(args) => Some(run_publish(args, out)),
        _ => None,
    }
}

fn emit(out: Out, val: &Value, human: &str) {
    out.ok(val, || println!("{human}"));
}

pub async fn dispatch(cmd: PluginCommand, state: &Arc<SipState>, out: Out) -> Result<(), CliError> {
    if let Some(res) = try_run_instant(&cmd, out) {
        return res.map_err(CliError::from_anyhow);
    }
    match cmd {
        PluginCommand::Install(args) => {
            let src = args.source.trim();
            let payload = if src.starts_with("https://") || src.starts_with("http://") {
                json!({ "manifestUrl": src, "consentAndEnable": args.consent })
            } else if Path::new(src).exists() {
                let abs = std::fs::canonicalize(src).unwrap_or_else(|_| PathBuf::from(src));
                json!({ "localPath": abs.to_string_lossy(), "consentAndEnable": args.consent })
            } else {
                json!({ "pluginId": src, "consentAndEnable": args.consent })
            };
            let inst = install_plugin(state, &payload)
                .await
                .map_err(CliError::from_anyhow)?;
            let val = serde_json::to_value(inst).unwrap_or_else(|_| json!({}));
            emit(out, &val, &format!("已安装插件：{}", val["manifest"]["id"].as_str().unwrap_or(src)));
            Ok(())
        }
        PluginCommand::List => {
            let items = list_installed_plugins(state);
            let val = json!({ "plugins": items });
            let summary = if items.is_empty() {
                "当前尚未安装任何社区插件。".to_string()
            } else {
                items
                    .iter()
                    .map(|p| format!("{} v{} [{}]", p.manifest.id, p.manifest.version, if p.enabled { "已启用" } else { "已停用" }))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            emit(out, &val, &summary);
            Ok(())
        }
        PluginCommand::Remove { id } => {
            let res = uninstall_plugin(state, &id).map_err(CliError::from_anyhow)?;
            emit(out, &res, &format!("已卸载插件：{id}"));
            Ok(())
        }
        _ => Ok(()),
    }
}

fn run_init(args: &InitArgs, out: Out) -> Result<()> {
    let id = args.id.trim().to_ascii_lowercase();
    let kind = args.kind.trim().to_ascii_lowercase();
    if !matches!(kind.as_str(), "exporter" | "catalog" | "feed" | "sync") {
        return Err(anyhow!("不支持的插件类型：{kind}（可选：exporter / catalog / feed / sync）"));
    }
    let root = args.dir.clone().unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let target = root.join(&id);
    std::fs::create_dir_all(&target)?;

    let category = match kind.as_str() {
        "catalog" => "catalog",
        "feed" => "feed",
        "importer" => "import",
        "sync" => "sync",
        _ => "export",
    };

    let manifest = json!({
        "schemaVersion": 2,
        "id": id,
        "name": format!("{id} 插件"),
        "tagline": format!("自定义 {kind} 插件（由 sip plugin init 生成）"),
        "description": "请在此补充插件用途与数据来源说明。",
        "version": "1.0.0",
        "author": "Your Name",
        "license": "MIT",
        "category": category,
        "runtime": "js-sandbox",
        "entry": "main.js",
        "capabilities": [kind],
        "exportTargets": if kind == "exporter" { json!(["article", "highlight", "highlights_batch", "book_notes"]) } else { json!([]) },
        "mobileCompatible": false,
        "permissions": {
            "domains": [],
            "localNetwork": false,
            "fs": "none",
            "secrets": [],
            "dataScopes": if kind == "exporter" { json!(["article", "highlight", "book"]) } else { json!([]) }
        },
        "settingsSchema": [
            {
                "key": "endpoint",
                "label": "服务地址",
                "description": "按需修改为你的目标接口或目录",
                "kind": "string",
                "default": ""
            }
        ]
    });

    let script = match kind.as_str() {
        "catalog" => r#"// sip-plugin/v2 catalog template
function testConnection(ctx) {
  return { ok: true, message: "目录插件已就绪" };
}
function catalogList(ctx, input) {
  return { path: (input && input.path) || "/", items: [], hasMore: false };
}
function catalogSearch(ctx, input) {
  return { path: "search", items: [], hasMore: false };
}
function catalogResolveDownload(ctx, input) {
  throw new Error("请实现 catalogResolveDownload 返回 { url, fileName }");
}
globalThis.plugin = { testConnection, catalogList, catalogSearch, catalogResolveDownload };
"#,
        "feed" => r#"// sip-plugin/v2 feed template
function testConnection(ctx) {
  return { ok: true, message: "内容源插件已就绪" };
}
function feedFetchItems(ctx, input) {
  return {
    feedTitle: "我的自定义内容源",
    groupName: "插件订阅",
    items: [],
    nextCursor: null
  };
}
globalThis.plugin = { testConnection, feedFetchItems };
"#,
        "importer" => r#"// sip-plugin/v2 importer template (inbound articles & highlights)
function testConnection(ctx) {
  return { ok: true, message: "导入插件已就绪" };
}
function importBatch(ctx, input) {
  var cursor = (input && input.cursor) || null;
  return {
    feedTitle: "外部导入",
    groupName: "插件导入",
    articles: [],
    highlights: [],
    nextCursor: cursor,
    hasMore: false
  };
}
globalThis.plugin = { testConnection, importBatch };
"#,
        "sync" => r#"// sip-plugin/v2 sync template
function testConnection(ctx) {
  return { ok: true, message: "同步插件已就绪" };
}
function syncPush(ctx, payload) {
  return { ok: true, message: "同步完成" };
}
globalThis.plugin = { testConnection, syncPush };
"#,
        _ => r#"// sip-plugin/v2 exporter template
function testConnection(ctx) {
  sip.log.info("Testing exporter plugin");
  return { ok: true, message: "导出插件已就绪" };
}
function exportItem(ctx, item) {
  return { ok: true, message: "已处理：" + (item && item.title ? item.title : "untitled") };
}
function exportBatch(ctx, payload) {
  var items = (payload && payload.items) || [];
  return { ok: true, count: items.length, message: "已批量处理 " + items.length + " 条" };
}
globalThis.plugin = { testConnection, exportItem, exportBatch };
"#,
    };

    std::fs::write(target.join("manifest.json"), serde_json::to_string_pretty(&manifest)?)?;
    std::fs::write(target.join("main.js"), script)?;
    std::fs::write(target.join("README.md"), format!("# {id}\n\nSip `sip-plugin/v2` {kind} 插件。\n"))?;

    let val = json!({ "ok": true, "path": target.to_string_lossy(), "id": id, "kind": kind });
    emit(out, &val, &format!("已创建插件脚手架：{}", target.display()));
    Ok(())
}

fn run_validate(path: &Path, out: Out) -> Result<()> {
    let (_, _, report) = read_local_plugin_bundle(path)?;
    let val = serde_json::to_value(&report)?;
    let summary = if report.valid {
        format!(
            "校验通过 ✓\nSHA-256: {}\n脚本大小: {} 字节",
            report.sha256, report.script_bytes
        )
    } else {
        format!("校验失败：\n- {}", report.errors.join("\n- "))
    };
    emit(out, &val, &summary);
    if !report.valid {
        return Err(anyhow!("插件校验未通过"));
    }
    Ok(())
}

fn default_fixture_for_action(action: &str) -> Value {
    match action {
        "exportItem" => json!({
            "kind": "article",
            "id": "fixture-article-1",
            "title": "Sip Sandbox Test Article",
            "url": "https://example.com/article",
            "author": "Sip",
            "tags": ["test", "sip"],
            "quoteOrig": "Great tools stay out of your way.",
            "note": "Test highlight note",
            "markdown": "Hello from `sip plugin test`!"
        }),
        "exportBatch" => json!({
            "items": [
                { "kind": "highlight", "title": "Item 1", "quoteOrig": "Quote 1", "note": "Note 1" },
                { "kind": "highlight", "title": "Item 2", "quoteOrig": "Quote 2", "note": "Note 2" }
            ]
        }),
        "catalogList" => json!({ "path": "/" }),
        "catalogSearch" => json!({ "query": "rust", "page": 1 }),
        "feedFetchItems" => json!({ "cursor": null, "limit": 10 }),
        "importBatch" => json!({ "cursor": null, "limit": 20 }),
        _ => json!({}),
    }
}

fn run_test(args: &TestArgs, out: Out) -> Result<()> {
    let (_, script_opt, report) = read_local_plugin_bundle(&args.path)?;
    if !report.valid {
        return Err(anyhow!("校验未通过：{}", report.errors.join("；")));
    }
    let manifest = report.manifest.ok_or_else(|| anyhow!("manifest 缺失"))?;
    let script = script_opt.ok_or_else(|| anyhow!("缺少入口脚本"))?;

    let settings: HashMap<String, Value> = if let Some(ref raw) = args.config {
        serde_json::from_str(raw).map_err(|e| anyhow!("--config JSON 解析失败：{e}"))?
    } else {
        HashMap::new()
    };
    let secret_values: Vec<String> = manifest
        .settings_schema
        .iter()
        .filter(|f| f.kind == SettingFieldKind::Secret)
        .filter_map(|f| settings.get(&f.key).and_then(Value::as_str).map(str::to_string))
        .collect();

    let payload = if let Some(ref raw) = args.input {
        let p = Path::new(raw);
        if p.exists() {
            let text = std::fs::read_to_string(p)?;
            serde_json::from_str(&text)?
        } else {
            serde_json::from_str(raw)?
        }
    } else {
        default_fixture_for_action(&args.action)
    };

    let env = SandboxEnv {
        manifest,
        script,
        settings,
        secret_values,
        user_dir: args.user_dir.clone(),
        rt_handle: None,
        kv: Arc::new(MemoryKv::new()),
        offline: args.offline,
    };

    let res = execute_js_action(&env, &args.action, &payload)?;
    let val = serde_json::to_value(&res)?;
    let summary = format!(
        "沙箱测试完成（{} ms）\n结果: {}",
        res.elapsed_ms,
        serde_json::to_string_pretty(&res.data)?
    );
    emit(out, &val, &summary);
    Ok(())
}

fn build_registry_entry(path: &Path, repo: Option<&str>, tag: &str) -> Result<(Value, String)> {
    let (_, _, report) = read_local_plugin_bundle(path)?;
    if !report.valid {
        return Err(anyhow!("校验未通过：{}", report.errors.join("；")));
    }
    let m = report.manifest.ok_or_else(|| anyhow!("manifest 缺失"))?;
    let base_repo = repo.unwrap_or("<owner>/<repo>");
    let manifest_url = format!("https://raw.githubusercontent.com/{base_repo}/{tag}/manifest.json");
    let script_url = format!("https://raw.githubusercontent.com/{base_repo}/{tag}/{}", m.entry);
    let entry = json!({
        "id": m.id,
        "name": m.name,
        "tagline": m.tagline,
        "description": m.description,
        "version": m.version,
        "author": m.author,
        "repository": format!("https://github.com/{base_repo}"),
        "homepage": m.homepage,
        "license": m.license,
        "category": m.category,
        "runtime": m.runtime,
        "capabilities": m.capabilities,
        "exportTargets": m.export_targets,
        "mobileCompatible": m.mobile_compatible,
        "permissions": m.permissions,
        "manifestUrl": manifest_url,
        "scriptUrl": script_url,
        "sha256": report.sha256,
        "updatedAt": chrono::Utc::now().format("%Y-%m-%d").to_string(),
        "tags": m.tags
    });
    let deep_link = format!(
        "sip://install-plugin?manifest={}&sha256={}",
        urlencoding::encode(&manifest_url),
        report.sha256
    );
    Ok((entry, deep_link))
}

fn run_pack(args: &PackArgs, out: Out) -> Result<()> {
    let (entry, deep_link) = build_registry_entry(&args.path, args.repo.as_deref(), &args.tag)?;
    let bundle = json!({
        "ok": true,
        "sha256": entry["sha256"],
        "installUrl": deep_link,
        "registryEntry": entry,
    });
    let bundle_path = args.path.join("plugin-bundle.json");
    std::fs::write(&bundle_path, serde_json::to_string_pretty(&bundle)?)?;
    emit(
        out,
        &bundle,
        &format!(
            "打包完成：{}\nSHA-256: {}\n一键安装链接: {}",
            bundle_path.display(),
            bundle["sha256"].as_str().unwrap_or(""),
            deep_link
        ),
    );
    Ok(())
}

fn run_publish(args: &PublishArgs, out: Out) -> Result<()> {
    let (entry, deep_link) = build_registry_entry(&args.path, args.repo.as_deref(), &args.tag)?;
    let id = entry["id"].as_str().unwrap_or("plugin");
    let version = entry["version"].as_str().unwrap_or("1.0.0");
    let pr_body = format!(
        "## 新增/更新社区插件：{id} v{version}\n\n```json\n{}\n```\n\n## 作者责任确认\n- [x] 我确认该插件由我原创或已获合法授权，不含盗版源、绕过付费墙或恶意代码。\n- [x] `manifestUrl` 与 `scriptUrl` 均指向不可变固定 Tag `{}` 并校验 `sha256`。\n- [x] 我同意该插件引发的一切合规与法律责任由提交者本人承担。\n",
        serde_json::to_string_pretty(&entry)?,
        args.tag
    );

    if args.dry_run || args.repo.is_none() {
        let val = json!({
            "ok": true,
            "dryRun": true,
            "registryRepo": args.registry_repo,
            "installUrl": deep_link,
            "registryEntry": entry,
            "prBody": pr_body,
        });
        emit(out, &val, &format!("已生成社区提交材料（dry-run）：\n{pr_body}"));
        return Ok(());
    }

    let gh_status = Command::new("gh")
        .args(["pr", "create", "--repo", &args.registry_repo, "--title", &format!("feat(registry): add {id} v{version}"), "--body", &pr_body])
        .status();
    match gh_status {
        Ok(st) if st.success() => {
            emit(out, &json!({ "ok": true, "installUrl": deep_link }), "已发起社区插件市场 PR。");
            Ok(())
        }
        _ => {
            let val = json!({
                "ok": true,
                "ghAvailable": false,
                "registryEntry": entry,
                "prBody": pr_body,
                "installUrl": deep_link,
            });
            emit(out, &val, &format!("未直接创建 PR（请先登录 `gh auth login` 或手动提交），已输出完整条目：\n{pr_body}"));
            Ok(())
        }
    }
}
