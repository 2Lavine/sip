/**
 * [INPUT]: sandbox, storage, book_import, rss_db, book_db, state::SipState
 * [OUTPUT]: bridges real Sip articles/highlights/book notes/catalogs/feeds to installed sandbox plugins, imports downloaded catalog books into bookshelf, and generates beginner-friendly Agent prompts
 * [POS]: Runtime execution bridge for sip-plugin/v2
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::sandbox::{execute_js_action, SandboxEnv};
use super::schema::{PluginExecutionResult, PluginRuntime, SettingFieldKind};
use super::storage::{
    get_safe_mode_state, load_installed_records, load_plugin_secrets, load_plugin_settings,
    read_plugin_script, update_plugin_last_status, GlobalPluginKv, InstalledRecord,
};
use crate::book_import::import_book_from_path;
use crate::state::SipState;
use anyhow::{anyhow, ensure, Result};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Client;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

fn resolve_enabled_record(state: &SipState, plugin_id: &str) -> Result<InstalledRecord> {
    ensure!(
        !get_safe_mode_state(state).safe_mode,
        "当前处于安全模式，请先在插件市场开启社区插件"
    );
    let rec = load_installed_records(state)
        .into_iter()
        .find(|r| r.manifest.id == plugin_id)
        .ok_or_else(|| anyhow!("插件未安装：{plugin_id}"))?;
    ensure!(rec.enabled, "插件已停用：{plugin_id}");
    ensure!(
        rec.manifest.runtime == PluginRuntime::JsSandbox,
        "该操作仅支持 js-sandbox 插件"
    );
    Ok(rec)
}

fn build_env(state: &SipState, rec: &InstalledRecord) -> Result<SandboxEnv> {
    let script = read_plugin_script(&state.data_dir, &rec.manifest)?;
    let mut settings = load_plugin_settings(state, &rec.manifest.id);
    let secrets = load_plugin_secrets(&state.data_dir, &rec.manifest.id);
    let mut secret_values = Vec::new();
    for (k, v) in secrets {
        if !v.trim().is_empty() {
            secret_values.push(v.clone());
            settings.insert(k, Value::String(v));
        }
    }

    let user_dir = rec
        .manifest
        .settings_schema
        .iter()
        .find(|f| f.kind == SettingFieldKind::Directory)
        .and_then(|f| settings.get(&f.key))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    Ok(SandboxEnv {
        manifest: rec.manifest.clone(),
        script,
        settings,
        secret_values,
        user_dir,
        rt_handle: Some(state.rt.handle().clone()),
        kv: Arc::new(GlobalPluginKv::new(&rec.manifest.id)),
        offline: false,
    })
}

pub fn run_plugin_action(
    state: &SipState,
    plugin_id: &str,
    action: &str,
    payload: &Value,
) -> Result<PluginExecutionResult> {
    let rec = resolve_enabled_record(state, plugin_id)?;
    let env = build_env(state, &rec)?;
    let res = execute_js_action(&env, action, payload);
    match &res {
        Ok(ok_res) => {
            let msg = ok_res
                .data
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("执行成功");
            update_plugin_last_status(state, plugin_id, msg);
        }
        Err(err) => {
            update_plugin_last_status(state, plugin_id, &format!("失败：{err}"));
        }
    }
    res
}

pub fn test_plugin_connection(state: &SipState, plugin_id: &str) -> Result<PluginExecutionResult> {
    run_plugin_action(state, plugin_id, "testConnection", &json!({}))
}

fn load_export_item(state: &SipState, target_kind: &str, target_id: &str) -> Result<Value> {
    match target_kind {
        "article" => {
            let db = state.rss_read();
            let art = db
                .get_article(target_id)?
                .ok_or_else(|| anyhow!("未找到文章：{target_id}"))?;
            let md = art
                .content_html
                .as_deref()
                .map(|h| htmd::convert(h).unwrap_or_else(|_| art.summary.clone()))
                .unwrap_or_else(|| art.summary.clone());
            let highlights: Vec<Value> = db
                .list_highlights(None, None)
                .unwrap_or_default()
                .into_iter()
                .filter(|h| h.source_id == target_id)
                .map(|h| {
                    json!({
                        "quoteOrig": h.quote_orig,
                        "quoteZh": h.quote_zh,
                        "note": h.note,
                    })
                })
                .collect();
            Ok(json!({
                "kind": "article",
                "id": art.id,
                "title": art.title,
                "url": art.link,
                "author": art.source_name,
                "tags": art.labels,
                "markdown": md,
                "highlights": highlights,
            }))
        }
        "highlight" => {
            let hl = state
                .rss_read()
                .get_highlight(target_id)?
                .ok_or_else(|| anyhow!("未找到划线：{target_id}"))?;
            Ok(json!({
                "kind": "highlight",
                "id": hl.id,
                "title": if hl.source_title.trim().is_empty() { "Sip 划线".to_string() } else { hl.source_title },
                "url": hl.source_url,
                "tags": hl.tags,
                "quoteOrig": hl.quote_orig,
                "quoteZh": hl.quote_zh,
                "note": hl.note,
            }))
        }
        "highlights_batch" => {
            let items: Vec<Value> = state
                .rss_read()
                .list_highlights_limit(200)?
                .into_iter()
                .map(|hl| {
                    json!({
                        "kind": "highlight",
                        "id": hl.id,
                        "title": hl.source_title,
                        "url": hl.source_url,
                        "tags": hl.tags,
                        "quoteOrig": hl.quote_orig,
                        "quoteZh": hl.quote_zh,
                        "note": hl.note,
                    })
                })
                .collect();
            Ok(json!({ "items": items }))
        }
        "book_notes" => {
            let book = state
                .book_db
                .lock()
                .get_book(target_id)?
                .ok_or_else(|| anyhow!("未找到书籍：{target_id}"))?;
            let highlights: Vec<Value> = state
                .rss_read()
                .list_highlights(Some("book"), None)
                .unwrap_or_default()
                .into_iter()
                .filter(|h| h.source_id == target_id)
                .map(|h| {
                    json!({
                        "quoteOrig": h.quote_orig,
                        "quoteZh": h.quote_zh,
                        "note": h.note,
                    })
                })
                .collect();
            Ok(json!({
                "kind": "book_notes",
                "id": book.id,
                "title": book.title,
                "author": book.author,
                "tags": ["book", "notes"],
                "highlights": highlights,
            }))
        }
        other => Err(anyhow!("暂不支持的导出目标类型：{other}")),
    }
}

pub fn run_export(state: &SipState, payload: &Value) -> Result<PluginExecutionResult> {
    let plugin_id = payload
        .get("pluginId")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("缺少 pluginId"))?;
    let target_kind = payload
        .get("targetKind")
        .and_then(Value::as_str)
        .unwrap_or("article");
    let target_id = payload
        .get("targetId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let item = if let Some(inline) = payload.get("item") {
        inline.clone()
    } else {
        load_export_item(state, target_kind, target_id)?
    };
    let action = if target_kind == "highlights_batch" {
        "exportBatch"
    } else {
        "exportItem"
    };
    run_plugin_action(state, plugin_id, action, &item)
}

pub fn run_catalog_list(
    state: &SipState,
    plugin_id: &str,
    path: &str,
    cursor: Option<&str>,
) -> Result<PluginExecutionResult> {
    run_plugin_action(
        state,
        plugin_id,
        "catalogList",
        &json!({ "path": path, "cursor": cursor }),
    )
}

pub fn run_catalog_search(
    state: &SipState,
    plugin_id: &str,
    query: &str,
    page: u64,
) -> Result<PluginExecutionResult> {
    run_plugin_action(
        state,
        plugin_id,
        "catalogSearch",
        &json!({ "query": query, "page": page }),
    )
}

pub async fn run_catalog_import(
    state: &SipState,
    plugin_id: &str,
    item_id: &str,
    file_name: &str,
) -> Result<Value> {
    let rec = resolve_enabled_record(state, plugin_id)?;
    let resolved = run_plugin_action(
        state,
        plugin_id,
        "catalogResolveDownload",
        &json!({ "id": item_id, "name": file_name }),
    )?;
    let url_raw = resolved
        .data
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("插件未返回有效的下载直链"))?;
    let parsed_url = reqwest::Url::parse(url_raw)?;
    super::security::check_domain_allowed(&parsed_url, &rec.manifest.permissions)?;

    let mut headers = HeaderMap::new();
    if let Some(obj) = resolved.data.get("headers").and_then(Value::as_object) {
        for (k, v) in obj {
            if let (Ok(hk), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v.as_str().unwrap_or("")),
            ) {
                headers.insert(hk, hv);
            }
        }
    }

    let safe_name = resolved
        .data
        .get("fileName")
        .and_then(Value::as_str)
        .unwrap_or(file_name)
        .replace(['/', '\\', '\0'], "_");
    let job_dir = state
        .data_dir
        .join("plugin-downloads")
        .join(format!("cat-{}", chrono::Utc::now().timestamp_millis()));
    std::fs::create_dir_all(&job_dir)?;
    let dest = job_dir.join(if safe_name.trim().is_empty() {
        "book.epub"
    } else {
        safe_name.trim()
    });

    let client = Client::builder().timeout(Duration::from_secs(90)).build()?;
    let resp = client.get(parsed_url).headers(headers).send().await?;
    ensure!(
        resp.status().is_success(),
        "下载文件失败（HTTP {}）",
        resp.status().as_u16()
    );
    let bytes = resp.bytes().await?;
    ensure!(
        bytes.len() <= 200 * 1024 * 1024,
        "下载文件超过 200 MB 上限"
    );
    std::fs::write(&dest, &bytes)?;

    let imported = import_book_from_path(state, &dest.to_string_lossy(), false);
    let _ = std::fs::remove_dir_all(&job_dir);
    imported
}

pub fn run_feed_fetch(
    state: &SipState,
    plugin_id: &str,
    cursor: Option<&str>,
) -> Result<PluginExecutionResult> {
    run_plugin_action(state, plugin_id, "feedFetchItems", &json!({ "cursor": cursor }))
}

pub fn run_sync(state: &SipState, plugin_id: &str, payload: &Value) -> Result<PluginExecutionResult> {
    run_plugin_action(state, plugin_id, "syncPush", payload)
}

pub fn build_agent_prompt(scenario: &str, idea: &str) -> String {
    let custom = if idea.trim().is_empty() {
        match scenario {
            "obsidian" => "将文章、划线和读书笔记导出到我亲选的本地 Obsidian/Logseq 文件夹",
            "openlist" => "接入我的自建 OpenList/AList 网盘或私有网盘，浏览目录并一键导入电子书",
            "opds" => "接入我的私有 OPDS 1.2 书库，支持搜索和下载 EPUB",
            "feed" => "抓取某个没有 RSS 的网站/专栏，转成 Sip 阅读流",
            _ => "将文章、划线和读书笔记一键导出到 Notion / Flomo / 飞书等外部服务",
        }
    } else {
        idea.trim()
    };

    let kind_hint = match scenario {
        "openlist" | "opds" => "catalog",
        "feed" => "feed",
        _ => "exporter",
    };

    format!(
        r#"请帮我为 Sip（细品）桌面端开发一个社区插件（sip-plugin/v2），需求如下：
{custom}

请全程自主完成以下步骤（我是零基础用户，能自动完成的事不要让我手写代码）：
1. 先运行 `sip plugin skill` 读取完整的 Sip 插件开发规范与安全规则。
2. 运行 `sip plugin init my-{kind_hint}-plugin --kind {kind_hint}` 生成脚手架。
3. 编写 `manifest.json`（只声明最小必需权限：`domains` 白名单、`localNetwork`、`fs: "none" | "user-picked-dir"`、`secrets`）和纯 JS 数据逻辑 `main.js`（不要写 UI，不要使用 eval / new Function / require / import / child_process）。
4. 运行 `sip plugin validate ./my-{kind_hint}-plugin` 确保安全扫描和校验通过。
5. 运行 `sip plugin test ./my-{kind_hint}-plugin` 在真实 Rust Boa 沙箱中验证通过。
6. 运行 `sip plugin install ./my-{kind_hint}-plugin` 本地试装到我的 Sip 桌面端。
7. 最后运行 `sip plugin pack ./my-{kind_hint}-plugin` 生成 SHA-256 与 `registryEntry`。若我同意上架社区市场，可将插件推送到我公开 GitHub 仓库的固定 Tag 后，直接 POST 到 `https://sip-plugins.qiaomu.ai/api/submissions`（JSON 含 `manifestUrl` 与 `liabilityAccepted: true`），或运行 `sip plugin publish` 发起 PR（注明合规与法律责任由提交者本人承担）。

如果需要我提供 API Token、服务地址或选择目录，请用简短大白话向我确认。"#
    )
}
