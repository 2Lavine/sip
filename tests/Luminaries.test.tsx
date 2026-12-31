/**
 * [INPUT]: LuminariesFixture.tsx with deterministic in-memory sipApi stubs.
 * [OUTPUT]: verifies 「人物」directory wall, domain filter, follow toggle, magazine masthead + fixed platform chips, 4 crisp underline tabs (人物百科 / 动态与文章 / 访谈与视频 / 相关书籍), FxEmbed + Blog RSS + Bluesky feed, screening room alt sources, book jacket card + 站内找书, and custom person creation
 * [POS]: Headless NSH UI test suite for 「人物（Luminaries V2）」
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("人物 V2：筛选领域、关注切换、四栏真 Tab（百科/动态/访谈/书籍）与自定义创建", async () => {
  using app = await open("./LuminariesFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(1200, 860);

  // 1. Directory renders renamed title 「人物」 and seeded people
  await app.waitFor("id:discover-luminaries-tab");
  await app.waitFor("text:人物");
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

  // 4. Open Sam Altman profile: verify masthead, fixed platform strip, default 人物百科 tab, and comprehensive 6-step 入坑必看
  await app.press("id:luminary-open-sam-altman");
  await app.waitFor("id:luminary-profile-view");
  await app.waitFor("id:luminary-official-sources");
  await app.waitFor("text:维基百科");
  await app.waitFor("text:@sama");
  await app.waitFor("id:luminary-panel-wiki");
  await app.waitFor("text:可读版人物志");
  await app.waitFor("text:指数复利优先");
  await app.waitFor("id:luminary-starter-guide");
  await app.waitFor("id:luminary-starter-item-0");
  await app.waitFor("id:luminary-starter-item-5");

  // 5. Switch to 动态与文章 tab: bilingual X tweet + Blog RSS + Bluesky mention + toggle
  await app.press("id:luminary-tab-feed");
  await app.waitFor("id:luminary-panel-feed");
  await app.waitFor("text:663万 关注者");
  await app.waitFor("text:模型翻译");
  await app.waitFor("text:这是人工智能发展的紧迫时刻。");
  await app.waitFor("text:This is an urgent moment for AI.");
  await app.waitFor("text:温和奇点");
  await app.waitFor("text:The Gentle Singularity");
  await app.waitFor("text:关于算力与能源的精彩对谈。");
  await app.press("id:luminary-feed-bilingual-toggle");
  await app.waitFor("text:仅原文");
  await app.press("id:luminary-feed-bilingual-toggle");
  await app.waitFor("text:双语对照");

  // 6. Switch to 访谈与视频 tab: screening room with cover thumbnail, clean bullets, and Bilibili alt source
  await app.press("id:luminary-tab-media");
  await app.waitFor("id:luminary-panel-media");
  await app.waitFor("id:luminary-item-sam-lex-419");
  await app.waitFor("id:luminary-media-thumb-sam-lex-419");
  await app.waitFor("text:算力与电力是硬约束");
  await app.waitFor("id:luminary-open-alt-sam-lex-419-bilibili");

  // 7. Switch to 相关书籍 tab: book jacket card + one-click 站内找书 (no unrelated books)
  await app.press("id:luminary-tab-books");
  await app.waitFor("id:luminary-panel-books");
  await app.waitFor("id:luminary-book-card-0");
  await app.waitFor("text:乐观主义者：山姆·奥特曼与 OpenAI");
  expect(app.shows("text:我看见的世界")).toBe(false);
  await app.waitFor("id:luminary-book-search-0");

  // 8. Back to list & create custom person
  await app.press("id:luminary-back-btn");
  await app.waitFor("id:discover-luminaries-tab");
  await app.press("id:luminaries-add-person-btn");
  await app.waitFor("id:luminary-create-dialog");
  await app.type("id:luminary-create-name-input", "纳瓦尔");
  await app.type("id:luminary-create-name-en-input", "Naval Ravikant");
  await app.press("id:luminary-create-submit");
  await app.waitFor("id:luminary-profile-view");
  await app.waitFor("text:纳瓦尔");
  await app.waitFor("id:luminary-more-btn");
});
