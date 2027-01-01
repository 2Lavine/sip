/**
 * [INPUT]: depends on nsh primitives (computed, effect, Image, openUrl, signal, Text, View), sipApi.wereadCatalog, cleanWeReadTitle (WeReadChartsPanel), loadCatalog (hackerBooks), collections/collectionBooks/gutenbergCoverUrl (gutenbergShelf), ShelfJacket, SipDialog, SipButton, resolveFontFamily, resolvedUiLocale (i18n), Icons
 * [OUTPUT]: exports BookShelfTab, DiscoverBooksStripProps, and DiscoverBooksStrip — compact 5-column (3-col narrow) editorial bookshelf strip with 4 instant/lazy sources and an in-place book detail dialog that launches cross-library unified search
 * [POS]: Editorial bookshelf showcase strip rendered inside Discover overview
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { bookServer } from "../store/bookStore";
import type { HackerBookEntry, WeReadCatalogBook } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { collectionBooks, collections, gutenbergCoverUrl, type GutenbergPick } from "../utils/gutenbergShelf";
import { resolvedUiLocale } from "../utils/i18n";
import { ExternalLink, RefreshCw, Search } from "./Icons";
import { loadCatalog } from "./hackerBooks";
import { ShelfJacket } from "./ShelfJacket";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { cleanWeReadTitle } from "./WeReadChartsPanel";

export type BookShelfTab = "weread" | "hackerbooks" | "gutenberg";
type ShelfPillId = "weread" | "hacker" | "ancient" | "maker";

export interface DiscoverBooksStripProps {
  onBrowseAll: (tab: BookShelfTab) => void;
  onSearchBook: (title: string) => void;
}

const SHELF_PILLS: readonly { id: ShelfPillId; label: string; tab: BookShelfTab }[] = [
  { id: "weread", label: "微信读书热榜", tab: "weread" },
  { id: "hacker", label: "Hacker Books 热榜", tab: "hackerbooks" },
  { id: "ancient", label: "古人下班以后", tab: "gutenberg" },
  { id: "maker", label: "造物者的难题", tab: "gutenberg" },
];

type LoadState = "idle" | "loading" | "ready" | "failed";

// Module-level caches so returning to Discover Overview never re-fetches
const wereadCache = signal<WeReadCatalogBook[]>([]);
const wereadState = signal<LoadState>("idle");
const wereadError = signal("");

const hackerCache = signal<HackerBookEntry[]>([]);
const hackerState = signal<LoadState>("idle");
const hackerError = signal("");

function upgradeWeReadCover(url?: string | null): string | undefined {
  if (!url || !/^https?:/i.test(url)) return undefined;
  return url.replace(/^http:\/\//i, "https://").replace(/\/s_/g, "/t9_");
}

async function ensureWeReadLoaded(force = false): Promise<void> {
  if (!force && (wereadState() === "loading" || wereadState() === "ready")) return;
  wereadState.set("loading");
  wereadError.set("");
  try {
    const res = await sipApi.wereadCatalog({ action: "list", category: "all", offset: 0 });
    const list = Array.isArray(res?.items) ? res.items.slice(0, 5) : [];
    wereadCache.set(list);
    wereadState.set("ready");
  } catch (e) {
    wereadError.set(
      String(e instanceof Error ? e.message : e).replace(/^Error:\s*/i, "") ||
        "微信读书热榜暂时无法加载",
    );
    wereadState.set("failed");
  }
}

async function ensureHackerLoaded(force = false): Promise<void> {
  if (!force && (hackerState() === "loading" || hackerState() === "ready")) return;
  hackerState.set("loading");
  hackerError.set("");
  try {
    const cat = await loadCatalog();
    hackerCache.set((cat.ranked ?? []).slice(0, 5));
    hackerState.set("ready");
  } catch (e) {
    hackerError.set(
      String(e instanceof Error ? e.message : e).replace(/^Error:\s*/i, "") ||
        "Hacker Books 书单暂时无法加载",
    );
    hackerState.set("failed");
  }
}

