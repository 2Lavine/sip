//! [INPUT]: contract（MemoryAnchor、MemoryCandidate、SourceKind）、policy::weread_book_weight、rss_db::HighlightItem、subcast_core::model::Segment 与 ambient_brain::strip_markup_and_urls。
//! [OUTPUT]: 导出 content_hash、UTF-8 安全重叠分块、Markdown 标题分块及各模态 MemoryCandidate 构造器。
//! [POS]: vector_engine/chunker.rs，纯函数语义文本整形与切块层。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::contract::{MemoryAnchor, MemoryCandidate, SourceKind};
use super::policy::weread_book_weight;
use crate::ambient_brain::strip_markup_and_urls;
use crate::rss_db::HighlightItem;
use once_cell::sync::Lazy;
use regex::Regex;
use sha2::{Digest, Sha256};
use subcast_core::model::Segment;

const DEFAULT_TARGET_CHARS: usize = 550;
const DEFAULT_MAX_CHARS: usize = 700;
const DEFAULT_OVERLAP_CHARS: usize = 80;
const MAX_ARTICLE_CHUNKS: usize = 48;
const MAX_OBSIDIAN_CHUNKS: usize = 64;
const MAX_EPISODE_CHUNKS: usize = 160;
const MIN_WINDOW_SEC: f64 = 45.0;
const MAX_WINDOW_SEC: f64 = 90.0;
const PAUSE_SPLIT_SEC: f64 = 1.2;

static RE_THINK_BLOCK: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<think>.*?</think>").unwrap());
static RE_SIP_FENCE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)```sip-[^\n]*\n.*?```").unwrap());
static RE_REFUSAL_QUESTION: Lazy<Regex> = Lazy::new(|| {
    Regex::new(concat!(
        r"(?i)(?:别|別|不要|不用|不想|不再|停止).{0,9}(?:提|回顾|回顧|记住|記住|聊|推荐|推薦|提醒|打扰|打擾|学|學)|",
        r"忘(?:掉|记|記).{0,6}(?:这|這|刚|剛|以前)|",
        r"\b(?:do not|don't|don’t|stop|never|no longer)\b.{0,30}(?:bring up|mention|discuss|remember|remind|recommend)|",
        r"改(?:变|變)主意|changed my mind|forget (?:that|this)|(?:話|思い出|勧め|触れ|記憶).{0,4}(?:ないで|やめて)"
    ))
    .unwrap()
});
static RE_SAVE_INSTRUCTION: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)记住|記住|记下|記下|记着|记到|偏好|提醒我|存入|写入|为我保存|更新档案|更新檔案|以后都|以後都|^(?:please )?remember\b|save (?:this|my)|remind me|update my|覚えて|記憶して|保存して")
        .unwrap()
});

