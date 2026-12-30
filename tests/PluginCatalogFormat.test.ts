/**
 * [INPUT]: pluginCatalogFormat helpers
 * [OUTPUT]: unit tests covering legacy v1.0 & rich v1.1+ normalization, path humanization, short folder labels, shelf matching, and copyable summary formatting
 * [POS]: Pure logic test suite in tests/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { describe, expect, test } from "nsh/test";
import type { BookItem, PluginCatalogItem } from "../src/types";
import {
  findMatchingShelfBook,
  formatCopyableSummary,
  humanizeCatalogPath,
  normalizeCatalogItem,
  shortFolderLabel,
} from "../src/utils/pluginCatalogFormat";

describe("pluginCatalogFormat", () => {
  test("parses legacy v1.0 paper entries cleanly without duplicate badges", () => {
    const legacy: PluginCatalogItem = {
      id: "gh-pdf:GPT1.pdf",
      name: "[5★] GPT-1 — 开创性地证明了无监督预训练 + 有监督微调的范式",
      isFolder: false,
      format: "pdf",
      author: "推荐理由：奠定了现代大语言模型的基础范式 · GPT 系列",
      size: "前沿语言模型 · 5★",
    };

    const n = normalizeCatalogItem(legacy);
    expect(n.title).toBe("GPT-1");
    expect(n.subtitle).toBe("开创性地证明了无监督预训练 + 有监督微调的范式");
    expect(n.badge).toBe("5★");
    expect(n.reason).toBe("奠定了现代大语言模型的基础范式");
    expect(n.authors).toBe("GPT 系列");
    expect(n.tags).toEqual(["前沿语言模型"]);
    expect(n.formatLabel).toBe("PDF");
  });

  test("preserves rich v1.1+ catalog fields directly", () => {
    const rich: PluginCatalogItem = {
      id: "arxiv:1706.03762",
      name: "注意力就是你所需要的",
      subtitle: "Attention Is All You Need",
      summary: "We propose a new simple network architecture, the Transformer.",
      reason: "Transformer 架构开山之作",
      badge: "5★ 必读",
      tags: ["NLP", "Transformer"],
      publishedAt: "2017-06-12",
      stats: "14.2万引用",
      webUrl: "https://arxiv.org/abs/1706.03762",
      format: "pdf",
      isFolder: false,
      meta: [{ label: "编号", value: "1706.03762" }],
    };

    const n = normalizeCatalogItem(rich);
    expect(n.title).toBe("注意力就是你所需要的");
    expect(n.subtitle).toBe("Attention Is All You Need");
    expect(n.summary).toContain("Transformer");
    expect(n.reason).toBe("Transformer 架构开山之作");
    expect(n.badge).toBe("5★ 必读");
    expect(n.publishedAt).toBe("2017-06-12");
    expect(n.stats).toBe("14.2万引用");
    expect(n.webUrl).toBe("https://arxiv.org/abs/1706.03762");
    expect(n.meta).toEqual([{ label: "编号", value: "1706.03762" }]);
  });

  test("shortens folder labels and humanizes raw plugin paths", () => {
    expect(shortFolderLabel("今日前沿 · HuggingFace AI 论文热榜")).toBe("今日前沿");
    expect(shortFolderLabel("必读合集")).toBe("必读合集");
    expect(humanizeCatalogPath("curated:five-star", "Papers")).toBe("5 星核心必读");
    expect(humanizeCatalogPath("hf:daily", "Papers")).toBe("今日前沿");
    expect(humanizeCatalogPath("search:LLM", "Papers")).toBe("搜索：LLM");
  });

  test("matches imported shelf books by map, arXiv ID, or filename", () => {
    const shelfBooks = [
      {
        id: "book-1",
        title: "Attention Is All You Need",
        fileName: "Attention Is All You Need [1706.03762].pdf",
      } as BookItem,
      {
        id: "book-2",
        title: "GPT-1",
        fileName: "GPT1_2018.pdf",
      } as BookItem,
    ];

    expect(
      findMatchingShelfBook(
        { id: "arxiv:1706.03762", name: "Transformer", isFolder: false },
        shelfBooks,
        {},
      )?.id,
    ).toBe("book-1");

    expect(
      findMatchingShelfBook(
        { id: "gh-pdf:GPT1_2018.pdf", name: "GPT-1", isFolder: false },
        shelfBooks,
        {},
      )?.id,
    ).toBe("book-2");

    expect(
      findMatchingShelfBook(
        { id: "custom-99", name: "Custom", isFolder: false },
        shelfBooks,
        { "custom-99": "book-2" },
      )?.id,
    ).toBe("book-2");
  });

  test("formats copyable summary cleanly", () => {
    const text = formatCopyableSummary(
      {
        id: "arxiv:1706.03762",
        name: "GPT-1",
        subtitle: "无监督预训练",
        reason: "奠基之作",
        summary: "论文摘要",
        webUrl: "https://arxiv.org/abs/1706.03762",
        isFolder: false,
      },
      "论文库",
    );
    expect(text).toContain("GPT-1");
    expect(text).toContain("推荐理由：奠基之作");
    expect(text).toContain("来源：论文库");
  });
});
