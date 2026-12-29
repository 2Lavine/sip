/**
 * [INPUT]: ArticleReader、内存文章和可延迟的翻译接口。
 * [OUTPUT]: 显示待播原句和状态。模拟末句结束。预览文章隐藏测试控件。记录请求段数，模拟第 48 段漏译、重复原文和切换文章。
 * [POS]: Bilingual.test.ts 驱动真实阅读器。所有内容均为合成数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { ArticleReader } from "../src/components/ArticleReader";
import { GlobalMiniPlayer } from "../src/components/GlobalMiniPlayer";
import { sipTts } from "../src/utils/ttsController";
import { activeArticle, articleVersion, sipSettings, unifiedSettings } from "../src/store/appStore";
import { clearPrefetchCache, mergePrefetchedBilingual } from "../src/utils/articlePrefetch";
import type { RssArticle } from "../src/types";

function article(id: string, size: number): RssArticle {
  const texts = Array.from({ length: size }, (_, i) => "<p>Read chapter " + (i + 1) + " about rivers.</p>");
  return {
    id, title: "A walk along the river", origin: "personal", sourceId: "fixture", sourceName: "试读",
    contentHtml: texts.join("") + texts[0], link: "https://example.org/" + id, summary: "",
    publishedTs: 0, isRead: true, isBookmarked: false, hasRewrite: false, hasTranslation: false,
  };
}

const long = article("long", 97);
const short = article("short", 1);
const delayed = article("delayed", 68);
const partial: RssArticle = {
  id: "partial",
  title: "Partial translation fixture",
  origin: "personal",
  sourceId: "fixture",
  sourceName: "试读",
  contentHtml: "<p>First translated paragraph about rivers.</p><p>Second missing paragraph about clouds.</p>",
  link: "https://example.org/partial",
  summary: "",
  publishedTs: 0,
  isRead: true,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
};
const example = [
  ["The river is quiet just before sunrise.", "日出前，河面很平静。"],
  ["A row of small boats drifts in the morning mist.", "几艘小船在晨雾里漂着。"],
  ["Across the water, the first train of the day crosses the bridge.", "河对岸，今天的第一班列车驶过大桥。"],
];
const preview = {
  ...short, id: "preview", title: "A morning by the river", titleZh: "河畔的清晨",
  contentHtml: example.map(([line]) => "<p>" + line + "</p>").join(""),
};
const requests = signal<string[]>([]);
let finish: (() => void) | undefined;
let missed = false;
clearPrefetchCache();
mergePrefetchedBilingual("preview", Object.fromEntries(example));
mergePrefetchedBilingual("partial", {
  "First translated paragraph about rivers.": "第一段关于河流的译文。",
});
articleVersion.set("original");
unifiedSettings.set({ sip:sipSettings(), subcast:{sipSpeechSide:"orig"}, ttsPresets:[], providers:[], asrPresets:[], localModels:[] });
sipApi.saveSettings = async patch => ({ ...unifiedSettings()!, ...patch });
sipApi.synthesizeBookTts = () => new Promise<never>(()=>{});
sipApi.getArticleArchiveStatus = async () => ({ archived: false, bytes: 0 });
sipApi.getAmbientConnections = async () => ({ connections: [] });
sipApi.translateBilingualParagraphs = async (batch) => {
  const id = activeArticle()?.id;
  requests.update((prev) => [...prev, id + "/" + batch.length]);
  if (id === "delayed") await new Promise<void>((resolve) => { finish = resolve; });
  if (id === "partial") {
    return { translations: batch.map(() => null), engine: "mock" };
  }
  const translations = batch.map((text) => {
    const number = text.match(/\d+/)?.[0];
    if (id === "long" && number === "48" && !missed) {
      missed = true;
      return null;
    }
    return "河流篇第 " + number + " 章";
  });
  return { translations, engine: "mock" };
};
activeArticle.set(long);

mount(() => (
  <Window id="main" title="分批翻译" defaultSize={{ width: 1200, height: 800 }}>
    <View class="flex-1">
      <If when={activeArticle()?.id !== "preview"}>
        <View class="flex-row gap-4">
          <View testID="preview" onPress={() => activeArticle.set(preview)}><Text>预览</Text></View>
          <View testID="long" onPress={() => activeArticle.set(long)}><Text>长文</Text></View>
          <View testID="short" onPress={() => activeArticle.set(short)}><Text>短文</Text></View>
          <View testID="delayed" onPress={() => activeArticle.set(delayed)}><Text>慢响应</Text></View>
          <View testID="partial" onPress={() => activeArticle.set(partial)}><Text>部分</Text></View>
          <View testID="finish" onPress={() => finish?.()}><Text>完成</Text></View>
          <View testID="finish-reading" onPress={() => {
            sipTts.index.set(sipTts.items().length);
            sipTts.state.set("ended");
          }}><Text>读完</Text></View>
          <Text>{"请求 " + requests().join(",") + " 完毕"}</Text>
        </View>
        <Text>{"朗读状态 " + sipTts.state()}</Text>
        <Text>{"待播 " + (sipTts.items()[sipTts.index()]?.text ?? "")}</Text>
      </If>
      <ArticleReader />
      <GlobalMiniPlayer walking={() => false} />
    </View>
  </Window>
));
