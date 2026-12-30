/**
 * [INPUT]: PluginCatalogItem and BookItem types
 * [OUTPUT]: Pure normalization, human-readable path formatting, short folder labels, and shelf deduplication/matching helpers for PluginCatalogView
 * [POS]: Shared utility powering both legacy (v1.0) and rich (v1.1+) catalog plugins cleanly
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { BookItem, PluginCatalogItem, PluginCatalogMetaField } from "../types";

export interface NormalizedCatalogItem {
  title: string;
  subtitle: string;
  summary: string;
  reason: string;
  badge: string;
  authors: string;
  tags: string[];
  stats: string;
  publishedAt: string;
  formatLabel: string;
  webUrl: string;
  coverUrl: string;
  meta: PluginCatalogMetaField[];
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function isStarBadge(seg: string): boolean {
  return /^\d+★$/.test(seg.trim()) || /^\d+★\s/.test(seg.trim());
}

function isStatSegment(seg: string): boolean {
  return /(\d+(?:\.\d+)?\s*(?:万|w|k)?\s*(?:赞|引用|upvotes?|citations?|stars?))/i.test(seg);
}

function isDateLike(seg: string): boolean {
  return /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(seg.trim());
}

function isIdLike(seg: string): boolean {
  return /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(seg.trim());
}

function isFileSizeLike(seg: string): boolean {
  return /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|篇|本|项)$/i.test(seg.trim());
}

export function normalizeCatalogItem(item: PluginCatalogItem): NormalizedCatalogItem {
  let title = (item.name || "").trim();
  let subtitle = (item.subtitle || "").trim();
  let summary = (item.summary || item.description || "").trim();
  let reason = (item.reason || "").trim();
  let badge = (item.badge || "").trim();
  let publishedAt = (item.publishedAt || (item.year ? String(item.year) : "")).trim();
  let stats = (item.stats || "").trim();
  const formatLabel = (item.format || item.formats?.[0] || "").trim().toUpperCase();
  const webUrl = (item.webUrl || "").trim();
  const coverUrl = (item.coverUrl || "").trim();
  const meta = Array.isArray(item.meta)
    ? item.meta.filter((m) => m && m.label && m.value)
    : [];

  const collectedTags: string[] = Array.isArray(item.tags) ? item.tags.slice() : [];
  if (item.language && item.language.trim()) {
    collectedTags.push(item.language.trim());
  }
  const authorSegments: string[] = [];

  // Backward-compat: extract leading "[5★] " badge from legacy titles
  if (!badge) {
    const starPrefix = title.match(/^\[(\d+★)\]\s*(.+)$/);
    if (starPrefix) {
      badge = starPrefix[1];
      title = starPrefix[2].trim();
    }
  }

  // Backward-compat: split "Title — One-line intro" or "中文 | English" into title + subtitle
  if (!subtitle && !item.isFolder) {
    const emIdx = title.indexOf(" — ");
    if (emIdx > 0 && emIdx < title.length - 3) {
      subtitle = title.slice(emIdx + 3).trim();
      title = title.slice(0, emIdx).trim();
    } else {
      const pipeIdx = title.indexOf(" | ");
      if (pipeIdx > 0 && pipeIdx < title.length - 3) {
        subtitle = title.slice(pipeIdx + 3).trim();
        title = title.slice(0, pipeIdx).trim();
      }
    }
  }

  // Parse item.author cleanly (handles both legacy "推荐理由：... · series" and clean author lists)
  const rawAuthor = (item.author || "").trim();
  if (rawAuthor) {
    const parts = rawAuthor.split(" · ").map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.startsWith("推荐理由：") || part.startsWith("推荐理由:")) {
        if (!reason) {
          reason = part.replace(/^推荐理由[:：]\s*/, "").trim();
        }
      } else {
        authorSegments.push(part);
      }
    }
  }

  // Distinguish author names from prose summaries packed into item.author by legacy plugins
  let authors = "";
  if (authorSegments.length > 0) {
    if (item.isFolder && !summary) {
      summary = authorSegments.join(" · ");
    } else if (
      authorSegments.length >= 2 &&
      !summary &&
      authorSegments[0].length > 26 &&
      /[\u3400-\u9fff]/.test(authorSegments[0])
    ) {
      summary = authorSegments[0];
      authors = authorSegments.slice(1).join(" · ");
    } else if (
      !summary &&
      authorSegments.length === 1 &&
      (authorSegments[0].length > 48 || /[。！？.!?]$/.test(authorSegments[0]))
    ) {
      summary = authorSegments[0];
    } else {
      authors = authorSegments.join(" · ");
    }
  }

  // Parse item.size segments ("前沿语言模型 · 5★", "2025 · 14.2万引用", "12 篇") without duplicating badges
  const rawSize = (item.size || "").trim();
  const extraSizeMeta: string[] = [];
  if (rawSize) {
    const parts = rawSize.split(" · ").map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (isStarBadge(part)) {
        if (!badge) badge = part;
        continue;
      }
      if (isDateLike(part)) {
        if (!publishedAt) publishedAt = part;
        continue;
      }
      if (isStatSegment(part)) {
        if (!stats) stats = part;
        continue;
      }
      if (isFileSizeLike(part) || isIdLike(part)) {
        extraSizeMeta.push(part);
        continue;
      }
      collectedTags.push(part);
    }
  }

  const tags = dedupeStrings(collectedTags).filter(
    (t) => t.toLowerCase() !== badge.toLowerCase() && t.toLowerCase() !== formatLabel.toLowerCase(),
  );

  // If badge is plain like "5★", keep it clean; if empty and stats holds upvotes, leave stats separate.
  if (meta.length === 0 && extraSizeMeta.length > 0 && !item.isFolder) {
    for (const m of extraSizeMeta) {
      if (isIdLike(m)) {
        meta.push({ label: "编号", value: m });
      } else {
        meta.push({ label: "大小", value: m });
      }
    }
  }

  return {
    title: title || item.name || item.id,
    subtitle,
    summary,
    reason,
    badge,
    authors,
    tags,
    stats,
    publishedAt,
    formatLabel,
    webUrl,
    coverUrl,
    meta,
  };
}

