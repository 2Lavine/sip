/**
 * [INPUT]: sipApi, notify, selectChannel, Plugin types
 * [OUTPUT]: reactive plugin marketplace state, Safe Mode gate, installed plugin lookup helpers (enabledExportersFor, enabledCatalogPlugins), and modal target signals
 * [POS]: Central client store for Sip desktop community plugin marketplace (sip-plugin/v2)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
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

export function pluginMarketplaceTitle(): string {
  return t("plugins.title");
}
