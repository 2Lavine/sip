//! [INPUT]: 本地电子书文件路径、格式与 reading progress_fraction，复用 zip、roxmltree、dom_query 与 chunker。
//! [OUTPUT]: 导出 extract_book_passages，纯 Rust 抽取 EPUB/MD/TXT/HTML/DOCX 已读范围文本（防剧透上限 progress+5%），PDF/MOBI/AZW3 优雅跳过。
//! [POS]: vector_engine/epub_text.rs，电子书零外链、无 panic 文本抽取层。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::chunker::{
    chunk_markdown_by_heading, chunk_text_with_overlap, content_hash, non_empty, truncate_chars,
};
use super::contract::{MemoryAnchor, MemoryCandidate, SourceKind};
use dom_query::Document;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

const MAX_BOOK_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES: u64 = 8 * 1024 * 1024;
const DEFAULT_TARGET_CHARS: usize = 550;
const DEFAULT_MAX_CHARS: usize = 700;
const DEFAULT_OVERLAP_CHARS: usize = 80;

struct ExtractedSection {
    chapter: Option<String>,
    text: String,
}

fn read_zip_entry_utf8<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    if entry.size() > MAX_ZIP_ENTRY_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    entry.take(MAX_ZIP_ENTRY_BYTES).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn normalize_zip_path(base_dir: &str, href: &str) -> String {
    let decoded = urlencoding::decode(href)
        .map(|s| s.into_owned())
        .unwrap_or_else(|_| href.to_string());
    let without_frag = decoded.split('#').next().unwrap_or(&decoded);
    let combined = if base_dir.is_empty() || without_frag.starts_with('/') {
        without_frag.trim_start_matches('/').to_string()
    } else {
        format!("{base_dir}/{without_frag}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn extract_html_text_and_title(html: &str) -> (Option<String>, String) {
    let doc = Document::from(html);
    let title = doc
        .select("h1, h2, title")
        .iter()
        .find_map(|el| {
            let t = el.text().trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });

    for sel in ["script", "style", "noscript", "head", "nav", "svg"] {
        doc.select(sel).remove();
    }

    let raw_text = if doc.select("body").length() > 0 {
        doc.select("body").text().to_string()
    } else {
        doc.root().text().to_string()
    };

    let cleaned = raw_text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");

    (title, cleaned)
}

fn extract_epub_sections(file_path: &Path) -> Vec<ExtractedSection> {
    let Ok(file) = File::open(file_path) else {
        return Vec::new();
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return Vec::new();
    };

    let Some(container_xml) = read_zip_entry_utf8(&mut archive, "META-INF/container.xml") else {
        return Vec::new();
    };
    let Ok(container_doc) = roxmltree::Document::parse(&container_xml) else {
        return Vec::new();
    };
    let Some(opf_path) = container_doc
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return Vec::new();
    };

    let Some(opf_xml) = read_zip_entry_utf8(&mut archive, &opf_path) else {
        return Vec::new();
    };
    let Ok(opf_doc) = roxmltree::Document::parse(&opf_xml) else {
        return Vec::new();
    };

    let base_dir = opf_path
        .rsplit_once('/')
        .map(|(dir, _)| dir)
        .unwrap_or("");

    let mut manifest: HashMap<String, String> = HashMap::new();
    for item in opf_doc.descendants().filter(|n| n.has_tag_name("item")) {
        if let (Some(id), Some(href)) = (item.attribute("id"), item.attribute("href")) {
            let media_type = item.attribute("media-type").unwrap_or("");
            let lower_href = href.to_ascii_lowercase();
            let is_doc = media_type.contains("html")
                || media_type.contains("xml")
                || lower_href.ends_with(".xhtml")
                || lower_href.ends_with(".html")
                || lower_href.ends_with(".htm");
            if is_doc {
                manifest.insert(id.to_string(), normalize_zip_path(base_dir, href));
            }
        }
    }

    let spine_paths: Vec<String> = opf_doc
        .descendants()
        .filter(|n| n.has_tag_name("itemref"))
        .filter_map(|n| n.attribute("idref"))
        .filter_map(|idref| manifest.get(idref).cloned())
        .collect();

    let mut sections = Vec::new();
    for path in spine_paths {
        let Some(html) = read_zip_entry_utf8(&mut archive, &path) else {
            continue;
        };
        let (chapter, text) = extract_html_text_and_title(&html);
        if text.chars().count() >= 10 {
            sections.push(ExtractedSection { chapter, text });
        }
    }
    sections
}

fn extract_docx_sections(file_path: &Path) -> Vec<ExtractedSection> {
    let Ok(file) = File::open(file_path) else {
        return Vec::new();
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return Vec::new();
    };
    let Some(xml) = read_zip_entry_utf8(&mut archive, "word/document.xml") else {
        return Vec::new();
    };
    let Ok(doc) = roxmltree::Document::parse(&xml) else {
        return Vec::new();
    };

    let mut paragraphs = Vec::new();
    for p in doc.descendants().filter(|n| n.has_tag_name("p")) {
        let mut p_text = String::new();
        for t in p.descendants().filter(|n| n.has_tag_name("t")) {
            if let Some(s) = t.text() {
                p_text.push_str(s);
            }
        }
        let trimmed = p_text.trim();
        if !trimmed.is_empty() {
            paragraphs.push(trimmed.to_string());
        }
    }
    if paragraphs.is_empty() {
        return Vec::new();
    }
    vec![ExtractedSection {
        chapter: None,
        text: paragraphs.join("\n\n"),
    }]
}

fn slice_sections_to_budget(sections: Vec<ExtractedSection>, progress_fraction: f64) -> Vec<ExtractedSection> {
    let total_chars: usize = sections.iter().map(|s| s.text.chars().count()).sum();
    if total_chars == 0 {
        return Vec::new();
    }
    let clean_progress = if progress_fraction.is_finite() {
        progress_fraction.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let allowed_frac = (clean_progress + 0.05).clamp(0.05, 1.0);
    let mut remaining = ((total_chars as f64) * allowed_frac).ceil() as usize;

    let mut out = Vec::new();
    for sec in sections {
        if remaining == 0 {
            break;
        }
        let sec_chars = sec.text.chars().count();
        if sec_chars <= remaining {
            remaining -= sec_chars;
            out.push(sec);
        } else {
            let sliced = truncate_chars(&sec.text, remaining);
            if !sliced.trim().is_empty() {
                out.push(ExtractedSection {
                    chapter: sec.chapter,
                    text: sliced,
                });
            }
            break;
        }
    }
    out
}

/// Extracts reading-progress-bounded text chunks from pure-Rust supported ebook formats
/// (`epub`, `md`/`markdown`, `txt`, `html`/`htm`, `docx`).
/// Strictly slices up to `(progress_fraction + 0.05).clamp(0.05, 1.0)` to avoid unread spoilers.
/// Returns an empty vec for unsupported formats (`pdf`, `mobi`, `azw3`, `cbz`, etc.),
/// missing/corrupt files, or files exceeding 25 MB.
pub fn extract_book_passages(
    file_path: &Path,
    format: &str,
    book_id: &str,
    book_title: &str,
    author: &str,
    progress_fraction: f64,
    max_chunks: usize,
) -> Vec<MemoryCandidate> {
    if max_chunks == 0 || book_id.trim().is_empty() {
        return Vec::new();
    }
    let Ok(meta) = fs::metadata(file_path) else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BOOK_FILE_BYTES {
        return Vec::new();
    }

    let fmt = format.trim().trim_start_matches('.').to_ascii_lowercase();
    let is_markdown = matches!(fmt.as_str(), "md" | "markdown");

    let sections = match fmt.as_str() {
        "epub" => extract_epub_sections(file_path),
        "docx" => extract_docx_sections(file_path),
        "md" | "markdown" | "txt" => {
            let Ok(bytes) = fs::read(file_path) else {
                return Vec::new();
            };
            let text = String::from_utf8_lossy(&bytes).into_owned();
            if text.trim().is_empty() {
                Vec::new()
            } else {
                vec![ExtractedSection {
                    chapter: None,
                    text,
                }]
            }
        }
        "html" | "htm" => {
            let Ok(bytes) = fs::read(file_path) else {
                return Vec::new();
            };
            let html = String::from_utf8_lossy(&bytes).into_owned();
            let (chapter, text) = extract_html_text_and_title(&html);
            if text.trim().is_empty() {
                Vec::new()
            } else {
                vec![ExtractedSection { chapter, text }]
            }
        }
        _ => return Vec::new(),
    };

    let allowed_sections = slice_sections_to_budget(sections, progress_fraction);
    if allowed_sections.is_empty() {
        return Vec::new();
    }

    let t = book_title.trim();
    let a = author.trim();
    let base_prefix = match (t.is_empty(), a.is_empty()) {
        (false, false) => format!("《{t}》· {a}"),
        (false, true) => format!("《{t}》"),
        (true, false) => a.to_string(),
        (true, true) => String::new(),
    };
    let display_title = if t.is_empty() {
        "书籍".to_string()
    } else {
        t.to_string()
    };
    let now_ms = chrono::Utc::now().timestamp_millis();

    let mut out = Vec::new();
    for sec in allowed_sections {
        if out.len() >= max_chunks {
            break;
        }
        let pairs: Vec<(Option<String>, String)> = if is_markdown {
            chunk_markdown_by_heading(t, &sec.text)
        } else {
            chunk_text_with_overlap(
                &sec.text,
                DEFAULT_TARGET_CHARS,
                DEFAULT_MAX_CHARS,
                DEFAULT_OVERLAP_CHARS,
            )
            .into_iter()
            .map(|c| (sec.chapter.clone(), c))
            .collect()
        };

        for (ch, chunk) in pairs {
            if out.len() >= max_chunks {
                break;
            }
            let prefix = match (base_prefix.is_empty(), ch.as_deref()) {
                (false, Some(c)) => format!("{base_prefix} · {c}\n"),
                (false, None) => format!("{base_prefix}\n"),
                (true, Some(c)) => format!("{c}\n"),
                (true, None) => String::new(),
            };
            let embed_text = format!("{prefix}{chunk}");
            let idx = out.len();
            out.push(MemoryCandidate {
                source_kind: SourceKind::BookPassage,
                source_id: book_id.to_string(),
                chunk_key: format!("b{idx}"),
                tier: SourceKind::BookPassage.tier(),
                source_revision: content_hash(&embed_text),
                title: display_title.clone(),
                snippet: truncate_chars(&chunk, 360),
                embed_text,
                anchor: MemoryAnchor {
                    sip_link: Some(format!("sip://open/book/{book_id}")),
                    chapter: ch,
                    local_book_id: Some(book_id.to_string()),
                    author: non_empty(a),
                    ..Default::default()
                },
                weight: 1.0,
                created_at: now_ms,
            });
        }
    }
    out
}
