/**
 * [INPUT]: Renders PluginMarketplaceView, PluginSettingsModal, and PluginCatalogBrowserModal with deterministic in-memory sipApi stubs.
 * [OUTPUT]: Isolated test fixture for PluginMarketplace.test.tsx (zero disk/network side effects).
 * [POS]: Test fixture in tests/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, UrlScheme, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { PluginCatalogBrowserModal } from "../src/components/PluginCatalogBrowserModal";
import { PluginDeepLinkModal } from "../src/components/PluginDeepLinkModal";
import { PluginMarketplaceView } from "../src/components/PluginMarketplaceView";
import { PluginSettingsModal } from "../src/components/PluginSettingsModal";
import { handleSipPluginDeepLink } from "../src/store/pluginStore";
import { activeChannel } from "../src/store/appStore";
import type {
  InstalledPluginV2,
  PluginRegistryEntry,
  PluginRegistrySource,
  PluginSafeModeState,
} from "../src/types";
import { applySipUiLanguage } from "../src/utils/i18n";

applySipUiLanguage("zh-CN");
activeChannel.set({ mode: "plugins", tab: "browse", label: "社区插件市场" });
UrlScheme.on("open", ({ url }) => {
  handleSipPluginDeepLink(url);
});

let safeMode: PluginSafeModeState = { safeMode: true, consentedAt: null };
let registries: PluginRegistrySource[] = [
  {
    id: "sip-official-community",
    name: "Sip 官方参考与社区目录",
    url: "https://sip-plugins.qiaomu.ai/registry.json",
    statsUrl: "https://sip-plugins.qiaomu.ai/stats.json",
    enabled: true,
    builtin: true,
    lastSyncedAt: null,
    lastError: null,
    pluginCount: 3,
  },
];

const entries: PluginRegistryEntry[] = [
  {
    id: "notion-exporter",
    name: "Notion 导出器",
    tagline: "将文章、金句与读书笔记一键写入指定 Notion 数据库。",
    description: "官方参考插件：通过 Notion API 导出结构化页面。",
    version: "1.0.0",
    author: "Sip Community",
    repository: "https://github.com/joeseesun/sip",
    homepage: "https://github.com/joeseesun/sip",
    license: "MIT",
    category: "export",
    runtime: "js-sandbox",
    capabilities: ["exporter"],
    exportTargets: ["article", "highlight", "highlights_batch", "book_notes"],
    mobileCompatible: true,
    permissions: {
      domains: ["api.notion.com"],
      localNetwork: false,
      fs: "none",
      secrets: ["notionToken"],
      dataScopes: ["article", "highlight", "book"],
    },
    manifestUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/notion-exporter/manifest.json",
    scriptUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/notion-exporter/main.js",
    sha256: "3658b94ee828347ec42c7edf33c932fc92529b6d8ff1679bc593d41460abe56d",
    updatedAt: "2026-12-29",
    tags: ["notion", "export"],
    officialStarter: true,
    registryId: "sip-official-community",
    registryName: "Sip 官方参考与社区目录",
    views: 42,
    installs: 18,
  },
  {
    id: "obsidian-exporter",
    name: "Obsidian 导出器",
    tagline: "将文章、划线与读书笔记以 Markdown 写入你亲选的 Vault 目录。",
    description: "官方参考插件：零网络请求，严格限制在用户亲选目录。",
    version: "1.0.0",
    author: "Sip Community",
    repository: "https://github.com/joeseesun/sip",
    homepage: "https://github.com/joeseesun/sip",
    license: "MIT",
    category: "export",
    runtime: "js-sandbox",
    capabilities: ["exporter"],
    exportTargets: ["article", "highlight", "highlights_batch", "book_notes"],
    mobileCompatible: false,
    permissions: {
      domains: [],
      localNetwork: false,
      fs: "user-picked-dir",
      secrets: [],
      dataScopes: ["article", "highlight", "book"],
    },
    manifestUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/obsidian-exporter/manifest.json",
    scriptUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/obsidian-exporter/main.js",
    sha256: "8f7af0177fc083318cee680aa58f0e96ac4e3b081a74f5f0d654ebea57589d1d",
    updatedAt: "2026-12-29",
    tags: ["obsidian", "markdown"],
    officialStarter: true,
    registryId: "sip-official-community",
    registryName: "Sip 官方参考与社区目录",
    views: 65,
    installs: 29,
  },
  {
    id: "openlist-opds-catalog",
    name: "OpenList / OPDS 书库浏览器",
    tagline: "浏览自建 OpenList/AList 网盘或任意 OPDS 1.2 书库。",
    description: "官方参考插件：目录浏览、搜索与一键导入书架。",
    version: "1.0.0",
    author: "Sip Community",
    repository: "https://github.com/joeseesun/sip",
    homepage: "https://github.com/joeseesun/sip",
    license: "MIT",
    category: "catalog",
    runtime: "js-sandbox",
    capabilities: ["catalog"],
    exportTargets: [],
    mobileCompatible: true,
    permissions: {
      domains: ["*"],
      localNetwork: true,
      fs: "none",
      secrets: ["token", "password"],
      dataScopes: [],
    },
    manifestUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/openlist-opds-catalog/manifest.json",
    scriptUrl: "https://raw.githubusercontent.com/joeseesun/sip/v0.5.12/plugins-marketplace/official-plugins/openlist-opds-catalog/main.js",
    sha256: "f92b01d34f5e83003f06d804e6203cc9eecba08ef185888d63aacae27b098014",
    updatedAt: "2026-12-29",
    tags: ["openlist", "opds"],
    officialStarter: true,
    registryId: "sip-official-community",
    registryName: "Sip 官方参考与社区目录",
    views: 31,
    installs: 12,
  },
];

let installed: InstalledPluginV2[] = [];

sipApi.browsePluginMarketplace = async (opts) => {
  const cat = opts?.category ?? "all";
  const q = (opts?.query ?? "").trim().toLowerCase();
  const sort = opts?.sort ?? "installs";
  let list = entries.filter((e) => {
    if (cat !== "all" && e.category !== cat) return false;
    if (!q) return true;
    return [e.name, e.tagline, e.author, ...e.tags].join(" ").toLowerCase().includes(q);
  });
  list = list.slice().sort((a, b) => {
    if (sort === "views") return b.views - a.views;
    if (sort === "recent") return b.updatedAt.localeCompare(a.updatedAt);
    return b.installs - a.installs;
  });
  return {
    safeMode,
    registries: registries.slice(),
    entries: list,
    installed: installed.slice(),
    installedCount: installed.length,
  };
};

sipApi.setPluginSafeMode = async (next) => {
  safeMode = { safeMode: next, consentedAt: next ? null : Date.now() };
  return safeMode;
};

sipApi.recordPluginView = async (id) => {
  const entry = entries.find((e) => e.id === id);
  if (entry) entry.views += 1;
  return { ok: true, pluginId: id, views: entry?.views ?? 1, installs: entry?.installs ?? 0, readme: "参考说明" };
};

sipApi.installCommunityPlugin = async (payload) => {
  const entry = entries.find((e) => e.id === payload.pluginId)!;
  entry.installs += 1;
  const record: InstalledPluginV2 = {
    manifest: {
      schemaVersion: 2,
      id: entry.id,
      name: entry.name,
      tagline: entry.tagline,
      description: entry.description,
      version: entry.version,
      author: entry.author,
      license: entry.license,
      homepage: entry.homepage,
      repository: entry.repository,
      category: entry.category,
      runtime: entry.runtime,
      entry: "main.js",
      capabilities: entry.capabilities,
      exportTargets: entry.exportTargets,
      mobileCompatible: entry.mobileCompatible,
      tags: entry.tags,
      permissions: entry.permissions,
      settingsSchema:
        entry.id === "obsidian-exporter"
          ? [
              {
                key: "vaultDir",
                label: "Obsidian Vault 目录",
                description: "选择要写入笔记的本地目录",
                kind: "directory",
                required: true,
              },
              {
                key: "subfolder",
                label: "子文件夹",
                description: "相对目录名称",
                kind: "string",
                default: "Sip Clips",
              },
            ]
          : [],
    },
    enabled: true,
    installedAt: Date.now(),
    updatedAt: Date.now(),
    sourceKind: "builtin",
    sourceRef: entry.id,
    sha256: entry.sha256,
    hasUpdate: false,
    settings: { subfolder: "Sip Clips" },
    configuredSecrets: [],
  };
  installed = [...installed.filter((p) => p.manifest.id !== entry.id), record];
  return record;
};

sipApi.savePluginSettings = async (id, settings) => {
  installed = installed.map((p) => (p.manifest.id === id ? { ...p, settings } : p));
  return installed.find((p) => p.manifest.id === id)!;
};

sipApi.testCommunityPlugin = async () => ({
  ok: true,
  data: { ok: true, message: "目录可写（子文件夹：Sip Clips）" },
  logs: ["[INFO] Verified writable vault subfolder: Sip Clips"],
  elapsedMs: 12,
});

sipApi.discoverObsidianVaults = async () => ({
  vaults: [
    { name: "我的知识库", path: "/Users/test/Obsidian/MyVault", suggestedFolders: [] },
    { name: "Work Vault", path: "/Users/test/Obsidian/WorkVault", suggestedFolders: [] },
  ],
});

sipApi.runPluginExport = async () => ({
  ok: true,
  data: { ok: true, message: "已同步 3 条划线到 Obsidian" },
  logs: [],
  elapsedMs: 18,
});

sipApi.uninstallCommunityPlugin = async (id) => {
  installed = installed.filter((p) => p.manifest.id !== id);
  return { ok: true, id };
};

sipApi.addPluginRegistry = async (payload) => {
  const created: PluginRegistrySource = {
    id: `reg-custom-${registries.length}`,
    name: payload.name || payload.url,
    url: payload.url,
    enabled: true,
    builtin: false,
    pluginCount: 0,
  };
  registries = [...registries, created];
  return { registries: registries.slice() };
};

sipApi.removePluginRegistry = async (id) => {
  registries = registries.filter((r) => !(r.id === id && !r.builtin));
  return { registries: registries.slice() };
};

sipApi.previewCommunityPlugin = async (payload) => {
  const entry = entries.find((e) => e.id === payload.pluginId) ?? entries[0];
  return {
    valid: true,
    errors: [],
    warnings: entry.permissions.fs === "user-picked-dir" ? ["插件申请写入你通过系统选择器亲选的单个本地目录"] : [],
    sha256: payload.expectedSha256 ?? entry.sha256,
    scriptBytes: 2048,
    manifest: {
      schemaVersion: 2,
      id: entry.id,
      name: entry.name,
      tagline: entry.tagline,
      description: entry.description,
      version: entry.version,
      author: entry.author,
      license: entry.license,
      homepage: entry.homepage,
      repository: entry.repository,
      category: entry.category,
      runtime: entry.runtime,
      entry: "main.js",
      capabilities: entry.capabilities,
      exportTargets: entry.exportTargets,
      mobileCompatible: entry.mobileCompatible,
      tags: entry.tags,
      permissions: entry.permissions,
      settingsSchema:
        entry.id === "obsidian-exporter"
          ? [
              {
                key: "vaultDir",
                label: "Obsidian Vault 目录",
                description: "选择要写入笔记的本地目录",
                kind: "directory",
                required: true,
              },
            ]
          : [],
    },
  };
};

sipApi.getPluginAgentPrompt = async (scenario, idea) => ({
  prompt: `sip-plugin/v2 开发指令 [${scenario}]：${idea || "默认模板"}\n请运行 sip plugin skill 与 sip plugin validate / test。`,
});

mount(() => (
  <Window id="plugin-fixture" title="Plugin Marketplace Fixture" defaultSize={{ width: 1240, height: 820 }}>
    <View class="flex-1 bg-background">
      <PluginMarketplaceView />
      <PluginSettingsModal />
      <PluginCatalogBrowserModal />
      <PluginDeepLinkModal />
    </View>
  </Window>
));
