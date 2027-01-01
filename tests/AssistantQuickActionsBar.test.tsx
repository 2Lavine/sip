import { expect, open, test } from "nsh/test";

test("renders 3 inline actions plus upward overflow menu with remaining 4 actions", async () => {
  const app = await open("./AssistantQuickActionsBar.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 700,
    height: 400,
    storage: {},
  });

  await app.waitFor("id:assistant-quick-actions-bar");
  await app.waitFor("text:带我学透");
  await app.waitFor("text:每日新知");
  await app.waitFor("text:脑洞连线");
  await app.waitFor("id:assistant-actions-more-btn");

  // Overflow actions and legacy collapse button are not shown inline initially
  const initialText = app.texts().join("");
  expect(initialText).not.toContain("随堂抽考");
  expect(initialText).not.toContain("唱个反调");
  expect(initialText).not.toContain("思想切片");
  expect(initialText).not.toContain("一封来信");
  expect(initialText).not.toContain("收起");

  // Hidden prompt text is never shown on screen
  expect(initialText).not.toContain("600字以内");
  expect(initialText).not.toContain("sip_find_tools");
  expect(initialText).not.toContain("年度数据报告");

  // Click 带我学透 -> immediately fires agent-led callback
  await app.press("id:assistant-master-concept-btn");
  await app.waitFor("text:master:1");

  // Click 脑洞连线 -> emits short label + full hidden prompt
  await app.press("id:assistant-action-serendipity-link");
  await app.waitFor("text:label:脑洞连线");
  expect(app.texts().join("")).not.toContain("len:0");

  // Open upward overflow menu -> shows all 4 overflow items with subtitles
  await app.press("id:assistant-actions-more-btn");
  await app.waitFor("id:assistant-actions-more-menu");
  await app.waitFor("text:随堂抽考");
  await app.waitFor("text:从近 30 天划线与收藏出 3 道场景选择题");
  await app.waitFor("text:唱个反调");
  await app.waitFor("text:针对最近关注的观点给反例与盲区");
  await app.waitFor("text:思想切片");
  await app.waitFor("text:汇总近 7 天阅读足迹生成本周关键词");
  await app.waitFor("text:一封来信");
  await app.waitFor("text:结合长期阅读轨迹给你写一封信");

  // Click 一封来信 inside menu -> emits short label + full hidden prompt and closes menu
  await app.press("id:assistant-action-letter-to-me");
  await app.waitFor("text:label:一封来信");
  expect(app.texts().join("")).not.toContain("len:0");
  expect(app.texts().join("")).not.toContain("随堂抽考");
  expect(app.texts().join("")).not.toContain("唱个反调");
  expect(app.texts().join("")).not.toContain("思想切片");

  // Reopen overflow menu and dismiss by clicking outside
  await app.press("id:assistant-actions-more-btn");
  await app.waitFor("id:assistant-actions-more-menu");
  await app.press("id:popup-dismiss");
  await app.waitFor("text:脑洞连线");
  expect(app.texts().join("")).not.toContain("随堂抽考");
});
