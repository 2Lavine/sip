//! [INPUT]: 只合并摘要匹配的设备副本。上层提供本机数据库与同步传输层。协议来自 sip-sync-core。
//! [OUTPUT]: 订阅、分组和节目（导出前解包本机回环代理封面图）。
//! [POS]: 按用户授权拆分订阅与媒体。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

// ── 2. Subscriptions & Lossless 2-Level Folders ──────────────────────────────

fn collect_local_subscriptions_domain(
    state: &SipState,
    clock: &HlcClock,
) -> Result<SubscriptionsDomain> {
    // SubCast media shows collected first so polluted mirror rows can be filtered out of `feeds`.
    let mut media_shows = BTreeMap::new();
    let mut local_media_keys = std::collections::BTreeSet::new();
    {
        let conn = state.subcast.db.lock();
        if let Ok(shows) = media_db::list_shows(&conn) {
            for s in shows {
                if s.id == media_model::SINGLE_SHOW_ID || s.feed_url.trim().is_empty() {
                    continue;
                }
                let key = canonical_feed_key(&s.feed_url);
                local_media_keys.insert(key.clone());
                media_shows.insert(
                    key.clone(),
                    SyncedMediaShow {
                        key,
                        id: s.id,
                        feed_url: s.feed_url,
                        kind: s.kind,
                        title: s.title,
                        author: s.author.unwrap_or_default(),
                        cover: s
                            .cover
                            .as_deref()
                            .map(content::unwrap_local_proxy_image)
                            .unwrap_or_default(),
                        link: s.link.unwrap_or_default(),
                        alias: String::new(),
                        group_name: String::new(),
                        updated_hlc: Hlc::from_legacy_ms(s.updated_at),
                        deleted_hlc: Hlc::zero(),
                    },
                );
            }
        }
        if let Ok(subs) = media_db::list_sync_subs(&conn) {
            for sub in subs {
                if let Some(del_ts) = sub.deleted_at {
                    let key = canonical_feed_key(&sub.feed_url);
                    let dh = Hlc::from_legacy_ms(del_ts);
                    media_shows
                        .entry(key.clone())
                        .and_modify(|s| {
                            if dh > s.updated_hlc && dh > s.deleted_hlc {
                                s.deleted_hlc = dh.clone();
                            }
                        })
                        .or_insert_with(|| SyncedMediaShow {
                            key,
                            feed_url: sub.feed_url,
                            deleted_hlc: dh,
                            ..Default::default()
                        });
                }
            }
        }
    }

    let db = state.rss_db.lock();
    let org_ts = db
        .get_kv("subscriptions_org_updated_at")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let org_hlc = Hlc::from_legacy_ms(org_ts);

    let mut feeds = BTreeMap::new();
    for f in db.list_personal_feeds()? {
        if is_polluted_media_feed(&f.id, &f.feed_kind, &f.url, &local_media_keys) {
            continue;
        }
        let key = canonical_feed_key(&f.url);
        let f_hlc = Hlc::from_legacy_ms(f.updated_at.max(f.created_at));
        let kind = normalize_desktop_feed_kind(&f.id, &f.feed_kind, &f.platform, &f.url);
        let platform = if !f.platform.trim().is_empty() {
            f.platform
        } else if kind == "social" {
            infer_social_platform(&f.url).to_string()
        } else {
            String::new()
        };
        let fetch_mode = if is_desktop_only_feed(&f.id, kind, &platform, &f.url) {
            "desktop_only".to_string()
        } else {
            "direct".to_string()
        };
        feeds.insert(
            key.clone(),
            SyncedFeed {
                key,
                id: f.id,
                url: f.url,
                title: f.title,
                site_url: f.site_url.unwrap_or_default(),
                icon_url: f.avatar_url.unwrap_or_default(),
                kind: kind.to_string(),
                platform,
                handle: f.handle,
                folder: f.group_name,
                fetch_mode,
                auto_translate: false,
                created_at: f.created_at,
                updated_hlc: f_hlc.clone(),
                folder_hlc: f_hlc,
                deleted_hlc: Hlc::zero(),
            },
        );
    }
    for (url, del_ts) in db.list_sync_tombstones("feed_url") {
        let key = canonical_feed_key(&url);
        feeds
            .entry(key.clone())
            .and_modify(|f| {
                let dh = Hlc::from_legacy_ms(del_ts);
                if dh > f.deleted_hlc {
                    f.deleted_hlc = dh;
                }
            })
            .or_insert_with(|| SyncedFeed {
                key,
                url,
                deleted_hlc: Hlc::from_legacy_ms(del_ts),
                ..Default::default()
            });
    }

    let folder_list = db.list_feed_folders();
    let parents = db.get_feed_folder_parents();
    let del_folders = db.list_sync_tombstones("folder");
    let mut folders = BTreeMap::new();
    for (idx, name) in folder_list.iter().enumerate() {
        let parent = parents.get(name).cloned().filter(|p| !p.is_empty());
        folders.insert(
            name.clone(),
            SyncedFolder {
                name: name.clone(),
                parent,
                order: idx as i32,
                parent_hlc: org_hlc.clone(),
                order_hlc: org_hlc.clone(),
                updated_hlc: org_hlc.clone(),
                deleted_hlc: Hlc::zero(),
            },
        );
    }
    for (name, del_ts) in del_folders {
        if !folder_list.contains(&name) {
            folders.insert(
                name.clone(),
                SyncedFolder {
                    name,
                    deleted_hlc: Hlc::from_legacy_ms(del_ts),
                    ..Default::default()
                },
            );
        }
    }

    let mut qiaomu_overrides = BTreeMap::new();
    for o in db.list_qiaomu_source_overrides()? {
        qiaomu_overrides.insert(
            o.id.clone(),
            sip_sync_core::SyncedQiaomuOverride {
                id: o.id,
                subscribed: o.subscribed,
                alias: o.custom_name,
                folder: o.group_name,
                updated_hlc: Hlc::from_legacy_ms(o.updated_at),
                deleted_hlc: Hlc::zero(),
            },
        );
    }

    let media_show_groups = db
        .get_media_show_groups()
        .into_iter()
        .map(|(k, v)| (k, Lww::new(v, org_hlc.clone())))
        .collect();
    let media_show_names = db
        .get_media_show_names()
        .into_iter()
        .map(|(k, v)| (k, Lww::new(v, org_hlc.clone())))
        .collect();
    let subscription_order = db
        .get_subscription_order()
        .into_iter()
        .map(|(k, v)| (k, Lww::new(v, org_hlc.clone())))
        .collect();
    drop(db);

    Ok(SubscriptionsDomain {
        version: PROTOCOL_VERSION,
        updated_hlc: clock.last(),
        feeds,
        media_shows,
        qiaomu_overrides,
        folders,
        media_show_groups,
        media_show_names,
        subscription_order,
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn sync_v2_subscriptions(
    state: &SipState,
    scopes: &AppSyncScopes,
    client: &SyncTransport,
    device_id: &str,
    clock: &mut HlcClock,
    peer_manifests: &[(String, DeviceManifest, Option<String>)],
    peer_marks: &BTreeMap<String, PeerMark>,
    own_hashes: &mut BTreeMap<String, String>,
    own_manifest: &mut DeviceManifest,
    pending: &mut Vec<PendingUpload>,
    peer_mismatch: &mut PeerSyncHealth,
    _ts: u64,
    force_scan: bool,
    report: &mut SyncV2Report,
) -> Result<bool> {
    let local = collect_local_subscriptions_domain(state, clock)?;
    let mut merged = local.clone();
    let mut got_remote = false;
    for (pid, manifest, _) in peer_manifests {
        if !domain_changed_on_peer(pid, manifest, DOMAIN_SUBSCRIPTIONS, peer_marks, force_scan) {
            continue;
        }
        let Some(remote) = fetch_snapshot_or_skip::<SubscriptionsDomain>(
            client,
            pid,
            manifest,
            DOMAIN_SUBSCRIPTIONS,
            peer_mismatch,
        )
        .await?
        else {
            continue;
        };
        merged = merge_subscriptions(&merged, &remote);
        got_remote = true;
    }

    if got_remote {
        let mut applied = 0usize;
        if scopes.subscriptions {
            let media_keys: std::collections::BTreeSet<String> = local
                .media_shows
                .keys()
                .chain(merged.media_shows.keys())
                .cloned()
                .collect();
            let db = state.rss_db.lock();
            for f in merged.feeds.values() {
                if !f.deleted_hlc.is_zero() && f.deleted_hlc >= f.updated_hlc {
                    let _ = db.record_sync_tombstone("feed_url", &f.url, f.deleted_hlc.as_ms());
                    continue;
                }
                if f.url.trim().is_empty()
                    || is_polluted_media_feed(&f.id, &f.kind, &f.url, &media_keys)
                {
                    continue;
                }
                let local_existing = local.feeds.get(&f.key);
                if local_existing != Some(f) {
                    let preferred_id = local_existing
                        .filter(|l| !l.id.trim().is_empty() && !l.id.starts_with("rss:"))
                        .map(|l| l.id.clone())
                        .unwrap_or_else(|| {
                            if f.id.is_empty() {
                                format!("pf-{}", &sha256_hex(f.key.as_bytes())[..12])
                            } else {
                                f.id.clone()
                            }
                        });
                    let normalized_kind =
                        normalize_desktop_feed_kind(&preferred_id, &f.kind, &f.platform, &f.url);
                    let platform = if !f.platform.trim().is_empty() {
                        f.platform.clone()
                    } else if let Some(l) = local_existing {
                        l.platform.clone()
                    } else if normalized_kind == "social" {
                        infer_social_platform(&f.url).to_string()
                    } else {
                        String::new()
                    };
                    let handle = if !f.handle.trim().is_empty() {
                        f.handle.clone()
                    } else {
                        local_existing.map(|l| l.handle.clone()).unwrap_or_default()
                    };
                    let pf = PersonalFeed {
                        id: preferred_id,
                        title: if f.title.is_empty() {
                            f.url.clone()
                        } else {
                            f.title.clone()
                        },
                        url: f.url.clone(),
                        group_name: f.folder.clone(),
                        site_url: if f.site_url.is_empty() {
                            None
                        } else {
                            Some(f.site_url.clone())
                        },
                        updated_at: f.updated_hlc.as_ms().max(f.folder_hlc.as_ms()),
                        last_error: None,
                        unread_count: 0,
                        article_count: 0,
                        latest_published_ts: 0,
                        feed_kind: normalized_kind.to_string(),
                        platform,
                        handle,
                        avatar_url: if f.icon_url.is_empty() {
                            None
                        } else {
                            Some(f.icon_url.clone())
                        },
                        created_at: f.created_at,
                    };
                    let _ = db.upsert_personal_feed_raw(&pf);
                    applied += 1;
                }
            }

            // Apply lossless 2-level folder list + parent map
            let mut alive_folders: Vec<&SyncedFolder> = merged
                .folders
                .values()
                .filter(|f| is_folder_alive(f))
                .collect();
            alive_folders.sort_by_key(|f| (f.order, f.name.as_str()));
            let folder_names: Vec<String> = alive_folders.iter().map(|f| f.name.clone()).collect();
            let mut parents_map = BTreeMap::new();
            for f in &alive_folders {
                if let Some(ref p) = f.parent {
                    if !p.is_empty() {
                        parents_map.insert(f.name.clone(), p.clone());
                    }
                }
            }
            let parents_clean = crate::rss_db::sanitize_folder_parents(&folder_names, parents_map);
            if folder_names != db.list_feed_folders() {
                let _ = db.set_kv("feed_folders", &serde_json::to_string(&folder_names)?);
            }
            if parents_clean != db.get_feed_folder_parents() {
                let _ = db.set_kv(
                    "feed_folder_parents",
                    &serde_json::to_string(&parents_clean)?,
                );
            }
            for f in merged.folders.values() {
                if !is_folder_alive(f) {
                    let _ = db.record_sync_tombstone("folder", &f.name, f.deleted_hlc.as_ms());
                } else {
                    let _ = db.clear_sync_tombstone("folder", &f.name);
                }
            }

            let show_groups: BTreeMap<String, String> = merged
                .media_show_groups
                .iter()
                .map(|(k, v)| (k.clone(), v.value.clone()))
                .collect();
            let show_names: BTreeMap<String, String> = merged
                .media_show_names
                .iter()
                .map(|(k, v)| (k.clone(), v.value.clone()))
                .collect();
            let order_map: BTreeMap<String, Vec<String>> = merged
                .subscription_order
                .iter()
                .map(|(k, v)| (k.clone(), v.value.clone()))
                .collect();
            if scopes.media_shows && show_groups != db.get_media_show_groups() {
                let _ = db.set_kv("media_show_groups", &serde_json::to_string(&show_groups)?);
            }
            if scopes.media_shows && show_names != db.get_media_show_names() {
                let _ = db.set_kv("media_show_names", &serde_json::to_string(&show_names)?);
            }
            if order_map != db.get_subscription_order() {
                let _ = db.set_kv("subscription_order", &serde_json::to_string(&order_map)?);
            }

            for o in merged.qiaomu_overrides.values() {
                if o.deleted_hlc.is_zero() || o.updated_hlc > o.deleted_hlc {
                    let row = crate::rss_db::SyncedQiaomuOverride {
                        id: o.id.clone(),
                        subscribed: o.subscribed,
                        custom_name: o.alias.clone(),
                        group_name: o.folder.clone(),
                        updated_at: o.updated_hlc.as_ms(),
                    };
                    let _ = db.apply_qiaomu_source_override(&row);
                }
            }
        }

        // 节目与文章订阅分开授权。
        if scopes.media_shows {
            let conn = state.subcast.db.lock();
            let existing_subs = media_db::list_sync_subs(&conn).unwrap_or_default();
            for s in merged.media_shows.values() {
                let matched_local = local
                    .media_shows
                    .get(&s.key)
                    .or_else(|| {
                        local
                            .media_shows
                            .values()
                            .find(|l| l.feed_url.trim().eq_ignore_ascii_case(s.feed_url.trim()))
                    });
                let local_upd = matched_local
                    .map(|l| l.updated_hlc.clone())
                    .unwrap_or_default();
                if !s.deleted_hlc.is_zero() && s.deleted_hlc >= s.updated_hlc {
                    if s.deleted_hlc > local_upd {
                        let target_url = matched_local
                            .map(|l| l.feed_url.as_str())
                            .or_else(|| {
                                existing_subs
                                    .iter()
                                    .find(|r| r.feed_url.trim().eq_ignore_ascii_case(s.feed_url.trim()))
                                    .map(|r| r.feed_url.as_str())
                            })
                            .unwrap_or(s.feed_url.as_str());
                        if !target_url.is_empty() {
                            let _ = conn.execute(
                                "DELETE FROM sync_subs WHERE LOWER(TRIM(feed_url)) = LOWER(TRIM(?1)) AND feed_url != ?1",
                                rusqlite::params![target_url],
                            );
                            let _ = media_db::upsert_sync_sub_raw(
                                &conn,
                                target_url,
                                Some(s.deleted_hlc.as_ms()),
                                s.updated_hlc.as_ms().max(s.deleted_hlc.as_ms()),
                            );
                        }
                    }
                    continue;
                }
                if matched_local.is_none() && local.media_shows.get(&s.key) != Some(s) && !s.feed_url.is_empty() {
                    let show = media_model::Show {
                        id: if s.id.is_empty() {
                            format!("show-{}", &sha1_hex(s.key.as_bytes())[..12])
                        } else {
                            s.id.clone()
                        },
                        kind: if s.kind.is_empty() {
                            "podcast".to_string()
                        } else {
                            s.kind.clone()
                        },
                        title: if s.title.is_empty() {
                            s.feed_url.clone()
                        } else {
                            s.title.clone()
                        },
                        author: if s.author.is_empty() {
                            None
                        } else {
                            Some(s.author.clone())
                        },
                        cover: if s.cover.is_empty() {
                            None
                        } else {
                            Some(s.cover.clone())
                        },
                        feed_url: s.feed_url.clone(),
                        link: if s.link.is_empty() {
                            None
                        } else {
                            Some(s.link.clone())
                        },
                        description: None,
                        updated_at: s.updated_hlc.as_ms(),
                        unplayed: 0,
                        new_count: 0,
                    };
                    let _ = media_db::upsert_show(&conn, &show);
                    applied += 1;
                }
            }
        }
        report.subscriptions_synced = applied;
    }

    let final_local = collect_local_subscriptions_domain(state, clock)?;
    let mut out_payload = merge_subscriptions(&merged, &final_local);
    if !scopes.subscriptions {
        out_payload.feeds.clear();
        out_payload.folders.clear();
        out_payload.qiaomu_overrides.clear();
        out_payload.subscription_order.clear();
    }
    if !scopes.media_shows {
        out_payload.media_shows.clear();
        out_payload.media_show_names.clear();
        out_payload.media_show_groups.clear();
    }
    stage_gz_if_changed(
        &device_domain_path(device_id, DOMAIN_SUBSCRIPTIONS),
        &out_payload,
        DOMAIN_SUBSCRIPTIONS,
        own_hashes,
        &mut own_manifest.domain_hashes,
        pending,
    )
}