pub fn content_hash(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) fn non_empty(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(crate) fn truncate_chars(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut out = String::new();
    for (idx, ch) in text.chars().enumerate() {
        if idx >= max_chars {
            break;
        }
        out.push(ch);
    }
    out
}

fn slice_tail_chars(text: &str, tail_chars: usize) -> String {
    if tail_chars == 0 {
        return String::new();
    }
    let total = text.chars().count();
    if total <= tail_chars {
        return text.trim().to_string();
    }
    let skip = total - tail_chars;
    let slice: String = text.chars().skip(skip).collect();
    // Prefer starting overlap after a sentence boundary or whitespace so snippets stay readable.
    for delim in ['。', '！', '？', '\n', ' '] {
        if let Some(pos) = slice.find(delim) {
            let after = slice[pos + delim.len_utf8()..].trim_start();
            if after.chars().count() >= tail_chars / 3 {
                return after.to_string();
            }
        }
    }
    slice.trim().to_string()
}

fn split_hard_chars(unit: &str, max_chars: usize) -> Vec<String> {
    let max_chars = max_chars.max(1);
    let chars: Vec<char> = unit.chars().collect();
    if chars.len() <= max_chars {
        return vec![unit.trim().to_string()];
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let mut end = (start + max_chars).min(chars.len());
        if end < chars.len() {
            // Try backtracking slightly to avoid slicing mid-word.
            let lookback = max_chars.min(48);
            if let Some(rel) = chars[end - lookback..end]
                .iter()
                .rposition(|c| c.is_whitespace() || matches!(c, '，' | ',' | '；' | ';' | '、'))
            {
                let candidate_end = end - lookback + rel + 1;
                if candidate_end > start + max_chars / 2 {
                    end = candidate_end;
                }
            }
        }
        let seg: String = chars[start..end].iter().collect();
        let trimmed = seg.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
        start = end;
    }
    out
}

fn split_sentences(paragraph: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut chars = paragraph.chars().peekable();
    while let Some(ch) = chars.next() {
        buf.push(ch);
        let is_cjk_end = matches!(ch, '。' | '？' | '！');
        let is_ascii_end = matches!(ch, '.' | '?' | '!')
            && chars.peek().is_some_and(|next| next.is_whitespace());
        let is_newline = ch == '\n';
        if is_cjk_end || is_ascii_end || is_newline {
            if is_ascii_end {
                if let Some(ws) = chars.next() {
                    buf.push(ws);
                }
            }
            let trimmed = buf.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
            buf.clear();
        }
    }
    let trimmed = buf.trim();
    if !trimmed.is_empty() {
        out.push(trimmed.to_string());
    }
    out
}

/// Splits text on paragraph/sentence boundaries (`\n\n`, `。`, `？`, `！`, `. `, `? `, `! `)
/// into chunks of roughly `target_chars..=max_chars` with `overlap_chars` UTF-8-safe overlap.
pub fn chunk_text_with_overlap(
    text: &str,
    target_chars: usize,
    max_chars: usize,
    overlap_chars: usize,
) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let max_c = max_chars.max(32);
    let target_c = target_chars.clamp(16, max_c);
    let overlap_c = overlap_chars.min(max_c / 2);

    // Flatten paragraphs into semantic units respecting `max_c`.
    let mut units: Vec<(String, &'static str)> = Vec::new();
    for (p_idx, para) in trimmed.split("\n\n").enumerate() {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        let sep = if p_idx == 0 { "" } else { "\n\n" };
        if p.chars().count() <= target_c {
            units.push((p.to_string(), sep));
        } else {
            let mut first = true;
            for sent in split_sentences(p) {
                let s_sep = if first { sep } else { " " };
                first = false;
                if sent.chars().count() <= max_c {
                    units.push((sent, s_sep));
                } else {
                    let mut h_first = true;
                    for piece in split_hard_chars(&sent, max_c) {
                        units.push((piece, if h_first { s_sep } else { "" }));
                        h_first = false;
                    }
                }
            }
        }
    }

    if units.is_empty() {
        return Vec::new();
    }

    let mut chunks: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;
    let mut has_new_content = false;

    for (unit, sep) in units {
        let u_chars = unit.chars().count();
        let sep_chars = if current.is_empty() {
            0
        } else {
            sep.chars().count()
        };
        let candidate_chars = current_chars + sep_chars + u_chars;

        if has_new_content && candidate_chars > max_c {
            let flushed = current.trim().to_string();
            let tail = slice_tail_chars(&flushed, overlap_c);
            chunks.push(flushed);

            if !tail.is_empty() && tail.chars().count() + 1 + u_chars <= max_c {
                current = tail;
                current.push(' ');
                current.push_str(&unit);
                current_chars = current.chars().count();
            } else {
                current = unit;
                current_chars = u_chars;
            }
            has_new_content = true;
        } else {
            if !current.is_empty() {
                current.push_str(sep);
            }
            current.push_str(&unit);
            current_chars = current.chars().count();
            has_new_content = true;
        }

        if current_chars >= target_c {
            let flushed = current.trim().to_string();
            let tail = slice_tail_chars(&flushed, overlap_c);
            chunks.push(flushed);
            current = tail;
            current_chars = current.chars().count();
            has_new_content = false;
        }
    }

    if has_new_content {
        let flushed = current.trim().to_string();
        if !flushed.is_empty() {
            chunks.push(flushed);
        }
    }

    chunks
}

fn parse_md_heading(line: &str) -> Option<(usize, String)> {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if (1..=3).contains(&hashes) {
        let rest = &trimmed[hashes..];
        if rest.starts_with(' ') || rest.starts_with('\t') {
            let title = rest.trim().trim_end_matches('#').trim();
            if !title.is_empty() {
                return Some((hashes, title.to_string()));
            }
        }
    }
    None
}

/// Splits Markdown by `#`/`##`/`###` headings (ignoring headings inside fenced code blocks)
/// and chunks each section into ~450–700 char semantic passages with overlap.
pub fn chunk_markdown_by_heading(title: &str, md: &str) -> Vec<(Option<String>, String)> {
    let normalized = md.replace("\r\n", "\n").replace('\r', "\n");
    let mut sections: Vec<(Option<String>, String)> = Vec::new();
    let mut current_heading: Option<String> = None;
    let mut buf = String::new();
    let mut in_fence = false;

    for line in normalized.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            buf.push_str(line);
            buf.push('\n');
            continue;
        }
        if !in_fence {
            if let Some((_level, heading_text)) = parse_md_heading(line) {
                let body = buf.trim().to_string();
                if !body.is_empty() {
                    sections.push((current_heading.clone(), body));
                }
                buf.clear();
                current_heading = Some(heading_text);
                continue;
            }
        }
        buf.push_str(line);
        buf.push('\n');
    }

    let tail_body = buf.trim().to_string();
    if !tail_body.is_empty() {
        sections.push((current_heading, tail_body));
    }

    let mut out = Vec::new();
    for (heading, body) in sections {
        let clean_body = strip_markup_and_urls(&body, 30_000);
        if clean_body.is_empty() {
            continue;
        }
        for chunk in chunk_text_with_overlap(
            &clean_body,
            DEFAULT_TARGET_CHARS,
            DEFAULT_MAX_CHARS,
            DEFAULT_OVERLAP_CHARS,
        ) {
            out.push((heading.clone(), chunk));
        }
    }

    // Fall back to a title-only chunk if document had a heading but zero body text.
    if out.is_empty() {
        let t = title.trim();
        if !t.is_empty() {
            let clean = strip_markup_and_urls(&normalized, 30_000);
            if !clean.is_empty() {
                for chunk in chunk_text_with_overlap(
                    &clean,
                    DEFAULT_TARGET_CHARS,
                    DEFAULT_MAX_CHARS,
                    DEFAULT_OVERLAP_CHARS,
                ) {
                    out.push((None, chunk));
                }
            }
        }
    }

    out
}