function formatKib(kib: number): string {
  return kib < 1024 ? `${kib} KB` : `${(kib / 1024).toFixed(1)} MB`;
}

interface StripBookItem {
  key: string;
  jacketId: string;
  title: string;
  subtitle?: string;
  rawTitle: string;
  jacketTitle: string;
  author: string;
  meta: string;
  detailMeta: string;
  intro?: string;
  coverUrl?: string;
  query: string;
  tab: BookShelfTab;
  gutenbergId?: string;
}

function gutenbergItems(collectionName: string): StripBookItem[] {
  const list = collections.find((c) => c.name === collectionName);
  if (!list) return [];
  const zh = resolvedUiLocale().startsWith("zh");
  return collectionBooks(list)
    .slice(0, 5)
    .map((book: GutenbergPick) => {
      const displayTitle = book.alias && zh ? book.alias : book.title;
      const langLabel = book.language === "zh" ? "中文" : "英文";
      const detailMeta = [
        book.author,
        langLabel,
        `Project Gutenberg #${book.id}`,
        "EPUB",
        formatKib(book.kib),
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        key: `pg-${book.id}`,
        jacketId: `pg-${book.id}`,
        title: displayTitle,
        subtitle: displayTitle !== book.title ? book.title : undefined,
        rawTitle: book.title,
        jacketTitle: book.title,
        author: book.language === "zh" || book.title.length < 14 ? book.author : "",
        meta: book.author,
        detailMeta,
        intro: book.intro,
        coverUrl: gutenbergCoverUrl(book.id),
        query: displayTitle,
        tab: "gutenberg",
        gutenbergId: book.id,
      };
    });
}

function chunkIntoRows<T>(list: T[], cols: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += cols) {
    out.push(list.slice(i, i + cols));
  }
  return out;
}

const GRID_GAP = 16;
const SKELETON_KEYS = ["sk-0", "sk-1", "sk-2", "sk-3", "sk-4"];

