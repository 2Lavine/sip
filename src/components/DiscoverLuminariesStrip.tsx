/**
 * [INPUT]: depends on nsh primitives (computed, effect, signal, Text, View), store/luminaries, LuminaryAvatar (LuminaryModals), SipButton, Icons, i18n, types (LuminarySummary)
 * [OUTPUT]: exports sortLuminariesArchiveFirst and DiscoverLuminariesStrip — compact 3-card (1-col narrow) role-model strip prioritizing archive-backed people, with shuffle pagination, independent follow button, and no status badges
 * [POS]: Editorial luminaries showcase strip rendered inside Discover overview and sorting helper reused by DiscoverLuminariesTab
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import {
  loadLuminaries,
  luminariesList,
  luminariesLoaded,
  luminariesLoading,
  luminaryFollowingId,
  openLuminaryProfile,
  toggleFollowLuminary,
} from "../store/luminaries";
import type { LuminarySummary } from "../types";
import { t } from "../utils/i18n";
import { RefreshCw } from "./Icons";
import { LuminaryAvatar } from "./LuminaryModals";
import { SipButton } from "./SipButton";

/**
 * Sort luminaries so Archive Pack entries come first (ordered by episode count desc),
 * followed by remaining entries preserving their original relative order.
 */
export function sortLuminariesArchiveFirst(list: LuminarySummary[]): LuminarySummary[] {
  return list
    .map((person, index) => ({ person, index }))
    .sort((a, b) => {
      const aArch = a.person.hasArchive ? 1 : 0;
      const bArch = b.person.hasArchive ? 1 : 0;
      if (aArch !== bArch) return bArch - aArch;
      if (aArch === 1) {
        const diff = (b.person.archiveEpisodeCount ?? 0) - (a.person.archiveEpisodeCount ?? 0);
        if (diff !== 0) return diff;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.person);
}

const PAGE_SIZE = 3;

function StripLuminaryCard(props: { person: LuminarySummary }) {
  const p = () => props.person;
  const isBusy = () => luminaryFollowingId() === p().id;

  return (
    <View
      testID={`discover-luminary-strip-card-${p().id}`}
      class="flex-1 min-w-0"
      style={{ position: "relative" }}
    >
      <View
        testID={`discover-luminary-strip-open-${p().id}`}
        role="button"
        accessibilityLabel={p().name}
        onPress={() => void openLuminaryProfile(p().id, p().name)}
        style={{ cursor: "pointer" }}
        class="flex-1 rounded-2xl border border-border/80 bg-card p-4 gap-3 hover:border-foreground/25 hover:bg-muted/20 active:opacity-85 justify-between"
      >
        <View class="gap-2.5">
          <View class="flex-row items-center gap-3 min-w-0" style={{ paddingRight: 72 }}>
            <View class="rounded-full border border-border/75 p-0.5 bg-background" style={{ flexShrink: 0 }}>
              <LuminaryAvatar
                id={p().id}
                name={p().name}
                avatarUrl={p().avatarUrl}
                size={48}
              />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row items-center gap-1.5 flex-wrap">
                <Text class="text-[16px] leading-[21px] font-semibold text-foreground line-clamp-1">
                  {p().name}
                </Text>
                <If when={Boolean(p().hasArchive)}>
                  <View class="rounded-full bg-sip-dot/12 px-2 py-0.5">
                    <Text class="text-[10px] font-semibold tabular-nums text-sip-accent">
                      {p().archiveEpisodeCount && p().archiveEpisodeCount! > 0
                        ? `访谈全集 · ${p().archiveEpisodeCount} 期`
                        : "访谈全集"}
                    </Text>
                  </View>
                </If>
              </View>
              <If when={Boolean(p().nameEn) && p().nameEn !== p().name}>
                <Text class="text-[11.5px] leading-[15px] text-muted-foreground line-clamp-1">
                  {p().nameEn}
                </Text>
              </If>
            </View>
          </View>

          <Text class="text-[12.5px] leading-[18px] font-medium text-foreground/88 line-clamp-1">
            {p().tagline}
          </Text>

          <If when={Boolean(p().signatureQuote)}>
            <View class="rounded-xl bg-muted/35 px-3 py-2.5">
              <Text class="text-[12px] leading-[18px] text-foreground/72 line-clamp-2">
                “{p().signatureQuote}”
              </Text>
            </View>
          </If>
        </View>

        <View class="flex-row items-center justify-between gap-2 pt-2.5 border-t border-border/55">
          <Text class="text-[11px] tabular-nums text-muted-foreground">
            {t("luminaries.counts", {
              firsthand: String(p().firsthandCount),
              observer: String(p().observerCount),
            })}
          </Text>
          <View class="flex-row items-center gap-1.5 flex-wrap">
            <Each of={(p().themes ?? []).slice(0, 2)}>
              {(theme) => (
                <View class="rounded-full bg-muted/75 px-2 py-0.5">
                  <Text class="text-[10.5px] font-medium text-muted-foreground line-clamp-1">
                    {theme()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </View>

      <View
        testID={`discover-luminary-strip-follow-${p().id}`}
        onPress={() => {
          if (!isBusy()) void toggleFollowLuminary(p().id);
        }}
        role="button"
        accessibilityLabel={p().followed ? t("luminaries.followed") : t("luminaries.follow")}
        accessibilityState={{ selected: p().followed }}
        style={{ position: "absolute", top: 16, right: 16, cursor: "pointer", height: 26, flexShrink: 0 }}
        class={
          p().followed
            ? "flex-row items-center gap-1 rounded-full bg-sip-dot/12 border border-sip-dot/28 px-2.5 hover:bg-sip-dot/18 active:opacity-75"
            : "flex-row items-center gap-1 rounded-full bg-background border border-border px-2.5 hover:bg-accent active:opacity-75"
        }
      >
        <If when={p().followed}>
          <Text class="text-[10.5px] font-semibold text-sip-accent">✓</Text>
        </If>
        <Text
          class={
            p().followed
              ? "text-[11px] font-semibold text-sip-accent"
              : "text-[11px] font-medium text-foreground/85"
          }
        >
          {p().followed ? t("luminaries.followed") : t("luminaries.follow")}
        </Text>
      </View>
    </View>
  );
}

export function DiscoverLuminariesStrip(props: { onBrowseAll: () => void }) {
  const page = signal(0);
  const width = signal(0);

  let loadAttempted = false;
  effect(() => {
    if (loadAttempted) return;
    if (!luminariesLoaded() && !luminariesLoading()) {
      loadAttempted = true;
      queueMicrotask(() => {
        if (!luminariesLoaded() && !luminariesLoading()) {
          void loadLuminaries({ backgroundSync: false });
        }
      });
    }
  });

  const sorted = computed(() => sortLuminariesArchiveFirst(luminariesList()));
  const totalPages = computed(() => Math.max(1, Math.ceil(sorted().length / PAGE_SIZE)));
  const currentPage = computed(() => page() % totalPages());
  const visible = computed(() => {
    const start = currentPage() * PAGE_SIZE;
    return sorted().slice(start, start + PAGE_SIZE);
  });
  const isNarrow = computed(() => width() > 0 && width() < 780);
  const allLabel = computed(() =>
    luminariesLoaded() && sorted().length > 0
      ? `全部 ${sorted().length} 位人物 →`
      : "全部人物 →",
  );

  return (
    <If when={sorted().length > 0}>
      <View
        testID="discover-luminaries-strip"
        class="flex-col gap-3.5"
        onLayout={(e) => {
          const next = Math.floor(e.bounds.size.width);
          if (next > 0 && Math.abs(next - width()) > 1) width.set(next);
        }}
      >
        <View class="flex-row flex-wrap items-center justify-between gap-2.5">
          <View class="gap-0.5 flex-1 min-w-0">
            <Text class="text-[17px] leading-[22px] font-semibold text-foreground">
              人物 · 群星闪耀时
            </Text>
            <Text class="text-[12px] leading-[17px] text-muted-foreground line-clamp-1">
              一手访谈、书单与实时动态
            </Text>
          </View>
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <If when={sorted().length > PAGE_SIZE}>
              <SipButton
                testID="discover-luminaries-shuffle"
                variant="ghost"
                size="sm"
                icon={RefreshCw}
                label="换一批"
                onPress={() => page.set((currentPage() + 1) % totalPages())}
              />
            </If>
            <View
              testID="discover-luminaries-all"
              role="button"
              accessibilityLabel={allLabel()}
              onPress={props.onBrowseAll}
              style={{ cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[12.5px] font-medium text-sip-accent">
                {allLabel()}
              </Text>
            </View>
          </View>
        </View>

        <View class={isNarrow() ? "flex-col gap-3.5" : "flex-row gap-3.5"}>
          <Each of={visible()}>
            {(person) => <StripLuminaryCard person={person()} />}
          </Each>
          <If when={!isNarrow() && visible().length < PAGE_SIZE}>
            <Each of={Array.from({ length: PAGE_SIZE - visible().length }, (_, i) => i)}>
              {() => <View class="flex-1" />}
            </Each>
          </If>
        </View>
      </View>
    </If>
  );
}
