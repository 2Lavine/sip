/**
 * [INPUT]: 依赖 DiscoverArtwork 专题头图、createTedOverview 返回结构、SocialSearchPerson、SipArt/SipTooltip 与字体/动效令牌。
 * [OUTPUT]: 导出 DiscoverTopicGallery，渲染三栏编辑专题画廊（TED 最新演讲 / X Readwise 高被引榜 / Pinterest 灵感画板）。
 * [POS]: 探索发现首页专题聚合层；宽度 < 820 时堆叠为单列，showSocial 为 false 时仅全宽展示 TED 卡片。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Canvas, Image, signal, Text, View } from "nsh";
import type { SocialSearchPerson } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { formatDuration } from "../utils/format";
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { DISCOVER_TOPIC_IMAGES } from "./DiscoverArtwork";
import { DiscoverMonogram, DiscoverNoticeBar } from "./DiscoverPrimitives";
import type { createTedOverview } from "./DiscoverTedOverview";
import { Check, ChevronRight, Ico, Plus, Tv } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const PINTEREST_CHIPS = [
  "编辑部排版",
  "极简界面",
  "书房美学",
  "海报配色",
  "工业设计",
  "水粉插画",
] as const;

export interface DiscoverTopicGalleryProps {
  tedOverview: ReturnType<typeof createTedOverview>;
  onBrowseTed: () => void;
  onPreviewTed: (input: string, title: string) => void;
  showSocial: () => boolean;
  readwiseItems: () => SocialSearchPerson[];
  readwiseTotal: () => number;
  isSubscribed: (item: SocialSearchPerson) => boolean;
  isBusy: (url: string) => boolean;
  onSubscribeCreator: (item: SocialSearchPerson) => void;
  onPreviewCreator: (item: SocialSearchPerson) => void;
  onBrowseReadwise: () => void;
  onOpenPinterest: (query?: string) => void;
}

function TopicCardHeader(props: {
  image: typeof DISCOVER_TOPIC_IMAGES.ted;
  title: string;
  subtitle: string;
  serifFont: string;
}) {
  return (
    <View class="relative overflow-hidden bg-muted" style={{ height: 118 }}>
      <Image
        src={props.image}
        fadeDuration={0}
        class="absolute inset-0"
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
      <Canvas
        class="absolute inset-0"
        style={{ width: "100%", height: "100%", pointerEvents: "none" }}
        draw={(c, bounds) => {
          const g = c.createLinearGradient(0, 0, 0, bounds.height);
          g.addColorStop(0, "rgba(18,16,14,0.04)");
          g.addColorStop(0.45, "rgba(18,16,14,0.28)");
          g.addColorStop(1, "rgba(18,16,14,0.82)");
          c.fillStyle = g;
          c.fillRect(0, 0, bounds.width, bounds.height);
        }}
      />
      <View class="absolute left-4 right-4 bottom-3 gap-0.5">
        <Text
          class="text-[17px] font-bold text-white line-clamp-1"
          style={{ fontFamily: props.serifFont }}
        >
          {props.title}
        </Text>
        <Text
          class="text-[11.5px] line-clamp-1"
          style={{ color: "rgba(255,255,255,0.82)" }}
        >
          {props.subtitle}
        </Text>
      </View>
    </View>
  );
}

function TopicCardFooter(props: {
  label: string;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <View class="px-3.5 py-2.5 border-t border-border/70">
      <View
        testID={props.testID}
        role="button"
        accessibilityLabel={props.label}
        onPress={props.onPress}
        activeStyle={sipPressStyle(false, 0.99)}
        style={{ cursor: "pointer", ...sipButtonTransition() }}
        class="flex-row items-center justify-between rounded-lg px-2 py-1.5 hover:bg-accent"
      >
        <Text class="text-[12.5px] font-medium text-foreground">
          {props.label}
        </Text>
        <Ico icon={ChevronRight} size={14} class="text-muted-foreground" />
      </View>
    </View>
  );
}

function formatHandle(handle: string): string {
  const clean = (handle ?? "").trim();
  if (!clean) return "";
  return clean.startsWith("@") ? clean : `@${clean}`;
}

export function DiscoverTopicGallery(props: DiscoverTopicGalleryProps) {
  const width = signal(990);
  const serifFont = resolveFontFamily("Noto Serif SC");
  const threeCol = () => props.showSocial() && width() >= 820;

  void props.tedOverview.load("idle");

  return (
    <View
      testID="discover-topic-gallery"
      onLayout={(e) => {
        const w = e.bounds.size.width;
        if (w > 0) width.set(Math.floor(w));
      }}
      class={threeCol() ? "flex-row gap-4 items-stretch" : "flex-col gap-4"}
    >
      {/* Card 1: TED Talks */}
      <View
        testID="discover-topic-ted"
        class="flex-col justify-between overflow-hidden rounded-2xl border border-border bg-card min-w-0"
        style={{
          flex: threeCol() ? 1 : undefined,
          borderCurve: "continuous",
        }}
      >
        <View class="flex-1 flex-col">
          <TopicCardHeader
            image={DISCOVER_TOPIC_IMAGES.ted}
            title="TED 最新演讲"
            subtitle="官方双语字幕 · 思想现场"
            serifFont={serifFont}
          />
          <View class="p-3.5 gap-1.5 flex-1">
            <If
              when={props.tedOverview.phase() === "failed"}
              else={
                <If
                  when={props.tedOverview.talks().length > 0}
                  else={
                    <View class="gap-2 py-2">
                      {[0, 1, 2].map(() => (
                        <View class="h-12 rounded-xl bg-muted/60" />
                      ))}
                    </View>
                  }
                >
                  <Each of={props.tedOverview.talks().slice(0, 3)}>
                    {(talk) => (
                      <View
                        testID={`discover-ted-card-${talk().slug}`}
                        role="button"
                        accessibilityLabel={talk().title}
                        onPress={() =>
                          props.onPreviewTed(talk().feedUrl, talk().title)
                        }
                        activeStyle={sipPressStyle(false, 0.99)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-start gap-2.5 rounded-xl px-2 py-2 hover:bg-accent"
                      >
                        <View class="w-7 h-7 mt-0.5 rounded-lg bg-muted items-center justify-center shrink-0">
                          <Ico
                            icon={Tv}
                            size={13}
                            class="text-muted-foreground"
                          />
                        </View>
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="line-clamp-2 text-[12.5px] font-semibold leading-[17px] text-foreground">
                            {talk().title}
                          </Text>
                          <View class="flex-row items-center gap-1 min-w-0">
                            <Text class="min-w-0 shrink line-clamp-1 text-[11px] text-muted-foreground">
                              {talk().author}
                            </Text>
                            <If when={Boolean(talk().duration)}>
                              <Text class="shrink-0 text-[11px] text-muted-foreground">
                                {`· ${formatDuration(talk().duration!)}`}
                              </Text>
                            </If>
                            <If when={talk().hasSubtitles === true}>
                              <Text class="shrink-0 text-[10.5px] font-medium text-[#C82317] dark:text-[#FF7B72]">
                                官方字幕
                              </Text>
                            </If>
                          </View>
                        </View>
                      </View>
                    )}
                  </Each>
                </If>
              }
            >
              <DiscoverNoticeBar
                message="TED 演讲暂未加载成功"
                actionLabel="重试"
                actionTestID="discover-ted-retry"
                onAction={() => void props.tedOverview.load("failed")}
              />
            </If>
          </View>
        </View>
        <TopicCardFooter
          label="浏览全部 TED"
          onPress={props.onBrowseTed}
        />
      </View>

      {/* Social cards: X Readwise & Pinterest */}
      <If when={props.showSocial()}>
        {/* Card 2: X Readwise */}
        <View
          testID="discover-topic-x"
          class="flex-col justify-between overflow-hidden rounded-2xl border border-border bg-card min-w-0"
          style={{
            flex: threeCol() ? 1 : undefined,
            borderCurve: "continuous",
          }}
        >
          <View class="flex-1 flex-col">
            <TopicCardHeader
              image={DISCOVER_TOPIC_IMAGES.x}
              title="X 最值得关注"
              subtitle="Readwise 高被引榜"
              serifFont={serifFont}
            />
            <View class="p-3.5 gap-1 flex-1">
              <If
                when={props.readwiseItems().length > 0}
                else={
                  <View class="py-6 items-center justify-center">
                    <Text class="text-[12px] text-muted-foreground">
                      暂无可展示的榜单作者
                    </Text>
                  </View>
                }
              >
                <Each of={props.readwiseItems().slice(0, 4)}>
                  {(item) => {
                    const sub = () => props.isSubscribed(item());
                    const busy = () => props.isBusy(item().inputUrl);
                    return (
                      <View class="flex-row items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-accent">
                        <View
                          role="button"
                          accessibilityLabel={item().name}
                          onPress={() => props.onPreviewCreator(item())}
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 flex-row items-center gap-2.5 active:opacity-75"
                        >
                          <If
                            when={Boolean(item().avatar)}
                            else={
                              <DiscoverMonogram
                                name={item().name}
                                size={32}
                                rounded="full"
                              />
                            }
                          >
                            <Image
                              src={item().avatar!}
                              class="rounded-full bg-muted object-cover border border-border/60 shrink-0"
                              style={{ width: 32, height: 32 }}
                            />
                          </If>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <View class="flex-row items-center gap-1 min-w-0">
                              <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1 shrink">
                                {item().name}
                              </Text>
                              <If when={Boolean(item().handle)}>
                                <Text class="text-[11px] text-muted-foreground line-clamp-1 shrink">
                                  {formatHandle(item().handle)}
                                </Text>
                              </If>
                            </View>
                            <If when={Boolean(item().bio)}>
                              <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                {item().bio}
                              </Text>
                            </If>
                          </View>
                        </View>

                        <View
                          role="button"
                          accessibilityLabel={
                            busy()
                              ? "订阅中"
                              : sub()
                                ? `已订阅 ${item().name}`
                                : `订阅 ${item().name}`
                          }
                          accessibilityState={{
                            selected: sub(),
                            busy: busy(),
                          }}
                          tooltip={
                            <SipTooltip label={sub() ? "已订阅" : "订阅"} />
                          }
                          onPress={() => {
                            if (!busy()) props.onSubscribeCreator(item());
                          }}
                          style={{
                            cursor: busy() ? "default" : "pointer",
                            ...sipButtonTransition(),
                          }}
                          class={`w-7 h-7 shrink-0 items-center justify-center rounded-full active:opacity-70 ${
                            sub()
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              : "bg-muted hover:bg-foreground/10 text-foreground"
                          }`}
                        >
                          <If
                            when={busy()}
                            else={
                              <Ico
                                icon={sub() ? Check : Plus}
                                size={13}
                                strokeWidth={2.2}
                                class={
                                  sub()
                                    ? "text-emerald-700 dark:text-emerald-300"
                                    : "text-foreground"
                                }
                              />
                            }
                          >
                            <SipSpinner size={12} />
                          </If>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </View>
          </View>
          <TopicCardFooter
            testID="discover-open-readwise-btn"
            label={`完整榜单 (${props.readwiseTotal()})`}
            onPress={props.onBrowseReadwise}
          />
        </View>

        {/* Card 3: Pinterest Inspiration Boards */}
        <View
          testID="discover-topic-pinterest"
          class="flex-col justify-between overflow-hidden rounded-2xl border border-border bg-card min-w-0"
          style={{
            flex: threeCol() ? 1 : undefined,
            borderCurve: "continuous",
          }}
        >
          <View class="flex-1 flex-col">
            <TopicCardHeader
              image={DISCOVER_TOPIC_IMAGES.pinterest}
              title="Pinterest 灵感画板"
              subtitle="设计 · 排版 · 色彩参考"
              serifFont={serifFont}
            />
            <View class="p-4 gap-3.5 flex-1">
              <Text class="text-[12.5px] leading-[19px] text-muted-foreground line-clamp-2">
                按主题检索图片、作者与画板，一键订阅喜欢的视觉灵感来源。
              </Text>
              <View class="flex-row flex-wrap gap-2">
                {PINTEREST_CHIPS.map((chip) => (
                  <View
                    role="button"
                    accessibilityLabel={chip}
                    onPress={() => props.onOpenPinterest(chip)}
                    activeStyle={sipPressStyle(false, 0.97)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class="rounded-full bg-muted px-3 py-1.5 hover:bg-accent"
                  >
                    <Text class="text-[12px] font-medium text-foreground">
                      {chip}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          </View>
          <TopicCardFooter
            label="进入图库"
            onPress={() => props.onOpenPinterest()}
          />
        </View>
      </If>
    </View>
  );
}
