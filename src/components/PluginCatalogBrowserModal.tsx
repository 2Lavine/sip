/**
 * [INPUT]: pluginStore (pluginCatalogTarget, openPluginSettings), sipApi (listPluginCatalog, searchPluginCatalog, importPluginCatalogItem), loadBooks, SipDialog, SipButton, Icons
 * [OUTPUT]: exports PluginCatalogBrowserModal — universal native browser for OpenList/AList, OPDS 1.2, and any catalog capability plugin with folder navigation, search, rich metadata (cover, subtitle, badge, language, year, tags), pagination (hasMore/nextCursor), and one-click import into Bookshelf
 * [POS]: Shared catalog modal launched from PluginMarketplaceView, BookshelfView, or CommandModal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { reloadBooks } from "../store/bookStore";
import { openPluginSettings, pluginCatalogTarget } from "../store/pluginStore";
import type { PluginCatalogItem } from "../types";
import { t } from "../utils/i18n";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  Folder,
  Ico,
  Search,
  Settings,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function PluginCatalogBrowserModal() {
  const pathStack = signal<string[]>(["/"]);
  const query = signal("");
  const items = signal<PluginCatalogItem[]>([]);
  const loading = signal(false);
  const loadingMore = signal(false);
  const hasMore = signal(false);
  const nextCursor = signal<string | null>(null);
  const searchPage = signal(1);
  const error = signal<string | null>(null);
  const importingId = signal<string | null>(null);
  const importedIds = signal<string[]>([]);

  async function loadDir(path: string, cursor?: string, append = false) {
    const target = pluginCatalogTarget();
    if (!target) return;
    if (append) loadingMore.set(true);
    else loading.set(true);
    error.set(null);
    try {
      const res = await sipApi.listPluginCatalog(target.manifest.id, path, cursor);
      const list = Array.isArray(res.data?.items) ? (res.data.items as PluginCatalogItem[]) : [];
      items.set(append ? [...items(), ...list] : list);
      const cursorVal = typeof res.data?.nextCursor === "string" && res.data.nextCursor.trim()
        ? res.data.nextCursor.trim()
        : null;
      nextCursor.set(cursorVal);
      hasMore.set(Boolean(res.data?.hasMore || cursorVal));
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      loading.set(false);
      loadingMore.set(false);
    }
  }

  async function runSearch(page = 1, append = false) {
    const target = pluginCatalogTarget();
    if (!target) return;
    const q = query().trim();
    if (!q) {
      const cur = pathStack()[pathStack().length - 1] ?? "/";
      await loadDir(cur);
      return;
    }
    if (append) loadingMore.set(true);
    else loading.set(true);
    error.set(null);
    try {
      const res = await sipApi.searchPluginCatalog(target.manifest.id, q, page);
      const list = Array.isArray(res.data?.items) ? (res.data.items as PluginCatalogItem[]) : [];
      items.set(append ? [...items(), ...list] : list);
      searchPage.set(page);
      const cursorVal = typeof res.data?.nextCursor === "string" && res.data.nextCursor.trim()
        ? res.data.nextCursor.trim()
        : null;
      nextCursor.set(cursorVal);
      hasMore.set(Boolean(res.data?.hasMore || cursorVal));
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      loading.set(false);
      loadingMore.set(false);
    }
  }

  async function loadMore() {
    if (loadingMore() || !hasMore()) return;
    const q = query().trim();
    if (q) {
      await runSearch(searchPage() + 1, true);
    } else {
      const cur = pathStack()[pathStack().length - 1] ?? "/";
      await loadDir(cur, nextCursor() ?? undefined, true);
    }
  }

  effect(() => {
    const target = pluginCatalogTarget();
    if (!target) return;
    const root = String(target.settings.rootPath ?? "/") || "/";
    pathStack.set([root]);
    query.set("");
    importedIds.set([]);
    hasMore.set(false);
    nextCursor.set(null);
    searchPage.set(1);
    void loadDir(root);
  });

  function enterFolder(item: PluginCatalogItem) {
    const nextPath = item.path || item.id;
    pathStack.update((s) => [...s, nextPath]);
    void loadDir(nextPath);
  }

  function goUp() {
    const s = pathStack();
    if (s.length <= 1) return;
    const next = s.slice(0, -1);
    pathStack.set(next);
    void loadDir(next[next.length - 1]);
  }

  async function importItem(item: PluginCatalogItem) {
    const target = pluginCatalogTarget();
    if (!target || importingId()) return;
    importingId.set(item.id);
    try {
      await sipApi.importPluginCatalogItem(target.manifest.id, item.id, item.name);
      importedIds.update((arr) => (arr.includes(item.id) ? arr : [...arr, item.id]));
      notify(`已导入书架：${item.name}`);
      await reloadBooks();
    } catch (e) {
      notify(String(e), "error");
    } finally {
      importingId.set(null);
    }
  }

  return (
    <If when={pluginCatalogTarget() !== null}>
      {(() => {
        const target = pluginCatalogTarget()!;
        const currentPath = () => pathStack()[pathStack().length - 1] ?? "/";
        return (
          <SipDialog
            open={true}
            onClose={() => pluginCatalogTarget.set(null)}
            testID="plugin-catalog-dialog"
            width={680}
            title={target.manifest.name}
            subtitle={currentPath()}
          >
            <View class="gap-3">
              <View class="flex-row items-center gap-2">
                <SipButton
                  variant="secondary"
                  icon={ArrowLeft}
                  label={t("plugins.catalog.up")}
                  disabled={() => pathStack().length <= 1 || loading()}
                  onPress={goUp}
                />
                <Input
                  value={query()}
                  onChange={(e) => query.set(e.value)}
                  onSubmit={() => void runSearch()}
                  placeholder={t("plugins.catalog.searchPlaceholder")}
                  class="flex-1 px-3 py-1.5 rounded-lg border border-border bg-background text-[13px] text-foreground"
                />
                <SipButton
                  variant="secondary"
                  icon={Search}
                  label={t("plugins.catalog.search")}
                  loading={() => loading()}
                  onPress={() => void runSearch()}
                />
                <SipButton
                  variant="ghost"
                  icon={Settings}
                  label={t("plugins.configure")}
                  onPress={() => {
                    pluginCatalogTarget.set(null);
                    openPluginSettings(target);
                  }}
                />
              </View>

              <If when={error() !== null}>
                <View class="p-3 rounded-xl bg-destructive/10">
                  <Text class="text-[12.5px] text-destructive">{error()}</Text>
                </View>
              </If>

              <Scroll class="flex-col" style={{ height: 380 }}>
                <If when={!loading() && items().length === 0 && !error()}>
                  <View class="items-center justify-center py-14">
                    <Text class="text-[13px] text-muted-foreground">{t("plugins.catalog.empty")}</Text>
                  </View>
                </If>
                <View class="gap-1.5 pr-1">
                  <Each of={items()}>
                    {(item) => {
                      const done = () => importedIds().includes(item().id);
                      const busy = () => importingId() === item().id;
                      const metaParts = () =>
                        [
                          item().format?.toUpperCase() ||
                            (item().formats && item().formats!.length > 0
                              ? item().formats!.map((f) => f.toUpperCase()).join("/")
                              : ""),
                          item().language,
                          item().year ? String(item().year) : "",
                          item().size,
                          item().author,
                        ]
                          .filter(Boolean)
                          .join(" · ");
                      return (
                        <View class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-border bg-card hover:bg-accent/40">
                          <View
                            class="flex-row items-start gap-2.5 flex-1 min-w-0"
                            style={{ cursor: item().isFolder ? "pointer" : "default" }}
                            onPress={() => {
                              if (item().isFolder) enterFolder(item());
                            }}
                          >
                            <If
                              when={Boolean(item().coverUrl)}
                              else={
                                <View class="w-8 h-10 rounded-md bg-muted/60 items-center justify-center shrink-0 mt-0.5">
                                  <Ico
                                    icon={item().isFolder ? Folder : BookOpen}
                                    size={15}
                                    class="text-muted-foreground"
                                  />
                                </View>
                              }
                            >
                              <Image
                                src={item().coverUrl!}
                                style={{ width: 36, height: 48, borderRadius: 6 }}
                                class="object-cover shrink-0"
                              />
                            </If>
                            <View class="flex-1 min-w-0 gap-0.5">
                              <View class="flex-row items-center gap-1.5 min-w-0">
                                <Text class="text-[13px] text-foreground font-medium line-clamp-1">
                                  {item().name}
                                </Text>
                                <If when={Boolean(item().badge)}>
                                  <Text class="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground/80 shrink-0">
                                    {item().badge}
                                  </Text>
                                </If>
                              </View>
                              <If when={Boolean(item().subtitle)}>
                                <Text class="text-[11.5px] text-foreground/75 line-clamp-1">
                                  {item().subtitle}
                                </Text>
                              </If>
                              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                                {metaParts() || (item().isFolder ? "文件夹" : "")}
                              </Text>
                              <If when={Boolean(item().tags && item().tags!.length > 0)}>
                                <View class="flex-row flex-wrap gap-1 pt-0.5">
                                  <Each of={(item().tags ?? []).slice(0, 4)}>
                                    {(tg) => (
                                      <Text class="text-[10px] px-1.5 py-0.5 rounded-full bg-muted/80 text-muted-foreground">
                                        {tg()}
                                      </Text>
                                    )}
                                  </Each>
                                </View>
                              </If>
                            </View>
                          </View>

                          <If when={!item().isFolder && item().supported !== false}>
                            <SipButton
                              variant={() => (done() ? "secondary" : "primary")}
                              icon={done() ? Check : Download}
                              loading={() => busy()}
                              disabled={() => done()}
                              label={() =>
                                done()
                                  ? t("plugins.catalog.imported")
                                  : busy()
                                    ? t("plugins.catalog.importing")
                                    : t("plugins.catalog.importBook")
                              }
                              onPress={() => void importItem(item())}
                            />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={hasMore()}>
                    <View class="items-center pt-2 pb-1">
                      <SipButton
                        testID="plugin-catalog-load-more"
                        variant="secondary"
                        loading={() => loadingMore()}
                        label={() =>
                          loadingMore()
                            ? t("plugins.catalog.loadingMore")
                            : t("plugins.catalog.loadMore")
                        }
                        onPress={() => void loadMore()}
                      />
                    </View>
                  </If>
                </View>
              </Scroll>
            </View>
          </SipDialog>
        );
      })()}
    </If>
  );
}
