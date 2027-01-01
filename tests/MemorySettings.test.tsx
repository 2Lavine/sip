/**
 * [INPUT]: depends on expect, test from "nsh/test"; locale dictionaries from ../locales/{zh-CN,zh-TW,en,ja}.json; applySipUiLanguage & t from ../src/utils/i18n
 * [OUTPUT]: verifies 4-locale parity for settings.nav.memory, settings.tabs.memory{Engine,Index}, and memoryIndex.* keys plus placeholders across zh-CN/zh-TW/en/ja; documents companion MemorySettingsFixture.tsx needed for headless open() UI checks
 * [POS]: Regression test for Settings › 记忆与索引 (obeys strict 9-file parallel ownership boundary)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import enDict from "../locales/en.json";
import jaDict from "../locales/ja.json";
import zhCNDict from "../locales/zh-CN.json";
import zhTWDict from "../locales/zh-TW.json";
import { applySipUiLanguage, t } from "../src/utils/i18n";

function flatten(obj: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flatten(v as Record<string, unknown>, key));
    } else {
      out[key] = String(v ?? "");
    }
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...new Set(text.match(/%\{[^}]+\}/g) ?? [])].sort();
}

test("memoryIndex 及设置导航文案在四语词典中键与占位符完全一致", () => {
  const dicts = {
    "zh-CN": flatten(zhCNDict as unknown as Record<string, unknown>),
    "zh-TW": flatten(zhTWDict as unknown as Record<string, unknown>),
    en: flatten(enDict as unknown as Record<string, unknown>),
    ja: flatten(jaDict as unknown as Record<string, unknown>),
  };
  const memKeys = Object.keys(dicts["zh-CN"])
    .filter((k) => k === "settings.nav.memory" || k === "settings.tabs.memoryEngine" || k === "settings.tabs.memoryIndex" || k.startsWith("memoryIndex."))
    .sort();

  expect(memKeys.length).toBeGreaterThan(70);

  for (const [loc, flat] of Object.entries(dicts)) {
    for (const k of memKeys) {
      expect(flat[k]?.trim().length ?? 0).toBeGreaterThan(0);
      expect(placeholders(flat[k])).toEqual(placeholders(dicts["zh-CN"][k]));
      void loc;
    }
  }
});

test("memoryIndex 关键文案随语言即时切换且占位符正常插值", () => {
  applySipUiLanguage("zh-CN");
  expect(t("settings.nav.memory")).toBe("记忆与索引");
  expect(t("settings.tabs.memoryEngine")).toBe("向量引擎");
  expect(t("settings.tabs.memoryIndex")).toBe("索引与记忆");
  expect(t("memoryIndex.probeOk", { dims: "512", ms: "42" })).toContain("512");
  expect(t("memoryIndex.probeOk", { dims: "512", ms: "42" })).toContain("42ms");

  applySipUiLanguage("en");
  expect(t("settings.nav.memory")).toBe("Memory & Index");
  expect(t("settings.tabs.memoryEngine")).toBe("Vector Engine");
  expect(t("settings.tabs.memoryIndex")).toBe("Index & Memory");
  expect(t("memoryIndex.probeOk", { dims: "512", ms: "42" })).toContain("512");

  applySipUiLanguage("zh-TW");
  expect(t("settings.nav.memory")).toBe("記憶與索引");

  applySipUiLanguage("ja");
  expect(t("settings.nav.memory")).toBe("記憶とインデックス");

  applySipUiLanguage("system");
});

test("SettingsMemoryPanel 双轨切换、复用密钥标记、连接探测与两步清空确认", async () => {
  using app = await open("./MemorySettingsFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1080, 820);

  await app.waitFor("id:settings-memory-panel");
  await app.waitFor("id:settings-tab-engine");
  await app.waitFor("id:settings-tab-index");

  // 切到云端服务，确认硅基流动默认展示“已复用 AI 设置密钥”且测试连接内联显示 512 维。
  await app.press("id:memory-mode-cloud");
  await app.waitFor("id:memory-cloud-provider-siliconflow");
  await app.waitFor("id:memory-cloud-reused-key-badge");
  await app.press("id:memory-cloud-probe-btn");
  await app.waitFor("id:memory-probe-result-ok");
  const probeText = app.texts("id:memory-probe-result-ok").join(" ");
  expect(probeText).toContain("512");

  // 切到索引与记忆，确认计数与两步自定义清空确认流程。
  await app.press("id:settings-tab-index");
  await app.waitFor("id:settings-target-memory-index");
  await app.waitFor("id:memory-total-indexed");
  expect(app.texts("id:memory-total-indexed").join(" ")).toContain("98");

  await app.press("id:memory-clear-btn");
  await app.waitFor("id:memory-clear-confirm-box");
  // 取消后总数不变
  await app.press("id:memory-clear-cancel-btn");
  expect(app.texts("id:memory-total-indexed").join(" ")).toContain("98");

  // 再次点击并确认清空
  await app.press("id:memory-clear-btn");
  await app.waitFor("id:memory-clear-confirm-box");
  await app.press("id:memory-clear-confirm-btn");
  let cleared = false;
  for (let i = 0; i < 40; i++) {
    if (app.texts("id:memory-total-indexed").join(" ").trim() === "0") {
      cleared = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(cleared).toBe(true);
});

test("SettingsMemoryPanel 未启用向量引擎时下载显示真实进度、支持暂停与断点续传", async () => {
  using app = await open("./MemorySettingsFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1080, 820);

  await app.waitFor("id:settings-memory-panel");
  await app.press("id:memory-mode-local");
  await app.waitFor("id:memory-model-download-btn");

  // 启动下载（此时 backend 仍为 disabled）
  await app.press("id:memory-model-download-btn");
  await app.waitFor("id:memory-model-download-progress");
  const progText = app.texts("id:memory-model-download-progress").join(" ");
  expect(progText).toContain("20%");
  expect(progText).toContain("128 MB");
  expect(progText).toContain("支持断点续传");

  // 暂停保留断点并切换按钮为“继续下载”
  await app.press("id:memory-model-pause-btn");
  await app.waitFor("id:memory-model-resume-hint");
  expect(app.texts("id:memory-model-resume-hint").join(" ")).toContain("128 MB");
  expect(app.texts("id:memory-model-download-btn").join(" ")).toContain("继续下载");

  // 再次继续直到完成
  await app.press("id:memory-model-download-btn");
  await app.waitFor("id:memory-model-download-progress");
  let ready = false;
  for (let i = 0; i < 40; i++) {
    const body = app.texts("id:settings-memory-panel").join(" ");
    if (body.includes("已就绪")) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(ready).toBe(true);
});
