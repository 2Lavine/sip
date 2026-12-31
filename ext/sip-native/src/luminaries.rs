/**
 * [INPUT]: depends on state::SipState, rss_db::RssDb, http_client, youtube, bilibili, ted, media, everyinfra, social_discover, rusqlite, serde_json, assets/luminaries-catalog.json
 * [OUTPUT]: 提供「群星闪耀时（Luminaries）」人物追踪模块：内置 12 位官方精选标杆人物种子与云端热更新（无损保留关注/隐藏/自定义人物与条目）、跨平台本地检索（YouTube/B站/TED/播客/EveryInfra/HN）、自定义人物增删、手动收录链接与隐藏/移除。exports ensure_tables, dispatch routes (list, detail, follow, create, delete, refresh, add_item, remove_item, sync_cloud)
 * [POS]: Native backend engine for Luminaries role-model tracking, reusing Sip's existing multi-platform search and SQLite rss_db
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{
    everyinfra, http_client, media, social_discover, state::SipState, ted, youtube,
};
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

const EMBEDDED_CATALOG: &str = include_str!("../assets/luminaries-catalog.json");
const DEFAULT_CLOUD_URL: &str = "https://rss.qiaomu.ai/api/luminaries/catalog.json";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LuminaryTimelineNode {
    pub year: String,
    pub event: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LuminaryOfficialSource {
    pub label: String,
    pub platform: String,
    pub url: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LuminaryAltSource {
    pub label: String,
    pub platform: String,
    pub url: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LuminaryItem {
    pub id: String,
    pub person_id: String,
    /// "firsthand" | "observer"
    pub tab: String,
    /// "video" | "podcast" | "article" | "book" | "social"
    pub media_type: String,
    pub platform: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub url: String,
    pub alt_sources: Vec<LuminaryAltSource>,
    pub author_or_host: Option<String>,
    pub published_year: Option<i64>,
    pub published_at: i64,
    pub duration: Option<String>,
    pub featured: bool,
    pub why_watch: Option<String>,
    pub takeaways: Vec<String>,
    pub themes: Vec<String>,
    /// "editorial" | "auto" | "user"
    pub curation_source: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LuminarySeedPerson {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub name_en: String,
    pub aliases: Vec<String>,
    pub tagline: String,
    pub domain: String,
    pub status: String,
    pub avatar_url: Option<String>,
    pub bio: String,
    pub signature_quote: Option<String>,
    pub themes: Vec<String>,
    pub timeline: Vec<LuminaryTimelineNode>,
    pub official_sources: Vec<LuminaryOfficialSource>,
    pub items: Vec<LuminaryItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LuminaryCatalogFile {
    pub version: String,
    pub updated_at: String,
    pub people: Vec<LuminarySeedPerson>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LuminarySummary {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub name_en: String,
    pub aliases: Vec<String>,
    pub tagline: String,
    pub domain: String,
    pub status: String,
    pub origin: String,
    pub avatar_url: Option<String>,
    pub signature_quote: Option<String>,
    pub themes: Vec<String>,
    pub followed: bool,
    pub followed_at: i64,
    pub firsthand_count: i64,
    pub observer_count: i64,
    pub featured_count: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LuminaryDetail {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub name_en: String,
    pub aliases: Vec<String>,
    pub tagline: String,
    pub domain: String,
    pub status: String,
    pub origin: String,
    pub avatar_url: Option<String>,
    pub bio: String,
    pub signature_quote: Option<String>,
    pub themes: Vec<String>,
    pub timeline: Vec<LuminaryTimelineNode>,
    pub official_sources: Vec<LuminaryOfficialSource>,
    pub followed: bool,
    pub followed_at: i64,
    pub cloud_version: String,
    pub synced_at: i64,
    pub updated_at: i64,
    pub items: Vec<LuminaryItem>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_url_key(url: &str) -> String {
    let u = url.trim().to_ascii_lowercase();
    let no_proto = u
        .strip_prefix("https://")
        .or_else(|| u.strip_prefix("http://"))
        .unwrap_or(&u);
    let no_www = no_proto.strip_prefix("www.").unwrap_or(no_proto);
    no_www.trim_end_matches('/').to_string()
}

fn slugify(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        let hash = fnv1a_hex(raw.trim());
        format!("custom-{hash}")
    } else {
        trimmed
    }
}

fn fnv1a_hex(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:012x}")
}

fn infer_platform(url: &str, media_type: &str) -> String {
    let low = url.to_ascii_lowercase();
    if low.contains("youtube.com") || low.contains("youtu.be") {
        "youtube".to_string()
    } else if low.contains("bilibili.com") || low.contains("b23.tv") {
        "bilibili".to_string()
    } else if low.contains("ted.com") {
        "ted".to_string()
    } else if low.contains("x.com/") || low.contains("twitter.com/") {
        "x".to_string()
    } else if low.contains("podcasts.apple.com")
        || low.contains("xiaoyuzhoufm.com")
        || low.contains("spotify.com/show")
        || low.contains("spotify.com/episode")
        || low.contains("acquired.fm")
        || low.contains("founderspodcast.com")
        || low.contains("redcircle.com")
        || media_type == "podcast"
    {
        "podcast".to_string()
    } else if low.contains("douban.com/subject") || low.contains("goodreads.com") || low.contains("amazon.com") || media_type == "book" {
        "book".to_string()
    } else {
        "web".to_string()
    }
}

fn format_duration_secs(secs: i64) -> Option<String> {
    if secs <= 0 {
        return None;
    }
    let h = secs / 3600;
    let m = (secs % 3600) / 60;
    if h > 0 {
        Some(format!("{h}h {m:02}m"))
    } else {
        Some(format!("{m}m"))
    }
}

fn normalize_tab(raw: &str) -> &'static str {
    if raw.eq_ignore_ascii_case("observer") {
        "observer"
    } else {
        "firsthand"
    }
}

fn normalize_media_type(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "video" => "video",
        "podcast" | "audio" => "podcast",
        "book" => "book",
        "social" => "social",
        _ => "article",
    }
}

fn normalize_domain(raw: &str) -> &'static str {
    match raw.trim() {
        "ai-tech" => "ai-tech",
        "business-invest" => "business-invest",
        "builders-thinkers" => "builders-thinkers",
        "leadership-state" => "leadership-state",
        _ => "builders-thinkers",
    }
}

pub fn ensure_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS luminary_profiles (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            name_en TEXT NOT NULL DEFAULT '',
            aliases_json TEXT NOT NULL DEFAULT '[]',
            tagline TEXT NOT NULL DEFAULT '',
            domain TEXT NOT NULL DEFAULT 'builders-thinkers',
            status TEXT NOT NULL DEFAULT 'active',
            origin TEXT NOT NULL DEFAULT 'official',
            followed INTEGER NOT NULL DEFAULT 0,
            followed_at INTEGER NOT NULL DEFAULT 0,
            profile_json TEXT NOT NULL DEFAULT '{}',
            cloud_version TEXT NOT NULL DEFAULT '',
            synced_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS luminary_items (
            id TEXT PRIMARY KEY,
            person_id TEXT NOT NULL,
            tab TEXT NOT NULL,
            media_type TEXT NOT NULL,
            platform TEXT NOT NULL DEFAULT 'web',
            title TEXT NOT NULL,
            title_zh TEXT,
            url TEXT NOT NULL,
            alt_sources_json TEXT NOT NULL DEFAULT '[]',
            author_or_host TEXT,
            published_year INTEGER,
            published_at INTEGER NOT NULL DEFAULT 0,
            duration TEXT,
            featured INTEGER NOT NULL DEFAULT 0,
            why_watch TEXT,
            takeaways_json TEXT NOT NULL DEFAULT '[]',
            themes_json TEXT NOT NULL DEFAULT '[]',
            curation_source TEXT NOT NULL DEFAULT 'editorial',
            hidden INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_luminary_items_person_tab
            ON luminary_items (person_id, tab, hidden);
        CREATE TABLE IF NOT EXISTS luminary_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        ",
    )?;
    Ok(())
}

fn get_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM luminary_meta WHERE key = ?1",
        params![key],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO luminary_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

fn merge_catalog_into_db(conn: &Connection, catalog: &LuminaryCatalogFile, meta_key: &str) -> Result<usize> {
    let now = now_ms();
    let mut merged_people = 0usize;
    let tx = conn.unchecked_transaction()?;
    for p in &catalog.people {
        if p.id.trim().is_empty() || p.name.trim().is_empty() {
            continue;
        }
        let aliases_json = serde_json::to_string(&p.aliases).unwrap_or_else(|_| "[]".into());
        let profile_extra = json!({
            "avatarUrl": p.avatar_url,
            "bio": p.bio,
            "signatureQuote": p.signature_quote,
            "themes": p.themes,
            "timeline": p.timeline,
            "officialSources": p.official_sources,
        });
        let profile_json = profile_extra.to_string();
        let slug = if p.slug.trim().is_empty() {
            p.id.clone()
        } else {
            p.slug.clone()
        };
        let status = if p.status == "classic" { "classic" } else { "active" };

        tx.execute(
            "INSERT INTO luminary_profiles (
                id, slug, name, name_en, aliases_json, tagline, domain, status,
                origin, followed, followed_at, profile_json, cloud_version, synced_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'official', 0, 0, ?9, ?10, ?11, ?11)
             ON CONFLICT(id) DO UPDATE SET
                slug = excluded.slug,
                name = excluded.name,
                name_en = excluded.name_en,
                aliases_json = excluded.aliases_json,
                tagline = excluded.tagline,
                domain = excluded.domain,
                status = excluded.status,
                profile_json = excluded.profile_json,
                cloud_version = excluded.cloud_version,
                synced_at = excluded.synced_at,
                updated_at = excluded.updated_at
             WHERE luminary_profiles.origin = 'official'",
            params![
                p.id,
                slug,
                p.name,
                p.name_en,
                aliases_json,
                p.tagline,
                normalize_domain(&p.domain),
                status,
                profile_json,
                catalog.version,
                now,
            ],
        )?;

        for item in &p.items {
            if item.id.trim().is_empty() || item.url.trim().is_empty() || item.title.trim().is_empty() {
                continue;
            }
            let alt_json = serde_json::to_string(&item.alt_sources).unwrap_or_else(|_| "[]".into());
            let takeaways_json = serde_json::to_string(&item.takeaways).unwrap_or_else(|_| "[]".into());
            let themes_json = serde_json::to_string(&item.themes).unwrap_or_else(|_| "[]".into());
            let tab = normalize_tab(&item.tab);
            let media_type = normalize_media_type(&item.media_type);
            let platform = if item.platform.trim().is_empty() {
                infer_platform(&item.url, media_type)
            } else {
                item.platform.trim().to_ascii_lowercase()
            };
            let published_at = item
                .published_year
                .filter(|y| *y > 1900 && *y < 2100)
                .map(|y| (y - 1970) * 31_557_600_000)
                .unwrap_or(item.published_at);

            tx.execute(
                "INSERT INTO luminary_items (
                    id, person_id, tab, media_type, platform, title, title_zh, url,
                    alt_sources_json, author_or_host, published_year, published_at,
                    duration, featured, why_watch, takeaways_json, themes_json,
                    curation_source, hidden, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, 'editorial', 0, ?18)
                 ON CONFLICT(id) DO UPDATE SET
                    tab = excluded.tab,
                    media_type = excluded.media_type,
                    platform = excluded.platform,
                    title = excluded.title,
                    title_zh = excluded.title_zh,
                    url = excluded.url,
                    alt_sources_json = excluded.alt_sources_json,
                    author_or_host = excluded.author_or_host,
                    published_year = excluded.published_year,
                    published_at = excluded.published_at,
                    duration = excluded.duration,
                    featured = excluded.featured,
                    why_watch = excluded.why_watch,
                    takeaways_json = excluded.takeaways_json,
                    themes_json = excluded.themes_json
                 WHERE luminary_items.curation_source = 'editorial'",
                params![
                    item.id,
                    p.id,
                    tab,
                    media_type,
                    platform,
                    item.title,
                    item.title_zh,
                    item.url,
                    alt_json,
                    item.author_or_host,
                    item.published_year,
                    published_at,
                    item.duration,
                    if item.featured { 1 } else { 0 },
                    item.why_watch,
                    takeaways_json,
                    themes_json,
                    now,
                ],
            )?;
        }
        merged_people += 1;
    }
    tx.execute(
        "INSERT INTO luminary_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![meta_key, catalog.version],
    )?;
    tx.commit()?;
    Ok(merged_people)
}

pub fn ensure_seeded(conn: &Connection) -> Result<()> {
    ensure_tables(conn)?;
    let catalog: LuminaryCatalogFile = serde_json::from_str(EMBEDDED_CATALOG)
        .map_err(|e| anyhow!("解析内置群星目录失败：{e}"))?;
    let existing_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM luminary_profiles", [], |r| r.get(0))
        .unwrap_or(0);
    let current_seed = get_meta(conn, "seed_version").unwrap_or_default();
    if existing_count == 0 || current_seed != catalog.version {
        merge_catalog_into_db(conn, &catalog, "seed_version")?;
    }
    Ok(())
}

fn read_summaries(conn: &Connection) -> Result<Vec<LuminarySummary>> {
    let mut stmt = conn.prepare(
        "SELECT
            p.id, p.slug, p.name, p.name_en, p.aliases_json, p.tagline, p.domain,
            p.status, p.origin, p.followed, p.followed_at, p.profile_json, p.updated_at,
            (SELECT COUNT(*) FROM luminary_items i WHERE i.person_id = p.id AND i.hidden = 0 AND i.tab = 'firsthand'),
            (SELECT COUNT(*) FROM luminary_items i WHERE i.person_id = p.id AND i.hidden = 0 AND i.tab = 'observer'),
            (SELECT COUNT(*) FROM luminary_items i WHERE i.person_id = p.id AND i.hidden = 0 AND i.featured = 1)
         FROM luminary_profiles p
         ORDER BY
            CASE WHEN p.origin = 'official' THEN 0 ELSE 1 END,
            CASE p.domain
                WHEN 'ai-tech' THEN 0
                WHEN 'business-invest' THEN 1
                WHEN 'builders-thinkers' THEN 2
                ELSE 3
            END,
            p.followed DESC,
            p.rowid ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        let aliases_json: String = r.get(4)?;
        let profile_json: String = r.get(11)?;
        let extra: Value = serde_json::from_str(&profile_json).unwrap_or_else(|_| json!({}));
        let aliases: Vec<String> = serde_json::from_str(&aliases_json).unwrap_or_default();
        let themes: Vec<String> = extra
            .get("themes")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        Ok(LuminarySummary {
            id: r.get(0)?,
            slug: r.get(1)?,
            name: r.get(2)?,
            name_en: r.get(3)?,
            aliases,
            tagline: r.get(5)?,
            domain: r.get(6)?,
            status: r.get(7)?,
            origin: r.get(8)?,
            followed: r.get::<_, i64>(9)? != 0,
            followed_at: r.get(10)?,
            avatar_url: extra.get("avatarUrl").and_then(Value::as_str).map(String::from),
            signature_quote: extra.get("signatureQuote").and_then(Value::as_str).map(String::from),
            themes,
            updated_at: r.get(12)?,
            firsthand_count: r.get(13)?,
            observer_count: r.get(14)?,
            featured_count: r.get(15)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn read_detail(conn: &Connection, person_id: &str) -> Result<LuminaryDetail> {
    let mut profile: LuminaryDetail = conn
        .query_row(
            "SELECT id, slug, name, name_en, aliases_json, tagline, domain, status, origin,
                    followed, followed_at, profile_json, cloud_version, synced_at, updated_at
             FROM luminary_profiles WHERE id = ?1",
            params![person_id],
            |r| {
                let aliases_json: String = r.get(4)?;
                let profile_json: String = r.get(11)?;
                let extra: Value = serde_json::from_str(&profile_json).unwrap_or_else(|_| json!({}));
                Ok(LuminaryDetail {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    name_en: r.get(3)?,
                    aliases: serde_json::from_str(&aliases_json).unwrap_or_default(),
                    tagline: r.get(5)?,
                    domain: r.get(6)?,
                    status: r.get(7)?,
                    origin: r.get(8)?,
                    followed: r.get::<_, i64>(9)? != 0,
                    followed_at: r.get(10)?,
                    avatar_url: extra.get("avatarUrl").and_then(Value::as_str).map(String::from),
                    bio: extra.get("bio").and_then(Value::as_str).unwrap_or("").to_string(),
                    signature_quote: extra.get("signatureQuote").and_then(Value::as_str).map(String::from),
                    themes: extra
                        .get("themes")
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default(),
                    timeline: extra
                        .get("timeline")
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default(),
                    official_sources: extra
                        .get("officialSources")
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default(),
                    cloud_version: r.get(12)?,
                    synced_at: r.get(13)?,
                    updated_at: r.get(14)?,
                    items: Vec::new(),
                })
            },
        )
        .map_err(|_| anyhow!("未找到该人物档案：{person_id}"))?;

    let mut stmt = conn.prepare(
        "SELECT id, person_id, tab, media_type, platform, title, title_zh, url,
                alt_sources_json, author_or_host, published_year, published_at,
                duration, featured, why_watch, takeaways_json, themes_json,
                curation_source, created_at
         FROM luminary_items
         WHERE person_id = ?1 AND hidden = 0
         ORDER BY featured DESC, COALESCE(published_year, 0) DESC, published_at DESC, created_at DESC",
    )?;
    let rows = stmt.query_map(params![person_id], |r| {
        let alt_json: String = r.get(8)?;
        let takeaways_json: String = r.get(15)?;
        let themes_json: String = r.get(16)?;
        Ok(LuminaryItem {
            id: r.get(0)?,
            person_id: r.get(1)?,
            tab: r.get(2)?,
            media_type: r.get(3)?,
            platform: r.get(4)?,
            title: r.get(5)?,
            title_zh: r.get(6)?,
            url: r.get(7)?,
            alt_sources: serde_json::from_str(&alt_json).unwrap_or_default(),
            author_or_host: r.get(9)?,
            published_year: r.get(10)?,
            published_at: r.get(11)?,
            duration: r.get(12)?,
            featured: r.get::<_, i64>(13)? != 0,
            why_watch: r.get(14)?,
            takeaways: serde_json::from_str(&takeaways_json).unwrap_or_default(),
            themes: serde_json::from_str(&themes_json).unwrap_or_default(),
            curation_source: r.get(17)?,
            created_at: r.get(18)?,
        })
    })?;
    for row in rows {
        profile.items.push(row?);
    }
    Ok(profile)
}

fn classify_discovered_tab(title: &str, author: &str, person_names: &[String]) -> &'static str {
    let low_t = title.to_lowercase();
    let low_a = author.to_lowercase();
    let observer_hints = [
        "acquired", "founders podcast", "explained", "biography", "profile",
        "story of", "analysis", "breakdown", "book summary", "book review",
        "传记", "深度解析", "起底", "拆解", "人物特写", "书评", "商业史", "晚点", "评传", "读懂",
    ];
    if observer_hints.iter().any(|h| low_t.contains(h) || low_a.contains(h)) {
        return "observer";
    }
    for n in person_names {
        let nl = n.trim().to_lowercase();
        if nl.len() >= 2 && low_a.contains(&nl) {
            return "firsthand";
        }
    }
    let firsthand_hints = [
        "interview", "podcast", "talk", "speech", "keynote", "q&a", "commencement",
        "conversation with", "fireside", "ted", "stanford", "annual meeting",
        "访谈", "演讲", "对话", "专访", "股东会", "股东大会", "内部讲话", "致辞", "公开课", "问答",
    ];
    if firsthand_hints.iter().any(|h| low_t.contains(h)) {
        "firsthand"
    } else {
        "observer"
    }
}

fn existing_url_keys(conn: &Connection, person_id: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT url, alt_sources_json FROM luminary_items WHERE person_id = ?1",
    ) {
        if let Ok(rows) = stmt.query_map(params![person_id], |r| {
            let url: String = r.get(0)?;
            let alts: String = r.get(1)?;
            Ok((url, alts))
        }) {
            for row in rows.flatten() {
                set.insert(normalize_url_key(&row.0));
                if let Ok(parsed) = serde_json::from_str::<Vec<LuminaryAltSource>>(&row.1) {
                    for a in parsed {
                        set.insert(normalize_url_key(&a.url));
                    }
                }
            }
        }
    }
    set
}

fn build_search_queries(detail: &LuminaryDetail) -> Vec<String> {
    let mut out = Vec::new();
    let en = detail.name_en.trim();
    let zh = detail.name.trim();
    if !en.is_empty() {
        out.push(format!("{en} interview"));
    } else if !zh.is_empty() {
        out.push(format!("{zh} 访谈"));
    }
    if !zh.is_empty() && zh != en {
        out.push(format!("{zh} 演讲 访谈"));
    }
    out
}

pub async fn discover_items_for_person(
    state: &SipState,
    person_id: &str,
) -> Result<(usize, Value)> {
    let detail = {
        let db = state.rss_db.lock();
        ensure_seeded(db.conn())?;
        read_detail(db.conn(), person_id)?
    };
    let queries = build_search_queries(&detail);
    let primary_q = queries
        .first()
        .cloned()
        .unwrap_or_else(|| detail.name.clone());
    let zh_q = if !detail.name.trim().is_empty() {
        format!("{} 访谈 演讲", detail.name.trim())
    } else {
        primary_q.clone()
    };
    let en_base = if !detail.name_en.trim().is_empty() {
        detail.name_en.trim().to_string()
    } else {
        detail.name.trim().to_string()
    };

    let mut names_for_match = vec![detail.name.clone(), detail.name_en.clone()];
    names_for_match.extend(detail.aliases.clone());

    let use_ei = everyinfra::is_configured(state);
    let (yt_res, bili_res, ted_res, pod_res, hn_res, web_res) = tokio::join!(
        youtube::search(state, &primary_q, "video", 8),
        crate::bilibili::search(state, &zh_q, "video", 6),
        ted::search(state, &en_base, 4),
        media::search_media(state, &en_base, None, Some("podcast")),
        social_discover::search_hn_posts(&en_base, "relevance", 6),
        async {
            if use_ei {
                everyinfra::search_web_tool(state, "web", &format!("{en_base} interview essay"), 6).await
            } else {
                Ok(Vec::new())
            }
        }
    );

    let mut candidates: Vec<LuminaryItem> = Vec::new();
    let now = now_ms();

    if let Ok(val) = &yt_res {
        if let Some(arr) = val["results"].as_array() {
            for row in arr {
                let vid = row["videoId"].as_str().unwrap_or("").trim();
                let title = row["title"].as_str().unwrap_or("").trim();
                let url = row["feedUrl"]
                    .as_str()
                    .map(String::from)
                    .or_else(|| (!vid.is_empty()).then(|| format!("https://www.youtube.com/watch?v={vid}")));
                let Some(url) = url else { continue };
                if title.is_empty() {
                    continue;
                }
                let author = row["author"].as_str().unwrap_or("YouTube").to_string();
                let dur = row["duration"].as_i64().and_then(format_duration_secs);
                let tab = classify_discovered_tab(title, &author, &names_for_match);
                candidates.push(LuminaryItem {
                    id: format!("auto-{person_id}-yt-{}", fnv1a_hex(&url)),
                    person_id: person_id.to_string(),
                    tab: tab.to_string(),
                    media_type: "video".to_string(),
                    platform: "youtube".to_string(),
                    title: title.to_string(),
                    title_zh: None,
                    url,
                    author_or_host: Some(author),
                    duration: dur,
                    curation_source: "auto".to_string(),
                    created_at: now,
                    ..Default::default()
                });
            }
        }
    }

    if let Ok(val) = &bili_res {
        if let Some(arr) = val["results"].as_array() {
            for row in arr {
                let title = row["title"].as_str().unwrap_or("").trim();
                let Some(url) = row["feedUrl"].as_str().map(String::from) else { continue };
                if title.is_empty() {
                    continue;
                }
                let author = row["author"].as_str().unwrap_or("B站").to_string();
                let dur = row["duration"].as_i64().and_then(format_duration_secs);
                let tab = classify_discovered_tab(title, &author, &names_for_match);
                candidates.push(LuminaryItem {
                    id: format!("auto-{person_id}-bili-{}", fnv1a_hex(&url)),
                    person_id: person_id.to_string(),
                    tab: tab.to_string(),
                    media_type: "video".to_string(),
                    platform: "bilibili".to_string(),
                    title: title.to_string(),
                    title_zh: Some(title.to_string()),
                    url,
                    author_or_host: Some(author),
                    duration: dur,
                    curation_source: "auto".to_string(),
                    created_at: now,
                    ..Default::default()
                });
            }
        }
    }

    if let Ok(val) = &ted_res {
        if let Some(arr) = val["results"].as_array() {
            for row in arr {
                let title = row["title"].as_str().unwrap_or("").trim();
                let Some(url) = row["feedUrl"].as_str().map(String::from) else { continue };
                if title.is_empty() {
                    continue;
                }
                let author = row["author"].as_str().unwrap_or("TED").to_string();
                let dur = row["duration"].as_i64().and_then(format_duration_secs);
                candidates.push(LuminaryItem {
                    id: format!("auto-{person_id}-ted-{}", fnv1a_hex(&url)),
                    person_id: person_id.to_string(),
                    tab: "firsthand".to_string(),
                    media_type: "video".to_string(),
                    platform: "ted".to_string(),
                    title: title.to_string(),
                    title_zh: None,
                    url,
                    author_or_host: Some(author),
                    duration: dur,
                    curation_source: "auto".to_string(),
                    created_at: now,
                    ..Default::default()
                });
            }
        }
    }

    if let Ok(val) = &pod_res {
        if let Some(arr) = val["results"].as_array() {
            for row in arr.iter().take(4) {
                let title = row["title"].as_str().unwrap_or("").trim();
                let Some(url) = row["feedUrl"].as_str().or_else(|| row["input"].as_str()).map(String::from) else {
                    continue;
                };
                if title.is_empty() || !url.starts_with("http") {
                    continue;
                }
                let author = row["author"].as_str().unwrap_or("播客").to_string();
                let tab = classify_discovered_tab(title, &author, &names_for_match);
                candidates.push(LuminaryItem {
                    id: format!("auto-{person_id}-pod-{}", fnv1a_hex(&url)),
                    person_id: person_id.to_string(),
                    tab: tab.to_string(),
                    media_type: "podcast".to_string(),
                    platform: "podcast".to_string(),
                    title: title.to_string(),
                    title_zh: None,
                    url,
                    author_or_host: Some(author),
                    curation_source: "auto".to_string(),
                    created_at: now,
                    ..Default::default()
                });
            }
        }
    }

    for item in hn_res {
        let title = item.title.trim();
        if title.is_empty() || !item.url.starts_with("http") {
            continue;
        }
        let tab = classify_discovered_tab(title, &item.author, &names_for_match);
        candidates.push(LuminaryItem {
            id: format!("auto-{person_id}-hn-{}", fnv1a_hex(&item.url)),
            person_id: person_id.to_string(),
            tab: tab.to_string(),
            media_type: "article".to_string(),
            platform: "web".to_string(),
            title: title.to_string(),
            title_zh: None,
            url: item.url,
            author_or_host: if item.author.is_empty() { None } else { Some(item.author) },
            curation_source: "auto".to_string(),
            created_at: now,
            ..Default::default()
        });
    }

    if let Ok(web_items) = web_res {
        for item in web_items {
            let title = item.title.trim();
            if title.is_empty() || !item.url.starts_with("http") {
                continue;
            }
            let tab = classify_discovered_tab(title, &item.author, &names_for_match);
            let media_type = if item.url.contains("youtube.com") || item.url.contains("bilibili.com") {
                "video"
            } else {
                "article"
            };
            candidates.push(LuminaryItem {
                id: format!("auto-{person_id}-web-{}", fnv1a_hex(&item.url)),
                person_id: person_id.to_string(),
                tab: tab.to_string(),
                media_type: media_type.to_string(),
                platform: infer_platform(&item.url, media_type),
                title: title.to_string(),
                title_zh: None,
                url: item.url,
                author_or_host: if item.author.is_empty() { None } else { Some(item.author) },
                curation_source: "auto".to_string(),
                created_at: now,
                ..Default::default()
            });
        }
    }

    let db = state.rss_db.lock();
    let conn = db.conn();
    let mut seen = existing_url_keys(conn, person_id);
    let mut added = 0usize;
    let tx = conn.unchecked_transaction()?;
    for item in candidates {
        let key = normalize_url_key(&item.url);
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        tx.execute(
            "INSERT OR IGNORE INTO luminary_items (
                id, person_id, tab, media_type, platform, title, title_zh, url,
                alt_sources_json, author_or_host, published_year, published_at,
                duration, featured, why_watch, takeaways_json, themes_json,
                curation_source, hidden, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '[]', ?9, NULL, 0, ?10, 0, NULL, '[]', '[]', 'auto', 0, ?11)",
            params![
                item.id,
                item.person_id,
                item.tab,
                item.media_type,
                item.platform,
                item.title,
                item.title_zh,
                item.url,
                item.author_or_host,
                item.duration,
                item.created_at,
            ],
        )?;
        added += 1;
    }
    tx.execute(
        "UPDATE luminary_profiles SET updated_at = ?2 WHERE id = ?1",
        params![person_id, now],
    )?;
    tx.commit()?;

    let sources_ok = json!({
        "youtube": yt_res.is_ok(),
        "bilibili": bili_res.is_ok(),
        "ted": ted_res.is_ok(),
        "podcast": pod_res.is_ok(),
        "web": use_ei,
    });
    Ok((added, sources_ok))
}

pub fn list(state: &SipState) -> Result<Value> {
    let db = state.rss_db.lock();
    let conn = db.conn();
    ensure_seeded(conn)?;
    let people = read_summaries(conn)?;
    let cloud_synced_at = get_meta(conn, "cloud_synced_at")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let catalog_version = get_meta(conn, "cloud_version")
        .or_else(|| get_meta(conn, "seed_version"))
        .unwrap_or_default();
    Ok(json!({
        "people": people,
        "cloudSyncedAt": cloud_synced_at,
        "catalogVersion": catalog_version,
    }))
}

pub fn detail(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少人物 id"))?;
    let db = state.rss_db.lock();
    ensure_seeded(db.conn())?;
    let detail = read_detail(db.conn(), id)?;
    Ok(json!({ "person": detail }))
}

pub fn set_follow(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少人物 id"))?;
    let followed = payload
        .get("followed")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let now = now_ms();
    let db = state.rss_db.lock();
    let conn = db.conn();
    ensure_seeded(conn)?;
    let changed = conn.execute(
        "UPDATE luminary_profiles SET followed = ?2, followed_at = ?3 WHERE id = ?1",
        params![id, if followed { 1 } else { 0 }, if followed { now } else { 0 }],
    )?;
    if changed == 0 {
        return Err(anyhow!("未找到该人物档案：{id}"));
    }
    let people = read_summaries(conn)?;
    Ok(json!({ "ok": true, "id": id, "followed": followed, "people": people }))
}

pub async fn create_custom(state: &SipState, payload: &Value) -> Result<Value> {
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请输入人物名称"))?;
    let name_en = payload
        .get("nameEn")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let tagline = payload
        .get("tagline")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("自定义追踪人物")
        .to_string();
    let domain = normalize_domain(
        payload
            .get("domain")
            .and_then(Value::as_str)
            .unwrap_or("builders-thinkers"),
    );
    let auto_discover = payload
        .get("autoDiscover")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let mut aliases: Vec<String> = payload
        .get("aliases")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    if !aliases.iter().any(|a| a.eq_ignore_ascii_case(name)) {
        aliases.push(name.to_string());
    }
    if !name_en.is_empty() && !aliases.iter().any(|a| a.eq_ignore_ascii_case(&name_en)) {
        aliases.push(name_en.clone());
    }

    let base_slug = slugify(if !name_en.is_empty() { &name_en } else { name });
    let id = format!("custom-{base_slug}-{}", &fnv1a_hex(&format!("{name}:{name_en}"))[..6]);
    let now = now_ms();
    let profile_json = json!({
        "avatarUrl": Value::Null,
        "bio": format!("由你创建的人物档案，支持一键跨平台检索访谈、演讲、播客与深度文章。"),
        "signatureQuote": Value::Null,
        "themes": [],
        "timeline": [],
        "officialSources": [],
    })
    .to_string();

    {
        let db = state.rss_db.lock();
        let conn = db.conn();
        ensure_seeded(conn)?;
        conn.execute(
            "INSERT INTO luminary_profiles (
                id, slug, name, name_en, aliases_json, tagline, domain, status,
                origin, followed, followed_at, profile_json, cloud_version, synced_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', 'custom', 1, ?8, ?9, '', 0, ?8)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                name_en = excluded.name_en,
                aliases_json = excluded.aliases_json,
                tagline = excluded.tagline,
                domain = excluded.domain,
                followed = 1,
                updated_at = excluded.updated_at",
            params![
                id,
                base_slug,
                name,
                name_en,
                serde_json::to_string(&aliases).unwrap_or_else(|_| "[]".into()),
                tagline,
                domain,
                now,
                profile_json,
            ],
        )?;
    }

    let (added_count, sources_ok) = if auto_discover {
        discover_items_for_person(state, &id)
            .await
            .unwrap_or((0, json!({})))
    } else {
        (0, json!({}))
    };

    let db = state.rss_db.lock();
    let detail = read_detail(db.conn(), &id)?;
    let people = read_summaries(db.conn())?;
    Ok(json!({
        "person": detail,
        "people": people,
        "addedCount": added_count,
        "sources": sources_ok,
    }))
}

pub fn delete_custom(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少人物 id"))?;
    let db = state.rss_db.lock();
    let conn = db.conn();
    ensure_seeded(conn)?;
    let origin: Option<String> = conn
        .query_row(
            "SELECT origin FROM luminary_profiles WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    match origin.as_deref() {
        Some("custom") => {
            conn.execute("DELETE FROM luminary_items WHERE person_id = ?1", params![id])?;
            conn.execute("DELETE FROM luminary_profiles WHERE id = ?1", params![id])?;
        }
        Some(_) => return Err(anyhow!("官方精选人物不支持删除，可取消关注")),
        None => return Err(anyhow!("未找到该人物档案")),
    }
    let people = read_summaries(conn)?;
    Ok(json!({ "ok": true, "deletedId": id, "people": people }))
}

pub async fn refresh(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少人物 id"))?;
    let (added_count, sources_ok) = discover_items_for_person(state, id).await?;
    let db = state.rss_db.lock();
    let detail = read_detail(db.conn(), id)?;
    let people = read_summaries(db.conn())?;
    Ok(json!({
        "addedCount": added_count,
        "sources": sources_ok,
        "person": detail,
        "people": people,
    }))
}

pub fn add_item(state: &SipState, payload: &Value) -> Result<Value> {
    let person_id = payload
        .get("personId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少人物 id"))?;
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .ok_or_else(|| anyhow!("请输入有效的 http/https 链接"))?;
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请输入标题"))?;
    let tab = normalize_tab(payload.get("tab").and_then(Value::as_str).unwrap_or("firsthand"));
    let media_type = normalize_media_type(
        payload.get("mediaType").and_then(Value::as_str).unwrap_or("article"),
    );
    let platform = infer_platform(url, media_type);
    let why_watch = payload
        .get("whyWatch")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let author_or_host = payload
        .get("authorOrHost")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let published_year = payload.get("publishedYear").and_then(Value::as_i64);
    let now = now_ms();
    let id = format!("user-{person_id}-{}", fnv1a_hex(&format!("{url}:{now}")));

    let db = state.rss_db.lock();
    let conn = db.conn();
    ensure_seeded(conn)?;
    conn.execute(
        "INSERT INTO luminary_items (
            id, person_id, tab, media_type, platform, title, title_zh, url,
            alt_sources_json, author_or_host, published_year, published_at,
            duration, featured, why_watch, takeaways_json, themes_json,
            curation_source, hidden, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, '[]', ?8, ?9, ?10, NULL, 0, ?11, '[]', '[]', 'user', 0, ?10)",
        params![
            id,
            person_id,
            tab,
            media_type,
            platform,
            title,
            url,
            author_or_host,
            published_year,
            now,
            why_watch,
        ],
    )?;
    let detail = read_detail(conn, person_id)?;
    let people = read_summaries(conn)?;
    Ok(json!({ "ok": true, "id": id, "person": detail, "people": people }))
}

pub fn remove_item(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少条目 id"))?;
    let db = state.rss_db.lock();
    let conn = db.conn();
    ensure_seeded(conn)?;
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT person_id, curation_source FROM luminary_items WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((person_id, source)) = row else {
        return Err(anyhow!("未找到该条目"));
    };
    if source == "editorial" {
        conn.execute(
            "UPDATE luminary_items SET hidden = 1 WHERE id = ?1",
            params![id],
        )?;
    } else {
        conn.execute("DELETE FROM luminary_items WHERE id = ?1", params![id])?;
    }
    let detail = read_detail(conn, &person_id)?;
    let people = read_summaries(conn)?;
    Ok(json!({ "ok": true, "person": detail, "people": people }))
}

pub async fn sync_cloud(state: &SipState) -> Result<Value> {
    let cloud_url = std::env::var("SIP_LUMINARIES_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_CLOUD_URL.to_string());

    let prev_etag = {
        let db = state.rss_db.lock();
        ensure_seeded(db.conn())?;
        get_meta(db.conn(), "cloud_etag")
    };

    let client = http_client::client();
    let mut req = client
        .get(&cloud_url)
        .timeout(std::time::Duration::from_secs(5));
    if let Some(etag) = prev_etag.filter(|s| !s.is_empty()) {
        req = req.header("If-None-Match", etag);
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            let db = state.rss_db.lock();
            let people = read_summaries(db.conn())?;
            return Ok(json!({ "synced": false, "fallback": true, "people": people }));
        }
    };

    if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
        let db = state.rss_db.lock();
        let _ = set_meta(db.conn(), "cloud_synced_at", &now_ms().to_string());
        let people = read_summaries(db.conn())?;
        return Ok(json!({ "synced": true, "unchanged": true, "people": people }));
    }
    if !resp.status().is_success() {
        let db = state.rss_db.lock();
        let people = read_summaries(db.conn())?;
        return Ok(json!({ "synced": false, "fallback": true, "people": people }));
    }

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let body = match resp.text().await {
        Ok(t) => t,
        Err(_) => {
            let db = state.rss_db.lock();
            let people = read_summaries(db.conn())?;
            return Ok(json!({ "synced": false, "fallback": true, "people": people }));
        }
    };
    let catalog: LuminaryCatalogFile = match serde_json::from_str::<LuminaryCatalogFile>(&body) {
        Ok(c) if !c.people.is_empty() => c,
        _ => {
            let db = state.rss_db.lock();
            let people = read_summaries(db.conn())?;
            return Ok(json!({ "synced": false, "fallback": true, "people": people }));
        }
    };

    let db = state.rss_db.lock();
    let conn = db.conn();
    let merged = merge_catalog_into_db(conn, &catalog, "cloud_version")?;
    let _ = set_meta(conn, "cloud_synced_at", &now_ms().to_string());
    if let Some(tag) = etag {
        let _ = set_meta(conn, "cloud_etag", &tag);
    }
    let people = read_summaries(conn)?;
    Ok(json!({
        "synced": true,
        "mergedPeople": merged,
        "catalogVersion": catalog.version,
        "people": people,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_seeded(&conn).unwrap();
        conn
    }

    #[test]
    fn seed_catalog_has_12_complete_luminaries() {
        let conn = mem_conn();
        let people = read_summaries(&conn).unwrap();
        assert_eq!(people.len(), 12, "expected 12 seeded luminaries");
        for p in &people {
            assert!(p.firsthand_count >= 5, "{} firsthand count too low: {}", p.id, p.firsthand_count);
            assert!(p.observer_count >= 2, "{} observer count too low: {}", p.id, p.observer_count);
            let d = read_detail(&conn, &p.id).unwrap();
            assert!(!d.bio.is_empty(), "{} missing bio", p.id);
            assert!(!d.timeline.is_empty(), "{} missing timeline", p.id);
        }
    }

    #[test]
    fn reseed_preserves_follow_hidden_and_custom_items() {
        let conn = mem_conn();
        conn.execute(
            "UPDATE luminary_profiles SET followed = 1, followed_at = 12345 WHERE id = 'sam-altman'",
            [],
        )
        .unwrap();
        let first_item_id: String = conn
            .query_row(
                "SELECT id FROM luminary_items WHERE person_id = 'sam-altman' AND curation_source = 'editorial' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        conn.execute(
            "UPDATE luminary_items SET hidden = 1 WHERE id = ?1",
            params![first_item_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO luminary_items (id, person_id, tab, media_type, platform, title, url, curation_source, hidden, created_at)
             VALUES ('user-keep-1', 'sam-altman', 'firsthand', 'article', 'web', 'My Note', 'https://example.com/note', 'user', 0, 999)",
            [],
        )
        .unwrap();

        let catalog: LuminaryCatalogFile = serde_json::from_str(EMBEDDED_CATALOG).unwrap();
        merge_catalog_into_db(&conn, &catalog, "cloud_version").unwrap();

        let followed: i64 = conn
            .query_row(
                "SELECT followed FROM luminary_profiles WHERE id = 'sam-altman'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(followed, 1);

        let hidden: i64 = conn
            .query_row(
                "SELECT hidden FROM luminary_items WHERE id = ?1",
                params![first_item_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hidden, 1);

        let user_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM luminary_items WHERE id = 'user-keep-1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(user_exists, 1);
    }

    #[test]
    fn classify_tabs_accurately() {
        let names = vec!["Jensen Huang".to_string(), "黄仁勋".to_string()];
        assert_eq!(
            classify_discovered_tab("NVIDIA CEO Jensen Huang | Acquired", "Acquired", &names),
            "observer"
        );
        assert_eq!(
            classify_discovered_tab("Jensen Huang Interview at Stanford GSB", "Stanford GSB", &names),
            "firsthand"
        );
        assert_eq!(
            classify_discovered_tab("黄仁勋深度解析：AI 霸权之路", "某财经频道", &names),
            "observer"
        );
    }
}
