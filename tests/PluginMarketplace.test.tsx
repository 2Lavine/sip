/**
 * [INPUT]: PluginMarketplaceFixture.tsx with deterministic in-memory sipApi stubs.
 * [OUTPUT]: verifies Obsidian-style Safe Mode gate, browsing/filtering/permissions audit, installing obsidian-exporter with declarative Picker-First settings, AI Agent Studio prompt generation, and custom registry management.
 * [POS]: Headless NSH UI test suite for Sip Desktop Plugin Marketplace (sip-plugin/v2).
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { parseSipPluginDeepLink } from "../src/store/pluginStore";

test("桌面插件市场完整流程：安全模式闸门、分类筛选、权限核对、安装配置、AI 写插件与自定义插件源", async () => {
  using app = await open("./PluginMarketplaceFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1240, 820);

  // 1. Safe Mode gate is shown initially with all 3 official starter plugins visible.
  await app.waitFor("id:plugin-marketplace-view");
  await app.waitFor("id:plugins-safe-mode-card");
  await app.waitFor("id:plugin-card-notion-exporter");
  await app.waitFor("id:plugin-card-obsidian-exporter");
  await app.waitFor("id:plugin-card-openlist-opds-catalog");

  // 2. Enable community plugins explicitly.
  await app.press("id:plugins-enable-safe-mode-btn");
  for (let i = 0; i < 20 && app.shows("id:plugins-safe-mode-card"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(app.shows("id:plugins-safe-mode-card")).toBe(false);

  // 3. Filter by catalog category.
  await app.press("id:plugins-cat-catalog");
  await app.waitFor("id:plugin-card-openlist-opds-catalog");
  for (let i = 0; i < 20 && app.shows("id:plugin-card-notion-exporter"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(app.shows("id:plugin-card-notion-exporter")).toBe(false);
  await app.press("id:plugins-cat-all");
  await app.waitFor("id:plugin-card-obsidian-exporter");

  // 4. Open detail dialog to audit permissions.
  await app.press("text:Obsidian 导出器");
  await app.waitFor("id:plugin-detail-dialog");
  await app.waitFor("text:权限与安全核对");
  await app.press("text:关闭");

  // 5. Install Obsidian exporter and verify declarative settings modal opens with auto-detected vault chips + Picker-First folder button.
  await app.press("id:plugin-install-obsidian-exporter");
  await app.waitFor("id:plugin-settings-dialog");
  await app.waitFor("id:plugin-pick-dir-vaultDir");
  await app.waitFor("id:plugin-vault-chip-0");
  await app.waitFor("text:我的知识库");
  // Required validation catches empty vaultDir before choosing a vault.
  await app.press("id:plugin-save-btn");
  await app.waitFor("id:plugin-validation-error");
  // Clicking auto-detected vault chip selects it, test stays open with proximity result.
  await app.press("id:plugin-vault-chip-0");
  await app.press("id:plugin-test-btn");
  await app.waitFor("id:plugin-test-result");
  // Clicking Save & Done saves and automatically closes the settings dialog.
  await app.press("id:plugin-save-btn");
  for (let i = 0; i < 20 && app.shows("id:plugin-settings-dialog"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(app.shows("id:plugin-settings-dialog")).toBe(false);

  // 6. Verify Installed tab shows installed plugin with vault path & one-click highlight sync.
  await app.press("id:plugins-tab-installed");
  await app.waitFor("id:installed-plugin-obsidian-exporter");
  await app.waitFor("text:目标目录：/Users/test/Obsidian/MyVault / Sip Clips");
  await app.waitFor("id:installed-sync-obsidian-exporter");
  await app.press("id:installed-sync-obsidian-exporter");

  // 7. Verify AI Agent Studio tab updates prompt dynamically for scenario + custom idea.
  await app.press("id:plugins-tab-build");
  await app.waitFor("id:agent-scenario-openlist");
  await app.press("id:agent-scenario-openlist");
  await app.type("id:agent-idea-input", "接入我的阿里云盘书库");
  await app.waitFor("text:接入我的阿里云盘书库");
  await app.press("id:agent-copy-prompt-btn");

  // 8. Verify Registries tab supports adding and removing a custom HTTPS registry.
  await app.press("id:plugins-tab-registries");
  await app.type("id:registry-name-input", "团队私有源");
  await app.type("id:registry-url-input", "https://example.com/registry.json");
  await app.press("id:registry-add-btn");
  await app.waitFor("text:团队私有源");
  await app.press("text:移除");
  for (let i = 0; i < 20 && app.shows("text:团队私有源"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(app.shows("text:团队私有源")).toBe(false);
});

test("sip:// 深链解析与一键安装弹窗流程正常工作", async () => {
  const parsedInstall = parseSipPluginDeepLink(
    "sip://install-plugin?pluginId=obsidian-exporter&manifest=https%3A%2F%2Fexample.com%2Fmanifest.json&sha256=abcdef"
  );
  expect(parsedInstall).toEqual({
    action: "install",
    pluginId: "obsidian-exporter",
    manifestUrl: "https://example.com/manifest.json",
    sha256: "abcdef",
  });
  expect(parseSipPluginDeepLink("sip://open-plugins?tab=build&category=export")).toEqual({
    action: "open",
    tab: "build",
    category: "export",
  });
  expect(parseSipPluginDeepLink("https://evil.com")).toBeNull();

  using app = await open("./PluginMarketplaceFixture.tsx", {
    locale: "zh-CN",
    urlScheme:
      "sip://install-plugin?pluginId=obsidian-exporter&manifest=https%3A%2F%2Fexample.com%2Fmanifest.json&sha256=8f7af0177fc083318cee680aa58f0e96ac4e3b081a74f5f0d654ebea57589d1d",
  });
  await app.setViewport(1240, 820);
  await app.waitFor("id:plugin-deeplink-dialog");
  await app.waitFor("text:权限与安全核对");
  await app.press("id:plugin-deeplink-confirm-btn");
  await app.waitFor("id:plugin-marketplace-view");
  await app.waitFor("id:plugin-settings-dialog");
  await app.waitFor("id:plugin-pick-dir-vaultDir");
  await app.waitFor("id:plugin-vault-chip-0");
});

test("目录插件全幅工作台：集合卡片、面包屑前进后退、详情栏完整展示与仅加入书架闭环", async () => {
  using app = await open("./PluginMarketplaceFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1240, 820);

  await app.waitFor("id:plugin-marketplace-view");
  await app.press("id:plugins-enable-safe-mode-btn");
  for (let i = 0; i < 20 && app.shows("id:plugins-safe-mode-card"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }

  // Install catalog plugin and open full-width workspace.
  await app.press("id:plugin-install-openlist-opds-catalog");
  await app.press("id:plugins-tab-installed");
  await app.waitFor("id:installed-plugin-openlist-opds-catalog");
  await app.press("text:浏览目录");

  // Full workspace opens with root collection cards & quick-nav strip.
  await app.waitFor("id:plugin-catalog-view");
  await app.waitFor("id:catalog-quick-nav");
  await app.waitFor("id:catalog-folder-curated:five-star");

  // Drill into folder -> human-readable breadcrumb shown (never raw "curated:five-star").
  await app.press("id:catalog-folder-curated:five-star");
  await app.waitFor("id:catalog-item-gh-pdf:GPT1.pdf");
  await app.waitFor("text:5 星核心必读");

  // Select paper -> right detail pane shows full untruncated reason & summary.
  await app.press("id:catalog-item-gh-pdf:GPT1.pdf");
  await app.waitFor("id:catalog-detail-pane");
  await app.waitFor("text:奠定了现代大语言模型的基础范式，是理解后续 GPT 系列演进的必读历史性论文。");

  // Add to shelf without leaving catalog -> primary button flips to Read now.
  await app.press("id:catalog-detail-import-only");
  await app.waitFor("id:catalog-detail-open-reader");

  // In-catalog Back & Forward navigation work cleanly.
  await app.press("id:catalog-back-btn");
  await app.waitFor("id:catalog-folder-hf:daily");
  await app.press("id:catalog-forward-btn");
  await app.waitFor("id:catalog-item-gh-pdf:GPT1.pdf");
});

test("发现市场直开已安装插件、自定义前台显示名称与侧栏显隐开关", async () => {
  using app = await open("./PluginMarketplaceFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1240, 820);

  await app.waitFor("id:plugin-marketplace-view");
  await app.press("id:plugins-enable-safe-mode-btn");
  for (let i = 0; i < 20 && app.shows("id:plugins-safe-mode-card"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }

  // Install catalog plugin and stay on Discover tab -> direct Open button appears.
  await app.press("id:plugin-install-openlist-opds-catalog");
  await app.waitFor("id:plugin-open-openlist-opds-catalog");

  // Open settings directly from the card gear button, customize display name & toggle sidebar pin.
  await app.press("id:plugin-config-openlist-opds-catalog");
  await app.waitFor("id:plugin-settings-dialog");
  await app.waitFor("id:plugin-sidebar-visible-switch");
  await app.waitFor("id:plugin-sidebar-name-input");
  await app.type("id:plugin-sidebar-name-input", "论文库");
  await app.press("id:plugin-save-btn");
  for (let i = 0; i < 20 && app.shows("id:plugin-settings-dialog"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }

  // Card immediately reflects custom display name and opens directly into PluginCatalogView.
  await app.waitFor("text:论文库");
  await app.press("id:plugin-open-openlist-opds-catalog");
  await app.waitFor("id:plugin-catalog-view");
  await app.waitFor("text:论文库");
});
