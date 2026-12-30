/**
 * [INPUT]: pluginStore (pluginCatalogTarget, openPluginSettings), sipApi (listPluginCatalog, searchPluginCatalog, importPluginCatalogItem), loadBooks, SipDialog, SipButton, Icons
 * [OUTPUT]: exports PluginCatalogBrowserModal — universal native browser for OpenList/AList, OPDS 1.2, and any catalog capability plugin with folder navigation, search, and one-click import into Bookshelf
 * [POS]: Shared catalog modal launched from PluginMarketplaceView, BookshelfView, or CommandModal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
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
  const error = signal<string | null>(null);
  const importingId = signal<string | null>(null);
  const importedIds = signal<string[]>([]);

  async function loadDir(path: string) {
    const target = pluginCatalogTarget();
    if (!target) return;
    loading.set(true);
    error.set(null);
    try {
      const res = await sipApi.listPluginCatalog(target.manifest.id, path);
      const list = Array.isArray(res.data?.items) ? (res.data.items as PluginCatalogItem[]) : [];
      items.set(list);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      loading.set(false);
    }
  }

  async function runSearch() {
    const target = pluginCatalogTarget();
    if (!target) return;
    const q = query().trim();
    if (!q) {
      const cur = pathStack()[pathStack().length - 1] ?? "/";
      await loadDir(cur);
      return;
    }
    loading.set(true);
    error.set(null);
    try {
      const res = await sipApi.searchPluginCatalog(target.manifest.id, q, 1);
      const list = Array.isArray(res.data?.items) ? (res.data.items as PluginCatalogItem[]) : [];
      items.set(list);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    const target = pluginCatalogTarget();
    if (!target) return;
    const root = String(target.settings.rootPath ?? "/") || "/";
    pathStack.set([root]);
    query.set("");
    importedIds.set([]);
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
                      return (
                        <View class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-border bg-card hover:bg-accent/40">
                          <View
                            class="flex-row items-center gap-2.5 flex-1 min-w-0"
                            style={{ cursor: item().isFolder ? "pointer" : "default" }}
                            onPress={() => {
                              if (item().isFolder) enterFolder(item());
                            }}
                          >
                            <Ico
                              icon={item().isFolder ? Folder : BookOpen}
                              size={16}
                              class="text-muted-foreground"
                            />
                            <View class="flex-1 min-w-0">
                              <Text class="text-[13px] text-foreground font-medium line-clamp-1">
                                {item().name}
                              </Text>
                              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                                {[item().format?.toUpperCase(), item().size, item().author].filter(Boolean).join(" · ") || (item().isFolder ? "文件夹" : "")}
                              </Text>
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
                </View>
              </Scroll>
            </View>
          </SipDialog>
        );
      })()}
    </If>
  );
}
