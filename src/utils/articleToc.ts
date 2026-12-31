/**
 * [INPUT]: TextViewDocument parsed by NSH TextView (heading blocks & plain text), scroll ratio, and pinned heading index.
 * [OUTPUT]: exports TocHeading, extractDocumentToc, resolveActiveTocIndex, and stepTocHeading for article and podcast deep-read outlines.
 * [POS]: Pure headless TOC utility shared by ArticleReader, MediaCompanionPanel, and unit tests.
 * [PROTOCOL]: Update this header on change, then check ../GEMINI.md
 */
import { TextView, type TextViewDocument, type TextViewInline } from "nsh/base";

export interface TocHeading {
  id: string;
  level: number;
  depth: number;
  text: string;
  start: number;
  end: number;
  ratio: number;
}

function inlinePlainText(inlines: readonly TextViewInline[] | undefined): string {
  if (!inlines || !inlines.length) return "";
  let out = "";
  for (const node of inlines) {
    if ("text" in node && typeof node.text === "string") {
      out += node.text;
    } else if ("content" in node && Array.isArray(node.content)) {
      out += inlinePlainText(node.content);
    } else if (node.type === "break" || node.type === "softBreak") {
      out += " ";
    }
  }
  return out;
}

function collectHeadingBlocks(
  blocks: readonly { type: string; level?: number; content?: readonly TextViewInline[]; children?: readonly any[] }[] | undefined,
  out: { level: number; text: string }[]
) {
  if (!blocks) return;
  for (const block of blocks) {
    if (block.type === "heading" && typeof block.level === "number") {
      const text = inlinePlainText(block.content).replace(/\s+/g, " ").trim();
      if (text) out.push({ level: Math.min(6, Math.max(1, block.level)), text });
    } else if (block.type === "blockquote" && Array.isArray(block.children)) {
      collectHeadingBlocks(block.children, out);
    }
  }
}

function findHeadingRange(
  plain: string,
  text: string,
  cursor: number
): { start: number; end: number } {
  const exact = plain.indexOf(text, cursor);
  if (exact >= 0) return { start: exact, end: exact + text.length };
  // Bilingual headings may split across a newline or whitespace; fall back to first non-empty line or normalized prefix.
  const firstLine = text.split("\n")[0]?.trim() || text;
  const lineHit = plain.indexOf(firstLine, cursor);
  if (lineHit >= 0) return { start: lineHit, end: lineHit + firstLine.length };
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const startHit = plain.indexOf(words[0], cursor);
    if (startHit >= 0) return { start: startHit, end: Math.min(plain.length, startHit + text.length) };
  }
  const fallbackStart = Math.min(cursor, plain.length);
  return { start: fallbackStart, end: fallbackStart };
}

export function extractDocumentToc(doc: TextViewDocument | undefined | null): TocHeading[] {
  if (!doc || !Array.isArray(doc.blocks) || doc.blocks.length === 0) return [];
  const raw: { level: number; text: string }[] = [];
  collectHeadingBlocks(doc.blocks as any, raw);
  if (raw.length === 0) return [];

  let plain = "";
  try {
    plain = TextView.plainText(doc) || "";
  } catch {
    plain = "";
  }
  const minLevel = raw.reduce((min, h) => Math.min(min, h.level), 6);
  const totalLen = Math.max(1, plain.length);
  let cursor = 0;

  return raw.map((h, index) => {
    const { start, end } = plain
      ? findHeadingRange(plain, h.text, cursor)
      : { start: 0, end: 0 };
    if (end > cursor) cursor = end;
    else if (start >= cursor) cursor = start + 1;
    const ratio = plain.length > 0 ? Math.min(1, Math.max(0, start / totalLen)) : index / Math.max(1, raw.length);
    return {
      id: `toc-${index}-${h.level}`,
      level: h.level,
      depth: Math.min(3, Math.max(0, h.level - minLevel)),
      text: h.text,
      start,
      end,
      ratio,
    };
  });
}

export function resolveActiveTocIndex(
  headings: readonly TocHeading[],
  scrollRatio: number,
  pinnedIndex?: number | null
): number {
  if (!headings.length) return -1;
  if (typeof pinnedIndex === "number" && pinnedIndex >= 0 && pinnedIndex < headings.length) {
    return pinnedIndex;
  }
  const target = Math.min(1, Math.max(0, scrollRatio + 0.04));
  let active = 0;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].ratio <= target) active = i;
    else break;
  }
  return active;
}

export function stepTocHeading(
  headings: readonly TocHeading[],
  currentIndex: number,
  delta: -1 | 1
): { index: number; heading: TocHeading } | null {
  if (!headings.length) return null;
  const base = currentIndex >= 0 && currentIndex < headings.length ? currentIndex : 0;
  const next = Math.min(headings.length - 1, Math.max(0, base + delta));
  if (next === currentIndex && headings.length > 1) {
    return { index: next, heading: headings[next] };
  }
  return { index: next, heading: headings[next] };
}
