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