export function shortFolderLabel(name: string): string {
  const clean = (name || "").trim();
  if (!clean) return "";
  const dotIdx = clean.indexOf(" · ");
  if (dotIdx > 0 && dotIdx <= 12) {
    return clean.slice(0, dotIdx).trim();
  }
  if (clean.length <= 12) return clean;
  return clean.slice(0, 11).trim() + "…";
}

const KNOWN_PATH_LABELS: Record<string, string> = {
  "hf:daily": "今日前沿",
  "curated:five-star": "5 星核心必读",
  "curated:sections": "必读合集专题",
  "oa:fields": "各行业高被引经典",
  "arxiv:cats": "arXiv 学科最新",
};

export function humanizeCatalogPath(path: string, fallbackTitle: string): string {
  const clean = (path || "").trim();
  if (!clean || clean === "/") return fallbackTitle;
  if (KNOWN_PATH_LABELS[clean]) return KNOWN_PATH_LABELS[clean];
  if (clean.startsWith("search:")) {
    return `搜索：${clean.slice("search:".length).trim()}`;
  }
  if (clean.startsWith("curated:sec:")) {
    return `专题 ${clean.slice("curated:sec:".length).trim()}`;
  }
  if (clean.startsWith("cat:")) {
    return `arXiv · ${clean.slice("cat:".length).trim()}`;
  }
  if (clean.startsWith("oa-field:")) {
    return fallbackTitle;
  }
  if (clean.startsWith("/")) {
    const parts = clean.split("/").filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : fallbackTitle;
  }
  return fallbackTitle;
}

function normalizeMatchText(raw: string): string {
  return (raw || "")
    .toLowerCase()
    .replace(/\.pdf$|\.epub$|\.mobi$|\.azw3$|\.txt$/i, "")
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, "")
    .trim();
}

export function extractItemIdentifiers(item: PluginCatalogItem): {
  arxivId: string | null;
  fileName: string | null;
  cleanTitle: string;
} {
  const id = (item.id || "").trim();
  let arxivId: string | null = null;
  let fileName: string | null = null;

  if (id.startsWith("arxiv:")) {
    arxivId = id.slice("arxiv:".length).trim().toLowerCase();
  } else if (id.startsWith("gh-pdf:")) {
    try {
      fileName = decodeURIComponent(id.slice("gh-pdf:".length)).trim().toLowerCase();
    } catch {
      fileName = id.slice("gh-pdf:".length).trim().toLowerCase();
    }
  } else if (item.path && item.path.startsWith("arxiv:")) {
    arxivId = item.path.slice("arxiv:".length).trim().toLowerCase();
  }

  const normalized = normalizeCatalogItem(item);
  return {
    arxivId,
    fileName,
    cleanTitle: normalizeMatchText(normalized.title),
  };
}

export function findMatchingShelfBook(
  item: PluginCatalogItem,
  shelfBooks: BookItem[],
  importedMap: Record<string, string>,
): BookItem | null {
  const directBookId = importedMap[item.id];
  if (directBookId) {
    const hit = shelfBooks.find((b) => b.id === directBookId);
    if (hit) return hit;
  }

  if (shelfBooks.length === 0 || item.isFolder) return null;

  const ids = extractItemIdentifiers(item);
  for (const book of shelfBooks) {
    const bFile = (book.fileName || "").toLowerCase();
    const bTitle = normalizeMatchText(book.title || "");
    if (ids.arxivId && (bFile.includes(ids.arxivId) || book.id.toLowerCase().includes(ids.arxivId))) {
      return book;
    }
    if (ids.fileName && bFile === ids.fileName) {
      return book;
    }
    if (ids.cleanTitle.length >= 6 && bTitle && bTitle === ids.cleanTitle) {
      return book;
    }
  }
  return null;
}

export function formatCopyableSummary(item: PluginCatalogItem, pluginName: string): string {
  const n = normalizeCatalogItem(item);
  const lines: string[] = [n.title];
  if (n.subtitle) lines.push(n.subtitle);
  const metaLine = [n.badge, n.authors, n.publishedAt, n.stats].filter(Boolean).join(" · ");
  if (metaLine) lines.push(metaLine);
  if (n.reason) lines.push(`\n推荐理由：${n.reason}`);
  if (n.summary) lines.push(`\n内容简介：${n.summary}`);
  if (n.webUrl) lines.push(`\n链接：${n.webUrl}`);
  lines.push(`\n来源：${pluginName}`);
  return lines.join("\n");
}
