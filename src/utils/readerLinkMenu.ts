/**
 * [INPUT]: 依赖 nsh Modifiers 类型、TextViewMenuItem 与 desktop MenuItem，以及选文 Tool 枚举
 * [OUTPUT]: 导出 isHttpWebUrl、shouldBypassLinkPopover、formatLinkDisplayUrl、buildArticleTextContextMenu、buildMediaLinkContextMenu、buildSocialLinkCardMenu 与 ReaderLinkMenuLabels
 * [POS]: 统一管理阅读器链接点击判定、域名安全预览与右键菜单分组结构（无选文隐藏选文项、抓取网页置顶、仅保留链接项与平台 copy 监听锚点）
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Modifiers } from "nsh";
import type { TextViewMenuItem } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import type { Tool } from "../store/selection";

export interface ReaderLinkMenuLabels {
  clipWebpage: string;
  clipBackground: string;
  openOriginal: string;
  copyLink: string;
  resumeHere: string;
  toolLabel: (id: Tool) => string;
}

export function isHttpWebUrl(url?: string | null): boolean {
  const trimmed = (url || "").trim();
  return /^https?:\/\/\S+/i.test(trimmed);
}

export function shouldBypassLinkPopover(modifiers?: Partial<Modifiers> | null): boolean {
  if (!modifiers) return false;
  return Boolean(modifiers.platform || modifiers.control);
}

export function formatLinkDisplayUrl(url: string, maxLen = 38): string {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
    const combined = `${parsed.hostname}${path}`;
    return combined.length > maxLen ? `${combined.slice(0, maxLen - 1)}…` : combined;
  } catch {
    const stripped = trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1)}…` : stripped;
  }
}

export interface BuildArticleTextContextMenuOptions {
  hasSelection: boolean;
  hasAsciiInSelection: boolean;
  canResumeHere: boolean;
  enabledTools: Tool[];
  labels: ReaderLinkMenuLabels;
}

export function buildArticleTextContextMenu(
  opts: BuildArticleTextContextMenuOptions
): TextViewMenuItem[] {
  // 链接组：「抓取网页」置顶，严格限定 http/https，避免在普通正文弹出无意义链接项
  const linkGroup: TextViewMenuItem[] = [
    { id: "clipLinkAndOpen", label: opts.labels.clipWebpage, linkSchemes: ["http", "https"] },
    { id: "clipLink", label: opts.labels.clipBackground, linkSchemes: ["http", "https"] },
    { id: "openLink", label: opts.labels.openOriginal },
    { id: "copyLink", label: opts.labels.copyLink },
  ];

  if (!opts.hasSelection) {
    // 关键约束：TextView 在创建时检查是否存在非链接项以决定正文是否监听右键。
    // 始终保留内置 { id: "copy" }，既能避免无选文右键链接出现 9 个死点击项，又确保后续选文右键菜单正常触发。
    return [...linkGroup, { id: "copy" }];
  }

  const enabled = new Set<Tool>(opts.enabledTools);
  const out: TextViewMenuItem[] = [...linkGroup];

  // 组 1 · 记录
  out.push({ id: "copy" });
  for (const id of ["color", "note", "quote"] as const) {
    if (enabled.has(id)) {
      out.push({ id, label: opts.labels.toolLabel(id) });
    }
  }

  // 组 2 · 理解与 AI
  for (const id of ["translate", "analyze", "lookup", "ask"] as const) {
    if (!enabled.has(id)) continue;
    if (id === "lookup" && !opts.hasAsciiInSelection) continue;
    out.push({ id, label: opts.labels.toolLabel(id) });
  }

  // 组 3 · 朗读与定位
  if (enabled.has("readFromHere")) {
    out.push({ id: "readFromHere", label: opts.labels.toolLabel("readFromHere") });
  }
  if (opts.canResumeHere) {
    out.push({ id: "resumeHere", label: opts.labels.resumeHere });
  }

  // 组 4 · 输出
  if (enabled.has("poster")) {
    out.push({ id: "poster", label: opts.labels.toolLabel("poster") });
  }

  return out;
}

export function buildMediaLinkContextMenu(
  labels: Pick<ReaderLinkMenuLabels, "clipWebpage" | "clipBackground" | "openOriginal" | "copyLink">
): TextViewMenuItem[] {
  return [
    { id: "clipLinkAndOpen", label: labels.clipWebpage, linkSchemes: ["http", "https"] },
    { id: "clipLink", label: labels.clipBackground, linkSchemes: ["http", "https"] },
    { id: "openLink", label: labels.openOriginal, linkSchemes: ["http", "https"] },
    { id: "copyLink", label: labels.copyLink, linkSchemes: ["http", "https"] },
    { id: "copy" },
  ];
}

export interface SocialLinkCardMenuActions {
  onClipAndOpen: () => void;
  onClipBackground: () => void;
  onOpenOriginal: () => void;
  onCopyLink: () => void;
}

export function buildSocialLinkCardMenu(
  _url: string,
  actions: SocialLinkCardMenuActions,
  labels: Pick<ReaderLinkMenuLabels, "clipWebpage" | "clipBackground" | "openOriginal" | "copyLink">
): MenuItem[] {
  return [
    {
      label: labels.clipWebpage,
      symbol: "arrow.down.doc",
      onSelect: actions.onClipAndOpen,
    },
    {
      label: labels.clipBackground,
      symbol: "tray.and.arrow.down",
      onSelect: actions.onClipBackground,
    },
    { type: "separator" },
    {
      label: labels.openOriginal,
      symbol: "safari",
      onSelect: actions.onOpenOriginal,
    },
    {
      label: labels.copyLink,
      symbol: "link",
      onSelect: actions.onCopyLink,
    },
  ];
}
