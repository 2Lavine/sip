/**
 * [INPUT]: depends on nsh primitives (computed, effect, Image, openUrl, signal, Text, View), DiscoverPrimitives (DiscoverFilterInput), SipButton, Icons, i18n, store/luminaries, appStore (subscribeSmart), LuminaryArchiveModal
 * [OUTPUT]: exports LuminaryArchiveMediaPanel — full-archive screening room with FTS5/CJK search, picks/all toggle, year pills, sort control, pagination, and deep-read / timestamped transcript modal launcher
 * [POS]: Tab 3 (全集访谈) body inside LuminaryProfileView when a person has archiveSources
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, openUrl, signal, Text, View } from "nsh";
import { subscribeSmart } from "../store/appStore";
import {
  fetchLuminaryArchiveContent,
  luminaryArchiveSyncingId,
  queryLuminaryArchiveEpisodes,
  syncLuminaryArchive,
} from "../store/luminaries";
import type {
  LuminaryArchiveContent,
  LuminaryArchiveEpisode,
  LuminaryArchiveSummary,
} from "../types";
import { t } from "../utils/i18n";
import { DiscoverFilterInput } from "./DiscoverPrimitives";
import { BookOpen, ExternalLink, FileText, Ico, Play, RefreshCw } from "./Icons";
import { LuminaryArchiveContentModal } from "./LuminaryArchiveModal";
import { SipButton } from "./SipButton";

const PAGE_SIZE = 24;

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${Math.max(1, m)}m`;
}

export function LuminaryArchiveMediaPanel(props: {
  personId: () => string;
  summary: () => LuminaryArchiveSummary | null;
}) {
  const searchQuery = signal("");
  const picksOnly = signal(false);
  const selectedYear = signal<number | null>(null);
  const sortMode = signal<"newest" | "oldest" | "longest">("newest");
  const episodes = signal<LuminaryArchiveEpisode[]>([]);
  const totalCount = signal(0);
  const loading = signal(false);
  const loadingMore = signal(false);

  const modalOpen = signal(false);
  const modalLoading = signal(false);
  const modalError = signal<string | null>(null);
  const modalContent = signal<LuminaryArchiveContent | null>(null);

  let reqSeq = 0;

  async function fetchPage(offset: number, append: boolean) {
    const pid = props.personId();
    if (!pid) return;
    const seq = ++reqSeq;
    if (append) loadingMore.set(true);
    else loading.set(true);
    try {
      const res = await queryLuminaryArchiveEpisodes({
        personId: pid,
        query: searchQuery().trim(),
        year: selectedYear(),
        picksOnly: picksOnly(),
        sort: sortMode(),
        offset,
        limit: PAGE_SIZE,
        translate: true,
      });
      if (seq !== reqSeq) return;
      totalCount.set(res.total);
      episodes.set(append ? [...episodes(), ...res.items] : res.items);
    } catch {
      if (seq === reqSeq && !append) {
        totalCount.set(0);
        episodes.set([]);
      }
    } finally {
      if (seq === reqSeq) {
        loading.set(false);
        loadingMore.set(false);
      }
    }
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const _pid = props.personId();
    const _q = searchQuery();
    const _p = picksOnly();
    const _y = selectedYear();
    const _s = sortMode();
    const _synced = props.summary()?.syncedAt ?? 0;
    if (!_pid) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void fetchPage(0, false);
    }, _q ? 220 : 0);
  });

  async function openContentModal(ep: LuminaryArchiveEpisode, mode: "deepread" | "transcript") {
    modalOpen.set(true);
    modalLoading.set(true);
    modalError.set(null);
    modalContent.set(null);
    try {
      const res = await fetchLuminaryArchiveContent(props.personId(), ep.id, mode);
      modalContent.set(res);
    } catch (e) {
      modalError.set(String((e as Error)?.message ?? e));
    } finally {
      modalLoading.set(false);
    }
  }

  const syncing = () => luminaryArchiveSyncingId() === props.personId();
  const yearOptions = computed(() => (props.summary()?.years ?? []).slice(0, 12));
  const hasMore = computed(() => episodes().length < totalCount());

  return (
    <View testID="luminary-archive-media-panel" class="gap-4 pt-1">
      {/* Search + Sync + Scope */}
      <View class="flex-row items-center gap-2.5 flex-wrap">
        <View class="flex-1 min-w-0" style={{ minWidth: 220 }}>
          <DiscoverFilterInput
            testID="luminary-archive-search"
            value={searchQuery}
            onChange={searchQuery.set}
            placeholder={t("luminaries.archiveSearchPlaceholder")}
          />
        </View>
        <View class="flex-row items-center gap-1.5">
          {([false, true] as const).map((isPick) => {
            const active = () => picksOnly() === isPick;
            return (
              <View
                testID={isPick ? "luminary-archive-picks-toggle" : "luminary-archive-all-toggle"}
                role="button"
                accessibilityState={{ selected: active() }}
                onPress={() => picksOnly.set(isPick)}
                style={{ cursor: "pointer", height: 28 }}
                class={
                  active()
                    ? "rounded-full bg-primary px-3 items-center justify-center active:opacity-75"
                    : "rounded-full border border-border bg-card px-3 items-center justify-center hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    active()
                      ? "text-[11.5px] font-medium text-primary-foreground"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {isPick ? t("luminaries.archivePicksOnly") : t("luminaries.archiveAllEpisodes")}
                </Text>
              </View>
            );
          })}
        </View>
        <SipButton
          testID="luminary-archive-sync-btn"
          size="xs"
          variant="secondary"
          icon={RefreshCw}
          label={() => t("luminaries.archiveSyncBtn")}
          loadingLabel={t("luminaries.archiveSyncing")}
          loading={syncing}
          onPress={() => void syncLuminaryArchive(props.personId(), true)}
        />
      </View>

      {/* Year pills + sort + count */}
      <View class="flex-row items-center justify-between gap-3 flex-wrap pb-1 border-b border-border/60">
        <View class="flex-row items-center gap-1 flex-wrap flex-1 min-w-0">
          <View
            role="button"
            onPress={() => selectedYear.set(null)}
            style={{ cursor: "pointer", height: 22 }}
            class={
              selectedYear() === null
                ? "rounded-full bg-sip-dot/15 px-2.5 items-center justify-center"
                : "rounded-full px-2.5 items-center justify-center hover:bg-accent"
            }
          >
            <Text
              class={
                selectedYear() === null
                  ? "text-[11px] font-semibold text-sip-accent"
                  : "text-[11px] text-muted-foreground"
              }
            >
              {t("luminaries.archiveAllYears")}
            </Text>
          </View>
          <Each of={yearOptions()}>
            {(yr) => {
              const active = () => selectedYear() === yr();
              return (
                <View
                  role="button"
                  onPress={() => selectedYear.set(active() ? null : yr())}
                  style={{ cursor: "pointer", height: 22 }}
                  class={
                    active()
                      ? "rounded-full bg-sip-dot/15 px-2 items-center justify-center"
                      : "rounded-full px-2 items-center justify-center hover:bg-accent"
                  }
                >
                  <Text
                    class={
                      active()
                        ? "text-[11px] font-semibold tabular-nums text-sip-accent"
                        : "text-[11px] tabular-nums text-muted-foreground"
                    }
                  >
                    {yr()}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View class="flex-row items-center gap-2">
          <Text class="text-[11.5px] tabular-nums text-muted-foreground">
            {totalCount()}
          </Text>
          {(["newest", "oldest", "longest"] as const).map((sm) => {
            const active = () => sortMode() === sm;
            return (
              <View
                role="button"
                onPress={() => sortMode.set(sm)}
                style={{ cursor: "pointer" }}
                class="px-1.5 py-0.5 active:opacity-70"
              >
                <Text
                  class={
                    active()
                      ? "text-[11.5px] font-semibold text-foreground"
                      : "text-[11.5px] text-muted-foreground hover:text-foreground"
                  }
                >
                  {t(
                    sm === "newest"
                      ? "luminaries.archiveSortNewest"
                      : sm === "oldest"
                        ? "luminaries.archiveSortOldest"
                        : "luminaries.archiveSortLongest",
                  )}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Episode List */}
      <If
        when={!loading() || episodes().length > 0}
        else={
          <View class="py-12 items-center">
            <Text class="text-[13px] text-muted-foreground">
              {syncing() ? t("luminaries.archiveSyncing") : "加载中…"}
            </Text>
          </View>
        }
      >
        <If
          when={episodes().length > 0}
          else={
            <View class="py-12 items-center gap-2">
              <Text class="text-[13px] text-muted-foreground">
                {syncing() ? t("luminaries.archiveSyncing") : t("luminaries.archiveNoResults")}
              </Text>
            </View>
          }
        >
          <View class="gap-1">
            <Each of={episodes()}>
              {(ep, idx) => (
                <View
                  testID={`luminary-archive-ep-${idx()}`}
                  class="flex-row items-start gap-4 py-3.5 border-b border-border/55"
                >
                  {/* 16:9 Thumbnail */}
                  <View
                    role="button"
                    onPress={() => void subscribeSmart(ep().url, "media", undefined, true)}
                    style={{ width: 148, height: 84, flexShrink: 0, cursor: "pointer" }}
                    class="rounded-xl overflow-hidden bg-muted items-center justify-center relative active:opacity-80"
                  >
                    <If
                      when={Boolean(ep().thumbnailUrl)}
                      else={<Ico icon={Play} size={18} class="text-muted-foreground" />}
                    >
                      <Image
                        src={ep().thumbnailUrl!}
                        style={{ width: 148, height: 84 }}
                        class="w-full h-full"
                      />
                    </If>
                    <If when={Boolean(formatDuration(ep().durationSec))}>
                      <View
                        style={{ position: "absolute", right: 6, bottom: 6 }}
                        class="rounded bg-black/70 px-1.5 py-0.5"
                      >
                        <Text class="text-[10px] font-medium tabular-nums text-white">
                          {formatDuration(ep().durationSec)}
                        </Text>
                      </View>
                    </If>
                  </View>

                  {/* Metadata & Actions */}
                  <View class="flex-1 min-w-0 gap-1.5">
                    <View class="flex-row items-center gap-1.5 flex-wrap">
                      <If when={ep().isPick}>
                        <View class="rounded-full bg-sip-dot/12 px-2 py-0.5">
                          <Text class="text-[10.5px] font-semibold text-sip-accent">精选</Text>
                        </View>
                      </If>
                      <If when={Boolean(ep().dateStr || ep().year)}>
                        <Text class="text-[11.5px] tabular-nums text-muted-foreground">
                          {ep().dateStr || String(ep().year)}
                        </Text>
                      </If>
                      <If when={Boolean(ep().channel)}>
                        <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                          · {ep().channel}
                        </Text>
                      </If>
                      <If when={Boolean(ep().kind)}>
                        <Text class="text-[11px] text-muted-foreground/80">· {ep().kind}</Text>
                      </If>
                    </View>

                    <Text
                      class="text-[15px] font-semibold text-foreground leading-snug line-clamp-2"
                      style={{ fontFamily: "LXGW WenKai" }}
                    >
                      {ep().titleZh || ep().title}
                    </Text>

                    <If when={Boolean(ep().titleZh && ep().titleZh !== ep().title)}>
                      <Text class="text-[12px] text-muted-foreground line-clamp-1">
                        {ep().title}
                      </Text>
                    </If>

                    <If when={Boolean(ep().pickWhyZh || ep().pickWhy)}>
                      <Text class="text-[12px] text-foreground/75 leading-relaxed line-clamp-2">
                        {ep().pickWhyZh || ep().pickWhy}
                      </Text>
                    </If>

                    <View class="flex-row items-center gap-2 pt-0.5 flex-wrap">
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={Play}
                        label={() => t("luminaries.archiveWatchVideo")}
                        onPress={() => void subscribeSmart(ep().url, "media", undefined, true)}
                      />
                      <If when={ep().hasDeepread}>
                        <SipButton
                          testID={`luminary-archive-deepread-${idx()}`}
                          size="xs"
                          variant="ghost"
                          icon={BookOpen}
                          label={() => t("luminaries.archiveReadDeepread")}
                          onPress={() => void openContentModal(ep(), "deepread")}
                        />
                      </If>
                      <If when={ep().hasTranscript}>
                        <SipButton
                          testID={`luminary-archive-transcript-${idx()}`}
                          size="xs"
                          variant="ghost"
                          icon={FileText}
                          label={() => t("luminaries.archiveReadTranscript")}
                          onPress={() => void openContentModal(ep(), "transcript")}
                        />
                      </If>
                      <View
                        role="button"
                        onPress={() => void openUrl(ep().url)}
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-1 px-1.5 py-1 hover:opacity-80 active:opacity-65"
                      >
                        <Ico icon={ExternalLink} size={12} class="text-muted-foreground" />
                      </View>
                    </View>
                  </View>
                </View>
              )}
            </Each>
          </View>

          <If when={hasMore()}>
            <View class="pt-4 items-center">
              <SipButton
                size="sm"
                variant="secondary"
                label={() =>
                  `${t("luminaries.archiveLoadMore")}（${episodes().length} / ${totalCount()}）`
                }
                loadingLabel="加载中…"
                loading={loadingMore}
                onPress={() => void fetchPage(episodes().length, true)}
              />
            </View>
          </If>
        </If>
      </If>

      <LuminaryArchiveContentModal
        open={modalOpen}
        loading={modalLoading}
        error={modalError}
        content={modalContent}
        onClose={() => modalOpen.set(false)}
      />
    </View>
  );
}
