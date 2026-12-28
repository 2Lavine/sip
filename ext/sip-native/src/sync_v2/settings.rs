//! [INPUT]: 上层提供本机数据库与同步传输层。协议来自 sip-sync-core。
//! [OUTPUT]: 阅读记忆、界面与模型偏好。
//! [POS]: 共享键白名单隔离快捷提示词。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

// ── 8. AI Reading Memory ─────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub(super) async fn sync_v2_memory(
    state: &SipState,
    client: &SyncTransport,
    device_id: &str,
    clock: &mut HlcClock,
    peer_manifests: &[(String, DeviceManifest, Option<String>)],
    peer_marks: &BTreeMap<String, PeerMark>,
    own_hashes: &mut BTreeMap<String, String>,
    own_manifest: &mut DeviceManifest,
    _ts: u64,
    force_scan: bool,
    report: &mut SyncV2Report,
) -> Result<bool> {
    let local = {
        let db = state.rss_db.lock();
        let md = db.get_sip_settings().ai_memory_markdown;
        let mts = db
            .get_kv("ai_memory_updated_at")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        MemoryDomain {
            version: PROTOCOL_VERSION,
            updated_hlc: clock.last(),
            memory_md: Lww::new(md, Hlc::from_legacy_ms(mts)),
            entries: BTreeMap::new(),
        }
    };
    let mut merged = local.clone();
    let mut got_remote = false;
    for (pid, manifest, _) in peer_manifests {
        if !domain_changed_on_peer(pid, manifest, DOMAIN_MEMORY, peer_marks, force_scan) {
            continue;
        }
        if let Some(remote) =
            fetch_gz_domain::<MemoryDomain>(client, &device_domain_path(pid, DOMAIN_MEMORY)).await?
        {
            merged = merge_memory(&merged, &remote);
            got_remote = true;
        }
    }
    if got_remote && merged.memory_md.value != local.memory_md.value {
        let db = state.rss_db.lock();
        let mut s = db.get_sip_settings();
        s.ai_memory_markdown = merged.memory_md.value.clone();
        let _ = db.save_sip_settings(&s);
        let _ = db.set_kv("ai_memory_updated_at", &merged.memory_md.hlc.as_ms().to_string());
        report.memory_synced = true;
    }
    put_gz_if_changed(
        client,
        &device_domain_path(device_id, DOMAIN_MEMORY),
        &merged,
        DOMAIN_MEMORY,
        own_hashes,
        &mut own_manifest.domain_hashes,
    )
    .await
}

