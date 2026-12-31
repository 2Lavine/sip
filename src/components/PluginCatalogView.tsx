/**
 * [INPUT]: PaperJournal 绘制热榜、列表与等待反馈。PaperLibrary 提供论文首页和短标题。pluginStore (pluginCatalogSessions, enabledCatalogPlugins, getInstalledPluginById, openPluginCatalog, openPluginSettings, loadPluginMarketplace), bookStore (books, reloadBooks, openBookReader, openBookshelf), appStore (activeChannel, sidebarVisible, notify, selectChannel, takeBrowseStep), pluginCatalogFormat, SipButton, SipChrome (SipIconButton), SipArt (SipSpinner), SipTooltip, Popup, Icons
 * [OUTPUT]: exports PluginCatalogView & CatalogFinder — full-canvas Obsidian-grade catalog workspace with clickable breadcrumbs, Back/Forward history, persistent quick-nav collection strip, tag/unimported filtering, list/grid switch, untruncated right detail inspector, and direct Import & Read flow into BookReader
 * [POS]: Full-width Studio view inside SipShell when activeChannel().mode === "plugin-catalog"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { DailyCover, PaperList, PaperWait } from "./PaperJournal";
import { PaperLibrary, paperTopic } from "./PaperLibrary";
import { PAPER_CATALOG } from "./PluginArtwork";
import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  openUrl,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type InputRef,
} from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChannel,
  notify,
  selectChannel,
  sidebarVisible,
  takeBrowseStep,
} from "../store/appStore";
import {
  books,
  openBookReader,
  openBookshelf,
  reloadBooks,
} from "../store/bookStore";
import {
  createEmptyCatalogSession,
  enabledCatalogPlugins,
  getInstalledPluginById,
  getPluginCatalogSession,
  loadPluginMarketplace,
  openPluginCatalog,
  openPluginSettings,
  patchPluginCatalogSession,
  pluginDisplayName,
  pluginsLoaded,
  type PluginCatalogSession,
  type PluginCatalogTrailCrumb,
} from "../store/pluginStore";
import type {
  BookItem,
  InstalledPluginV2,
  PluginCatalogBreadcrumb,
  PluginCatalogItem,
} from "../types";
import { t } from "../utils/i18n";
import {
  findMatchingShelfBook,
  formatCopyableSummary,
  humanizeCatalogPath,
  normalizeCatalogItem,
  shortFolderLabel,
} from "../utils/pluginCatalogFormat";
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { createHorizontalMenuScroll } from "../utils/horizontalMenuScroll";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  Blocks,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Ico,
  LayoutGrid,
  LayoutList,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  X,
} from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipIconButton } from "./SipChrome";
import { SipTooltip } from "./SipTooltip";

export interface CatalogFinder {
  focusSearch: () => void;
  cancel: () => boolean;
  stepItem: (delta: -1 | 1) => void;
}

function getRootPath(plugin: InstalledPluginV2 | null): string {
  const raw = plugin?.settings?.rootPath;
  return typeof raw === "string" && raw.trim() ? raw.trim() : "/";
}

function extractListPayload(data: Record<string, unknown> | undefined) {
  const rawItems = Array.isArray(data?.items) ? (data!.items as PluginCatalogItem[]) : [];
  const rawTitle = typeof data?.title === "string" ? data.title.trim() : "";
  const rawSubtitle = typeof data?.subtitle === "string" ? data.subtitle.trim() : "";
  const hasMore = Boolean(data?.hasMore);
  const nextCursor =
    typeof data?.nextCursor === "string" && data.nextCursor.trim()
      ? data.nextCursor.trim()
      : null;
  const breadcrumbs: PluginCatalogBreadcrumb[] = Array.isArray(data?.breadcrumbs)
    ? (data!.breadcrumbs as PluginCatalogBreadcrumb[]).filter(
        (b) => b && typeof b.label === "string" && typeof b.path === "string",
      )
    : [];
  return { rawItems, rawTitle, rawSubtitle, hasMore, nextCursor, breadcrumbs };
}

function extractTopTags(items: PluginCatalogItem[], limit = 6): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const item of items) {
    if (item.isFolder) continue;
    const norm = normalizeCatalogItem(item);
    for (const tag of norm.tags) {
      const key = tag.toLowerCase();
      const prev = counts.get(key);
      if (prev) prev.count += 1;
      else counts.set(key, { label: tag, count: 1 });
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((x) => x.label);
}

function extractImportedBookId(res: Record<string, unknown> | undefined): string | null {
  const bookObj = res?.book as Record<string, unknown> | undefined;
  if (bookObj && typeof bookObj.id === "string" && bookObj.id.trim()) return bookObj.id.trim();
  if (typeof res?.bookId === "string" && res.bookId.trim()) return res.bookId.trim();
  if (typeof res?.id === "string" && res.id.trim()) return res.id.trim();
  return null;
}

export function PluginCatalogView(props: {
  onToggleNavigation?: () => void;
  register?: (finder: CatalogFinder | null) => void;
} = {}) {
  const loading = signal(false);
  const loadingMore = signal(false);
  const error = signal<string | null>(null);
  const importingId = signal<string | null>(null);
  const openingReaderId = signal<string | null>(null);
  const copiedId = signal<string | null>(null);
  const switcherOpen = signal(false);
  const switcherAnchor = popupAnchor();
  let searchInputRef: InputRef | null = null;
  let reqSeq = 0;
  const pendingPaper = signal<{ path: string; label: string; since: number } | null>(null);
  let retryPaper: (() => void) | null = null;

  function stopWait() {
    ++reqSeq;
    pendingPaper.set(null);
    loading.set(false);
    loadingMore.set(false);
    error.set(null);
    retryPaper = null;
  }

  // 按插件 + 设置指纹 + 目录路径共享在途请求与内存缓存，切换秒开并支持后台静默更新。
  type CatalogRes = Awaited<ReturnType<typeof sipApi.listPluginCatalog>>;
  const catalogCache = new Map<string, { until: number; res: CatalogRes }>();
  const inflightCatalog = new Map<string, Promise<CatalogRes>>();
  let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function settingsSignature(p: InstalledPluginV2): string {
    const s = p.settings ?? {};
    return `${String(s.bilingualTitles ?? "")}|${String(s.maxResults ?? "")}|${String(s.defaultView ?? "")}`;
  }

  function cacheKeyFor(p: InstalledPluginV2, path: string): string {
    return `${p.manifest.id}::${settingsSignature(p)}::${path}`;
  }

  function memoryTtlMs(pid: string, path: string): number {
    if (pid === PAPER_CATALOG && path === "hf:daily") return 300_000;
    if (pid === PAPER_CATALOG && path.startsWith("cat:")) return 900_000;
    return 3_600_000;
  }

  function requestCatalog(p: InstalledPluginV2, path: string, force = false): Promise<CatalogRes> {
    const key = cacheKeyFor(p, path);
    if (!force) {
      const existing = inflightCatalog.get(key);
      if (existing) return existing;
    }
    const wirePath = force && p.manifest.id === PAPER_CATALOG && path !== "/" && !path.includes("?")
      ? `${path}?refresh=1`
      : path;
    const task = sipApi.listPluginCatalog(p.manifest.id, wirePath);
    inflightCatalog.set(key, task);
    void task.then(
      (res) => {
        if (inflightCatalog.get(key) === task) inflightCatalog.delete(key);
        if (res.ok && extractListPayload(res.data).rawItems.length > 0) {
          catalogCache.set(key, { until: Date.now() + memoryTtlMs(p.manifest.id, path), res });
        }
      },
      () => {
        if (inflightCatalog.get(key) === task) inflightCatalog.delete(key);
      },
    );
    return task;
  }

  function applyCatalogResponse(
    targetPlugin: InstalledPluginV2,
    path: string,
    res: CatalogRes,
    opts?: {
      label?: string;
      trail?: PluginCatalogTrailCrumb[];
      preserveForward?: boolean;
      append?: boolean;
    },
  ) {
    const rPath = getRootPath(targetPlugin);
    const rLabel = pluginDisplayName(targetPlugin);
    const pid = targetPlugin.manifest.id;
    const append = Boolean(opts?.append);
    const parsed = extractListPayload(res.data);
    const isRoot = path === rPath || path === "/";
    const fallbackTitle = opts?.label || humanizeCatalogPath(path, rLabel);
    const hasCustomDisplayName =
      pluginDisplayName(targetPlugin) !== targetPlugin.manifest.name;
    const pageTitle =
      isRoot && hasCustomDisplayName
        ? rLabel
        : parsed.rawTitle || (isRoot ? rLabel : fallbackTitle);
    const hasMore = Boolean(parsed.hasMore || parsed.nextCursor);

    patchPluginCatalogSession(pid, rPath, rLabel, (prev) => {
      let nextTrail: PluginCatalogTrailCrumb[];
      if (!isRoot && parsed.breadcrumbs.length > 0) {
        nextTrail = parsed.breadcrumbs.map((b, i) => ({
          path: b.path,
          label: i === 0 ? rLabel : b.label,
        }));
      } else if (opts?.trail) {
        nextTrail = opts.trail;
      } else if (isRoot) {
        nextTrail = [{ path: rPath, label: rLabel }];
      } else {
        const existingIdx = prev.trail.findIndex((c) => c.path === path);
        if (existingIdx >= 0) {
          nextTrail = prev.trail.slice(0, existingIdx + 1);
        } else {
          nextTrail = [...prev.trail, { path, label: fallbackTitle }];
        }
      }

      const nextItems = append ? [...prev.items, ...parsed.rawItems] : parsed.rawItems;
      const nextRootFolders =
        !append && isRoot
          ? parsed.rawItems.filter((it) => it.isFolder)
          : prev.rootFolders;

      const nextSelectedId = append
        ? prev.selectedId
        : parsed.rawItems.some((it) => !it.isFolder && it.id === prev.selectedId)
          ? prev.selectedId
          : null;

      return {
        ...prev,
        trail: nextTrail,
        forwardStack: opts?.preserveForward ? prev.forwardStack : append ? prev.forwardStack : [],
        rootFolders: nextRootFolders,
        items: nextItems,
        pageTitle,
        pageSubtitle: parsed.rawSubtitle || "",
        hasMore,
        nextCursor: parsed.nextCursor,
        searchActive: false,
        searchLabel: "",
        searchPage: 1,
        selectedId: nextSelectedId,
        activeTag: append ? prev.activeTag : "all",
        loaded: true,
      };
    });
  }

  function schedulePaperPrefetch(targetPlugin: InstalledPluginV2, currentPath: string) {
    if (targetPlugin.manifest.id !== PAPER_CATALOG) return;
    if (currentPath !== "/" && currentPath !== "hf:daily") return;
    if (prefetchTimer) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    prefetchTimer = setTimeout(() => {
      prefetchTimer = null;
      if (disposed || channelPluginId() !== PAPER_CATALOG) return;
      const targets = ["curated:five-star", "curated:sections", "oa-field:17"];
      void (async () => {
        for (const tp of targets) {
          if (disposed || channelPluginId() !== PAPER_CATALOG) return;
          const k = cacheKeyFor(targetPlugin, tp);
          const hit = catalogCache.get(k);
          if (hit && hit.until > Date.now()) continue;
          try {
            await requestCatalog(targetPlugin, tp, false);
          } catch {
            // 静默预热失败不影响当前浏览
          }
        }
      })();
    }, 500);
  }

  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  cleanup(() => {
    disposed = true;
    ++reqSeq;
    if (copiedTimer) clearTimeout(copiedTimer);
    if (prefetchTimer) clearTimeout(prefetchTimer);
  });

  const channelPluginId = computed(() => {
    const ch = activeChannel();
    return ch.mode === "plugin-catalog" ? ch.pluginId : "";
  });

  const channelRequestedPath = computed(() => {
    const ch = activeChannel();
    return ch.mode === "plugin-catalog" ? ch.path : undefined;
  });

  const plugin = computed<InstalledPluginV2 | null>(() => {
    const id = channelPluginId();
    return id ? getInstalledPluginById(id) : null;
  });

  const rootPath = computed(() => getRootPath(plugin()));
  const rootLabel = computed(() => (plugin() ? pluginDisplayName(plugin()!) : ""));

  const session = computed<PluginCatalogSession>(() => {
    const id = channelPluginId();
    if (!id) return createEmptyCatalogSession("/", "");
    return getPluginCatalogSession(id, rootPath(), rootLabel());
  });

  const currentCrumb = computed<PluginCatalogTrailCrumb>(() => {
    const tr = session().trail;
    return tr[tr.length - 1] ?? { path: rootPath(), label: rootLabel() };
  });

  const activeQuickKey = computed(() => {
    const pend = pendingPaper();
    if (pend) return pend.path;
    if (session().searchActive) return "";
    if (currentCrumb().path === rootPath()) return "__overview__";
    const match = session().rootFolders.find((folder) => {
      const fPath = folder.path || folder.id;
      return currentCrumb().path === fPath || session().trail.some((c) => c.path === fPath);
    });
    return match ? match.path || match.id : "";
  });
  const quickNavMenu = createHorizontalMenuScroll(() => activeQuickKey());

  const canGoBack = computed(() => !!pendingPaper() || session().trail.length > 1 || session().searchActive);
  const canGoForward = computed(() => session().forwardStack.length > 0);
  const paneWidth = signal(windowSize().width || 1240);
  const isWideForInspector = computed(() => paneWidth() >= 880);
  const paper = () => channelPluginId() === PAPER_CATALOG;

  const normalizedMap = computed(() => {
    const m: Record<string, ReturnType<typeof normalizeCatalogItem>> = {};
    for (const item of session().items) {
      // 热榜把简介和作者合在 author 中。短句也应单独显示。
      const raw = item.author || "";
      const split = raw.lastIndexOf(" · ");
      const combined = paper() && currentCrumb().path === "hf:daily" && !session().searchActive &&
        !item.summary && !item.description && split > 0 && /[。！？.!?…]$/.test(raw.slice(0, split));
      m[item.id] = normalizeCatalogItem(combined
        ? { ...item, summary: raw.slice(0, split), author: raw.slice(split + 3) } : item);
    }
    return m;
  });

  const matchedBookMap = computed(() => {
    const m: Record<string, BookItem | null> = {};
    const shelf = books();
    const imported = session().importedBooks;
    for (const item of session().items) {
      if (item.isFolder) continue;
      m[item.id] = findMatchingShelfBook(item, shelf, imported);
    }
    return m;
  });

  const allFolders = computed(() => session().items.filter((i) => i.isFolder));
  const allFileItems = computed(() => session().items.filter((i) => !i.isFolder));
  const paperHome = computed(() => paper() && !session().searchActive &&
    currentCrumb().path === rootPath() && allFileItems().length === 0 &&
    allFolders().some(folder => paperTopic(folder).source !== ""));
  const daily = () => paper() && !session().searchActive && currentCrumb().path === "hf:daily";
  const showDaily = () => pendingPaper() ? pendingPaper()?.path === "hf:daily" : daily();
  const keepDaily = () => daily() && pendingPaper()?.path === "hf:daily" && session().items.length > 0;
  const blocking = () => loading() && !keepDaily();
  const topTags = computed(() => extractTopTags(session().items, 6));

  const visibleFileItems = computed(() => {
    const tag = session().activeTag;
    const onlyUnimported = session().onlyUnimported;
    const norm = normalizedMap();
    const matched = matchedBookMap();
    return allFileItems().filter((item) => {
      if (onlyUnimported && matched[item.id]) return false;
      if (tag !== "all") {
        const tags = norm[item.id]?.tags ?? [];
        if (!tags.some((tg) => tg.toLowerCase() === tag.toLowerCase())) return false;
      }
      return true;
    });
  });

  const selectedItem = computed<PluginCatalogItem | null>(() => {
    const sid = session().selectedId;
    if (!sid) return null;
    return allFileItems().find((i) => i.id === sid) ?? null;
  });

  const selectedIndex = computed(() => {
    const sid = session().selectedId;
    if (!sid) return -1;
    return visibleFileItems().findIndex((i) => i.id === sid);
  });

  const detailOpen = computed(() => selectedItem() !== null);

  function patchSession(updater: (prev: PluginCatalogSession) => PluginCatalogSession) {
    const id = channelPluginId();
    if (!id) return;
    patchPluginCatalogSession(id, rootPath(), rootLabel(), updater);
  }

  async function fetchDirectory(
    targetPlugin: InstalledPluginV2,
    path: string,
    opts?: {
      label?: string;
      trail?: PluginCatalogTrailCrumb[];
      preserveForward?: boolean;
      cursor?: string;
      force?: boolean;
      append?: boolean;
    },
  ) {
    const seq = ++reqSeq;
    const rPath = getRootPath(targetPlugin);
    const rLabel = pluginDisplayName(targetPlugin);
    const pid = targetPlugin.manifest.id;
    const append = Boolean(opts?.append && opts?.cursor);
    const key = cacheKeyFor(targetPlugin, path);

    // 命中内存缓存：0ms 瞬切无闪烁，若已过期则后台 SWR 静默刷新。
    if (!append && !opts?.cursor && !opts?.force) {
      const cached = catalogCache.get(key);
      if (cached) {
        retryPaper = null;
        pendingPaper.set(null);
        loading.set(false);
        loadingMore.set(false);
        error.set(null);
        applyCatalogResponse(targetPlugin, path, cached.res, opts);
        schedulePaperPrefetch(targetPlugin, path);
        if (cached.until <= Date.now()) {
          void requestCatalog(targetPlugin, path, false).then(
            (fresh) => {
              if (disposed || seq !== reqSeq || channelPluginId() !== pid) return;
              if (fresh.ok && extractListPayload(fresh.data).rawItems.length > 0) {
                applyCatalogResponse(targetPlugin, path, fresh, { ...opts, preserveForward: true });
              }
            },
            () => { /* 保留现有缓存 */ },
          );
        }
        return;
      }
    }

    retryPaper = null;
    pendingPaper.set(pid === PAPER_CATALOG && !append ? {
      path, since: Date.now(), label: path === "hf:daily" ? t("plugins.paperFetchDaily")
        : t("plugins.paperFetch", { title: opts?.label || rLabel }),
    } : null);
    if (append) loadingMore.set(true);
    else loading.set(true);
    error.set(null);

    try {
      const res = await (opts?.cursor
        ? sipApi.listPluginCatalog(pid, path, opts.cursor)
        : requestCatalog(targetPlugin, path, Boolean(opts?.force)));
      if (seq !== reqSeq || channelPluginId() !== pid) return;
      applyCatalogResponse(targetPlugin, path, res, { ...opts, append });
      if (!append && !opts?.cursor) schedulePaperPrefetch(targetPlugin, path);
    } catch (e) {
      if (seq !== reqSeq || channelPluginId() !== pid) return;
      if (pid === PAPER_CATALOG) retryPaper = () => void fetchDirectory(targetPlugin, path, opts);
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === reqSeq) {
        pendingPaper.set(null);
        loading.set(false);
        loadingMore.set(false);
      }
    }
  }

  async function runSearch(rawQuery?: string, page = 1, append = false) {
    const p = plugin();
    if (!p) return;
    const q = (rawQuery ?? session().query).trim();
    if (!q) {
      const cur = currentCrumb();
      await fetchDirectory(p, cur.path, { label: cur.label, preserveForward: true });
      return;
    }
    const seq = ++reqSeq;
    const pid = p.manifest.id;
    const rPath = getRootPath(p);
    const rLabel = p.manifest.name;
    retryPaper = null;
    pendingPaper.set(pid === PAPER_CATALOG && !append ? {
      path: "@search", since: Date.now(), label: t("plugins.paperQuery", { query: q }),
    } : null);
    if (append) loadingMore.set(true);
    else loading.set(true);
    error.set(null);
    patchSession((prev) => ({ ...prev, query: q }));
    try {
      const res = await sipApi.searchPluginCatalog(pid, q, page);
      if (seq !== reqSeq || channelPluginId() !== pid) return;
      const parsed = extractListPayload(res.data);
      const hasMore = Boolean(parsed.hasMore || parsed.nextCursor);
      patchPluginCatalogSession(pid, rPath, rLabel, (prev) => ({
        ...prev,
        items: append ? [...prev.items, ...parsed.rawItems] : parsed.rawItems,
        pageTitle: parsed.rawTitle || t("plugins.catalog.searchResultTitle", { query: q }),
        pageSubtitle: parsed.rawSubtitle || "",
        hasMore,
        nextCursor: parsed.nextCursor,
        searchActive: true,
        searchLabel: q,
        searchPage: page,
        selectedId: append ? prev.selectedId : null,
        activeTag: append ? prev.activeTag : "all",
        loaded: true,
      }));
    } catch (e) {
      if (seq !== reqSeq || channelPluginId() !== pid) return;
      if (pid === PAPER_CATALOG) retryPaper = () => void runSearch(q, page, append);
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === reqSeq) {
        pendingPaper.set(null);
        loading.set(false);
        loadingMore.set(false);
      }
    }
  }

  function enterFolder(item: PluginCatalogItem) {
    const p = plugin();
    if (!p) return;
    const nextPath = item.path || item.id;
    const label = normalizeCatalogItem(item).title;
    const curTrail = session().trail;
    const nextTrail =
      session().searchActive || nextPath === rootPath()
        ? [{ path: rootPath(), label: rootLabel() }, ...(nextPath === rootPath() ? [] : [{ path: nextPath, label }])]
        : [...curTrail, { path: nextPath, label }];
    void fetchDirectory(p, nextPath, { label, trail: nextTrail });
  }

  function jumpToRootFolder(item: PluginCatalogItem) {
    const p = plugin();
    if (!p) return;
    const nextPath = item.path || item.id;
    const label = normalizeCatalogItem(item).title;
    void fetchDirectory(p, nextPath, {
      label,
      trail: [
        { path: rootPath(), label: rootLabel() },
        { path: nextPath, label },
      ],
    });
  }

  function jumpToCrumb(index: number) {
    const p = plugin();
    if (!p) return;
    const tr = session().trail;
    if (index < 0 || index >= tr.length) return;
    const target = tr[index];
    const nextTrail = tr.slice(0, index + 1);
    const popped = tr.slice(index + 1).length > 0 ? [tr] : [];
    patchSession((prev) => ({
      ...prev,
      forwardStack: popped.length ? [...popped, ...prev.forwardStack] : prev.forwardStack,
    }));
    void fetchDirectory(p, target.path, {
      label: target.label,
      trail: nextTrail,
      preserveForward: true,
    });
  }

  function goBack() {
    if (pendingPaper()) return stopWait();
    const p = plugin();
    if (!p) {
      const prevPoint = takeBrowseStep("back");
      if (prevPoint) void selectChannel(prevPoint.channel, { restore: prevPoint });
      return;
    }
    const s = session();
    if (s.searchActive) {
      const cur = currentCrumb();
      void fetchDirectory(p, cur.path, {
        label: cur.label,
        trail: s.trail,
        preserveForward: true,
      });
      return;
    }
    if (s.trail.length <= 1) {
      const prevPoint = takeBrowseStep("back");
      if (prevPoint) void selectChannel(prevPoint.channel, { restore: prevPoint });
      return;
    }
    const nextTrail = s.trail.slice(0, -1);
    const target = nextTrail[nextTrail.length - 1];
    patchSession((prev) => ({
      ...prev,
      forwardStack: [prev.trail, ...prev.forwardStack.slice(0, 15)],
    }));
    void fetchDirectory(p, target.path, {
      label: target.label,
      trail: nextTrail,
      preserveForward: true,
    });
  }

  function goForward() {
    const p = plugin();
    if (!p) return;
    const stack = session().forwardStack;
    if (stack.length === 0) return;
    const [nextTrail, ...rest] = stack;
    const target = nextTrail[nextTrail.length - 1];
    patchSession((prev) => ({ ...prev, forwardStack: rest }));
    void fetchDirectory(p, target.path, {
      label: target.label,
      trail: nextTrail,
      preserveForward: true,
    });
  }

  function refreshCurrent() {
    const p = plugin();
    if (!p) return;
    if (session().searchActive && session().searchLabel) {
      void runSearch(session().searchLabel);
      return;
    }
    const cur = currentCrumb();
    void fetchDirectory(p, cur.path, {
      label: cur.label,
      trail: session().trail,
      preserveForward: true,
      force: true,
    });
  }

  function clearSearch() {
    patchSession((prev) => ({ ...prev, query: "" }));
    if (session().searchActive) {
      const p = plugin();
      if (!p) return;
      const cur = currentCrumb();
      void fetchDirectory(p, cur.path, {
        label: cur.label,
        trail: session().trail,
        preserveForward: true,
      });
    }
  }

  function loadMore() {
    const p = plugin();
    if (!p || loadingMore() || !session().hasMore) return;
    if (session().searchActive && session().searchLabel) {
      void runSearch(session().searchLabel, (session().searchPage || 1) + 1, true);
      return;
    }
    const cursor = session().nextCursor;
    if (!cursor) return;
    const cur = currentCrumb();
    void fetchDirectory(p, cur.path, {
      label: cur.label,
      trail: session().trail,
      preserveForward: true,
      cursor,
      append: true,
    });
  }

  async function importItem(item: PluginCatalogItem, openAfter: boolean) {
    const p = plugin();
    if (!p || importingId() || openingReaderId()) return;
    if (openAfter) openingReaderId.set(item.id);
    else importingId.set(item.id);
    try {
      const res = await sipApi.importPluginCatalogItem(p.manifest.id, item.id, item.name);
      const bookId = extractImportedBookId(res);
      if (bookId) {
        patchSession((prev) => ({
          ...prev,
          importedBooks: { ...prev.importedBooks, [item.id]: bookId },
        }));
      }
      await reloadBooks();
      if (openAfter && bookId) {
        await openBookReader(bookId);
        return;
      }
      const n = normalizeCatalogItem(item);
      notify(`已加入书架：${n.title}`);
      if (openAfter && !bookId) {
        const matched = findMatchingShelfBook(item, books(), session().importedBooks);
        if (matched) await openBookReader(matched.id);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      importingId.set(null);
      openingReaderId.set(null);
    }
  }

  function copySummary(item: PluginCatalogItem) {
    const p = plugin();
    if (!p) return;
    const text = formatCopyableSummary(item, p.manifest.name);
    void Clipboard.writeText(text)
      .then(() => {
        copiedId.set(item.id);
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => copiedId.set(null), 1800);
        notify(t("plugins.catalog.copied"));
      })
      .catch(() => {});
  }

  function stepItem(delta: -1 | 1) {
    const list = visibleFileItems();
    if (list.length === 0) return;
    const idx = selectedIndex();
    if (idx === -1) {
      patchSession((prev) => ({ ...prev, selectedId: list[delta > 0 ? 0 : list.length - 1].id }));
      return;
    }
    const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta));
    patchSession((prev) => ({ ...prev, selectedId: list[nextIdx].id }));
  }

  // Register Finder for global Mod+F / Esc / J / K bindings in SipShell.
  props.register?.({
    focusSearch: () => searchInputRef?.focus(),
    cancel: () => {
      if (pendingPaper()) { stopWait(); return true; }
      if (selectedItem()) {
        patchSession((prev) => ({ ...prev, selectedId: null }));
        return true;
      }
      if (session().searchActive || session().query) {
        clearSearch();
        return true;
      }
      if (session().trail.length > 1) {
        goBack();
        return true;
      }
      return false;
    },
    stepItem,
  });
  cleanup(() => props.register?.(null));

  // Ensure plugins are hydrated when opened directly.
  effect(() => {
    if (!pluginsLoaded()) {
      void loadPluginMarketplace();
    }
  });

  // Load initial directory or requested path when switching catalog plugin.
  let lastLoadedKey = "";
  effect(() => {
    const p = plugin();
    if (!p) return;
    const reqPath = channelRequestedPath();
    const key = `${p.manifest.id}::${reqPath ?? ""}`;
    if (key === lastLoadedKey) return;
    if (lastLoadedKey) stopWait();
    lastLoadedKey = key;
    const s = getPluginCatalogSession(p.manifest.id, getRootPath(p), p.manifest.name);
    if (reqPath && reqPath !== s.trail[s.trail.length - 1]?.path) {
      void fetchDirectory(p, reqPath, {
        label: humanizeCatalogPath(reqPath, p.manifest.name),
      });
    } else if (!s.loaded) {
      void fetchDirectory(p, getRootPath(p), {
        label: p.manifest.name,
        trail: [{ path: getRootPath(p), label: p.manifest.name }],
      });
    }
  });

  function renderDetailPane(item: PluginCatalogItem, overlay: boolean) {
    const n = () => normalizedMap()[item.id] ?? normalizeCatalogItem(item);
    const matched = () => matchedBookMap()[item.id] ?? null;
    const isImporting = () => importingId() === item.id;
    const isOpening = () => openingReaderId() === item.id;
    const isCopied = () => copiedId() === item.id;
    const total = () => visibleFileItems().length;
    const idx = () => selectedIndex();

    return (
      <View
        testID="catalog-detail-pane"
        class={
          overlay
            ? "absolute inset-0 bg-background flex-col z-20"
            : "border-l border-border bg-card/45 flex-col shrink-0"
        }
        style={overlay ? undefined : { width: paneWidth() >= 1160 ? 428 : 378 }}
      >
        {/* Inspector Top Bar */}
        <View class="px-4 py-2.5 border-b border-border flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-1.5">
            <If when={idx() >= 0 && total() > 0}>
              <Text class="text-[12px] text-muted-foreground tabular-nums mr-1">
                {t("plugins.catalog.itemIndex", { current: idx() + 1, total: total() })}
              </Text>
            </If>
            <SipIconButton
              icon={ChevronUp}
              tooltip={t("plugins.catalog.prevItem")}
              disabled={() => idx() <= 0}
              onPress={() => stepItem(-1)}
            />
            <SipIconButton
              icon={ChevronDown}
              tooltip={t("plugins.catalog.nextItem")}
              disabled={() => idx() === -1 || idx() >= total() - 1}
              onPress={() => stepItem(1)}
            />
          </View>
          <SipIconButton
            testID="catalog-detail-close"
            icon={X}
            tooltip={t("plugins.settings.close")}
            onPress={() => patchSession((prev) => ({ ...prev, selectedId: null }))}
          />
        </View>

        {/* Inspector Body */}
        <Scroll class="flex-1 min-h-0">
          <View class="px-5 py-4 gap-4">
            <If when={Boolean(n().coverUrl)}>
              <View class="rounded-xl overflow-hidden border border-border bg-muted items-center justify-center">
                <Image
                  src={n().coverUrl}
                  style={{ width: "100%", height: 180 }}
                  class="object-contain"
                />
              </View>
            </If>

            {/* Status & Badges Row */}
            <View class="flex-row items-center flex-wrap gap-1.5">
              <If when={Boolean(n().formatLabel)}>
                <View class="px-2 py-0.5 rounded-md bg-muted">
                  <Text class="text-[11px] font-medium text-foreground/80">{n().formatLabel}</Text>
                </View>
              </If>
              <If when={Boolean(n().badge)}>
                <View class="px-2 py-0.5 rounded-md bg-sip-dot/12">
                  <Text class={`text-[11px] font-semibold ${SIP_ACCENT.text}`}>{n().badge}</Text>
                </View>
              </If>
              <If when={Boolean(n().stats)}>
                <View class="px-2 py-0.5 rounded-md bg-muted">
                  <Text class="text-[11px] text-muted-foreground tabular-nums">{n().stats}</Text>
                </View>
              </If>
              <If when={Boolean(n().publishedAt)}>
                <View class="px-2 py-0.5 rounded-md bg-muted">
                  <Text class="text-[11px] text-muted-foreground tabular-nums">{n().publishedAt}</Text>
                </View>
              </If>
              <If when={Boolean(matched())}>
                <View class="flex-row items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/12">
                  <Ico icon={Check} size={11} class="text-blue-600 dark:text-blue-400" />
                  <Text class="text-[11px] font-medium text-blue-700 dark:text-blue-300">
                    {t("plugins.catalog.inShelfBadge")}
                  </Text>
                </View>
              </If>
            </View>

            {/* Full Untruncated Title & Subtitle */}
            <View class="gap-1.5">
              <Text
                class="text-[17px] font-semibold leading-[25px] text-foreground"
              >
                {n().title}
              </Text>
              <If when={Boolean(n().subtitle)}>
                <Text
                  class="text-[13px] leading-[20px] text-muted-foreground"
                >
                  {n().subtitle}
                </Text>
              </If>
            </View>

            {/* Authors */}
            <If when={Boolean(n().authors)}>
              <Text class="text-[12.5px] leading-[19px] text-foreground/75">
                {n().authors}
              </Text>
            </If>

            {/* Tags */}
            <If when={n().tags.length > 0}>
              <View class="flex-row flex-wrap gap-1.5">
                <Each of={n().tags}>
                  {(tag) => (
                    <View class="px-2 py-0.5 rounded-full bg-accent/65 border border-border/50">
                      <Text class="text-[11px] text-foreground/75">{tag()}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            {/* Recommendation Reason Card (Soft rounded surface, ZERO left vertical bar) */}
            <If when={Boolean(n().reason)}>
              <View class="rounded-xl bg-accent/55 border border-border/60 p-3.5 gap-1.5">
                <Text class="text-[11.5px] font-semibold text-foreground/80">
                  {t("plugins.catalog.reasonLabel")}
                </Text>
                <Text
                  class="text-[13px] leading-[22px] text-foreground/90"
                >
                  {n().reason}
                </Text>
              </View>
            </If>

            {/* Full Summary / Abstract */}
            <If when={Boolean(n().summary)}>
              <View class="gap-1.5">
                <Text class="text-[11.5px] font-semibold text-muted-foreground">
                  {t("plugins.catalog.summaryLabel")}
                </Text>
                <Text
                  class="text-[13px] leading-[23px] text-foreground/90"
                >
                  {n().summary}
                </Text>
              </View>
            </If>

            {/* Structured Metadata */}
            <If when={n().meta.length > 0}>
              <View class="gap-1.5">
                <Text class="text-[11.5px] font-semibold text-muted-foreground">
                  {t("plugins.catalog.metaLabel")}
                </Text>
                <View class="rounded-xl border border-border/70 bg-background/60 p-3 gap-2">
                  <Each of={n().meta}>
                    {(field) => (
                      <View class="flex-row items-start justify-between gap-3">
                        <Text class="text-[12px] text-muted-foreground shrink-0">
                          {field().label}
                        </Text>
                        <Text
                          class="text-[12px] text-foreground/85 text-right flex-1 min-w-0"
                        >
                          {field().value}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </If>
          </View>
        </Scroll>

        {/* Sticky Inspector Action Footer */}
        <View class="px-5 py-3.5 border-t border-border bg-background/95 gap-2 shrink-0">
          <If
            when={Boolean(matched())}
            else={
              <If when={item.supported !== false}>
                <View
                  testID="catalog-detail-import-read"
                  role="button"
                  onPress={() => {
                    if (!isOpening() && !isImporting()) void importItem(item, true);
                  }}
                  activeStyle={sipPressStyle(isOpening() || isImporting(), 0.985)}
                  style={{
                    cursor: isOpening() || isImporting() ? "default" : "pointer",
                    borderCurve: "continuous",
                    ...sipButtonTransition(),
                  }}
                  class={`flex-row items-center justify-center gap-2 rounded-xl px-4 py-2.5 bg-foreground text-background hover:opacity-90 ${
                    isOpening() || isImporting() ? "opacity-75" : ""
                  }`}
                >
                  <If
                    when={isOpening()}
                    else={<Ico icon={BookOpen} size={14} class="text-background" />}
                  >
                    <SipSpinner size={13} color="#FFFFFF" />
                  </If>
                  <Text class="text-[13px] font-medium text-background">
                    {isOpening()
                      ? t("plugins.catalog.importingAndOpen")
                      : t("plugins.catalog.importAndRead")}
                  </Text>
                </View>
              </If>
            }
          >
            <View
              testID="catalog-detail-open-reader"
              role="button"
              onPress={() => {
                const bk = matched();
                if (bk) void openBookReader(bk.id);
              }}
              activeStyle={sipPressStyle(false, 0.985)}
              style={{
                cursor: "pointer",
                borderCurve: "continuous",
                ...sipButtonTransition(),
              }}
              class="flex-row items-center justify-center gap-2 rounded-xl px-4 py-2.5 bg-foreground hover:opacity-90"
            >
              <Ico icon={BookOpen} size={14} class="text-background" />
              <Text class="text-[13px] font-medium text-background">
                {t("plugins.catalog.readNow")}
              </Text>
            </View>
          </If>

          <View class="flex-row items-center gap-2 flex-wrap">
            <If
              when={Boolean(matched())}
              else={
                <If when={item.supported !== false}>
                  <SipButton
                    testID="catalog-detail-import-only"
                    variant="secondary"
                    size="sm"
                    icon={Download}
                    loading={isImporting}
                    disabled={() => isOpening() || isImporting()}
                    label={t("plugins.catalog.addToShelfOnly")}
                    onPress={() => void importItem(item, false)}
                  />
                </If>
              }
            >
              <SipButton
                variant="secondary"
                size="sm"
                icon={FolderOpen}
                label={t("plugins.catalog.openInShelf")}
                onPress={() => openBookshelf("all")}
              />
            </If>
            <If when={Boolean(n().webUrl)}>
              <SipButton
                variant="ghost"
                size="sm"
                icon={ExternalLink}
                label={t("plugins.catalog.openWeb")}
                onPress={() => void openUrl(n().webUrl)}
              />
            </If>
            <SipButton
              variant="ghost"
              size="sm"
              icon={isCopied() ? Check : Copy}
              label={() => (isCopied() ? t("plugins.catalog.copied") : t("plugins.catalog.copySummary"))}
              onPress={() => copySummary(item)}
            />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View testID="plugin-catalog-view" onLayout={e => paneWidth.set(e.bounds.size.width)} class="flex-1 min-w-0 h-full flex-col bg-background">
      {/* Top Unified Workspace Header */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between gap-3 border-b border-border pr-4 shrink-0"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 14 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        {/* Left: Navigation & Clickable Breadcrumbs */}
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
          <If when={!sidebarVisible() && Boolean(props.onToggleNavigation)}>
            <SipIconButton
              icon={PanelLeftOpen}
              tooltip="展开侧栏"
              onPress={() => props.onToggleNavigation?.()}
            />
          </If>
          <SipIconButton
            testID="catalog-back-btn"
            icon={ChevronLeft}
            tooltip={t("plugins.catalog.back")}
            disabled={() => !canGoBack()}
            onPress={goBack}
          />
          <SipIconButton
            testID="catalog-forward-btn"
            icon={ChevronRight}
            tooltip={t("plugins.catalog.forward")}
            disabled={() => !canGoForward()}
            onPress={goForward}
          />

          <View class="flex-row items-center gap-1 ml-1 flex-1 min-w-0 overflow-hidden">
            <Each of={paper() && paneWidth() < 800 ? session().trail.slice(0, 1) : session().trail}>
              {(crumb, index) => {
                const isLast = () => index() === session().trail.length - 1 && !session().searchActive;
                return (
                  <View class="flex-row items-center gap-1 min-w-0" style={{ flexShrink: paper() || isLast() ? 1 : 0 }}>
                    <If when={index() > 0}>
                      <Ico icon={ChevronRight} size={13} class="text-muted-foreground/60 shrink-0" />
                    </If>
                    <View
                      testID={`catalog-crumb-${index()}`}
                      role="button"
                      onPress={() => {
                        if (!isLast()) jumpToCrumb(index());
                      }}
                      style={{ cursor: isLast() ? "default" : "pointer", borderCurve: "continuous" }}
                      class={`px-1.5 py-1 rounded-md min-w-0 shrink ${
                        isLast() ? "" : "hover:bg-accent active:opacity-75"
                      }`}
                    >
                      <Text
                        class={`text-[13px] line-clamp-1 ${
                          isLast()
                            ? "font-semibold text-foreground"
                            : "font-medium text-muted-foreground"
                        }`}
                      >
                        {index() === 0 ? rootLabel() : paper() && crumb().path === "hf:daily" ? "Hugging Face" : crumb().label || rootLabel()}
                      </Text>
                    </View>
                  </View>
                );
              }}
            </Each>
            <If when={session().searchActive}>
              <Ico icon={ChevronRight} size={13} class="text-muted-foreground/60 shrink-0" />
              <Text class="text-[13px] font-semibold text-foreground line-clamp-1 px-1">
                {t("plugins.catalog.searchResultShort", { query: session().searchLabel })}
              </Text>
            </If>
          </View>
        </View>

        {/* Right: Switcher, Search, Refresh, Settings, Market */}
        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={enabledCatalogPlugins().length > 1}>
            <View ref={switcherAnchor.ref}>
              <SipButton
                variant="ghost"
                size="sm"
                icon={ChevronDown}
                label={t("plugins.catalog.switchPlugin")}
                onPress={() => switcherOpen.update((v) => !v)}
              />
            </View>
            <If when={switcherOpen()}>
              <Popup anchor={switcherAnchor} align="end" close={() => switcherOpen.set(false)}>
                <SipPopoverCard class="p-1.5 gap-0.5" style={{ minWidth: 220 }}>
                  <Each of={enabledCatalogPlugins()}>
                    {(p) => {
                      const active = () => p().manifest.id === channelPluginId();
                      return (
                        <View
                          role="button"
                          onPress={() => {
                            switcherOpen.set(false);
                            openPluginCatalog(p());
                          }}
                          style={{ cursor: "pointer", borderCurve: "continuous" }}
                          class={`flex-row items-center justify-between gap-2 px-2.5 py-2 rounded-lg ${
                            active() ? "bg-accent" : "hover:bg-accent/55"
                          }`}
                        >
                          <Text class="text-[12.5px] font-medium text-foreground line-clamp-1 flex-1">
                            {p().manifest.name}
                          </Text>
                          <If when={active()}>
                            <Ico icon={Check} size={13} class={SIP_ACCENT.icon} />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </SipPopoverCard>
              </Popup>
            </If>
          </If>

          <If when={Boolean(plugin())}>
            <If when={!paperHome()}>
            <View class="flex-row items-center gap-1 rounded-lg border border-border bg-muted/45 px-2.5 h-[30px]" style={{ width: paneWidth() < 760 ? 140 : 220 }}>
              <Ico icon={Search} size={13} class="text-muted-foreground shrink-0" />
              <Input
                ref={(r) => {
                  searchInputRef = r;
                }}
                testID="catalog-search-input"
                value={session().query}
                onChange={(e) => patchSession((prev) => ({ ...prev, query: e.value }))}
                onSubmit={() => void runSearch()}
                placeholder={t("plugins.catalog.searchPlaceholder")}
                class="flex-1 min-w-0 text-[12.5px] text-foreground bg-transparent"
              />
              <If when={Boolean(session().query) || session().searchActive}>
                <View
                  role="button"
                  onPress={clearSearch}
                  tooltip={<SipTooltip label={t("plugins.catalog.clearSearch")} placement="bottom" />}
                  style={{ cursor: "pointer" }}
                  class="p-0.5 rounded hover:bg-accent"
                >
                  <Ico icon={X} size={12} class="text-muted-foreground" />
                </View>
              </If>
            </View>
            <SipButton
              testID="catalog-search-btn"
              variant="secondary"
              size="sm"
              loading={() => loading() && session().searchActive}
              label={t("plugins.catalog.search")}
              onPress={() => void runSearch()}
            />
            </If>
            <SipIconButton
              testID="catalog-refresh-btn"
              icon={RefreshCw}
              tooltip={t("plugins.catalog.refresh")}
              disabled={loading}
              onPress={refreshCurrent}
            />
            <SipIconButton
              testID="catalog-settings-btn"
              icon={Settings}
              tooltip={t("plugins.configure")}
              onPress={() => {
                const p = plugin();
                if (p) openPluginSettings(p);
              }}
            />
            <SipIconButton
              icon={Blocks}
              tooltip={t("plugins.title")}
              onPress={() =>
                void selectChannel({ mode: "plugins", tab: "installed", label: t("plugins.title") })
              }
            />
          </If>
        </View>
      </View>

      {/* Missing Plugin Empty Fallback */}
      <If when={!plugin()}>
        <View class="flex-1 items-center justify-center p-8 gap-3">
          <Text class="text-[14px] text-muted-foreground">
            {t("plugins.catalog.pluginMissing")}
          </Text>
          <SipButton
            variant="primary"
            icon={Blocks}
            label={t("plugins.catalog.backToMarket")}
            onPress={() =>
              void selectChannel({ mode: "plugins", tab: "installed", label: t("plugins.title") })
            }
          />
        </View>
      </If>

      <If when={Boolean(plugin())}>
        {/* Persistent Quick-Nav Collection Strip */}
        <If when={(!paperHome() || !!pendingPaper()) && session().rootFolders.length > 0}>
          <View
            testID="catalog-quick-nav"
            class="border-b border-border bg-background/85 px-5 py-2 shrink-0"
          >
            <Scroll
              horizontal={true}
              fadingEdgeLength={18}
              ref={quickNavMenu.scrollRef}
              onLayout={quickNavMenu.onViewportLayout}
              onScroll={quickNavMenu.onScroll}
              onScrollEnd={quickNavMenu.onScrollEnd}
            >
              <View class="flex-row items-center gap-1.5" onLayout={quickNavMenu.onContentLayout}>
                <View
                  testID="catalog-quick-overview"
                  role="button"
                  onLayout={quickNavMenu.onItemLayout("__overview__")}
                  onPress={() => {
                    const p = plugin();
                    if (p) {
                      void fetchDirectory(p, rootPath(), {
                        label: rootLabel(),
                        trail: [{ path: rootPath(), label: rootLabel() }],
                      });
                    }
                  }}
                  style={{ cursor: "pointer", borderCurve: "continuous", ...sipButtonTransition() }}
                  class={`px-3 py-1 rounded-full shrink-0 ${
                    !pendingPaper() && !session().searchActive && currentCrumb().path === rootPath()
                      ? "bg-foreground text-background"
                      : "bg-muted/60 text-foreground/80 hover:bg-accent"
                  }`}
                >
                  <Text
                    class={`text-[12px] font-medium ${
                      !pendingPaper() && !session().searchActive && currentCrumb().path === rootPath()
                        ? "text-background"
                        : "text-foreground/80"
                    }`}
                  >
                    {t("plugins.catalog.overview")}
                  </Text>
                </View>

                <Each of={session().rootFolders}>
                  {(folder) => {
                    const fPath = () => folder().path || folder().id;
                    const active = () => pendingPaper() ? pendingPaper()?.path === fPath() :
                      !session().searchActive &&
                      (currentCrumb().path === fPath() ||
                        session().trail.some((c) => c.path === fPath()));
                    return (
                      <View
                        testID={`catalog-quick-${folder().id}`}
                        role="button"
                        onLayout={(e) => quickNavMenu.onItemLayout(fPath())(e)}
                        onPress={() => jumpToRootFolder(folder())}
                        style={{ cursor: "pointer", borderCurve: "continuous", ...sipButtonTransition() }}
                        class={`px-3 py-1 rounded-full shrink-0 ${
                          active()
                            ? "bg-foreground"
                            : "bg-muted/60 hover:bg-accent"
                        }`}
                      >
                        <Text
                          class={`text-[12px] font-medium ${
                            active() ? "text-background" : "text-foreground/80"
                          }`}
                        >
                          {paper() ? paperTopic(folder()).title : shortFolderLabel(normalizeCatalogItem(folder()).title)}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </View>
        </If>

        {/* Main Split Workspace */}
        <View class="flex-1 min-h-0 flex-row relative overflow-hidden">
          {/* Left / Center Browse Pane */}
          <View class="flex-1 min-w-0 flex-col">
            <If when={showDaily()}>
              <View class="px-6 pt-4 shrink-0"><DailyCover /></View>
            </If>
            <If when={!paperHome() && !(paper() && blocking())}>
            <View class="px-6 pt-4 pb-3 flex-row items-end justify-between gap-4 flex-wrap shrink-0">
              <View class="gap-1 flex-1 min-w-[200px]">
                <View class="flex-row items-center gap-2 flex-wrap">
                  <If when={daily()} else={
                    <Text class="text-[19px] font-semibold tracking-tight text-foreground">{session().pageTitle || rootLabel()}</Text>
                  }>
                    <Text class="text-[13px] font-medium text-muted-foreground tabular-nums">
                      {t("plugins.paperCount", { count: visibleFileItems().length })}
                    </Text>
                  </If>
                  <If when={!daily() && !loading() && session().items.length > 0}>
                    <View class="px-2 py-0.5 rounded-full bg-muted">
                      <Text class="text-[11px] text-muted-foreground tabular-nums">
                        {t("plugins.catalog.count", {
                          count: allFolders().length + visibleFileItems().length,
                        })}
                      </Text>
                    </View>
                  </If>
                  <If when={session().searchActive}>
                    <View
                      role="button"
                      onPress={clearSearch}
                      style={{ cursor: "pointer", borderCurve: "continuous" }}
                      class="flex-row items-center gap-1 px-2 py-0.5 rounded-full bg-accent hover:opacity-85"
                    >
                      <Ico icon={ArrowLeft} size={11} class="text-foreground/80" />
                      <Text class="text-[11px] font-medium text-foreground/80">
                        {t("plugins.catalog.backToDir")}
                      </Text>
                    </View>
                  </If>
                </View>
                <If when={!daily() && Boolean(session().pageSubtitle)}>
                  <Text class="text-[12.5px] leading-[18px] text-muted-foreground">
                    {session().pageSubtitle}
                  </Text>
                </If>
              </View>

              {/* Right Controls: Unimported Toggle & Layout Switch */}
              <If when={allFileItems().length > 0}>
                <View class="flex-row items-center gap-2 shrink-0">
                  <View
                    testID="catalog-filter-unimported"
                    role="button"
                    onPress={() =>
                      patchSession((prev) => ({ ...prev, onlyUnimported: !prev.onlyUnimported }))
                    }
                    style={{ cursor: "pointer", borderCurve: "continuous", ...sipButtonTransition() }}
                    class={`px-2.5 py-1 rounded-lg border ${
                      session().onlyUnimported
                        ? "bg-foreground border-foreground"
                        : "bg-card border-border hover:bg-accent/50"
                    }`}
                  >
                    <Text
                      class={`text-[12px] font-medium ${
                        session().onlyUnimported ? "text-background" : "text-foreground/80"
                      }`}
                    >
                      {t("plugins.catalog.onlyUnimported")}
                    </Text>
                  </View>

                  <View class="flex-row items-center rounded-lg bg-muted p-0.5">
                    <View
                      role="button"
                      tooltip={<SipTooltip label={t("plugins.catalog.viewList")} placement="bottom" />}
                      onPress={() => patchSession((prev) => ({ ...prev, layoutMode: "list" }))}
                      style={{ cursor: "pointer", borderCurve: "continuous" }}
                      class={`p-1.5 rounded-md ${
                        session().layoutMode === "list" ? "bg-background shadow-xs" : "hover:bg-background/40"
                      }`}
                    >
                      <Ico icon={LayoutList} size={13.5} class="text-foreground/80" />
                    </View>
                    <View
                      role="button"
                      tooltip={<SipTooltip label={t("plugins.catalog.viewGrid")} placement="bottom" />}
                      onPress={() => patchSession((prev) => ({ ...prev, layoutMode: "grid" }))}
                      style={{ cursor: "pointer", borderCurve: "continuous" }}
                      class={`p-1.5 rounded-md ${
                        session().layoutMode === "grid" ? "bg-background shadow-xs" : "hover:bg-background/40"
                      }`}
                    >
                      <Ico icon={LayoutGrid} size={13.5} class="text-foreground/80" />
                    </View>
                  </View>
                </View>
              </If>
            </View>

            {/* Tag Filter Chips Row */}
            <If when={topTags().length > 1}>
              <View class="px-6 pb-3 flex-row flex-wrap items-center gap-1.5 shrink-0">
                <View
                  role="button"
                  onPress={() => patchSession((prev) => ({ ...prev, activeTag: "all" }))}
                  style={{ cursor: "pointer", borderCurve: "continuous" }}
                  class={`px-2.5 py-0.5 rounded-full ${
                    session().activeTag === "all"
                      ? "bg-sip-dot/14"
                      : "bg-muted/60 hover:bg-accent"
                  }`}
                >
                  <Text
                    class={`text-[11.5px] font-medium ${
                      session().activeTag === "all" ? SIP_ACCENT.text : "text-muted-foreground"
                    }`}
                  >
                    {t("plugins.categories.all")}
                  </Text>
                </View>
                <Each of={topTags()}>
                  {(tag) => {
                    const active = () => session().activeTag.toLowerCase() === tag().toLowerCase();
                    return (
                      <View
                        role="button"
                        onPress={() => patchSession((prev) => ({ ...prev, activeTag: tag() }))}
                        style={{ cursor: "pointer", borderCurve: "continuous" }}
                        class={`px-2.5 py-0.5 rounded-full ${
                          active() ? "bg-sip-dot/14" : "bg-muted/60 hover:bg-accent"
                        }`}
                      >
                        <Text
                          class={`text-[11.5px] font-medium ${
                            active() ? SIP_ACCENT.text : "text-muted-foreground"
                          }`}
                        >
                          {tag()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            </If>
            {/* Scrollable Body */}
            <Scroll class="flex-1 min-h-0">
              <View class="px-6 pb-8 gap-5">
                {/* Error State */}
                <If when={error() !== null}>
                  <View class="p-4 rounded-xl bg-destructive/10 gap-3">
                    <Text class="text-[13px] text-destructive leading-[20px]">{error()}</Text>
                    <View class="flex-row items-center gap-2">
                      <SipButton
                        variant="secondary"
                        size="sm"
                        icon={RefreshCw}
                        label={t("plugins.catalog.retry")}
                        testID="catalog-retry"
                        onPress={() => (retryPaper ?? refreshCurrent)()}
                      />
                      <SipButton
                        variant="ghost"
                        size="sm"
                        icon={Settings}
                        label={t("plugins.catalog.checkSettings")}
                        onPress={() => {
                          const p = plugin();
                          if (p) openPluginSettings(p);
                        }}
                      />
                    </View>
                  </View>
                </If>

                <If when={paperHome() && !loading()}>
                  <PaperLibrary folders={allFolders} width={paneWidth} enter={enterFolder}
                    title={() => rootLabel() === plugin()?.manifest.name ? t("plugins.paperTitle") : rootLabel()}
                    query={() => session().query} change={query => patchSession(prev => ({ ...prev, query }))}
                    input={ref => { searchInputRef = ref; }} submit={() => void runSearch()} />
                </If>
                {/* Loading State */}
                <If when={!!pendingPaper()}>
                  <PaperWait since={() => pendingPaper()?.since ?? Date.now()} label={() => pendingPaper()?.label || ""}
                    compact={keepDaily} stop={stopWait} />
                </If>
                <If when={loading() && !pendingPaper()}>
                  <View class="items-center justify-center py-20 gap-3">
                    <SipSpinner size={22} />
                    <Text class="text-[13px] text-muted-foreground">
                      {session().searchActive
                        ? t("plugins.catalog.searching")
                        : t("plugins.catalog.loadingDir")}
                    </Text>
                  </View>
                </If>

                {/* Empty State */}
                <If
                  when={
                    !loading() &&
                    !error() &&
                    allFolders().length === 0 &&
                    visibleFileItems().length === 0
                  }
                >
                  <View class="items-center justify-center py-20 gap-3">
                    <Text class="text-[13.5px] text-muted-foreground">
                      {t("plugins.catalog.empty")}
                    </Text>
                    <If when={session().activeTag !== "all" || session().onlyUnimported || session().searchActive}>
                      <SipButton
                        variant="secondary"
                        size="sm"
                        label={t("plugins.catalog.clearSearch")}
                        onPress={() => {
                          patchSession((prev) => ({
                            ...prev,
                            activeTag: "all",
                            onlyUnimported: false,
                          }));
                          if (session().searchActive) clearSearch();
                        }}
                      />
                    </If>
                  </View>
                </If>

                {/* Folders Grid */}
                <If when={!paperHome() && !loading() && allFolders().length > 0}>
                  <View class="gap-2.5">
                    <If when={allFileItems().length > 0}>
                      <Text class="text-[11.5px] font-semibold text-muted-foreground">
                        {t("plugins.catalog.foldersSection")}
                      </Text>
                    </If>
                    <View class="flex-row flex-wrap gap-3">
                      <Each of={allFolders()}>
                        {(folder) => {
                          const norm = () => normalizedMap()[folder().id] ?? normalizeCatalogItem(folder());
                          const countLabel = () =>
                            folder().itemCount
                              ? t("plugins.catalog.count", { count: folder().itemCount! })
                              : folder().size || "";
                          return (
                            <View
                              testID={`catalog-folder-${folder().id}`}
                              role="button"
                              onPress={() => enterFolder(folder())}
                              activeStyle={sipPressStyle(false, 0.99)}
                              style={{
                                cursor: "pointer",
                                borderCurve: "continuous",
                                flexGrow: 1,
                                flexBasis: detailOpen() ? 240 : 280,
                                maxWidth: detailOpen() ? 420 : 460,
                                ...sipButtonTransition(),
                              }}
                              class="rounded-xl border border-border bg-card hover:bg-accent/40 p-4 gap-2.5"
                            >
                              <View class="flex-row items-center justify-between gap-2">
                                <View class="w-8 h-8 rounded-lg bg-accent/80 items-center justify-center">
                                  <Ico icon={FolderOpen} size={16} class={SIP_ACCENT.icon} />
                                </View>
                                <View class="flex-row items-center gap-1.5">
                                  <If when={Boolean(countLabel())}>
                                    <View class="px-2 py-0.5 rounded-full bg-muted">
                                      <Text class="text-[11px] text-muted-foreground tabular-nums">
                                        {countLabel()}
                                      </Text>
                                    </View>
                                  </If>
                                  <Ico icon={ChevronRight} size={14} class="text-muted-foreground/60" />
                                </View>
                              </View>
                              <View class="gap-1">
                                <Text class="text-[14.5px] font-semibold leading-[21px] text-foreground line-clamp-2">
                                  {norm().title}
                                </Text>
                                <If when={Boolean(norm().summary || norm().authors)}>
                                  <Text class="text-[12.5px] leading-[19px] text-muted-foreground line-clamp-3">
                                    {norm().summary || norm().authors}
                                  </Text>
                                </If>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>
                </If>

                {/* File / Paper / Book Items */}
                <If when={!blocking() && visibleFileItems().length > 0}>
                  <View class="gap-2.5">
                    <If when={allFolders().length > 0}>
                      <Text class="text-[11.5px] font-semibold text-muted-foreground">
                        {t("plugins.catalog.itemsSection")}
                      </Text>
                    </If>

                    <If
                      when={session().layoutMode === "grid"}
                      else={
                        <If when={paper()} else={
                        <View class="gap-2">
                          <Each of={visibleFileItems()}>
                            {(item) => {
                              const norm = () => normalizedMap()[item().id] ?? normalizeCatalogItem(item());
                              const matched = () => matchedBookMap()[item().id] ?? null;
                              const isSelected = () => session().selectedId === item().id;
                              const isBusy = () => importingId() === item().id || openingReaderId() === item().id;
                              const metaLine = () =>
                                [norm().authors, norm().publishedAt, norm().stats]
                                  .filter(Boolean)
                                  .join(" · ");

                              return (
                                <View
                                  class={`flex-row items-center gap-3 px-4 py-3.5 rounded-xl border ${
                                    isSelected()
                                      ? "bg-accent/70 border-foreground/20"
                                      : "bg-card border-border hover:bg-accent/35"
                                  }`}
                                  style={{ borderCurve: "continuous", ...sipButtonTransition() }}
                                >
                                  {/* Selectable main content area (sibling of action button) */}
                                  <View
                                    testID={`catalog-item-${item().id}`}
                                    role="button"
                                    onPress={() =>
                                      patchSession((prev) => ({ ...prev, selectedId: item().id }))
                                    }
                                    style={{ cursor: "pointer" }}
                                    class="flex-row items-start gap-3 flex-1 min-w-0"
                                  >
                                    <If
                                      when={Boolean(norm().coverUrl)}
                                      else={
                                        <View class="w-[40px] h-[50px] rounded-md bg-muted border border-border/60 items-center justify-center shrink-0 mt-0.5">
                                          <Text class="text-[10px] font-semibold text-muted-foreground">
                                            {norm().formatLabel || "DOC"}
                                          </Text>
                                        </View>
                                      }
                                    >
                                      <Image
                                        src={norm().coverUrl}
                                        style={{ width: 42, height: 56, borderRadius: 6, flexShrink: 0 }}
                                        class="object-cover"
                                      />
                                    </If>

                                    <View class="flex-1 min-w-0 gap-1">
                                      <View class="flex-row items-start gap-2">
                                        <Text style={{ fontSize: 14, lineHeight: 20 }} class="font-semibold text-foreground line-clamp-2 flex-1 min-w-0">
                                          {norm().title}
                                        </Text>
                                        <If when={Boolean(norm().badge)}>
                                          <View class="px-1.5 py-0.5 rounded bg-sip-dot/12 shrink-0 mt-0.5">
                                            <Text class={`text-[10.5px] font-semibold ${SIP_ACCENT.text}`}>
                                              {norm().badge}
                                            </Text>
                                          </View>
                                        </If>
                                      </View>

                                      <If when={Boolean(norm().subtitle)}>
                                        <Text class="text-[12.5px] leading-[18px] text-muted-foreground line-clamp-1">
                                          {norm().subtitle}
                                        </Text>
                                      </If>

                                      <If when={Boolean(norm().reason || norm().summary)}>
                                        <Text class="text-[12.5px] leading-[19px] text-foreground/75 line-clamp-2">
                                          {norm().reason || norm().summary}
                                        </Text>
                                      </If>

                                      <If when={Boolean(metaLine()) || norm().tags.length > 0}>
                                        <View class="flex-row items-center flex-wrap gap-x-2 gap-y-1 pt-0.5">
                                          <If when={Boolean(metaLine())}>
                                            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                                              {metaLine()}
                                            </Text>
                                          </If>
                                          <Each of={norm().tags.slice(0, 2)}>
                                            {(tag) => (
                                              <View class="px-1.5 py-0 rounded bg-muted">
                                                <Text class="text-[10.5px] text-muted-foreground">
                                                  {tag()}
                                                </Text>
                                              </View>
                                            )}
                                          </Each>
                                        </View>
                                      </If>
                                    </View>
                                  </View>

                                  {/* Calm Right Action */}
                                  <View class="shrink-0">
                                    <If
                                      when={Boolean(matched())}
                                      else={
                                        <If when={item().supported !== false}>
                                          <SipButton
                                            testID={`catalog-row-import-${item().id}`}
                                            variant="secondary"
                                            size="sm"
                                            icon={Download}
                                            loading={isBusy}
                                            label={t("plugins.catalog.importShort")}
                                            onPress={() => void importItem(item(), false)}
                                          />
                                        </If>
                                      }
                                    >
                                      <SipButton
                                        testID={`catalog-row-read-${item().id}`}
                                        variant="secondary"
                                        size="sm"
                                        icon={BookOpen}
                                        label={t("plugins.catalog.readShort")}
                                        onPress={() => {
                                          const bk = matched();
                                          if (bk) void openBookReader(bk.id);
                                        }}
                                      />
                                    </If>
                                  </View>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                        }>
                          <PaperList items={visibleFileItems}
                            normal={item => normalizedMap()[item.id] ?? normalizeCatalogItem(item)}
                            rank={item => allFileItems().indexOf(item) + 1}
                            selected={item => session().selectedId === item.id}
                            busy={item => importingId() === item.id || openingReaderId() === item.id}
                            saved={item => !!matchedBookMap()[item.id]}
                            inspect={item => patchSession(prev => ({ ...prev, selectedId: item.id }))}
                            open={item => { const book = matchedBookMap()[item.id]; if (book) void openBookReader(book.id); }}
                            add={item => void importItem(item, false)} />
                        </If>
                      }
                    >
                      {/* Card Grid Mode */}
                      <View class="flex-row flex-wrap gap-3">
                        <Each of={visibleFileItems()}>
                          {(item) => {
                            const norm = () => normalizedMap()[item().id] ?? normalizeCatalogItem(item());
                            const matched = () => matchedBookMap()[item().id] ?? null;
                            const isSelected = () => session().selectedId === item().id;
                            const isBusy = () => importingId() === item().id || openingReaderId() === item().id;
                            return (
                              <View
                                style={{
                                  flexGrow: 1,
                                  flexBasis: detailOpen() ? 240 : 270,
                                  maxWidth: detailOpen() ? 380 : 420,
                                  borderCurve: "continuous",
                                  ...sipButtonTransition(),
                                }}
                                class={`rounded-xl border p-4 justify-between gap-3 ${
                                  isSelected()
                                    ? "bg-accent/70 border-foreground/20"
                                    : "bg-card border-border hover:bg-accent/35"
                                }`}
                              >
                                <View
                                  role="button"
                                  onPress={() =>
                                    patchSession((prev) => ({ ...prev, selectedId: item().id }))
                                  }
                                  style={{ cursor: "pointer" }}
                                  class="gap-2"
                                >
                                  <View class="flex-row items-center justify-between gap-2">
                                    <View class="px-1.5 py-0.5 rounded bg-muted">
                                      <Text class="text-[10.5px] font-semibold text-muted-foreground">
                                        {norm().formatLabel || "DOC"}
                                      </Text>
                                    </View>
                                    <If when={Boolean(norm().badge)}>
                                      <View class="px-1.5 py-0.5 rounded bg-sip-dot/12">
                                        <Text class={`text-[10.5px] font-semibold ${SIP_ACCENT.text}`}>
                                          {norm().badge}
                                        </Text>
                                      </View>
                                    </If>
                                  </View>
                                  <Text class="text-[14px] font-semibold leading-[20px] text-foreground line-clamp-2">
                                    {norm().title}
                                  </Text>
                                  <If when={Boolean(norm().reason || norm().summary || norm().subtitle)}>
                                    <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-3">
                                      {norm().reason || norm().summary || norm().subtitle}
                                    </Text>
                                  </If>
                                </View>

                                <View class="flex-row items-center justify-between gap-2 pt-1 border-t border-border/50">
                                  <Text class="text-[11px] text-muted-foreground line-clamp-1 flex-1">
                                    {[norm().publishedAt, norm().stats, norm().tags[0]].filter(Boolean).join(" · ") || norm().authors}
                                  </Text>
                                  <If
                                    when={Boolean(matched())}
                                    else={
                                      <If when={item().supported !== false}>
                                        <SipButton
                                          variant="secondary"
                                          size="xs"
                                          icon={Download}
                                          loading={isBusy}
                                          label={t("plugins.catalog.importShort")}
                                          onPress={() => void importItem(item(), false)}
                                        />
                                      </If>
                                    }
                                  >
                                    <SipButton
                                      variant="secondary"
                                      size="xs"
                                      icon={BookOpen}
                                      label={t("plugins.catalog.readShort")}
                                      onPress={() => {
                                        const bk = matched();
                                        if (bk) void openBookReader(bk.id);
                                      }}
                                    />
                                  </If>
                                </View>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  </View>
                </If>

                {/* Pagination Footer */}
                <If when={!blocking() && session().hasMore}>
                  <View class="items-center pt-2">
                    <SipButton
                      testID="catalog-load-more"
                      variant="secondary"
                      loading={loadingMore}
                      label={() =>
                        loadingMore()
                          ? t("plugins.catalog.loadingMore")
                          : t("plugins.catalog.loadMore")
                      }
                      onPress={loadMore}
                    />
                  </View>
                </If>
              </View>
            </Scroll>
          </View>

          {/* Right Detail / Preview Inspector Pane */}
          <If when={!(paper() && blocking()) && selectedItem() !== null && isWideForInspector()}>
            {(() => renderDetailPane(selectedItem()!, false))()}
          </If>
          <If when={!(paper() && blocking()) && selectedItem() !== null && !isWideForInspector()}>
            {(() => renderDetailPane(selectedItem()!, true))()}
          </If>
        </View>
      </If>
    </View>
  );
}
