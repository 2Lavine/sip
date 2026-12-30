/**
 * [INPUT]: sipApi, notify, selectChannel, Plugin types
 * [OUTPUT]: reactive plugin marketplace state, Safe Mode gate, installed plugin lookup helpers (enabledExportersFor, enabledCatalogPlugins), and modal target signals
 * [POS]: Central client store for Sip desktop community plugin marketplace (sip-plugin/v2)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
import { selectChannel } from "./appStore";
import type {
  InstalledPluginV2,
  PluginMarketplaceTab,
  PluginRegistryEntry,
  PluginRegistrySource,
  PluginSafeModeState,
} from "../types";
import { t } from "../utils/i18n";

export const pluginSafeMode = signal<PluginSafeModeState>({ safeMode: true, consentedAt: null });
export const pluginRegistries = signal<PluginRegistrySource[]>([]);
export const marketplaceEntries = signal<PluginRegistryEntry[]>([]);
export const installedPlugins = signal<InstalledPluginV2[]>([]);
export const pluginsLoading = signal(false);
export const pluginsLoaded = signal(false);
export const pluginsLoadError = signal<string | null>(null);

export const pluginSettingsTarget = signal<InstalledPluginV2 | null>(null);
export const pluginCatalogTarget = signal<InstalledPluginV2 | null>(null);
export const pluginDetailTarget = signal<PluginRegistryEntry | null>(null);
export const pendingPluginInstallUrl = signal<string | null>(null);

export type PendingPluginDeepLink =
  | { kind: "install"; pluginId?: string; manifestUrl?: string; sha256?: string }
  | { kind: "registry"; url: string; name?: string };

export const pendingPluginDeepLink = signal<PendingPluginDeepLink | null>(null);

const VALID_MARKETPLACE_TABS = new Set<PluginMarketplaceTab>([
  "browse",
  "installed",
  "build",
  "registries",
]);

export function parseSipPluginDeepLink(
  rawUrl: string,
):
  | { action: "open"; tab: PluginMarketplaceTab; category?: string }
  | { action: "install"; pluginId?: string; manifestUrl?: string; sha256?: string }
  | { action: "registry"; url: string; name?: string }
  | null {
  const trimmed = rawUrl.trim();
  if (!/^sip:\/\//i.test(trimmed)) return null;
  const withoutScheme = trimmed.replace(/^sip:\/\//i, "");
  const qIdx = withoutScheme.indexOf("?");
  const routePart = (qIdx === -1 ? withoutScheme : withoutScheme.slice(0, qIdx))
    .replace(/\/+$/, "")
    .toLowerCase();
  const params = new URLSearchParams(qIdx === -1 ? "" : withoutScheme.slice(qIdx + 1));

  if (routePart === "open-plugins") {
    const rawTab = (params.get("tab") ?? "browse").toLowerCase() as PluginMarketplaceTab;
    const tab = VALID_MARKETPLACE_TABS.has(rawTab) ? rawTab : "browse";
    const category = params.get("category")?.trim() || undefined;
    return { action: "open", tab, category };
  }

  if (routePart === "install-plugin") {
    const pluginId = params.get("pluginId")?.trim() || params.get("id")?.trim() || undefined;
    const manifestUrl = params.get("manifest")?.trim() || params.get("manifestUrl")?.trim() || undefined;
    const sha256 = params.get("sha256")?.trim() || undefined;
    if (!pluginId && !manifestUrl) return null;
    return { action: "install", pluginId, manifestUrl, sha256 };
  }

  if (routePart === "add-registry") {
    const url = params.get("url")?.trim() ?? "";
    if (!url.startsWith("https://") && !url.startsWith("http://127.0.0.1")) return null;
    const name = params.get("name")?.trim() || undefined;
    return { action: "registry", url, name };
  }

  return null;
}

export function handleSipPluginDeepLink(rawUrl: string): boolean {
  const parsed = parseSipPluginDeepLink(rawUrl);
  if (!parsed) return false;
  if (parsed.action === "open") {
    marketplaceTab.set(parsed.tab);
    if (parsed.category) marketplaceCategory.set(parsed.category);
    void selectChannel({
      mode: "plugins",
      tab: parsed.tab,
      category: parsed.category,
      label: t("plugins.title"),
    });
    return true;
  }
  if (parsed.action === "install") {
    pendingPluginDeepLink.set({
      kind: "install",
      pluginId: parsed.pluginId,
      manifestUrl: parsed.manifestUrl,
      sha256: parsed.sha256,
    });
    return true;
  }
  if (parsed.action === "registry") {
    marketplaceTab.set("registries");
    void selectChannel({
      mode: "plugins",
      tab: "registries",
      label: t("plugins.title"),
    });
    pendingPluginDeepLink.set({
      kind: "registry",
      url: parsed.url,
      name: parsed.name,
    });
    return true;
  }
  return false;
}

export const marketplaceTab = signal<PluginMarketplaceTab>("browse");
export const marketplaceCategory = signal<string>("all");
export const marketplaceQuery = signal<string>("");
export const marketplaceSort = signal<"installs" | "views" | "recent">("installs");

export const enabledCatalogPlugins = computed(() =>
  pluginSafeMode().safeMode
    ? []
    : installedPlugins().filter(
        (p) => p.enabled && p.manifest.capabilities.includes("catalog"),
      ),
);

export function enabledExportersFor(
  targetKind: "article" | "highlight" | "highlights_batch" | "book_notes",
): InstalledPluginV2[] {
  if (pluginSafeMode().safeMode) return [];
  return installedPlugins().filter((p) => {
    if (!p.enabled || !p.manifest.capabilities.includes("exporter")) return false;
    const targets = p.manifest.exportTargets ?? [];
    return targets.length === 0 || targets.includes(targetKind);
  });
}

let backgroundRemoteSynced = false;

export async function loadPluginMarketplace(opts?: {
  query?: string;
  category?: string;
  sort?: "installs" | "views" | "recent";
}) {
  const q = opts?.query ?? marketplaceQuery();
  const cat = opts?.category ?? marketplaceCategory();
  const sort = opts?.sort ?? marketplaceSort();
  pluginsLoading.set(true);
  pluginsLoadError.set(null);
  try {
    const res = await sipApi.browsePluginMarketplace({ query: q, category: cat, sort });
    pluginSafeMode.set(res.safeMode);
    pluginRegistries.set(res.registries);
    marketplaceEntries.set(res.entries);
    installedPlugins.set(res.installed);
    pluginsLoaded.set(true);
    if (!backgroundRemoteSynced && typeof sipApi.refreshPluginRegistries === "function") {
      backgroundRemoteSynced = true;
      void sipApi
        .refreshPluginRegistries()
        .then(() =>
          sipApi.browsePluginMarketplace({
            query: marketplaceQuery(),
            category: marketplaceCategory(),
            sort: marketplaceSort(),
          }),
        )
        .then((fresh) => {
          pluginSafeMode.set(fresh.safeMode);
          pluginRegistries.set(fresh.registries);
          marketplaceEntries.set(fresh.entries);
          installedPlugins.set(fresh.installed);
        })
        .catch(() => {
          // Offline or unreachable registry keeps built-in plugins ready.
        });
    }
  } catch (err) {
    pluginsLoadError.set(err instanceof Error ? err.message : String(err));
  } finally {
    pluginsLoading.set(false);
  }
}

export async function enableCommunityPlugins() {
  const st = await sipApi.setPluginSafeMode(false);
  pluginSafeMode.set(st);
  await loadPluginMarketplace();
}

export async function disableCommunityPlugins() {
  const st = await sipApi.setPluginSafeMode(true);
  pluginSafeMode.set(st);
  await loadPluginMarketplace();
}

export async function refreshInstalledPluginsQuietly() {
  try {
    const res = await sipApi.browsePluginMarketplace({
      query: marketplaceQuery(),
      category: marketplaceCategory(),
      sort: marketplaceSort(),
    });
    pluginSafeMode.set(res.safeMode);
    pluginRegistries.set(res.registries);
    marketplaceEntries.set(res.entries);
    installedPlugins.set(res.installed);
    pluginsLoaded.set(true);
  } catch {
    // Non-blocking startup hydration
  }
}

export function openPluginSettings(plugin: InstalledPluginV2) {
  pluginSettingsTarget.set(plugin);
}

export function openPluginCatalog(plugin: InstalledPluginV2) {
  pluginCatalogTarget.set(plugin);
}

export function upsertInstalledLocal(updated: InstalledPluginV2) {
  installedPlugins.update((list) => {
    const idx = list.findIndex((p) => p.manifest.id === updated.manifest.id);
    if (idx === -1) return [...list, updated];
    const next = list.slice();
    next[idx] = updated;
    return next;
  });
  const curTarget = pluginSettingsTarget();
  if (curTarget && curTarget.manifest.id === updated.manifest.id) {
    pluginSettingsTarget.set(updated);
  }
}

export function formatMetricCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n ?? 0);
}

export function pluginUsageHint(capabilities: string[], exportTargets?: string[]): string {
  if (capabilities.includes("exporter")) {
    const targets = exportTargets ?? [];
    if (targets.length > 0 && !targets.includes("article") && !targets.includes("book_notes")) {
      return t("plugins.usageExporterHighlights");
    }
    return t("plugins.usageExporter");
  }
  if (capabilities.includes("catalog")) {
    return t("plugins.usageCatalog");
  }
  if (capabilities.includes("feed")) {
    return t("plugins.usageFeed");
  }
  if (capabilities.includes("importer")) {
    return t("plugins.usageImporter");
  }
  return t("plugins.usageDefault");
}

export function canBatchSyncHighlights(plugin: InstalledPluginV2): boolean {
  if (!plugin.manifest.capabilities.includes("exporter")) return false;
  const targets = plugin.manifest.exportTargets ?? [];
  return targets.length === 0 || targets.includes("highlights_batch");
}

export function pluginConfiguredSummary(plugin: InstalledPluginV2): string | null {
  for (const field of plugin.manifest.settingsSchema) {
    if (field.kind === "directory") {
      const val = plugin.settings[field.key];
      if (typeof val === "string" && val.trim()) {
        const sub = plugin.settings["subfolder"];
        if (typeof sub === "string" && sub.trim()) {
          return `${val.trim()} / ${sub.trim()}`;
        }
        return val.trim();
      }
    }
  }
  return null;
}

export function pluginMarketplaceTitle(): string {
  return t("plugins.title");
}