// ── 9. Settings & Non-Local AI Config ────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub(super) async fn sync_v2_settings(
    state: &SipState,
    client: &SyncTransport,
    device_id: &str,
    clock: &mut HlcClock,
    peer_manifests: &[(String, DeviceManifest, Option<String>)],
    peer_marks: &BTreeMap<String, PeerMark>,
    own_hashes: &mut BTreeMap<String, String>,
    own_manifest: &mut DeviceManifest,
    sync_app_settings: bool,
    sync_ai_cfg: bool,
    _ts: u64,
    force_scan: bool,
    report: &mut SyncV2Report,
) -> Result<bool> {
    let mut local = SettingsDomain {
        version: PROTOCOL_VERSION,
        updated_hlc: clock.last(),
        app_settings: BTreeMap::new(),
        ai_config: BTreeMap::new(),
    };
    if sync_app_settings {
        let db = state.rss_db.lock();
        let settings = db.get_sip_settings();
        let sts = db
            .get_kv("sip_settings_updated_at")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let shlc = Hlc::from_legacy_ms(sts);
        if let Ok(Value::Object(map)) = serde_json::to_value(&settings) {
            for &k in SYNCED_SETTINGS_ALLOWLIST {
                if let Some(v) = map.get(k) {
                    local
                        .app_settings
                        .insert(k.to_string(), Lww::new(v.clone(), shlc.clone()));
                }
            }
        }
    }
    if sync_ai_cfg {
        let stored = media_ops::get_settings(&state.subcast).unwrap_or(Value::Null);
        let shared = subcast_core::ai_sync::shared_settings(&stored);
        let ai_ts = state
            .rss_db
            .lock()
            .get_kv("sync_v2_ai_config_updated_at")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let ai_hlc = Hlc::from_legacy_ms(ai_ts);
        for (k, v) in shared {
            if k == "providers" {
                if let Some(obj) = v.as_object() {
                    let filtered: serde_json::Map<String, Value> = obj
                        .iter()
                        .filter(|(id, def)| !is_local_only_provider(id, Some(def)))
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    local
                        .ai_config
                        .insert(k, Lww::new(Value::Object(filtered), ai_hlc.clone()));
                }
            } else {
                local.ai_config.insert(k, Lww::new(v, ai_hlc.clone()));
            }
        }
    }

    let mut merged = local.clone();
    let mut got_remote = false;
    for (pid, manifest, _) in peer_manifests {
        if !domain_changed_on_peer(pid, manifest, DOMAIN_SETTINGS, peer_marks, force_scan) {
            continue;
        }
        if let Some(remote) =
            fetch_gz_domain::<SettingsDomain>(client, &device_domain_path(pid, DOMAIN_SETTINGS))
                .await?
        {
            merged = merge_settings(&merged, &remote);
            got_remote = true;
        }
    }

    // 本机与对端共同过滤，避免转发未启用的配置。快捷提示词只走专用授权。
    merged.app_settings.retain(|k, _| sync_app_settings && SYNCED_SETTINGS_ALLOWLIST.contains(&k.as_str()));
    merged.ai_config.retain(|k, _| sync_ai_cfg && k != "quickPrompts"
        && subcast_core::ai_sync::SHARED_KEYS.contains(&k.as_str()));
    if got_remote {
        if sync_app_settings {
            let db = state.rss_db.lock();
            let current = db.get_sip_settings();
            if let Ok(Value::Object(mut map)) = serde_json::to_value(&current) {
                let mut changed = false;
                let mut max_ts = 0i64;
                for &k in SYNCED_SETTINGS_ALLOWLIST {
                    if let Some(lww) = merged.app_settings.get(k) {
                        if map.get(k) != Some(&lww.value) {
                            map.insert(k.to_string(), lww.value.clone());
                            changed = true;
                            max_ts = max_ts.max(lww.hlc.as_ms());
                        }
                    }
                }
                if changed {
                    if let Ok(updated) = serde_json::from_value(Value::Object(map)) {
                        let _ = db.save_sip_settings(&updated);
                        let _ = db.set_kv("sip_settings_updated_at", &max_ts.to_string());
                        report.settings_synced = true;
                    }
                }
            }
        }
        if sync_ai_cfg && !merged.ai_config.is_empty() {
            let mut stored = media_ops::get_settings(&state.subcast).unwrap_or_else(|_| json!({}));
            if let Some(obj) = stored.as_object_mut() {
                let mut changed = false;
                let mut max_ts = 0i64;
                for (k, lww) in &merged.ai_config {
                    if k == "providers" {
                        if let Some(rem_p) = lww.value.as_object() {
                            let cur_p = obj
                                .entry("providers".to_string())
                                .or_insert_with(|| json!({}));
                            if let Some(cur_obj) = cur_p.as_object_mut() {
                                for (pid, pdef) in rem_p {
                                    if !is_local_only_provider(pid, Some(pdef))
                                        && cur_obj.get(pid) != Some(pdef)
                                    {
                                        cur_obj.insert(pid.clone(), pdef.clone());
                                        changed = true;
                                        max_ts = max_ts.max(lww.hlc.as_ms());
                                    }
                                }
                            }
                        }
                    } else if obj.get(k) != Some(&lww.value) {
                        obj.insert(k.clone(), lww.value.clone());
                        changed = true;
                        max_ts = max_ts.max(lww.hlc.as_ms());
                    }
                }
                if changed {
                    let raw = serde_json::to_string(&stored)?;
                    let _ = media_db::set_setting(&state.subcast.db.lock(), "app", &raw);
                    let _ = state
                        .rss_db
                        .lock()
                        .set_kv("sync_v2_ai_config_updated_at", &max_ts.to_string());
                    report.ai_config_synced = true;
                }
            }
        }
    }

    put_gz_if_changed(
        client,
        &device_domain_path(device_id, DOMAIN_SETTINGS),
        &merged,
        DOMAIN_SETTINGS,
        own_hashes,
        &mut own_manifest.domain_hashes,
    )
    .await
}
