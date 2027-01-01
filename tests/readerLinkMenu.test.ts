/**
 * [INPUT]: 依赖 nsh/test 与 ../src/utils/readerLinkMenu
 * [OUTPUT]: 校验文章链接右键菜单无选文裁切（无死点击且抓取网页置顶）、有选文四组有序、媒体菜单、社交外链卡片菜单与 URL 格式化纯函数
 * [POS]: 方案 B 链接菜单与轻纸气泡卡逻辑单元测试
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";
import {
  buildArticleTextContextMenu,
  buildMediaLinkContextMenu,
  buildSocialLinkCardMenu,
  formatLinkDisplayUrl,
  isHttpWebUrl,
  shouldBypassLinkPopover,
} from "../src/utils/readerLinkMenu";
import type { Tool } from "../src/store/selection";

const LABELS = {
  clipWebpage: "抓取网页",
  clipBackground: "后台静默抓取",
  openOriginal: "打开原网页",
  copyLink: "复制链接",
  resumeHere: "从选句继续阅读",
  toolLabel: (id: Tool) =>
    ({
      color: "划线",
      translate: "翻译",
      analyze: "析句",
      quote: "收金句",
      lookup: "查词",
      note: "写想法",
      ask: "问 AI",
      poster: "海报",
      read: "朗读",
      readFromHere: "从这里开始朗读",
      copy: "复制",
    })[id],
};

test("isHttpWebUrl 只放行 http/https 链接", () => {
  expect(isHttpWebUrl("https://deepmind.google/models/gemini")).toBe(true);
  expect(isHttpWebUrl("http://example.com/a")).toBe(true);
  expect(isHttpWebUrl("#section-1")).toBe(false);
  expect(isHttpWebUrl("mailto:hi@example.com")).toBe(false);
  expect(isHttpWebUrl("sip://article/1")).toBe(false);
  expect(isHttpWebUrl("")).toBe(false);
  expect(isHttpWebUrl(null)).toBe(false);
});

test("shouldBypassLinkPopover 识别 ⌘ 与 Ctrl 组合键", () => {
  expect(shouldBypassLinkPopover(null)).toBe(false);
  expect(shouldBypassLinkPopover({ platform: false, control: false })).toBe(false);
  expect(shouldBypassLinkPopover({ platform: true, control: false })).toBe(true);
  expect(shouldBypassLinkPopover({ platform: false, control: true })).toBe(true);
});

test("formatLinkDisplayUrl 去掉协议并截断超长路径", () => {
  expect(formatLinkDisplayUrl("https://deepmind.google/models/gemini/")).toBe(
    "deepmind.google/models/gemini"
  );
  const long = "https://example.com/very/long/path/segment/that/exceeds/limit";
  const formatted = formatLinkDisplayUrl(long, 28);
  expect(formatted.length).toBeLessThanOrEqual(28);
  expect(formatted.endsWith("…")).toBe(true);
});

test("无选文时右键链接菜单置顶「抓取网页」且彻底移除 9 个选文死点击项，保留 copy 锚点", () => {
  const items = buildArticleTextContextMenu({
    hasSelection: false,
    hasAsciiInSelection: false,
    canResumeHere: false,
    enabledTools: ["color", "translate", "analyze", "quote", "lookup", "note", "ask", "poster", "readFromHere"],
    labels: LABELS,
  });
  expect(items.map((i) => i.id)).toEqual([
    "clipLinkAndOpen",
    "clipLink",
    "openLink",
    "copyLink",
    "copy",
  ]);
  expect(items[0].label).toBe("抓取网页");
  expect(items[0].linkSchemes).toEqual(["http", "https"]);
  expect(items[1].label).toBe("后台静默抓取");
  expect(items[1].linkSchemes).toEqual(["http", "https"]);
});

test("有选文时按记录 / 理解与 AI / 朗读与定位 / 输出 4 组顺序排列，并动态过滤查词与续读", () => {
  const zhOnly = buildArticleTextContextMenu({
    hasSelection: true,
    hasAsciiInSelection: false,
    canResumeHere: false,
    enabledTools: ["color", "translate", "analyze", "quote", "lookup", "note", "ask", "poster", "readFromHere"],
    labels: LABELS,
  });
  expect(zhOnly.map((i) => i.id)).toEqual([
    "clipLinkAndOpen",
    "clipLink",
    "openLink",
    "copyLink",
    "copy",
    "color",
    "note",
    "quote",
    "translate",
    "analyze",
    "ask",
    "readFromHere",
    "poster",
  ]);

  const enWithResume = buildArticleTextContextMenu({
    hasSelection: true,
    hasAsciiInSelection: true,
    canResumeHere: true,
    enabledTools: ["color", "translate", "lookup", "note", "ask", "readFromHere"],
    labels: LABELS,
  });
  expect(enWithResume.map((i) => i.id)).toEqual([
    "clipLinkAndOpen",
    "clipLink",
    "openLink",
    "copyLink",
    "copy",
    "color",
    "note",
    "translate",
    "lookup",
    "ask",
    "readFromHere",
    "resumeHere",
  ]);
});

test("媒体链接菜单与社交外链卡片菜单均将抓取网页置顶并规范分隔", () => {
  const media = buildMediaLinkContextMenu(LABELS);
  expect(media.map((i) => i.id)).toEqual([
    "clipLinkAndOpen",
    "clipLink",
    "openLink",
    "copyLink",
    "copy",
  ]);
  expect(media[0].linkSchemes).toEqual(["http", "https"]);

  const calls: string[] = [];
  const card: MenuItem[] = buildSocialLinkCardMenu(
    "https://example.com",
    {
      onClipAndOpen: () => calls.push("clipOpen"),
      onClipBackground: () => calls.push("clipBg"),
      onOpenOriginal: () => calls.push("open"),
      onCopyLink: () => calls.push("copy"),
    },
    LABELS
  );
  expect(card.length).toBe(5);
  expect("type" in card[2] && card[2].type === "separator").toBe(true);
  const first = card[0];
  if (!("type" in first)) {
    expect(first.label).toBe("抓取网页");
    first.onSelect?.();
  }
  expect(calls).toEqual(["clipOpen"]);
});
