/**
 * [INPUT]: depends on schema, security, sandbox, storage, registry, exec sub-modules
 * [OUTPUT]: exports neutral sip-plugin/v2 desktop plugin marketplace engine (Safe Mode, JS sandbox, decentralized registries, SHA-256 verification, exporter/catalog/feed/sync dispatch)
 * [POS]: ext/sip-native/src/plugins — zero third-party code bundled beyond 3 MIT reference starter plugins
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
pub mod exec;
pub mod registry;
pub mod sandbox;
pub mod schema;
pub mod security;
pub mod storage;

#[cfg(test)]
mod tests;

pub use exec::{
    build_agent_prompt, is_plugin_feed_url, plugin_feed_id, refresh_plugin_feed,
    run_catalog_import, run_catalog_list, run_catalog_search, run_export, run_feed_fetch,
    run_inbound_import, run_plugin_action, run_sync, test_plugin_connection,
};
pub use registry::{
    add_registry, browse_marketplace, install_plugin, preview_plugin, record_plugin_view,
    refresh_registries, remove_registry, toggle_registry, uninstall_plugin, update_plugin,
};
pub use schema::*;
pub use security::{compute_bundle_sha256, sha256_hex, validate_manifest};
pub use storage::{
    export_mobile_compatible_snapshot, get_safe_mode_state, list_installed_plugins,
    list_registries, save_plugin_settings, set_plugin_enabled, set_safe_mode,
};
