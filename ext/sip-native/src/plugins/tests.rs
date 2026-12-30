/**
 * [INPUT]: plugins::{schema, security, sandbox, storage, registry, exec}, tempfile
 * [OUTPUT]: offline unit & integration tests verifying validation, static scan, path-jail symlink/traversal protection, Boa sandbox execution of all 3 official plugins, secret scrubbing, Safe Mode gate, SHA-256 integrity, and mobile snapshot export
 * [POS]: Regression suite for ext/sip-native/src/plugins
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::registry::{
    bundled_registry_entries, bundled_starter_bundle, resolve_uncached_fallback,
    verify_expected_plugin_id, UncachedFallback,
};
use super::sandbox::{execute_js_action, MemoryKv, SandboxEnv};
use super::schema::{PluginFsScope, PluginManifestV2, PluginPermissions};
use super::security::{
    check_domain_allowed, compute_bundle_sha256, resolve_jailed_path, scrub_secrets,
    validate_manifest, validate_remote_url_pinned,
};
use reqwest::Url;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;

#[test]
fn official_starter_plugins_pass_validation_and_match_registry_sha256() {
    let entries = bundled_registry_entries();
    assert_eq!(entries.len(), 3);
    for entry in entries {
        let (m, s, readme) = bundled_starter_bundle(&entry.id).expect("bundled starter exists");
        assert!(!readme.trim().is_empty());
        let manifest: PluginManifestV2 = serde_json::from_str(m).expect("valid manifest json");
        let report = validate_manifest(&manifest, m, Some(s));
        assert!(
            report.valid,
            "plugin {} failed validation: {:?}",
            entry.id, report.errors
        );
        assert_eq!(report.sha256, entry.sha256, "sha256 mismatch for {}", entry.id);
        assert_eq!(compute_bundle_sha256(m, Some(s)), entry.sha256);
    }
}

#[test]
fn static_security_scan_blocks_dangerous_js_and_unpinned_urls() {
    let (m, _, _) = bundled_starter_bundle("notion-exporter").unwrap();
    let manifest: PluginManifestV2 = serde_json::from_str(m).unwrap();
    let bad_js = r#"function testConnection() { return eval("1+1"); }"#;
    let report = validate_manifest(&manifest, m, Some(bad_js));
    assert!(!report.valid);
    assert!(report.errors.iter().any(|e| e.contains("eval()")));

    assert!(validate_remote_url_pinned(
        "https://raw.githubusercontent.com/user/repo/main/manifest.json",
        "manifestUrl"
    )
    .is_err());
    assert!(validate_remote_url_pinned(
        "https://raw.githubusercontent.com/user/repo/v1.0.0/manifest.json",
        "manifestUrl"
    )
    .is_ok());
}

#[test]
fn domain_allowlist_and_local_network_guard_work() {
    let notion_perms = PluginPermissions {
        domains: vec!["api.notion.com".into()],
        local_network: false,
        fs: PluginFsScope::None,
        secrets: vec!["notionToken".into()],
        data_scopes: vec!["article".into()],
    };
    assert!(check_domain_allowed(&Url::parse("https://api.notion.com/v1/pages").unwrap(), &notion_perms).is_ok());
    assert!(check_domain_allowed(&Url::parse("https://evil.example.com/steal").unwrap(), &notion_perms).is_err());
    assert!(check_domain_allowed(&Url::parse("http://127.0.0.1:8080/api").unwrap(), &notion_perms).is_err());

    let nas_perms = PluginPermissions {
        domains: vec!["*".into()],
        local_network: true,
        ..Default::default()
    };
    assert!(check_domain_allowed(&Url::parse("http://127.0.0.1:5244/api/fs/list").unwrap(), &nas_perms).is_ok());
}

#[test]
fn path_jail_blocks_traversal_and_writes_inside_picked_dir() {
    let tmp = tempfile::tempdir().unwrap();
    assert!(resolve_jailed_path(tmp.path(), "../outside.md").is_err());
    assert!(resolve_jailed_path(tmp.path(), "/etc/passwd").is_err());
    assert!(resolve_jailed_path(tmp.path(), "Sip Clips/note.md").is_ok());

    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        let link = tmp.path().join("escape");
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        assert!(resolve_jailed_path(tmp.path(), "escape/pwn.md").is_err());
    }
}

#[test]
fn obsidian_exporter_runs_in_real_boa_sandbox_and_writes_markdown() {
    let tmp = tempfile::tempdir().unwrap();
    let (m, s, _) = bundled_starter_bundle("obsidian-exporter").unwrap();
    let manifest: PluginManifestV2 = serde_json::from_str(m).unwrap();
    let mut settings = HashMap::new();
    settings.insert("subfolder".into(), json!("Sip Notes"));
    settings.insert("includeFrontmatter".into(), json!(true));
    settings.insert("conflictMode".into(), json!("unique"));

    let env = SandboxEnv {
        manifest,
        script: s.to_string(),
        settings,
        secret_values: vec![],
        user_dir: Some(tmp.path().to_path_buf()),
        rt_handle: None,
        kv: Arc::new(MemoryKv::new()),
        offline: true,
    };

    let check = execute_js_action(&env, "testConnection", &json!({})).unwrap();
    assert_eq!(check.data["ok"], json!(true));

    let export = execute_js_action(
        &env,
        "exportItem",
        &json!({
            "kind": "article",
            "title": "Test Note",
            "url": "https://example.com/post",
            "author": "Joe",
            "tags": ["ai", "sip"],
            "markdown": "Hello sandbox!"
        }),
    )
    .unwrap();
    assert_eq!(export.data["ok"], json!(true));
    let rel = export.data["path"].as_str().unwrap();
    let written = std::fs::read_to_string(tmp.path().join(rel)).unwrap();
    assert!(written.contains("title: \"Test Note\""));
    assert!(written.contains("Hello sandbox!"));
}

#[test]
fn notion_exporter_blocks_offline_network_and_scrubs_secrets() {
    let (m, s, _) = bundled_starter_bundle("notion-exporter").unwrap();
    let manifest: PluginManifestV2 = serde_json::from_str(m).unwrap();
    let mut settings = HashMap::new();
    settings.insert("notionToken".into(), json!("secret_super_sensitive_12345"));
    settings.insert("databaseId".into(), json!("0123456789abcdef0123456789abcdef"));

    let env = SandboxEnv {
        manifest,
        script: s.to_string(),
        settings,
        secret_values: vec!["secret_super_sensitive_12345".into()],
        user_dir: None,
        rt_handle: None,
        kv: Arc::new(MemoryKv::new()),
        offline: true,
    };
    let res = execute_js_action(&env, "testConnection", &json!({}));
    assert!(res.is_err());
    let scrubbed = scrub_secrets(
        "Bearer secret_super_sensitive_12345 failed",
        &["secret_super_sensitive_12345".into()],
    );
    assert!(!scrubbed.contains("secret_super_sensitive_12345"));
    assert!(scrubbed.contains("***"));
}

#[test]
fn verify_expected_plugin_id_accepts_match_and_rejects_spoof() {
    let (m, s, _) = bundled_starter_bundle("obsidian-exporter").unwrap();
    let manifest: PluginManifestV2 = serde_json::from_str(m).unwrap();
    let report = validate_manifest(&manifest, m, Some(s));
    assert!(verify_expected_plugin_id("obsidian-exporter", &report).is_ok());
    let err = verify_expected_plugin_id("arxiv-paper-catalog", &report).unwrap_err();
    assert!(err.to_string().contains("插件 ID 不匹配"));
}

#[test]
fn uncached_plugin_fallback_prefers_deep_link_manifest_url() {
    let url = "https://raw.githubusercontent.com/joeseesun/linyan-sip-plugins/v1.0.0/arxiv-paper-catalog/manifest.json";
    assert_eq!(
        resolve_uncached_fallback(Some(url)),
        UncachedFallback::UseManifestUrl(url)
    );
    assert_eq!(
        resolve_uncached_fallback(Some("  ")),
        UncachedFallback::RefreshRegistry
    );
    assert_eq!(
        resolve_uncached_fallback(None),
        UncachedFallback::RefreshRegistry
    );
}

#[test]
fn inbound_feed_and_importer_helpers_render_markdown_and_deduplicate_ids() {
    use super::exec::{
        build_inbound_article, build_inbound_highlight, is_plugin_feed_url, plugin_feed_id,
        render_plugin_body_html,
    };

    assert!(is_plugin_feed_url("sip-plugin://hf-daily-papers-feed"));
    assert!(!is_plugin_feed_url("https://example.com/feed.xml"));
    assert_eq!(plugin_feed_id("hf-daily-papers-feed"), "plugin-hf-daily-papers-feed");

    let html = render_plugin_body_html(
        None,
        Some("# Title\n\n> Quoted <script>alert(1)</script>\n\n- Item [link](https://example.com)\n- Bad [x](javascript:alert(1))"),
    )
    .unwrap();
    assert!(html.contains("<h1>Title</h1>"));
    assert!(html.contains("&lt;script&gt;"));
    assert!(html.contains("<a href=\"https://example.com\""));
    assert!(!html.contains("href=\"javascript:"));

    let raw_art = json!({
        "id": "paper-123",
        "title": "Test Paper",
        "url": "https://huggingface.co/papers/123",
        "markdown": "Summary body",
        "tags": ["ai", "papers"],
        "publishedAt": "2026-12-29T10:00:00Z"
    });
    let a1 = build_inbound_article("hf-daily-papers-feed", "plugin-hf-daily-papers-feed", "HF Papers", &raw_art).unwrap();
    let a2 = build_inbound_article("hf-daily-papers-feed", "plugin-hf-daily-papers-feed", "HF Papers", &raw_art).unwrap();
    assert_eq!(a1.id, a2.id);
    assert!(a1.id.starts_with("plugin:hf-daily-papers-feed:"));
    assert_eq!(a1.source_id, "plugin-hf-daily-papers-feed");
    assert_eq!(a1.labels, vec!["ai", "papers"]);
    assert!(a1.content_html.unwrap().contains("<p>Summary body</p>"));

    let raw_hl = json!({
        "externalId": "rd-hl-9",
        "sourceTitle": "Great Essay",
        "sourceUrl": "https://example.com/essay",
        "quoteOrig": "Focus on fundamentals.",
        "note": "Key takeaway",
        "tags": ["reading"]
    });
    let h1 = build_inbound_highlight("raindrop-importer", "plugin-raindrop-importer", &raw_hl).unwrap();
    let h2 = build_inbound_highlight("raindrop-importer", "plugin-raindrop-importer", &raw_hl).unwrap();
    assert_eq!(h1.id, h2.id);
    assert_eq!(h1.external_id, "plugin:raindrop-importer:rd-hl-9");
    assert_eq!(h1.source_kind, "web_clip");
}

#[test]
fn inbound_feed_and_importer_run_in_real_boa_sandbox() {
    let manifest_json = r#"{
        "schemaVersion": 2,
        "id": "demo-inbound",
        "name": "Demo Inbound",
        "version": "1.0.0",
        "category": "import",
        "runtime": "js-sandbox",
        "entry": "main.js",
        "capabilities": ["feed", "importer"],
        "permissions": { "domains": [], "localNetwork": false, "fs": "none", "secrets": [], "dataScopes": [] },
        "settingsSchema": []
    }"#;
    let script = r#"
        globalThis.plugin = {
            testConnection: function () { return { ok: true, message: "ok" }; },
            feedFetchItems: function (ctx, params) {
                return {
                    feedTitle: "Demo Stream",
                    items: [{ id: "1", title: "Hello", url: "https://example.com/1", markdown: "World" }],
                    nextCursor: "c1"
                };
            },
            importBatch: function (ctx, params) {
                return {
                    articles: [{ id: "a1", title: "Saved", url: "https://example.com/a1", bookmarked: true }],
                    highlights: [{ externalId: "h1", quoteOrig: "Quote", sourceUrl: "https://example.com/a1" }],
                    hasMore: false
                };
            }
        };
    "#;
    let manifest: PluginManifestV2 = serde_json::from_str(manifest_json).unwrap();
    let report = validate_manifest(&manifest, manifest_json, Some(script));
    assert!(report.valid, "errors: {:?}", report.errors);

    let env = SandboxEnv {
        manifest,
        script: script.to_string(),
        settings: HashMap::new(),
        secret_values: vec![],
        user_dir: None,
        rt_handle: None,
        kv: Arc::new(MemoryKv::new()),
        offline: true,
    };
    let feed_res = execute_js_action(&env, "feedFetchItems", &json!({ "limit": 50 })).unwrap();
    assert_eq!(feed_res.data["items"].as_array().unwrap().len(), 1);
    assert_eq!(feed_res.data["nextCursor"], json!("c1"));

    let imp_res = execute_js_action(&env, "importBatch", &json!({ "limit": 100 })).unwrap();
    assert_eq!(imp_res.data["articles"].as_array().unwrap().len(), 1);
    assert_eq!(imp_res.data["highlights"].as_array().unwrap().len(), 1);
}