fn extract_weread_chapter(time_label: &str) -> Option<String> {
    let trimmed = time_label.trim();
    if trimmed.is_empty() || trimmed == "微信读书" || trimmed == "微信读书 · 想法" {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("微信读书 · ") {
        let ch = rest.trim();
        if ch.is_empty() || ch == "想法" {
            None
        } else {
            Some(ch.to_string())
        }
    } else {
        Some(trimmed.to_string())
    }
}

/// Builds a `MemoryCandidate` from a highlight row.
/// For `weread` highlights, `weread_book_meta` optionally supplies `(title, author, category)`.
pub fn build_highlight_candidate(
    hl: &HighlightItem,
    weread_book_meta: Option<(&str, &str, &str)>,
) -> Option<MemoryCandidate> {
    let quote_orig = hl.quote_orig.trim();
    let quote_zh = hl.quote_zh.trim();
    let note = hl.note.trim();

    if quote_orig.is_empty() && quote_zh.is_empty() && note.is_empty() {
        return None;
    }

    let is_weread = hl.source_kind == "weread";
    let (title, author, category) = if is_weread {
        let (meta_t, meta_a, meta_c) = weread_book_meta.unwrap_or(("", "", ""));
        let t = if !meta_t.trim().is_empty() {
            meta_t.trim()
        } else {
            hl.source_title.trim()
        };
        let a = if !meta_a.trim().is_empty() {
            meta_a.trim()
        } else {
            hl.source_author.trim()
        };
        (t, a, meta_c.trim())
    } else {
        (hl.source_title.trim(), hl.source_author.trim(), "")
    };

    let mut chapter = if is_weread {
        extract_weread_chapter(&hl.time_label)
    } else {
        None
    };

    let (source_kind, embed_text, weight, source_name) = if is_weread {
        let mut header = Vec::new();
        if !title.is_empty() {
            header.push(format!("书名：{title}"));
        }
        if !author.is_empty() {
            header.push(format!("作者：{author}"));
        }
        if let Some(ref ch) = chapter {
            header.push(format!("章节：{ch}"));
        }
        let mut body = Vec::new();
        if !quote_orig.is_empty() {
            body.push(format!("原文：{quote_orig}"));
        }
        if !quote_zh.is_empty() && quote_zh != quote_orig {
            body.push(format!("译文：{quote_zh}"));
        }
        if !note.is_empty() {
            body.push(format!("我的想法：{note}"));
        }
        let text = if header.is_empty() {
            body.join("\n")
        } else if body.is_empty() {
            header.join("\n")
        } else {
            format!("{}\n\n{}", header.join("\n"), body.join("\n"))
        };
        let w = if !note.is_empty() { 1.4 } else { 1.2 };
        let _ = category;
        (
            SourceKind::WeReadHighlight,
            text,
            w,
            Some("微信读书".to_string()),
        )
    } else {
        let header = match (title.is_empty(), author.is_empty()) {
            (false, false) => format!("{title} · {author}"),
            (false, true) => title.to_string(),
            (true, false) => author.to_string(),
            (true, true) => String::new(),
        };
        let mut lines = Vec::new();
        if !header.is_empty() {
            lines.push(header);
        }
        if !quote_orig.is_empty() {
            lines.push(quote_orig.to_string());
        }
        if !quote_zh.is_empty() && quote_zh != quote_orig {
            lines.push(quote_zh.to_string());
        }
        if !note.is_empty() {
            lines.push(note.to_string());
        }
        chapter = None;
        let w = if !note.is_empty() { 1.35 } else { 1.15 };
        (SourceKind::Highlight, lines.join("\n"), w, None)
    };

    let snippet_src = if !note.is_empty() && !quote_orig.is_empty() {
        format!("{quote_orig}\n{note}")
    } else if !quote_orig.is_empty() {
        quote_orig.to_string()
    } else if !quote_zh.is_empty() {
        quote_zh.to_string()
    } else {
        note.to_string()
    };

    let source_id = if !hl.source_id.trim().is_empty() {
        hl.source_id.trim().to_string()
    } else {
        hl.id.clone()
    };

    Some(MemoryCandidate {
        source_kind,
        source_id,
        chunk_key: hl.id.clone(),
        tier: source_kind.tier(),
        source_revision: content_hash(&embed_text),
        title: if title.is_empty() {
            "划线".to_string()
        } else {
            title.to_string()
        },
        snippet: truncate_chars(&snippet_src, 360),
        embed_text,
        anchor: MemoryAnchor {
            url: non_empty(&hl.source_url),
            sip_link: Some(format!("sip://open/highlight/{}", hl.id)),
            start_sec: hl.timestamp_sec,
            chapter,
            author: non_empty(author),
            source_name,
            ..Default::default()
        },
        weight,
        created_at: hl.created_at,
    })
}

/// Builds a semantic book card candidate for a WeRead book.
/// Numeric progress and note counts are intentionally excluded from `embed_text`
/// and represented solely via `weight`.
#[allow(clippy::too_many_arguments)]
pub fn build_weread_book_candidate(
    book_id: &str,
    title: &str,
    author: &str,
    category: &str,
    description: &str,
    reader_link: &str,
    finish_reading: bool,
    reading_progress: i64,
    note_count: i64,
    review_count: i64,
    read_update_time: i64,
) -> Option<MemoryCandidate> {
    let t = title.trim();
    if t.is_empty() || book_id.trim().is_empty() {
        return None;
    }
    let a = author.trim();
    let cat = category.trim();
    let desc = strip_markup_and_urls(description, 1_200);

    let mut lines = vec![format!("书名：{t}")];
    if !a.is_empty() {
        lines.push(format!("作者：{a}"));
    }
    if !cat.is_empty() {
        lines.push(format!("分类：{cat}"));
    }
    if !desc.is_empty() {
        lines.push(desc.clone());
    }
    let embed_text = lines.join("\n");
    let weight = weread_book_weight(finish_reading, reading_progress, note_count, review_count);
    let snippet = if !desc.is_empty() {
        truncate_chars(&desc, 300)
    } else {
        lines.join(" · ")
    };

    Some(MemoryCandidate {
        source_kind: SourceKind::WeReadBook,
        source_id: format!("weread:{}", book_id.trim()),
        chunk_key: "card".to_string(),
        tier: SourceKind::WeReadBook.tier(),
        source_revision: content_hash(&embed_text),
        title: t.to_string(),
        snippet,
        embed_text,
        anchor: MemoryAnchor {
            url: non_empty(reader_link),
            author: non_empty(a),
            source_name: Some("微信读书".to_string()),
            ..Default::default()
        },
        weight,
        created_at: read_update_time,
    })
}

pub fn build_article_candidates(
    id: &str,
    title: &str,
    source_name: &str,
    link: &str,
    body_plain: &str,
    published_at: i64,
    weight: f32,
) -> Vec<MemoryCandidate> {
    let clean = strip_markup_and_urls(body_plain, 40_000);
    if clean.chars().count() < 20 {
        return Vec::new();
    }
    let t = title.trim();
    let src = source_name.trim();
    let prefix = match (t.is_empty(), src.is_empty()) {
        (false, false) => format!("《{t}》· {src}\n"),
        (false, true) => format!("《{t}》\n"),
        (true, false) => format!("{src}\n"),
        (true, true) => String::new(),
    };

    chunk_text_with_overlap(
        &clean,
        DEFAULT_TARGET_CHARS,
        DEFAULT_MAX_CHARS,
        DEFAULT_OVERLAP_CHARS,
    )
    .into_iter()
    .take(MAX_ARTICLE_CHUNKS)
    .enumerate()
    .map(|(idx, chunk)| {
        let embed_text = format!("{prefix}{chunk}");
        MemoryCandidate {
            source_kind: SourceKind::Article,
            source_id: id.to_string(),
            chunk_key: format!("p{idx}"),
            tier: SourceKind::Article.tier(),
            source_revision: content_hash(&embed_text),
            title: if t.is_empty() {
                "文章".to_string()
            } else {
                t.to_string()
            },
            snippet: truncate_chars(&chunk, 360),
            embed_text,
            anchor: MemoryAnchor {
                url: non_empty(link),
                sip_link: Some(format!("sip://open/article/{id}")),
                source_name: non_empty(src),
                ..Default::default()
            },
            weight,
            created_at: published_at,
        }
    })
    .collect()
}

fn ends_with_sentence_punct(text: &str) -> bool {
    let trimmed = text.trim_end();
    trimmed.ends_with(['。', '？', '！', '.', '?', '!'])
}

/// Merges consecutive transcript segments into 45–90 second semantic windows
/// (breaking at >= 45s on sentence end or pause >= 1.2s; hard cap at 90s or 700 chars).
/// Pairs matching bilingual `zh_lines` right underneath each original segment for ZH↔EN recall.
pub fn build_episode_transcript_candidates(
    ep_id: &str,
    show_name: &str,
    ep_title: &str,
    ep_link: &str,
    segments: &[Segment],
    zh_lines: &[Option<String>],
    published_at: i64,
) -> Vec<MemoryCandidate> {
    if segments.is_empty() {
        return Vec::new();
    }
    let show = show_name.trim();
    let title = ep_title.trim();
    let prefix = match (show.is_empty(), title.is_empty()) {
        (false, false) => format!("{show} · {title}\n"),
        (true, false) => format!("{title}\n"),
        (false, true) => format!("{show}\n"),
        (true, true) => String::new(),
    };
    let display_title = if !title.is_empty() {
        title.to_string()
    } else if !show.is_empty() {
        show.to_string()
    } else {
        "播客".to_string()
    };

    let mut out = Vec::new();
    let mut win_start: f64 = 0.0;
    let mut win_end: f64 = 0.0;
    let mut win_orig: Vec<String> = Vec::new();
    let mut win_zh: Vec<String> = Vec::new();
    let mut win_chars: usize = 0;
    let mut last_orig_text = String::new();

    let flush = |out: &mut Vec<MemoryCandidate>,
                 win_start: f64,
                 win_end: f64,
                 win_orig: &mut Vec<String>,
                 win_zh: &mut Vec<String>| {
        if win_orig.is_empty() {
            return;
        }
        let orig_block = win_orig.join(" ");
        let body = if !win_zh.is_empty() {
            let zh_block = win_zh.join(" ");
            format!("{orig_block}\n{zh_block}")
        } else {
            orig_block.clone()
        };
        let embed_text = format!("{prefix}{body}");
        let start_sec = win_start.max(0.0);
        let end_sec = win_end.max(start_sec);
        let chunk_idx = out.len();
        out.push(MemoryCandidate {
            source_kind: SourceKind::EpisodeSub,
            source_id: ep_id.to_string(),
            chunk_key: format!("w{chunk_idx}"),
            tier: SourceKind::EpisodeSub.tier(),
            source_revision: content_hash(&embed_text),
            title: display_title.clone(),
            snippet: truncate_chars(&body, 360),
            embed_text,
            anchor: MemoryAnchor {
                url: non_empty(ep_link),
                sip_link: Some(format!(
                    "sip://open/media/{ep_id}?t={}",
                    start_sec.floor() as i64
                )),
                start_sec: Some(start_sec),
                end_sec: Some(end_sec),
                source_name: non_empty(show),
                ..Default::default()
            },
            weight: 1.0,
            created_at: published_at,
        });
        win_orig.clear();
        win_zh.clear();
    };

    for (orig_idx, seg) in segments.iter().enumerate() {
        let text = seg.text.trim();
        if text.is_empty() || !seg.start.is_finite() || !seg.end.is_finite() {
            continue;
        }
        let zh = zh_lines
            .get(orig_idx)
            .and_then(|o| o.as_deref())
            .map(str::trim)
            .filter(|z| !z.is_empty() && *z != text);
        let seg_chars = text.chars().count() + zh.map_or(0, |z| z.chars().count() + 1);
        let seg_start = seg.start.max(0.0);
        let seg_end = seg.end.max(seg_start);

        if !win_orig.is_empty() {
            let cur_dur = win_end - win_start;
            let next_dur = seg_end - win_start;
            let pause = seg_start - win_end;
            let hit_time_cap = next_dur > MAX_WINDOW_SEC;
            let hit_char_cap = win_chars + 1 + seg_chars > DEFAULT_MAX_CHARS;
            let hit_semantic_break = cur_dur >= MIN_WINDOW_SEC
                && (ends_with_sentence_punct(&last_orig_text) || pause >= PAUSE_SPLIT_SEC);
            if hit_time_cap || hit_char_cap || hit_semantic_break {
                flush(&mut out, win_start, win_end, &mut win_orig, &mut win_zh);
                win_chars = 0;
                if out.len() >= MAX_EPISODE_CHUNKS {
                    break;
                }
            }
        }

        if win_orig.is_empty() {
            win_start = seg_start;
        }
        win_end = win_end.max(seg_end).max(win_start);
        if win_orig.is_empty() {
            win_end = seg_end;
        }
        win_orig.push(text.to_string());
        if let Some(z) = zh {
            win_zh.push(z.to_string());
        }
        win_chars += seg_chars + 1;
        last_orig_text = text.to_string();
    }

    if out.len() < MAX_EPISODE_CHUNKS && !win_orig.is_empty() {
        flush(&mut out, win_start, win_end, &mut win_orig, &mut win_zh);
    }

    out
}

pub fn build_obsidian_candidates(
    id: &str,
    title: &str,
    source_name: &str,
    link: &str,
    md_body: &str,
    published_at: i64,
) -> Vec<MemoryCandidate> {
    let t = title.trim();
    let src = source_name.trim();
    chunk_markdown_by_heading(t, md_body)
        .into_iter()
        .take(MAX_OBSIDIAN_CHUNKS)
        .enumerate()
        .map(|(idx, (heading, chunk))| {
            let prefix = match (t.is_empty(), heading.as_deref()) {
                (false, Some(h)) => format!("{t} · {h}\n"),
                (false, None) => format!("{t}\n"),
                (true, Some(h)) => format!("{h}\n"),
                (true, None) => String::new(),
            };
            let embed_text = format!("{prefix}{chunk}");
            MemoryCandidate {
                source_kind: SourceKind::Obsidian,
                source_id: id.to_string(),
                chunk_key: format!("h{idx}"),
                tier: SourceKind::Obsidian.tier(),
                source_revision: content_hash(&embed_text),
                title: if t.is_empty() {
                    "笔记".to_string()
                } else {
                    t.to_string()
                },
                snippet: truncate_chars(&chunk, 360),
                embed_text,
                anchor: MemoryAnchor {
                    url: non_empty(link),
                    sip_link: Some(format!("sip://open/article/{id}")),
                    chapter: heading,
                    source_name: non_empty(src),
                    ..Default::default()
                },
                weight: 1.25,
                created_at: published_at,
            }
        })
        .collect()
}

pub fn build_doc_note_candidate(
    article_id: &str,
    title: &str,
    source_name: &str,
    link: &str,
    note: &str,
    updated_at: i64,
) -> Option<MemoryCandidate> {
    let clean_note = note.trim();
    if clean_note.is_empty() || article_id.trim().is_empty() {
        return None;
    }
    let t = title.trim();
    let src = source_name.trim();
    let header = match (t.is_empty(), src.is_empty()) {
        (false, false) => format!("《{t}》· {src} 笔记"),
        (false, true) => format!("《{t}》笔记"),
        (true, false) => format!("{src} 笔记"),
        (true, true) => "阅读笔记".to_string(),
    };
    let embed_text = format!("{header}\n{clean_note}");

    Some(MemoryCandidate {
        source_kind: SourceKind::DocNote,
        source_id: article_id.to_string(),
        chunk_key: "note".to_string(),
        tier: SourceKind::DocNote.tier(),
        source_revision: content_hash(&embed_text),
        title: if t.is_empty() {
            "阅读笔记".to_string()
        } else {
            t.to_string()
        },
        snippet: truncate_chars(clean_note, 360),
        embed_text,
        anchor: MemoryAnchor {
            url: non_empty(link),
            sip_link: Some(format!("sip://open/article/{article_id}")),
            source_name: non_empty(src),
            ..Default::default()
        },
        weight: 1.4,
        created_at: updated_at,
    })
}

pub(crate) fn is_withdrawn_or_instruction_question(question: &str) -> bool {
    let q = question.trim();
    if q.is_empty() {
        return true;
    }
    RE_REFUSAL_QUESTION.is_match(q) || RE_SAVE_INSTRUCTION.is_match(q)
}

fn clean_assistant_text(raw: &str, max_chars: usize) -> String {
    let no_think = RE_THINK_BLOCK.replace_all(raw, " ");
    let no_fence = RE_SIP_FENCE.replace_all(&no_think, " ");
    let collapsed = no_fence
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    truncate_chars(&collapsed, max_chars)
}

pub fn build_assistant_qa_candidate(
    session_id: &str,
    user_msg_id: &str,
    question: &str,
    answer: &str,
    created_at: i64,
) -> Option<MemoryCandidate> {
    if session_id.trim().is_empty() || user_msg_id.trim().is_empty() {
        return None;
    }
    if question.contains("<think>") || is_withdrawn_or_instruction_question(question) {
        return None;
    }
    if answer.contains("```sip-") {
        return None;
    }
    let q = clean_assistant_text(question, 500);
    let a = clean_assistant_text(answer, 1_400);
    if q.chars().count() < 4 || a.chars().count() < 8 {
        return None;
    }
    let embed_text = format!("Q: {q}\nA: {a}");
    Some(MemoryCandidate {
        source_kind: SourceKind::AssistantQa,
        source_id: session_id.trim().to_string(),
        chunk_key: user_msg_id.trim().to_string(),
        tier: SourceKind::AssistantQa.tier(),
        source_revision: content_hash(&embed_text),
        title: truncate_chars(&q, 64),
        snippet: truncate_chars(&embed_text, 360),
        embed_text,
        anchor: MemoryAnchor {
            session_id: Some(session_id.trim().to_string()),
            message_id: Some(user_msg_id.trim().to_string()),
            ..Default::default()
        },
        weight: 1.2,
        created_at,
    })
}
