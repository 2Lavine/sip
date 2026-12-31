/**
 * [INPUT]: depends on nsh primitives (computed, effect, openUrl, Scroll, signal, Text, View), appStore (activeChannel, openDiscoverPage, sidebarVisible), store/luminaries, LuminaryModals, SipButton, SipTooltip, Icons, i18n, tokens (SIP_ACCENT)
 * [OUTPUT]: exports LuminaryProfileView — full-width role-model dossier with head card, collapsible timeline, official sources strip, strict 2-tab switcher (本人一手 / 深度观察), featured picks, modality/theme filtering, multi-source playback/reading buttons, assistant bridge, refresh discovery, manual link add, and custom person delete
 * [POS]: Full-width Studio view rendered inside SipShell when activeChannel().mode === "luminary"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, openUrl, Scroll, signal, Text, View } from "nsh";
import { activeChannel, openDiscoverPage, sidebarVisible } from "../store/appStore";
import {
  activeLuminaryDetail,
  askAssistantAboutLuminary,
  fetchLuminaryDetail,
  luminaryDetailError,
  luminaryDetailLoading,
  luminaryFollowingId,
  luminaryOpeningItemKey,
  luminaryRefreshingId,
  luminaryRefreshNotice,
  luminarySubscribingSourceUrl,
  openLuminaryItemInSip,
  refreshLuminaryItems,
  removeLuminaryItem,
  subscribeLuminaryOfficialSource,
  toggleFollowLuminary,
} from "../store/luminaries";
import type { LuminaryItem, LuminaryMediaType, LuminaryTab } from "../types";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { chunkRows } from "./DiscoverPrimitives";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Feather,
  FileText,
  Globe,
  Headphones,
  Ico,
  Link2,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Tv,
  X,
} from "./Icons";
import { AddLuminaryItemDialog, DeleteLuminaryDialog, LuminaryAvatar } from "./LuminaryModals";
import { SipButton } from "./SipButton";
import { isMacPlatform, SipTooltip } from "./SipTooltip";

type MediaFilter = "all" | Exclude<LuminaryMediaType, "social">;

const MEDIA_FILTERS: { id: MediaFilter; labelKey: "luminaries.typeAll" | "luminaries.typeVideo" | "luminaries.typePodcast" | "luminaries.typeArticle" | "luminaries.typeBook" }[] = [
  { id: "all", labelKey: "luminaries.typeAll" },
  { id: "video", labelKey: "luminaries.typeVideo" },
  { id: "podcast", labelKey: "luminaries.typePodcast" },
  { id: "article", labelKey: "luminaries.typeArticle" },
  { id: "book", labelKey: "luminaries.typeBook" },
];

function mediaIcon(item: LuminaryItem) {
  switch (item.mediaType) {
    case "video": return Tv;
    case "podcast": return Headphones;
    case "book": return BookOpen;
    default: return FileText;
  }
}

function platformLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case "youtube": return "YouTube";
    case "bilibili": return "B站";
    case "ted": return "TED";
    case "podcast": return "播客";
    case "book": return "著作";
    case "x": return "X";
    default: return "网页";
  }
}

function sourceBadgeLabel(src: LuminaryItem["curationSource"]): string {
  switch (src) {
    case "auto": return t("luminaries.sourceAuto");
    case "user": return t("luminaries.sourceUser");
    default: return t("luminaries.sourceEditorial");
  }
}

function openActionLabel(item: LuminaryItem): string {
  if (item.mediaType === "book") return t("luminaries.openBook");
  if (item.mediaType === "video" || item.mediaType === "podcast") return t("luminaries.openMedia");
  return t("luminaries.openArticle");
}

function FeaturedItemCard(props: { item: LuminaryItem }) {
  const it = () => props.item;
  const busy = () => luminaryOpeningItemKey() === `${it().id}:${it().url}`;
  return (
    <View
      testID={`luminary-featured-${it().id}`}
      class="flex-1 min-w-0 rounded-2xl border border-border bg-card p-4 justify-between gap-3"
    >
      <View class="gap-1.5">
        <View class="flex-row items-center gap-1.5 flex-wrap">
          <Ico icon={mediaIcon(it())} size={13} class={SIP_ACCENT.text} />
          <Text class="text-[11px] font-medium text-sip-accent">{platformLabel(it().platform)}</Text>
          <If when={Boolean(it().duration)}>
            <Text class="text-[11px] text-muted-foreground">· {it().duration}</Text>
          </If>
          <If when={Boolean(it().publishedYear)}>
            <Text class="text-[11px] tabular-nums text-muted-foreground">· {it().publishedYear}</Text>
          </If>
        </View>
        <Text class="text-[14px] leading-[20px] font-semibold text-foreground line-clamp-2">
          {it().titleZh || it().title}
        </Text>
        <If when={Boolean(it().whyWatch)}>
          <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-2">
            {it().whyWatch}
          </Text>
        </If>
      </View>
      <View class="flex-row flex-wrap items-center gap-2">
        <SipButton
          size="xs"
          variant="primary"
          icon={it().mediaType === "book" ? BookOpen : it().mediaType === "article" ? FileText : Play}
          label={() => openActionLabel(it())}
          loadingLabel={t("luminaries.opening")}
          loading={busy}
          onPress={() => void openLuminaryItemInSip(it())}
        />
        <Each of={it().altSources ?? []}>
          {(alt) => {
            const altBusy = () => luminaryOpeningItemKey() === `${it().id}:${alt().url}`;
            return (
              <SipButton
                size="xs"
                variant="secondary"
                label={() => alt().label}
                loading={altBusy}
                onPress={() => void openLuminaryItemInSip(it(), alt().url, alt().platform)}
              />
            );
          }}
        </Each>
      </View>
    </View>
  );
}

function LuminaryItemRow(props: { item: LuminaryItem }) {
  const it = () => props.item;
  const busy = () => luminaryOpeningItemKey() === `${it().id}:${it().url}`;
  const showAltTitle = () => Boolean(it().titleZh) && it().titleZh !== it().title;

  return (
    <View
      testID={`luminary-item-${it().id}`}
      class="rounded-2xl border border-border bg-card p-4 gap-2.5 hover:border-foreground/15"
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 flex-wrap flex-1 min-w-0">
          <View class="flex-row items-center gap-1 rounded-md bg-muted/80 px-1.5 py-0.5">
            <Ico icon={mediaIcon(it())} size={12} class="text-muted-foreground" />
            <Text class="text-[11px] font-medium text-foreground/80">{platformLabel(it().platform)}</Text>
          </View>
          <If when={Boolean(it().authorOrHost)}>
            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{it().authorOrHost}</Text>
          </If>
          <If when={Boolean(it().publishedYear)}>
            <Text class="text-[11.5px] tabular-nums text-muted-foreground">{it().publishedYear}</Text>
          </If>
          <If when={Boolean(it().duration)}>
            <Text class="text-[11.5px] text-muted-foreground">· {it().duration}</Text>
          </If>
          <View class="rounded-full bg-background border border-border px-2 py-0.5">
            <Text class="text-[10.5px] text-muted-foreground">{sourceBadgeLabel(it().curationSource)}</Text>
          </View>
        </View>
        <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
          <View
            role="button"
            accessibilityLabel={t("luminaries.openExternal")}
            tooltip={<SipTooltip label={() => t("luminaries.openExternal")} />}
            onPress={() => void openUrl(it().url)}
            style={{ width: 26, height: 26, cursor: "pointer" }}
            class="rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
          </View>
          <View
            testID={`luminary-remove-item-${it().id}`}
            role="button"
            accessibilityLabel={it().curationSource === "editorial" ? t("luminaries.hideItem") : t("luminaries.removeItem")}
            tooltip={<SipTooltip label={() => it().curationSource === "editorial" ? t("luminaries.hideItem") : t("luminaries.removeItem")} />}
            onPress={() => void removeLuminaryItem(it())}
            style={{ width: 26, height: 26, cursor: "pointer" }}
            class="rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={13} class="text-muted-foreground" />
          </View>
        </View>
      </View>

      <View class="gap-0.5">
        <Text class="text-[14.5px] leading-[21px] font-semibold text-foreground">
          {it().titleZh || it().title}
        </Text>
        <If when={showAltTitle()}>
          <Text class="text-[12px] leading-[17px] text-muted-foreground line-clamp-1">
            {it().title}
          </Text>
        </If>
      </View>

      <If when={Boolean(it().whyWatch)}>
        <Text class="text-[12.5px] leading-[19px] text-foreground/80">
          {it().whyWatch}
        </Text>
      </If>

      <If when={(it().takeaways ?? []).length > 0}>
        <View class="rounded-xl bg-muted/45 px-3 py-2 gap-1">
          <Each of={it().takeaways}>
            {(pt) => (
              <Text class="text-[12px] leading-[18px] text-foreground/80">
                • {pt()}
              </Text>
            )}
          </Each>
        </View>
      </If>

      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID={`luminary-open-item-${it().id}`}
            size="sm"
            variant="secondary"
            icon={it().mediaType === "book" ? BookOpen : it().mediaType === "article" ? FileText : Play}
            label={() => openActionLabel(it())}
            loadingLabel={t("luminaries.opening")}
            loading={busy}
            onPress={() => void openLuminaryItemInSip(it())}
          />
          <Each of={it().altSources ?? []}>
            {(alt) => {
              const altBusy = () => luminaryOpeningItemKey() === `${it().id}:${alt().url}`;
              return (
                <SipButton
                  testID={`luminary-open-alt-${it().id}-${alt().platform}`}
                  size="sm"
                  variant="ghost"
                  label={() => alt().label}
                  loading={altBusy}
                  onPress={() => void openLuminaryItemInSip(it(), alt().url, alt().platform)}
                />
              );
            }}
          </Each>
        </View>
        <View class="flex-row items-center gap-1 flex-wrap">
          <Each of={(it().themes ?? []).slice(0, 3)}>
            {(th) => (
              <View class="rounded-md bg-background border border-border/70 px-1.5 py-0.5">
                <Text class="text-[10.5px] text-muted-foreground">{th()}</Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}

export function LuminaryProfileView() {
  const mac = isMacPlatform();
  const activeTab = signal<LuminaryTab>("firsthand");
  const mediaFilter = signal<MediaFilter>("all");
  const themeFilter = signal<string>("all");
  const timelineOpen = signal(false);
  const addItemOpen = signal(false);
  const deleteOpen = signal(false);

  const personId = computed(() => {
    const ch = activeChannel();
    return ch.mode === "luminary" ? ch.personId : "";
  });

  let lastPersonId = "";
  effect(() => {
    const id = personId();
    if (!id || id === lastPersonId) return;
    lastPersonId = id;
    queueMicrotask(() => {
      activeTab.set("firsthand");
      mediaFilter.set("all");
      themeFilter.set("all");
      timelineOpen.set(false);
      if (activeLuminaryDetail()?.id !== id) {
        void fetchLuminaryDetail(id);
      }
    });
  });

  const detail = () => {
    const d = activeLuminaryDetail();
    return d && d.id === personId() ? d : null;
  };

  const firsthandItems = computed(() => (detail()?.items ?? []).filter((it) => it.tab === "firsthand"));
  const observerItems = computed(() => (detail()?.items ?? []).filter((it) => it.tab === "observer"));
  const tabItems = computed(() => (activeTab() === "firsthand" ? firsthandItems() : observerItems()));

  const featuredPicks = computed(() =>
    activeTab() === "firsthand" && mediaFilter() === "all" && themeFilter() === "all"
      ? firsthandItems().filter((it) => it.featured).slice(0, 4)
      : [],
  );

  const filteredItems = computed(() => {
    const mf = mediaFilter();
    const tf = themeFilter();
    return tabItems().filter((it) => {
      if (mf !== "all" && it.mediaType !== mf) return false;
      if (tf !== "all" && !(it.themes ?? []).includes(tf)) return false;
      return true;
    });
  });

  const refreshBusy = () => Boolean(personId() && luminaryRefreshingId() === personId());
  const refreshNoticeText = () => {
    const n = luminaryRefreshNotice();
    return n && n.id === personId() ? n.text : null;
  };

  return (
    <View testID="luminary-profile-view" class="flex-1 min-w-0 bg-background">
      {/* Sticky top bar */}
      <View class="border-b border-border bg-background px-6 items-center">
        <View desktop={{ windowDrag: true }} style={{ height: mac ? 28 : 10 }} class="w-full" />
        <View class="w-full flex-row flex-wrap items-center justify-between gap-2.5 pb-2.5" style={{ maxWidth: 960 }}>
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            <If when={!sidebarVisible()}>
              <View
                role="button"
                accessibilityLabel={t("common.expandSidebar")}
                onPress={() => sidebarVisible.set(true)}
                style={{ width: 30, height: 30, cursor: "pointer" }}
                class="rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
              >
                <Ico icon={PanelLeftOpen} size={16} class="text-muted-foreground" />
              </View>
            </If>
            <View
              testID="luminary-back-btn"
              role="button"
              accessibilityLabel={t("luminaries.backToList")}
              onPress={() => openDiscoverPage("luminaries")}
              style={{ cursor: "pointer", height: 28 }}
              class="flex-row items-center gap-1 rounded-lg px-2 hover:bg-accent active:opacity-75"
            >
              <Ico icon={ArrowLeft} size={14} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-muted-foreground">{t("luminaries.backToList")}</Text>
            </View>
            <If when={Boolean(detail())}>
              <Text class="text-[14px] font-semibold text-foreground line-clamp-1">
                {detail()!.name}
              </Text>
            </If>
          </View>

          <If when={detail()}>
            {(d) => (
              <View class="flex-row flex-wrap items-center gap-1.5">
                <If when={Boolean(refreshNoticeText())}>
                  <Text class="text-[11.5px] text-sip-accent px-1">{refreshNoticeText()}</Text>
                </If>
                <SipButton
                  testID="luminary-profile-follow-btn"
                  size="sm"
                  variant={d().followed ? "secondary" : "primary"}
                  label={() => (d().followed ? `✓ ${t("luminaries.followed")}` : t("luminaries.follow"))}
                  loading={() => luminaryFollowingId() === d().id}
                  onPress={() => void toggleFollowLuminary(d().id)}
                />
                <SipButton
                  testID="luminary-profile-refresh-btn"
                  size="sm"
                  variant="secondary"
                  icon={RefreshCw}
                  label={() => t("luminaries.refresh")}
                  loadingLabel={t("luminaries.refreshing")}
                  loading={refreshBusy}
                  onPress={() => void refreshLuminaryItems(d().id)}
                />
                <SipButton
                  testID="luminary-profile-ask-btn"
                  size="sm"
                  variant="ghost"
                  icon={Feather}
                  label={() => t("luminaries.askAssistant")}
                  onPress={() => void askAssistantAboutLuminary(d())}
                />
                <SipButton
                  testID="luminary-profile-add-item-btn"
                  size="sm"
                  variant="ghost"
                  icon={Plus}
                  label={() => t("luminaries.addLink")}
                  onPress={() => addItemOpen.set(true)}
                />
                <If when={d().origin === "custom"}>
                  <View
                    testID="luminary-profile-delete-btn"
                    role="button"
                    accessibilityLabel={t("luminaries.deletePerson")}
                    tooltip={<SipTooltip label={() => t("luminaries.deletePerson")} />}
                    onPress={() => deleteOpen.set(true)}
                    style={{ width: 28, height: 28, cursor: "pointer" }}
                    class="rounded-lg items-center justify-center hover:bg-destructive/10 active:opacity-75"
                  >
                    <Ico icon={Trash2} size={14} class="text-muted-foreground" />
                  </View>
                </If>
              </View>
            )}
          </If>
        </View>
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="px-6 py-6 items-center">
        <View class="w-full gap-5" style={{ maxWidth: 960 }}>
          <If when={luminaryDetailLoading() && !detail()}>
            <View class="rounded-2xl border border-border bg-card p-10 items-center">
              <Text class="text-[13px] text-muted-foreground">{t("discover.catalogWorking")}</Text>
            </View>
          </If>

          <If when={luminaryDetailError() && !detail()}>
            <View class="rounded-2xl border border-border bg-card p-8 items-center gap-2">
              <Text class="text-[13px] text-muted-foreground">{luminaryDetailError()}</Text>
              <SipButton
                size="sm"
                variant="secondary"
                label={() => t("discover.catalogRetry")}
                onPress={() => void fetchLuminaryDetail(personId())}
              />
            </View>
          </If>

          <If when={detail()}>
            {(d) => (
              <>
                {/* Head Card */}
                <View class="rounded-2xl border border-border bg-card p-5 gap-4">
                  <View class="flex-row items-start gap-4">
                    <LuminaryAvatar id={d().id} name={d().name} avatarUrl={d().avatarUrl} size={64} />
                    <View class="flex-1 min-w-0 gap-1.5">
                      <View class="flex-row flex-wrap items-center gap-2">
                        <Text class="text-[22px] font-semibold text-foreground">{d().name}</Text>
                        <If when={d().nameEn && d().nameEn !== d().name}>
                          <Text class="text-[14px] text-muted-foreground">{d().nameEn}</Text>
                        </If>
                        <View class="rounded-full bg-muted px-2 py-0.5">
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {d().origin === "custom"
                              ? t("luminaries.statusCustom")
                              : d().status === "classic"
                                ? t("luminaries.statusClassic")
                                : t("luminaries.statusActive")}
                          </Text>
                        </View>
                      </View>
                      <Text class="text-[13.5px] font-medium text-foreground/85">{d().tagline}</Text>
                      <Text class="text-[13px] leading-[20px] text-muted-foreground">{d().bio}</Text>
                    </View>
                  </View>

                  <If when={Boolean(d().signatureQuote)}>
                    <View class="rounded-xl bg-muted/55 px-4 py-3">
                      <Text class="text-[13.5px] leading-[21px] font-medium text-foreground">
                        “{d().signatureQuote}”
                      </Text>
                    </View>
                  </If>

                  <If when={(d().officialSources ?? []).length > 0 || (d().timeline ?? []).length > 0}>
                    <View class="flex-row flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-border/60">
                      <View class="flex-row flex-wrap items-center gap-2">
                        <If when={(d().officialSources ?? []).length > 0}>
                          <Text class="text-[11.5px] text-muted-foreground">{t("luminaries.officialSources")}</Text>
                          <Each of={d().officialSources}>
                            {(src) => {
                              const subBusy = () => luminarySubscribingSourceUrl() === src().url;
                              return (
                                <View class="flex-row items-center gap-1 rounded-full border border-border bg-background pl-2.5 pr-1 py-0.5">
                                  <Ico icon={Globe} size={11} class="text-muted-foreground" />
                                  <View
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    onPress={() => void openUrl(src().url)}
                                  >
                                    <Text class="text-[11.5px] text-foreground/85 hover:underline">
                                      {src().label}
                                    </Text>
                                  </View>
                                  <SipButton
                                    size="xs"
                                    variant="ghost"
                                    label={() => t("luminaries.subscribe")}
                                    loading={subBusy}
                                    onPress={() => void subscribeLuminaryOfficialSource(src().url, src().platform, src().label)}
                                  />
                                </View>
                              );
                            }}
                          </Each>
                        </If>
                      </View>
                      <If when={(d().timeline ?? []).length > 0}>
                        <View
                          testID="luminary-timeline-toggle"
                          role="button"
                          onPress={() => timelineOpen.set(!timelineOpen())}
                          style={{ cursor: "pointer", height: 26 }}
                          class="flex-row items-center gap-1 rounded-lg px-2 hover:bg-accent active:opacity-75"
                        >
                          <Text class="text-[12px] text-muted-foreground">
                            {timelineOpen() ? t("luminaries.timelineHide") : t("luminaries.timelineShow")}
                          </Text>
                          <Ico icon={timelineOpen() ? ChevronUp : ChevronDown} size={13} class="text-muted-foreground" />
                        </View>
                      </If>
                    </View>
                  </If>

                  <If when={timelineOpen() && (d().timeline ?? []).length > 0}>
                    <View class="rounded-xl bg-muted/40 p-3.5 gap-2">
                      <Each of={d().timeline}>
                        {(node) => (
                          <View class="flex-row items-start gap-3">
                            <View class="rounded-md bg-background border border-border px-2 py-0.5" style={{ flexShrink: 0 }}>
                              <Text class="text-[11.5px] font-semibold tabular-nums text-foreground">
                                {node().year}
                              </Text>
                            </View>
                            <Text class="text-[12.5px] leading-[19px] text-foreground/85 flex-1 min-w-0">
                              {node().event}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                {/* Strict 2-tab switcher: Firsthand vs Observer */}
                <View class="flex-row gap-3">
                  {(["firsthand", "observer"] as const).map((tid) => {
                    const active = () => activeTab() === tid;
                    const count = () => (tid === "firsthand" ? firsthandItems().length : observerItems().length);
                    return (
                      <View
                        testID={`luminary-tab-${tid}`}
                        role="button"
                        accessibilityState={{ selected: active() }}
                        onPress={() => {
                          activeTab.set(tid);
                          mediaFilter.set("all");
                          themeFilter.set("all");
                        }}
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-1 rounded-2xl border border-sip-dot/30 bg-sip-dot/[0.06] px-4 py-3 gap-0.5 active:opacity-85"
                            : "flex-1 rounded-2xl border border-border bg-card px-4 py-3 gap-0.5 hover:bg-accent/50 active:opacity-85"
                        }
                      >
                        <View class="flex-row items-center gap-2">
                          <Text class={active() ? "text-[14.5px] font-semibold text-foreground" : "text-[14.5px] font-medium text-foreground/80"}>
                            {t(tid === "firsthand" ? "luminaries.tabFirsthand" : "luminaries.tabObserver")}
                          </Text>
                          <View class={active() ? "rounded-full bg-sip-dot/15 px-2 py-0.5" : "rounded-full bg-muted px-2 py-0.5"}>
                            <Text class={active() ? "text-[11px] font-semibold tabular-nums text-sip-accent" : "text-[11px] tabular-nums text-muted-foreground"}>
                              {count()}
                            </Text>
                          </View>
                        </View>
                        <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                          {t(tid === "firsthand" ? "luminaries.tabFirsthandHint" : "luminaries.tabObserverHint")}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                {/* Featured Start Here picks */}
                <If when={featuredPicks().length > 0}>
                  <View class="gap-2.5">
                    <Text class="text-[13.5px] font-semibold text-foreground">
                      {t("luminaries.featuredHeading")}
                    </Text>
                    <View class="gap-3">
                      <Each of={chunkRows(featuredPicks(), 2)}>
                        {(row) => (
                          <View class="flex-row gap-3">
                            <Each of={row()}>
                              {(it) => <FeaturedItemCard item={it()} />}
                            </Each>
                            <If when={row().length < 2}>
                              <View class="flex-1" />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                {/* Secondary Modality & Theme Filters */}
                <View class="flex-row flex-wrap items-center justify-between gap-2">
                  <View class="flex-row flex-wrap items-center gap-1.5">
                    <Each of={MEDIA_FILTERS}>
                      {(mf) => {
                        const active = () => mediaFilter() === mf().id;
                        return (
                          <View
                            testID={`luminary-type-${mf().id}`}
                            role="button"
                            accessibilityState={{ selected: active() }}
                            onPress={() => mediaFilter.set(mf().id)}
                            style={{ cursor: "pointer", height: 26 }}
                            class={
                              active()
                                ? "rounded-full bg-primary px-2.5 items-center justify-center active:opacity-75"
                                : "rounded-full border border-border bg-card px-2.5 items-center justify-center hover:bg-accent active:opacity-75"
                            }
                          >
                            <Text class={active() ? "text-[11.5px] font-medium text-primary-foreground" : "text-[11.5px] text-muted-foreground"}>
                              {t(mf().labelKey)}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                  <If when={(d().themes ?? []).length > 0}>
                    <View class="flex-row flex-wrap items-center gap-1">
                      <Each of={d().themes}>
                        {(th) => {
                          const active = () => themeFilter() === th();
                          return (
                            <View
                              role="button"
                              accessibilityState={{ selected: active() }}
                              onPress={() => themeFilter.set(active() ? "all" : th())}
                              style={{ cursor: "pointer", height: 24 }}
                              class={
                                active()
                                  ? "rounded-md bg-sip-dot/15 px-2 items-center justify-center active:opacity-75"
                                  : "rounded-md bg-muted/60 px-2 items-center justify-center hover:bg-muted active:opacity-75"
                              }
                            >
                              <Text class={active() ? "text-[11px] font-medium text-sip-accent" : "text-[11px] text-muted-foreground"}>
                                {th()}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>

                {/* Items List */}
                <If
                  when={filteredItems().length > 0}
                  else={
                    <View class="rounded-2xl border border-border bg-card p-8 items-center gap-2">
                      <Text class="text-[13.5px] font-medium text-foreground">{t("luminaries.itemsEmpty")}</Text>
                      <Text class="text-[12px] text-muted-foreground">{t("luminaries.itemsEmptyHint")}</Text>
                      <View class="flex-row items-center gap-2 pt-1">
                        <SipButton
                          size="sm"
                          variant="secondary"
                          icon={RefreshCw}
                          label={() => t("luminaries.refresh")}
                          loading={refreshBusy}
                          onPress={() => void refreshLuminaryItems(d().id)}
                        />
                        <SipButton
                          size="sm"
                          variant="ghost"
                          icon={Link2}
                          label={() => t("luminaries.addLink")}
                          onPress={() => addItemOpen.set(true)}
                        />
                      </View>
                    </View>
                  }
                >
                  <View class="gap-3 pb-8">
                    <Each of={filteredItems()}>
                      {(item) => <LuminaryItemRow item={item()} />}
                    </Each>
                  </View>
                </If>

                <AddLuminaryItemDialog
                  open={addItemOpen}
                  personId={d().id}
                  personName={d().name}
                  defaultTab={activeTab()}
                  onClose={() => addItemOpen.set(false)}
                />
                <DeleteLuminaryDialog
                  open={deleteOpen}
                  personId={d().id}
                  personName={d().name}
                  onClose={() => deleteOpen.set(false)}
                />
              </>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
