/**
 * [INPUT]: LuminariesFixture.tsx with deterministic in-memory sipApi stubs.
 * [OUTPUT]: verifies Discover luminaries wall, domain filtering, profile head card, strict firsthand/observer dual-tab switching, follow toggle, custom person creation, and manual link addition
 * [POS]: Headless NSH UI test suite for 「群星闪耀时（Luminaries）」
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("群星闪耀时：筛选领域、关注切换、双 Tab 切换、自定义创建人物与收录链接", async () => {
  using app = await open("./LuminariesFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1200, 820);

  // 1. Catalog renders seeded people
  await app.waitFor("id:discover-luminaries-tab");
  await app.waitFor("id:luminary-card-sam-altman");
  await app.waitFor("id:luminary-card-charlie-munger");

  // 2. Domain filter isolates investing category
  await app.press("id:luminaries-filter-business-invest");
  await app.waitFor("id:luminary-card-charlie-munger");
  for (let i = 0; i < 20 && app.shows("id:luminary-card-sam-altman"); i++) {
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(app.shows("id:luminary-card-sam-altman")).toBe(false);
  await app.press("id:luminaries-filter-all");
  await app.waitFor("id:luminary-card-sam-altman");

  // 3. Follow toggle updates button state cleanly
  await app.press("id:luminary-follow-sam-altman");
  await app.waitFor("id:luminaries-filter-followed");

  // 4. Open Sam Altman profile and inspect Firsthand vs Observer tabs
  await app.press("id:luminary-open-sam-altman");
  await app.waitFor("id:luminary-profile-view");
  await app.waitFor("id:luminary-item-sam-lex-419");
  await app.waitFor("id:luminary-open-alt-sam-lex-419-bilibili");
  expect(app.shows("id:luminary-item-sam-obs-1")).toBe(false);

  // Switch to Observer tab
  await app.press("id:luminary-tab-observer");
  await app.waitFor("id:luminary-item-sam-obs-1");
  for (let i = 0; i < 20 && app.shows("id:luminary-item-sam-lex-419"); i++) {
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(app.shows("id:luminary-item-sam-lex-419")).toBe(false);

  // 5. Add a manual link directly into Observer tab
  await app.press("id:luminary-profile-add-item-btn");
  await app.waitFor("id:luminary-add-item-dialog");
  await app.type("id:luminary-add-item-url", "https://example.com/altman-essay");
  await app.type("id:luminary-add-item-title", "深度解析：OpenAI 组织演变");
  await app.press("id:luminary-add-item-submit");
  await app.waitFor("text:深度解析：OpenAI 组织演变");

  // 6. Back to list & create custom person
  await app.press("id:luminary-back-btn");
  await app.waitFor("id:discover-luminaries-tab");
  await app.press("id:luminaries-add-person-btn");
  await app.waitFor("id:luminary-create-dialog");
  await app.type("id:luminary-create-name-input", "纳瓦尔");
  await app.type("id:luminary-create-name-en-input", "Naval Ravikant");
  await app.press("id:luminary-create-submit");
  await app.waitFor("id:luminary-profile-view");
  await app.waitFor("text:纳瓦尔");
  await app.waitFor("id:luminary-profile-delete-btn");
});
