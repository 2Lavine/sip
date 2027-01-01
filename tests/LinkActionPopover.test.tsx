/**
 * [INPUT]: 依赖 nsh/test 与 ./LinkActionPopoverFixture.tsx
 * [OUTPUT]: 验证轻纸链接气泡卡域名预览、主按钮抓取网页、次按钮打开/复制、后台稍后读、AI 速览加载态及自动收起
 * [POS]: LinkActionPopover 无头 UI 回归测试
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const TARGET = "https://deepmind.google/models/gemini/overview";

test("轻纸链接气泡卡完整响应抓取网页、打开、复制、后台稍后读与 AI 速览动作", async () => {
  using app = await open("./LinkActionPopoverFixture.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 480,
    height: 460,
  });

  await app.waitFor("id:link-action-popover");
  expect(app.shows("text:deepmind.google/models/gemini/overv…")).toBe(true);
  expect(app.shows("text:抓取网页")).toBe(true);
  expect(app.shows("text:按住 ⌘ 点击可直接打开原网页")).toBe(true);

  await app.press("id:link-popover-open-btn");
  await app.waitFor(`text:open:${TARGET}`);
  expect(app.shows("id:link-action-popover")).toBe(false);

  await app.press("id:reopen-popover");
  await app.waitFor("id:link-popover-copy-btn");
  await app.press("id:link-popover-copy-btn");
  await app.waitFor(`text:copy:${TARGET}`);

  await app.press("id:reopen-popover");
  await app.waitFor("id:link-popover-later-btn");
  await app.press("id:link-popover-later-btn");
  await app.waitFor(`text:clipBg:${TARGET}`);

  await app.press("id:reopen-popover");
  await app.waitFor("id:link-popover-clip-btn");
  await app.press("id:link-popover-clip-btn");
  await app.waitFor("text:正在抓取网页…");
  await app.waitFor(`text:clipOpen:${TARGET}`);
  expect(app.shows("id:link-action-popover")).toBe(false);

  await app.press("id:reopen-popover");
  await app.waitFor("id:link-popover-ai-btn");
  await app.press("id:link-popover-ai-btn");
  await app.waitFor("text:正在读取网页…");
  await app.waitFor(`text:ai:${TARGET}`);
  expect(app.shows("id:link-action-popover")).toBe(false);
});
