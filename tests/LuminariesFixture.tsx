/**
 * [INPUT]: Renders DiscoverLuminariesTab and LuminaryProfileView with deterministic in-memory sipApi stubs.
 * [OUTPUT]: Isolated test fixture for Luminaries.test.tsx (zero disk/network side effects).
 * [POS]: Test fixture in tests/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Scroll, Text, View } from "nsh";
import { sipApi } from "../src/api/client";
import { DiscoverLuminariesTab } from "../src/components/DiscoverLuminariesTab";
import { LuminaryProfileView } from "../src/components/LuminaryProfileView";
import { activeChannel } from "../src/store/appStore";
import { followedLuminaries, luminariesList } from "../src/store/luminaries";
import type { LuminaryDetail, LuminaryItem, LuminarySummary } from "../src/types";
import { applySipUiLanguage } from "../src/utils/i18n";
import { applySipAppearance } from "../src/utils/tokens";

applySipAppearance();
applySipUiLanguage("zh-CN");
activeChannel.set({ mode: "discover", tab: "luminaries", label: "探索发现" });

const seedDetails: Record<string, LuminaryDetail> = {
  "sam-altman": {
    id: "sam-altman",
    slug: "sam-altman",
    name: "山姆·奥特曼",
    nameEn: "Sam Altman",
    aliases: ["Sam Altman", "山姆·奥特曼"],
    tagline: "OpenAI CEO · 通用人工智能时代的核心推手",
    domain: "ai-tech",
    status: "active",
    origin: "official",
    avatarUrl: null,
    bio: "前 Y Combinator 总裁、OpenAI 联合创始人兼 CEO。",
    signatureQuote: "复利与独立思考是少数能带来非线性回报的变量。",
    themes: ["AGI 路线图", "创业与杠杆"],
    timeline: [{ year: "2015", event: "联合创立 OpenAI" }],
    officialSources: [
      { label: "维基百科", platform: "wikipedia", url: "https://en.wikipedia.org/wiki/Sam_Altman" },
      { label: "@sama", platform: "x", url: "https://x.com/sama" },
      { label: "Sam Altman Blog", platform: "rss", url: "https://blog.samaltman.com/posts.atom" },
    ],
    dossier: {
      metrics: [
        { label: "代表机构", value: "OpenAI" },
        { label: "关键经历", value: "YC 前总裁" },
        { label: "核心议题", value: "AGI · 算力" },
        { label: "出生年份", value: "1985" },
      ],
      summary: [
        "山姆·奥特曼 19 岁从斯坦福辍学创业，2014 年接任 YC 总裁。",
        "2015 年联合创立 OpenAI，并于 2022 年底推出 ChatGPT。",
      ],
      mentalModels: [
        { title: "指数复利优先", desc: "站在非线性放大曲线上，而非线性出售工时。" },
        { title: "算力与能源底座", desc: "提前布局芯片、电力与核聚变基础设施。" },
      ],
      mermaidTitle: "山姆·奥特曼的复利路径",
      mermaidCode: 'flowchart LR\n  A["Loopt"] --> B["YC"] --> C["OpenAI"]',
      sourceUrl: "https://en.wikipedia.org/wiki/Sam_Altman",
      aiGenerated: false,
      updatedAt: 1,
    },
    books: [
      {
        title: "The Optimist",
        titleZh: "乐观主义者：山姆·奥特曼与 OpenAI",
        author: "Keach Hagey",
        year: 2025,
        relation: "about",
        blurb: "基于百余位亲历者访谈撰写的深度传记。",
        coverUrl: null,
        rating: 8.6,
        searchQuery: "The Optimist Sam Altman",
        source: "Open Library",
        detailUrl: null,
      },
    ],
    followed: false,
    followedAt: 0,
    cloudVersion: "2026.12.31-v1",
    syncedAt: 0,
    updatedAt: 1,
    items: [
      {
        id: "sam-lex-419",
        personId: "sam-altman",
        tab: "firsthand",
        mediaType: "video",
        platform: "youtube",
        title: "Lex Fridman #419",
        titleZh: "Lex Fridman #419：董事会风波与 AGI",
        url: "https://www.youtube.com/watch?v=jvqFAi7vkBc",
        altSources: [{ label: "B站中英字幕", platform: "bilibili", url: "https://www.bilibili.com/video/BV1RJ4m1b7wZ" }],
        authorOrHost: "Lex Fridman",
        publishedYear: 2024,
        publishedAt: 1,
        duration: "1h 55m",
        featured: true,
        whyWatch: "首次系统复盘 OpenAI 董事会危机。",
        takeaways: ["算力与电力是硬约束"],
        themes: ["AGI 路线图"],
        curationSource: "editorial",
        createdAt: 1,
      },
      {
        id: "sam-obs-1",
        personId: "sam-altman",
        tab: "observer",
        mediaType: "article",
        platform: "web",
        title: "Sam Altman Profile",
        titleZh: "深度观察：山姆·奥特曼人物档案",
        url: "https://en.wikipedia.org/wiki/Sam_Altman",
        altSources: [],
        authorOrHost: "Wikipedia",
        publishedYear: 2026,
        publishedAt: 1,
        duration: "15m 阅读",
        featured: false,
        whyWatch: "校准任职时间与履历。",
        takeaways: ["串联 YC 与 OpenAI 阶段"],
        themes: ["创业与杠杆"],
        curationSource: "editorial",
        createdAt: 1,
      },
    ],
  },
  "charlie-munger": {
    id: "charlie-munger",
    slug: "charlie-munger",
    name: "查理·芒格",
    nameEn: "Charlie Munger",
    aliases: ["Charlie Munger", "芒格"],
    tagline: "伯克希尔·哈撒韦前副主席 · 多元思维模型集大成者",
    domain: "business-invest",
    status: "classic",
    origin: "official",
    avatarUrl: null,
    bio: "巴菲特相伴半世纪的灵魂搭档。",
    signatureQuote: "反过来想，总是反过来想。",
    themes: ["多元思维模型"],
    timeline: [{ year: "1995", event: "发表《人类误判心理学》" }],
    officialSources: [],
    followed: false,
    followedAt: 0,
    cloudVersion: "2026.12.31-v1",
    syncedAt: 0,
    updatedAt: 1,
    items: [
      {
        id: "munger-misjudgment",
        personId: "charlie-munger",
        tab: "firsthand",
        mediaType: "video",
        platform: "youtube",
        title: "The Psychology of Human Misjudgement",
        titleZh: "哈佛演讲《人类误判心理学》",
        url: "https://www.youtube.com/watch?v=pqzcCfUglws",
        altSources: [],
        authorOrHost: "Harvard",
        publishedYear: 1995,
        publishedAt: 1,
        duration: "1h 15m",
        featured: true,
        whyWatch: "人类认知偏差领域经典总结。",
        takeaways: ["警惕多重心理倾向叠加"],
        themes: ["多元思维模型"],
        curationSource: "editorial",
        createdAt: 1,
      },
    ],
  },
};

function makeSummaries(): LuminarySummary[] {
  return Object.values(seedDetails).map((d) => ({
    id: d.id,
    slug: d.slug,
    name: d.name,
    nameEn: d.nameEn,
    aliases: d.aliases,
    tagline: d.tagline,
    domain: d.domain,
    status: d.status,
    origin: d.origin,
    avatarUrl: d.avatarUrl,
    signatureQuote: d.signatureQuote,
    themes: d.themes,
    followed: d.followed,
    followedAt: d.followedAt,
    firsthandCount: d.items.filter((i) => i.tab === "firsthand").length,
    observerCount: d.items.filter((i) => i.tab === "observer").length,
    featuredCount: d.items.filter((i) => i.featured).length,
    updatedAt: d.updatedAt,
  }));
}

Object.assign(sipApi, {
  listLuminaries: async () => ({
    people: makeSummaries(),
    cloudSyncedAt: 0,
    catalogVersion: "2026.12.31-v1",
  }),
  getLuminaryDetail: async (id: string) => ({
    person: { ...seedDetails[id], items: [...seedDetails[id].items] },
  }),
  setLuminaryFollow: async (id: string, followed: boolean) => {
    seedDetails[id].followed = followed;
    seedDetails[id].followedAt = followed ? Date.now() : 0;
    return { ok: true, id, followed, people: makeSummaries() };
  },
  createCustomLuminary: async (req: {
    name: string;
    nameEn?: string;
    tagline?: string;
    domain?: LuminaryDetail["domain"];
  }) => {
    const id = "custom-naval";
    seedDetails[id] = {
      id,
      slug: id,
      name: req.name,
      nameEn: req.nameEn ?? "",
      aliases: [req.name],
      tagline: req.tagline ?? "自定义追踪人物",
      domain: req.domain ?? "builders-thinkers",
      status: "active",
      origin: "custom",
      avatarUrl: null,
      bio: "由你创建的人物档案。",
      signatureQuote: null,
      themes: [],
      timeline: [],
      officialSources: [],
      followed: true,
      followedAt: Date.now(),
      cloudVersion: "",
      syncedAt: 0,
      updatedAt: Date.now(),
      items: [],
    };
    return {
      person: seedDetails[id],
      people: makeSummaries(),
      addedCount: 0,
      sources: {},
    };
  },
  addLuminaryItem: async (req: {
    personId: string;
    tab: LuminaryItem["tab"];
    mediaType: LuminaryItem["mediaType"];
    title: string;
    url: string;
    whyWatch?: string;
  }) => {
    const id = `user-item-${Date.now()}`;
    seedDetails[req.personId].items.unshift({
      id,
      personId: req.personId,
      tab: req.tab,
      mediaType: req.mediaType,
      platform: "web",
      title: req.title,
      titleZh: null,
      url: req.url,
      altSources: [],
      authorOrHost: null,
      publishedYear: 2026,
      publishedAt: Date.now(),
      duration: null,
      featured: false,
      whyWatch: req.whyWatch ?? null,
      takeaways: [],
      themes: [],
      curationSource: "user",
      createdAt: Date.now(),
    });
    return {
      ok: true,
      id,
      person: { ...seedDetails[req.personId], items: [...seedDetails[req.personId].items] },
      people: makeSummaries(),
    };
  },
  removeLuminaryItem: async (id: string) => {
    for (const d of Object.values(seedDetails)) {
      const idx = d.items.findIndex((i) => i.id === id);
      if (idx >= 0) {
        d.items.splice(idx, 1);
        return { ok: true, person: { ...d, items: [...d.items] }, people: makeSummaries() };
      }
    }
    throw new Error("not found");
  },
  refreshLuminary: async (id: string) => ({
    addedCount: 0,
    sources: { youtube: true },
    person: seedDetails[id],
    people: makeSummaries(),
  }),
  syncLuminariesCloud: async () => ({
    synced: false,
    fallback: true,
    people: makeSummaries(),
  }),
  getLuminaryLiveFeed: async (id: string) => ({
    personId: id,
    fetchedAt: Date.now(),
    xSignedIn: false,
    xHandle: "sama",
    xProfile: {
      handle: "sama",
      name: "Sam Altman",
      bio: "The mission of OpenAI is to ensure AGI benefits humanity.",
      followers: 6626424,
      tweets: 8101,
      avatarUrl: null,
      url: "https://x.com/sama",
    },
    xPosts: [],
    blogPosts: [
      {
        title: "The Gentle Singularity",
        url: "https://blog.samaltman.com/the-gentle-singularity",
        summary: "AI 时代正沿着指数曲线平稳展开。",
        publishedAt: 1749513600000,
        sourceName: "Sam Altman Blog",
      },
    ],
    blueskyPosts: [
      {
        text: "Interesting conversation on compute and energy.",
        authorName: "Alice",
        authorHandle: "alice.bsky.social",
        avatarUrl: null,
        url: "https://bsky.app/profile/alice.bsky.social/post/xyz",
        likes: 128,
        reposts: 19,
        createdAt: "2026-12-30T00:00:00Z",
      },
    ],
  }),
  getLuminaryBooks: async (id: string) => ({
    personId: id,
    fetchedAt: Date.now(),
    books: seedDetails[id]?.books ?? [],
  }),
  generateLuminaryWiki: async (id: string) => ({
    ok: true,
    aiGenerated: true,
    person: seedDetails[id],
  }),
});

export function LuminariesFixtureApp() {
  return (
    <View class="flex-1 bg-background">
      <If
        when={activeChannel().mode === "luminary"}
        else={
          <Scroll class="flex-1" contentClass="p-6">
            <DiscoverLuminariesTab />
          </Scroll>
        }
      >
        <LuminaryProfileView />
      </If>
      <View testID="fixture-followed-count" style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}>
        <Text>{String(followedLuminaries().length + luminariesList().length * 0)}</Text>
      </View>
    </View>
  );
}

mount(LuminariesFixtureApp);