export function DiscoverBooksStrip(props: DiscoverBooksStripProps) {
  const activePill = signal<ShelfPillId>("weread");
  const width = signal(0);
  const failedCovers = signal<Record<string, boolean>>({});
  const selectedBook = signal<StripBookItem | null>(null);

  const cols = computed(() => (width() > 0 && width() < 720 ? 3 : 5));
  const coverWidth = computed(() => {
    const w = width();
    if (w <= 0) return 148;
    const c = cols();
    return Math.max(88, Math.floor((w - GRID_GAP * (c - 1)) / c));
  });
  // Match ShelfJacket canvas aspect (1.4 ≈ 5:7, close to 2:3) so jackets fill edge-to-edge with zero bottom seam
  const coverHeight = computed(() => Math.round(coverWidth() * 1.4));

  const targetTab = computed<BookShelfTab>(
    () => SHELF_PILLS.find((p) => p.id === activePill())?.tab ?? "weread",
  );

  effect(() => {
    const pill = activePill();
    if (pill === "weread" && wereadState() === "idle") {
      queueMicrotask(() => void ensureWeReadLoaded());
    } else if (pill === "hacker" && hackerState() === "idle") {
      queueMicrotask(() => void ensureHackerLoaded());
    }
  });

  const activeItems = computed<StripBookItem[]>(() => {
    const pill = activePill();
    if (pill === "weread") {
      return wereadCache().map((book) => {
        const cleaned = cleanWeReadTitle(book.title);
        const rating = book.rating > 0 ? `推荐 ${(book.rating / 10).toFixed(1)}%` : "";
        const meta = [book.author, rating].filter(Boolean).join(" · ");
        const detailMeta = [
          book.author,
          rating,
          book.category,
          book.publisher,
          book.readingCount > 0 ? `${book.readingCount} 人在读` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          key: `wr-${book.id}`,
          jacketId: `wr-${book.id}`,
          title: cleaned,
          rawTitle: book.title,
          jacketTitle: cleaned,
          author: book.author,
          meta,
          detailMeta,
          intro: book.intro,
          coverUrl: upgradeWeReadCover(book.cover),
          query: cleaned,
          tab: "weread",
        };
      });
    }
    if (pill === "hacker") {
      const srv = bookServer();
      return hackerCache().map((entry, idx) => {
        const title = entry.tz || entry.t;
        const authors = (entry.a ?? []).slice(0, 2).join(" · ");
        const meta = [authors, entry.y ? String(entry.y) : ""].filter(Boolean).join(" · ");
        const topics = (entry.tp ?? []).slice(0, 3).join(" · ");
        const detailMeta = [authors, entry.y ? String(entry.y) : "", topics]
          .filter(Boolean)
          .join(" · ");
        const coverUrl =
          srv && (entry.c ?? 0) > 0
            ? `${srv.baseUrl}/hackerbooks/${entry.c}`
            : undefined;
        return {
          key: `hb-${entry.id}`,
          jacketId: `hb-${entry.id}`,
          title,
          subtitle: entry.tz && entry.tz !== entry.t ? entry.t : undefined,
          rawTitle: entry.t,
          jacketTitle: title,
          author: authors,
          meta: meta || `#${idx + 1}`,
          detailMeta,
          intro: entry.w,
          coverUrl,
          query: title,
          tab: "hackerbooks",
        };
      });
    }
    if (pill === "ancient") return gutenbergItems("古人下班以后");
    return gutenbergItems("造物者的难题");
  });

  const isLoading = computed(() => {
    const pill = activePill();
    if (pill === "weread") return wereadState() === "idle" || wereadState() === "loading";
    if (pill === "hacker") return hackerState() === "idle" || hackerState() === "loading";
    return false;
  });

  const activeError = computed(() => {
    const pill = activePill();
    if (pill === "weread" && wereadState() === "failed") return wereadError();
    if (pill === "hacker" && hackerState() === "failed") return hackerError();
    return "";
  });

  const rows = computed(() => chunkIntoRows(activeItems(), cols()));
  const skeletonRows = computed(() => chunkIntoRows(SKELETON_KEYS, cols()));

  function retryActive() {
    if (activePill() === "weread") void ensureWeReadLoaded(true);
    else if (activePill() === "hacker") void ensureHackerLoaded(true);
  }

  return (
    <View testID="discover-books-strip" class="flex-col gap-3.5">
      <View class="flex-row flex-wrap items-center justify-between gap-2.5">
        <View class="flex-row flex-wrap items-center gap-3">
          <Text class="text-[17px] leading-[22px] font-semibold text-foreground">
            编辑推荐书架
          </Text>
          <View class="flex-row flex-wrap items-center gap-1.5">
            <Each of={SHELF_PILLS}>
              {(pill) => {
                const selected = () => activePill() === pill().id;
                return (
                  <View
                    testID={`discover-books-pill-${pill().id}`}
                    role="button"
                    accessibilityLabel={pill().label}
                    accessibilityState={{ selected: selected() }}
                    onPress={() => activePill.set(pill().id)}
                    style={{ cursor: "pointer", height: 28 }}
                    class={
                      selected()
                        ? "flex-row items-center rounded-full border border-transparent bg-primary px-3 active:opacity-75"
                        : "flex-row items-center rounded-full border border-border bg-card px-3 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        selected()
                          ? "text-[12px] font-medium text-primary-foreground"
                          : "text-[12px] text-muted-foreground"
                      }
                    >
                      {pill().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
        <View
          testID="discover-books-strip-all"
          role="button"
          accessibilityLabel="进入全部图书"
          onPress={() => props.onBrowseAll(targetTab())}
          style={{ cursor: "pointer", flexShrink: 0 }}
          class="rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
        >
          <Text class="text-[12.5px] font-medium text-sip-accent">
            进入全部图书 →
          </Text>
        </View>
      </View>

      <View
        class="w-full"
        onLayout={(e) => {
          const next = Math.floor(e.bounds.size.width);
          if (next > 0 && Math.abs(next - width()) > 1) width.set(next);
        }}
      >
        <If when={isLoading() && activeItems().length === 0}>
          <View class="flex-col gap-4">
            <Each of={skeletonRows()}>
              {(row) => (
                <View class="flex-row" style={{ gap: GRID_GAP }}>
                  <Each of={row()}>
                    {() => (
                      <View class="flex-1 min-w-0 gap-2">
                        <View
                          class="w-full rounded-lg border border-border/60 bg-muted/65"
                          style={{ height: coverHeight() }}
                        />
                        <View class="h-3.5 w-4/5 rounded bg-muted/65" />
                        <View class="h-3 w-3/5 rounded bg-muted/45" />
                      </View>
                    )}
                  </Each>
                  <If when={row().length < cols()}>
                    <Each of={Array.from({ length: cols() - row().length }, (_, i) => i)}>
                      {() => <View class="flex-1" />}
                    </Each>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={Boolean(activeError()) && activeItems().length === 0}>
          <View
            testID="discover-books-strip-error"
            class="flex-row flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3"
          >
            <Text class="text-[12.5px] text-muted-foreground flex-1 min-w-0">
              {activeError()}
            </Text>
            <SipButton
              testID="discover-books-strip-retry"
              variant="secondary"
              size="sm"
              icon={RefreshCw}
              label="重试"
              onPress={retryActive}
            />
          </View>
        </If>

        <If when={!isLoading() && !activeError() && activeItems().length === 0}>
          <View class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <Text class="text-[12.5px] text-muted-foreground">暂时没有可展示的书目</Text>
            <SipButton
              variant="secondary"
              size="sm"
              label="进入全部图书"
              onPress={() => props.onBrowseAll(targetTab())}
            />
          </View>
        </If>

        <If when={activeItems().length > 0}>
          <View class="flex-col gap-4">
            <Each of={rows()}>
              {(row) => (
                <View class="flex-row" style={{ gap: GRID_GAP }}>
                  <Each of={row()}>
                    {(item) => {
                      const showImage = () =>
                        Boolean(item().coverUrl) && !failedCovers()[item().key];
                      return (
                        <View
                          testID={`discover-books-card-${item().key}`}
                          role="button"
                          accessibilityLabel={item().title}
                          onPress={() => selectedBook.set(item())}
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 gap-2 hover:opacity-90 active:opacity-75"
                        >
                          <View
                            class="w-full rounded-lg overflow-hidden border border-border/80 bg-muted shadow-sm"
                            style={{ height: coverHeight() }}
                          >
                            <If
                              when={showImage()}
                              else={
                                <ShelfJacket
                                  id={item().jacketId}
                                  width={coverWidth()}
                                  title={item().jacketTitle}
                                  author={item().author}
                                />
                              }
                            >
                              <Image
                                src={item().coverUrl!}
                                fadeDuration={0}
                                style={{ width: coverWidth(), height: coverHeight() }}
                                class="object-cover"
                                onError={() =>
                                  failedCovers.update((m) => ({ ...m, [item().key]: true }))
                                }
                              />
                            </If>
                          </View>
                          <View class="gap-0.5 min-w-0 px-0.5">
                            <Text class="text-[13px] leading-[18px] font-semibold text-foreground line-clamp-2">
                              {item().title}
                            </Text>
                            <If when={Boolean(item().meta)}>
                              <Text class="text-[11.5px] leading-[16px] text-muted-foreground line-clamp-1">
                                {item().meta}
                              </Text>
                            </If>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={row().length < cols()}>
                    <Each of={Array.from({ length: cols() - row().length }, (_, i) => i)}>
                      {() => <View class="flex-1" />}
                    </Each>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
      <If when={selectedBook()}>
        {(book) => {
          const showDetailImage = () =>
            Boolean(book().coverUrl) && !failedCovers()[book().key];
          return (
            <SipDialog
              testID="discover-books-detail-dialog"
              closeTestID="discover-books-detail-close"
              title="书籍详情"
              size="md"
              onClose={() => selectedBook.set(null)}
              footerLeft={
                <If
                  when={book().tab === "weread"}
                  else={
                    <If
                      when={book().tab === "gutenberg" && Boolean(book().gutenbergId)}
                      else={
                        <SipButton
                          size="sm"
                          variant="ghost"
                          label="浏览精选书单"
                          onPress={() => {
                            selectedBook.set(null);
                            props.onBrowseAll("hackerbooks");
                          }}
                        />
                      }
                    >
                      <SipButton
                        size="sm"
                        variant="ghost"
                        icon={ExternalLink}
                        label="Project Gutenberg"
                        onPress={() =>
                          void openUrl(
                            `https://www.gutenberg.org/ebooks/${book().gutenbergId}`,
                          )
                        }
                      />
                    </If>
                  }
                >
                  <View class="flex-row flex-wrap items-center gap-1">
                    <SipButton
                      size="sm"
                      variant="ghost"
                      icon={ExternalLink}
                      label="去微信读书"
                      onPress={() =>
                        void openUrl(
                          `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent(book().rawTitle)}`,
                        )
                      }
                    />
                    <SipButton
                      size="sm"
                      variant="ghost"
                      icon={ExternalLink}
                      label="豆瓣读书"
                      onPress={() =>
                        void openUrl(
                          `https://www.douban.com/search?cat=1001&q=${encodeURIComponent(book().query)}`,
                        )
                      }
                    />
                  </View>
                </If>
              }
              footerRight={
                <View class="flex-row items-center gap-2">
                  <SipButton
                    size="sm"
                    variant="ghost"
                    label="关闭"
                    onPress={() => selectedBook.set(null)}
                  />
                  <SipButton
                    testID="discover-books-detail-search"
                    size="sm"
                    variant="primary"
                    icon={Search}
                    label="在书库中找"
                    onPress={() => {
                      const q = book().query;
                      selectedBook.set(null);
                      props.onSearchBook(q);
                    }}
                  />
                </View>
              }
            >
              <View class="flex-row gap-4 items-start">
                <View
                  class="rounded-lg overflow-hidden border border-border/80 bg-muted shadow-sm"
                  style={{ width: 104, height: 146, flexShrink: 0 }}
                >
                  <If
                    when={showDetailImage()}
                    else={
                      <ShelfJacket
                        id={book().jacketId}
                        width={104}
                        title={book().jacketTitle}
                        author={book().author}
                      />
                    }
                  >
                    <Image
                      src={book().coverUrl!}
                      fadeDuration={0}
                      style={{ width: 104, height: 146 }}
                      class="object-cover"
                      onError={() =>
                        failedCovers.update((m) => ({ ...m, [book().key]: true }))
                      }
                    />
                  </If>
                </View>
                <View class="flex-1 min-w-0 gap-1.5">
                  <Text
                    class="text-[18px] leading-[24px] font-semibold text-foreground"
                    style={{ fontFamily: resolveFontFamily("Noto Serif SC") }}
                  >
                    {book().title}
                  </Text>
                  <If when={Boolean(book().subtitle)}>
                    <Text class="text-[13px] text-muted-foreground">
                      {book().subtitle}
                    </Text>
                  </If>
                  <If when={Boolean(book().detailMeta)}>
                    <Text class="text-[12.5px] leading-[18px] text-muted-foreground">
                      {book().detailMeta}
                    </Text>
                  </If>
                </View>
              </View>
              <Text
                testID="discover-books-detail-intro"
                class="text-[13.5px] leading-[22px] text-foreground/90"
              >
                {book().intro || "暂无简介，点击下方按钮可在已接入的书源与书库中搜索这本书。"}
              </Text>
            </SipDialog>
          );
        }}
      </If>
    </View>
  );
}
