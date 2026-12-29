/**
 * [INPUT]: MediaWorkspace 提供校准段落、试听时间和跳转。audioCues 配对双语句子。
 * [OUTPUT]: 未识别的音频区间显示转写状态。AudioSubtitles 与 DesktopSubtitles 按行共用字幕字体和英文字体设置。桌面字幕默认使用自适应深色半透明胶囊底板（支持切换透明无底），悬停带 350ms 移出宽限期并提供播放、倍速、字号 A-/A+、底板切换与调色控件。主窗口随听字幕悬停微岛提供就地字号、语言轮切与弹出入口，弹出后互斥显示收回提示条。导出 desktopBackdropMode / toggleDesktopBackdrop / desktopAutoFloat / setDesktopAutoFloat。
 * [POS]: 音频双栏视图优先显示完整当前句。共用字幕偏好与译文，不请求转写，也不启动第二个播放器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, signal, Storage, Text, View } from "nsh";
import { ColorArea, ColorPicker, ColorSlider, ColorSwatch } from "nsh/base";
import { currentWindow, displays, Window, type WindowState } from "nsh/desktop";
import type { JSX } from "nsh/jsx-runtime";
import type { EpisodeDetail, TranscriptSegment } from "../types";
import { companionPrefs, notify, sipSettings, updateSipTypography } from "../store/appStore";
import { audioCues, captionLines, type AudioCue } from "../utils/audioCues";
import { isNonChineseText } from "../utils/bilingual";
import { resolveEnglishFontFamily, resolveEnglishFontSize, resolveFontFamily } from "../utils/fonts";
import { formatClock } from "../utils/format";
import { hudDisplay } from "../utils/hudPlacement";
import { t } from "../utils/i18n";
import { isDarkHex, normalizeSubColor, SUB_COLOR_SWATCHES } from "../utils/subtitleColors";
import { isCjk } from "../utils/subtitleText";
import { ArrowUpRight, Check, ChevronLeft, Ico, Layers, Palette, RotateCcw, X } from "./Icons";
import { MEDIA_RATES } from "./PlaybackControls";
import { SipIconButton } from "./SipChrome";
import { isLiveGap } from "../utils/subtitlePieces";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

interface AudioTimeline {
  detail: () => EpisodeDetail;
  lines: () => TranscriptSegment[];
  index: () => number;
  time: () => number;
  isTranscribing?: () => boolean;
}

const SUB_FONT_MIN = 12;
const SUB_FONT_MAX = 32;
const HOVER_LINGER_MS = 350;

function audioTrack(props: AudioTimeline, compact: () => boolean) {
  // 进度条拖动只预览。处在无声片段时不把上句一直留在屏幕上。
  const row = computed(() => {
    const playing = props.index();
    if (playing >= 0) return playing;
    const lines = props.lines();
    const at = props.time();
    let lo = 0, hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid].start < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  const cues = (i: number) => audioCues(
    props.lines()[i], props.detail().zh?.[i], props.detail().study, compact(),
  );
  const current = computed(() => cues(row()));
  const following = computed(() => cues(row() + 1));
  const piece = computed(() => {
    const parts = current();
    if (parts.length < 2) return 0;
    const at = props.time();
    let i = 0;
    while (i + 1 < parts.length && parts[i + 1].start <= at) ++i;
    return i;
  });
  const now = computed(() => current()[piece()]);
  const waiting = computed(() => props.index() < 0 && props.time() > 0);
  const inLiveGap = computed(() => {
    if (props.index() >= 0 || !props.isTranscribing?.()) return false;
    const lines = props.lines();
    const heard = lines.reduce((m, s) => Math.max(m, s.end), 0);
    return isLiveGap(lines, heard, props.time());
  });
  const next = computed(() => current()[piece() + 1] ?? following()[0]);
  return { now, waiting, next, inLiveGap };
}

function subtitleLines(cue: AudioCue) {
  return captionLines(cue, sipSettings().subtitleMode, sipSettings().subtitleOrder !== "orig-first");
}

function usesEnglishFont(text: string) {
  return (!isCjk(text) && /[a-z]/i.test(text)) || isNonChineseText(text);
}

function subtitleFontFamily(foreign: boolean) {
  const font = companionPrefs().subtitleFont;
  return foreign ? resolveEnglishFontFamily(sipSettings().englishFontFamily, font) : resolveFontFamily(font);
}

function subtitleFontSize(nominal: number, foreign: boolean) {
  return foreign ? resolveEnglishFontSize(nominal, sipSettings().englishFontSizeOffset, SUB_FONT_MIN, SUB_FONT_MAX) : nominal;
}

function cycleSubtitleMode() {
  const current = sipSettings().subtitleMode || "bilingual";
  const next = current === "bilingual" ? "zh" : current === "zh" ? "en" : "bilingual";
  void updateSipTypography({ subtitleMode: next });
}

function subtitleModeLabel() {
  const current = sipSettings().subtitleMode || "bilingual";
  if (current === "zh") return t("reader.modeZh");
  if (current === "en") return t("reader.modeOriginal");
  return t("reader.modeBilingual");
}

function stepSubFont(delta: number) {
  const current = sipSettings().subtitleFontSize || 15;
  const next = Math.max(SUB_FONT_MIN, Math.min(SUB_FONT_MAX, current + delta));
  if (next !== current) void updateSipTypography({ subtitleFontSize: next });
}

const colorKey = "sip.desktopSubtitles.color.v1";
const backdropKey = "sip.desktopSubtitles.backdrop.v1";
const autoFloatKey = "sip.desktopSubtitles.autoFloat.v1";

export type DesktopBackdropMode = "pill" | "transparent";

const savedColor = signal<string | undefined>(undefined);
const backdropMode = signal<DesktopBackdropMode>("pill");
const autoFloatEnabled = signal(true);
let prefsLoaded = false;

function loadDesktopPrefs() {
  if (prefsLoaded) return;
  prefsLoaded = true;
  void Storage.getItem(colorKey).then(value => {
    if (!savedColor()) savedColor.set(normalizeSubColor(value));
  }).catch(() => { prefsLoaded = false; });
  void Storage.getItem(backdropKey).then(value => {
    if (value === "pill" || value === "transparent") backdropMode.set(value);
  }).catch(() => { prefsLoaded = false; });
  void Storage.getItem(autoFloatKey).then(value => {
    if (value === "0" || value === "1") autoFloatEnabled.set(value === "1");
  }).catch(() => { prefsLoaded = false; });
}

export function desktopBackdropMode(): DesktopBackdropMode {
  loadDesktopPrefs();
  return backdropMode();
}

export function toggleDesktopBackdrop() {
  loadDesktopPrefs();
  const next: DesktopBackdropMode = backdropMode() === "pill" ? "transparent" : "pill";
  backdropMode.set(next);
  void Storage.setItem(backdropKey, next).catch(() => {});
}

export function desktopAutoFloat(): boolean {
  loadDesktopPrefs();
  return autoFloatEnabled();
}

export function setDesktopAutoFloat(enabled: boolean) {
  loadDesktopPrefs();
  autoFloatEnabled.set(enabled);
  void Storage.setItem(autoFloatKey, enabled ? "1" : "0").catch(() => {});
}

function createLingerHover(onLeave: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  cleanup(clear);
  return {
    cancel: clear,
    schedule: () => {
      clear();
      timer = setTimeout(() => {
        timer = null;
        onLeave();
      }, HOVER_LINGER_MS);
    },
  };
}

function DesktopColorPicker(props: {
  compact: () => boolean;
  color: () => string;
  preview: (color: string) => void;
}) {
  const swatches = [...SUB_COLOR_SWATCHES, { id: "black", hex: "#14161a" }];
  const thumb = "w-3.5 h-3.5 rounded-full border-2 border-white shadow-sm";
  return <ColorPicker class={props.compact() ? "items-center gap-1" : "flex-row items-center gap-2"}
    value={props.color()} format="hex"
    onChange={({ formatted }) => props.preview(formatted)}
    onChangeEnd={({ formatted }) => {
      const color = normalizeSubColor(formatted);
      if (!color) return;
      savedColor.set(color);
      void Storage.setItem(colorKey, color).catch(() => notify(t("media.colorSaveFailed"), "error"));
    }}>
    <View class={props.compact() ? "flex-row gap-1" : "flex-row gap-2"}>
      <Each of={swatches}>{swatch =>
        <ColorSwatch testID={"desktop-color-" + swatch().id} color={swatch().hex}
          class="w-6 h-6 items-center justify-center rounded-full border border-black/15"
          style={{ cursor: "pointer" }}>
          <If when={props.color() === swatch().hex}>
            <Ico icon={Check} size={14} class={isDarkHex(swatch().hex) ? "text-white" : "text-black"} />
          </If>
        </ColorSwatch>
      }</Each>
    </View>
    <View class="flex-row items-center gap-2">
      <ColorArea testID="desktop-color-area" accessibilityLabel={t("media.saturationBrightness")}
        class={props.compact() ? "w-24 h-8" : "w-28 h-8"} panelClass="rounded-md" thumbClass={thumb} fillThumb />
      <ColorSlider testID="desktop-color-hue" accessibilityLabel={t("media.hue")} channel="hue"
        class={(props.compact() ? "w-24" : "w-28") + " h-7 justify-center px-2"} trackClass="h-3 rounded-full" thumbClass={thumb} fillThumb />
    </View>
  </ColorPicker>;
}

function FontStepButton(props: {
  testID: string;
  label: string;
  accessibilityLabel: string;
  disabled: () => boolean;
  onPress: () => void;
}) {
  return <View testID={props.testID} role="button"
    accessibilityLabel={props.accessibilityLabel}
    accessibilityState={{ disabled: props.disabled() }}
    tooltip={<SipTooltip label={props.accessibilityLabel} placement="top" disabled={props.disabled} />}
    onPress={() => { if (!props.disabled()) props.onPress(); }}
    style={{ cursor: props.disabled() ? "default" : "pointer", opacity: props.disabled() ? 0.4 : 1 }}
    class="h-[24px] min-w-[26px] px-1.5 items-center justify-center rounded-md border border-border bg-card hover:bg-accent active:opacity-75">
    <Text class="text-[11px] font-medium text-foreground">{props.label}</Text>
  </View>;
}

export function DesktopSubtitles(props: AudioTimeline & {
  playbackControls: () => JSX.Element;
  paused: () => boolean;
  rate: () => number;
  changeRate: (rate: number) => void;
  close: () => void;
}) {
  const screen = hudDisplay(displays(), currentWindow().state()?.display?.id);
  if (!screen) return null;
  loadDesktopPrefs();
  const { origin, size } = screen.visibleBounds ?? screen.bounds;
  const width = Math.min(820, Math.floor(size.width * 0.9));
  // 恢复的浮窗宽度与当前显示器宽度可以不同。工具栏以实测值分行。
  const panelWidth = signal(width);
  const compact = computed(() => panelWidth() < 580);
  const rates = computed(() => compact() ? [MEDIA_RATES.slice(0, 4), MEDIA_RATES.slice(4)] : [MEDIA_RATES]);
  const position = {
    x: Math.round(origin.x + (size.width - width) / 2),
    y: Math.round(origin.y + Math.max(0, size.height - (width < 580 ? 280 : 224))),
  };
  function fitPanel({ bounds }: Pick<WindowState, "bounds">) {
    const panel = Window.get("desktop-subtitles");
    const display = panel?.state()?.display ?? screen;
    if (!panel || !display) return;
    const area = display.visibleBounds ?? display.bounds;
    const { x, y } = bounds.origin;
    const w = Math.min(bounds.size.width, Math.floor(area.size.width * 0.9));
    const left = Math.max(area.origin.x, Math.min(x, area.origin.x + area.size.width - w));
    const top = Math.max(area.origin.y, Math.min(y, area.origin.y + area.size.height - bounds.size.height));
    if (Math.abs(left - x) > 0.5 || Math.abs(top - y) > 0.5 || w < bounds.size.width) {
      panel.setBounds({ origin: { x: left, y: top }, size: { width: w } });
    }
  }
  const { now } = audioTrack(props, () => true);
  const lines = computed(() => {
    const cue = props.index() >= 0 ? now() : undefined;
    return cue ? subtitleLines(cue) : [];
  });
  const baseFont = () => sipSettings().subtitleFontSize || 15;
  const fontSize = () => Math.min(26, baseFont() + 6);
  function desktopSize(text: string, index: number, foreign: boolean) {
    const requested = subtitleFontSize(fontSize() - index * 3, foreign);
    if (!compact()) return requested;
    // 窄屏每种语言至多三行。按字宽估算上限，为英文整词折行留余量。
    const units = Math.max(1, text.length * (foreign ? 0.57 : 1));
    const fit = Math.floor((panelWidth() - 36) * 2.8 / units);
    return Math.min(requested, Math.max(13, Math.min(21, fit)));
  }
  const menu = signal<"playback" | "rate" | "color" | null>(null);
  const toolbar = computed(() => menu() ?? (props.paused() && !lines().length ? "playback" : null));
  const preview = signal<string | undefined>(undefined);
  const ink = () => preview() ?? savedColor() ?? "#ffffff";
  const pillOn = () => backdropMode() === "pill";
  const outline = computed(() => {
    if (pillOn()) {
      return isDarkHex(ink())
        ? "0 1px 2px rgba(255,255,255,0.4)"
        : "0 1px 2px rgba(0,0,0,0.45)";
    }
    const edge = isDarkHex(ink()) ? "rgba(255,255,255,0.98)" : "rgba(0,0,0,0.98)";
    const glow = isDarkHex(ink()) ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.75)";
    return `0 0 2px ${edge}, 0 1px 4px ${edge}, 0 0 8px ${glow}`;
  });
  const lineColor = (index: number) => {
    const base = ink();
    if (pillOn() && index > 0 && base.toLowerCase() === "#ffffff") {
      return "rgba(255, 255, 255, 0.82)";
    }
    return base;
  };
  const backdropTooltip = () =>
    t(pillOn() ? "media.desktopBackdropTransparent" : "media.desktopBackdropPill");

  const hover = createLingerHover(() => {
    menu.set(null);
    preview.set(undefined);
  });

  function showPlayback() {
    hover.cancel();
    preview.set(undefined);
    menu.set("playback");
  }

  function controlExtras() {
    return <>
      <View testID="desktop-rate" role="button" accessibilityLabel={t("media.playbackRate")}
        tooltip={<SipTooltip label={t("media.playbackRate")} placement="top" />}
        onPress={() => menu.set("rate")} style={{ cursor: "pointer" }}
        class="h-[26px] min-w-[36px] px-2 items-center justify-center rounded-md border border-border bg-card hover:bg-accent active:opacity-75">
        <Text class="text-[11px] font-mono text-muted-foreground">{props.rate()}×</Text>
      </View>
      <FontStepButton testID="desktop-font-dec" label="A-"
        accessibilityLabel={t("media.smallerSubFont")}
        disabled={() => baseFont() <= SUB_FONT_MIN}
        onPress={() => stepSubFont(-1)} />
      <FontStepButton testID="desktop-font-inc" label="A+"
        accessibilityLabel={t("media.largerSubFont")}
        disabled={() => baseFont() >= SUB_FONT_MAX}
        onPress={() => stepSubFont(1)} />
      <SipIconButton testID="desktop-backdrop-toggle" icon={Layers} iconSize={15}
        active={pillOn} tooltipPlacement="top"
        tooltip={backdropTooltip}
        accessibilityLabel={backdropTooltip()}
        iconClass={() => pillOn() ? "text-sip-accent" : "text-muted-foreground"}
        onPress={toggleDesktopBackdrop} />
      <SipIconButton testID="desktop-color" icon={Palette} iconSize={16}
        tooltipPlacement="top" tooltip={t("media.captionColor")}
        accessibilityLabel={t("media.captionColor")} onPress={() => menu.set("color")} />
    </>;
  }

  return <Window id="desktop-subtitles" kind="panel" title={t("media.desktopSubtitles")}
    open={lines().length > 0 || toolbar() !== null} onOpenChange={props.close}
    display={screen.id} defaultPosition={position} defaultSize={{ width, height: 90 }}
    restoreBounds sizeToContent="height" onBoundsChange={fitPanel} frame="none" transparent shadow={false}
    level="floating" workspaces="all" focusable={false} activate={false} resizable={false} taskbar={false}>
    <View testID="desktop-panel"
      onMouseEnter={() => { hover.cancel(); if (!menu()) showPlayback(); }}
      onLayout={event => panelWidth.set(event.bounds.size.width)}
      onMouseLeave={hover.schedule}>
      <View class={(compact() ? "h-[88px]" : "h-[54px]") + " items-center justify-center"}>
        <If when={toolbar()}>
          <View testID="desktop-controls" desktop={{ windowDrag: false }}
            class={(compact() ? "gap-1 px-1.5" : "gap-1.5 px-2") +
              " py-1.5 items-center rounded-2xl border border-border bg-sidebar shadow-sm " +
              (compact() ? "flex-col" : "flex-row")}>
            <If when={toolbar() === "playback"} else={
              <View class="flex-row items-center gap-1.5">
                <SipIconButton testID="desktop-return" icon={ChevronLeft}
                  accessibilityLabel={t("media.playbackControls")} onPress={showPlayback} />
                <If when={toolbar() === "rate"}>
                  <View class="items-center gap-1">
                    <Each of={rates()}>{row =>
                      <View class="flex-row items-center">
                        <Each of={row()}>{rate =>
                          <View testID={"desktop-rate-" + rate()} role="button" accessibilityLabel={rate() + "×"}
                            accessibilityState={{ selected: rate() === props.rate() }} style={{ cursor: "pointer" }}
                            onPress={() => { props.changeRate(rate()); showPlayback(); }}
                            class={rate() === props.rate()
                              ? "h-7 px-2 rounded-lg justify-center bg-sip-dot/15 active:opacity-75"
                              : "h-7 px-2 rounded-lg justify-center hover:bg-accent active:opacity-75"}>
                            <Text class={rate() === props.rate() ? "text-xs text-sip-accent font-semibold" : "text-xs text-foreground"}>
                              {rate()}×
                            </Text>
                          </View>
                        }</Each>
                      </View>
                    }</Each>
                  </View>
                </If>
                <If when={toolbar() === "color"}>
                  <DesktopColorPicker compact={compact} color={ink} preview={color => preview.set(color)} />
                </If>
                <View class="h-4 w-px bg-border" />
                <SipIconButton testID="desktop-subtitle-close" icon={X} iconSize={15}
                  tooltipPlacement="top" tooltip={t("media.hideDesktopSubs")}
                  accessibilityLabel={t("media.hideDesktopSubs")} onPress={props.close} />
              </View>
            }>
              <If when={compact()} else={
                <>
                  {props.playbackControls()}
                  {controlExtras()}
                  <View class="h-4 w-px bg-border" />
                  <SipIconButton testID="desktop-subtitle-close" icon={X} iconSize={15}
                    tooltipPlacement="top" tooltip={t("media.hideDesktopSubs")}
                    accessibilityLabel={t("media.hideDesktopSubs")} onPress={props.close} />
                </>
              }>
                <View class="flex-row items-center gap-1">
                  {props.playbackControls()}
                  <View class="h-4 w-px bg-border" />
                  <SipIconButton testID="desktop-subtitle-close" icon={X} iconSize={15}
                    tooltipPlacement="top" tooltip={t("media.hideDesktopSubs")}
                    accessibilityLabel={t("media.hideDesktopSubs")} onPress={props.close} />
                </View>
                <View class="flex-row items-center gap-1">
                  {controlExtras()}
                </View>
              </If>
            </If>
          </View>
        </If>
      </View>
      <View testID="desktop-current" accessibilityLabel={lines().join(" ")}
        desktop={{ windowDrag: true }} style={{ cursor: "grab" }}
        class={compact() ? "items-center px-2 pb-2" : "items-center px-6 pb-2"}>
        <If when={lines().length > 0}>
          <View testID="desktop-pill"
            class={pillOn()
              ? (compact() ? "max-w-full rounded-2xl px-3.5 py-2 gap-1 shadow-md" : "max-w-full rounded-2xl px-5 py-2.5 gap-1 shadow-md")
              : (compact() ? "max-w-full px-1 py-0.5 gap-1" : "max-w-full px-2 py-0.5 gap-1")}
            style={pillOn()
              ? { backgroundColor: "rgba(18, 20, 24, 0.82)", borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.14)" }
              : undefined}>
            <Each of={lines()}>{(line, index) => {
              const foreign = computed(() => usesEnglishFont(line()));
              return <Text class={index() === 0 ? "text-center font-medium" : "text-center"}
                adjustsFontSizeToFit minimumFontScale={0.7}
                style={{
                  fontFamily: subtitleFontFamily(foreign()),
                  fontSize: desktopSize(line(), index(), foreign()),
                  color: lineColor(index()), textShadow: outline(), numberOfLines: compact() ? 3 : 2,
                }}>{line()}</Text>;
            }}</Each>
          </View>
        </If>
      </View>
    </View>
  </Window>;
}

export function AudioSubtitles(props: AudioTimeline & {
  seek: (at: number) => void;
  floating?: () => boolean;
  canPopOut?: () => boolean;
  onPopOut?: () => void;
  onDock?: () => void;
}) {
  const width = signal(600);
  const height = signal(360);
  const toolbarHovered = signal(false);
  const hover = createLingerHover(() => toolbarHovered.set(false));
  const compact = computed(() => width() < 510 || height() < 255);
  const { now, waiting, next, inLiveGap } = audioTrack(props, compact);
  const currentHeight = signal(140);
  const baseFont = () => sipSettings().subtitleFontSize || 15;
  const toolbarSlotH = computed(() => (compact() ? 26 : 30));
  const toolbarGap = computed(() => (compact() ? 2 : 4));
  // 以排版后的实际高度为准。先尊重用户开关，再在空间足够时展示下一句预读。
  const showNext = computed(
    () =>
      sipSettings().audioSubtitlesShowNext !== false &&
      height() - toolbarSlotH() - currentHeight() >= (width() < 460 ? 208 : 178)
  );

  function Caption(p: { cue: () => AudioCue; preview?: boolean }) {
    const pair = computed(() => subtitleLines(p.cue()));
    const upcoming = () => Boolean(p.preview) || waiting();
    const action = () => t(upcoming() ? "media.nextSentence" : "media.replaySentence");
    const stamp = () => formatClock(p.cue().start);

    const sizeLimit = computed(() => {
      if (p.preview) return 18;
      const bodyH = Math.max(40, height() - toolbarSlotH() - toolbarGap() - 18);
      const maxSize = compact() ? 22 : 31;
      if (bodyH >= 8 * maxSize * 1.5 + 46) return maxSize;
      // 预留微岛、时间戳和间距。按中英文字宽估算行数，大字号优先在窄屏换行。
      const available = Math.max(1, Math.min(700, width()) - 24);
      const widths = pair().map(s => s.length * (usesEnglishFont(s) ? 0.55 : 1));
      for (let size = maxSize; size > 13; --size) {
        const rows = widths.reduce((n, em) => n + Math.min(4, Math.ceil(em * size / available)), 0);
        if (rows * Math.round(size * 1.5) + 46 <= bodyH) return size;
      }
      return 13;
    });

    function Line(l: { second?: boolean }) {
      const text = () => pair()[l.second ? 1 : 0] ?? "";
      const foreign = computed(() => usesEnglishFont(text()));
      const size = computed(() => {
        const base = baseFont();
        const emphasis = p.preview ? 0 : compact() ? 4 : 7;
        const nominal = l.second ? base + (p.preview ? -1 : 1) : base + emphasis;
        return Math.min(subtitleFontSize(nominal, foreign()), sizeLimit());
      });
      return <Text
        testID={"audio-" + (p.preview ? "next" : "current") + (l.second ? "-secondary" : "-primary")}
        class={l.second || upcoming() ? "text-muted-foreground text-center" : "text-foreground text-center"}
        adjustsFontSizeToFit minimumFontScale={0.72}
        style={{
          fontFamily: subtitleFontFamily(foreign()),
          fontSize: size(), lineHeight: Math.round(size() * 1.5),
          fontWeight: l.second || upcoming() ? "400" : "500",
          numberOfLines: p.preview ? 3 : 4,
        }}>{text()}</Text>;
    }

    return <View testID={p.preview ? "audio-next" : "audio-current"} role="button"
      accessibilityLabel={action() + " " + stamp() + " " + pair().join(" ")}
      tooltip={<SipTooltip label={action} placement="top" />}
      onPress={() => props.seek(p.cue().start)}
      onLayout={e => { if (!p.preview) currentHeight.set(Math.ceil(e.bounds.size.height)); }}
      style={{ cursor: "pointer", flexShrink: 0, maxWidth: p.preview ? 620 : 700 }}
      class="w-full items-center rounded-xl py-2 px-3 gap-1.5 hover:bg-accent active:opacity-75">
      <View class="flex-row items-center gap-1">
        <If when={!upcoming()} else={<Text class="text-[11px] text-muted-foreground">{t("media.nextSentence")}</Text>}>
          <Ico icon={RotateCcw} size={12} class="text-sip-accent" />
        </If>
        <Text class={upcoming() ? "text-[11px] font-mono text-muted-foreground" : "text-[12px] font-mono font-medium text-sip-accent"}>
          {stamp()}
        </Text>
      </View>
      <Line />
      <If when={Boolean(pair()[1])}><Line second /></If>
    </View>;
  }

  return <View testID="audio-subtitles" class="flex-1 min-h-0 items-center justify-start overflow-hidden"
    style={{ paddingTop: 6, paddingBottom: 12 }}
    onMouseEnter={() => { hover.cancel(); toolbarHovered.set(true); }}
    onMouseLeave={hover.schedule}
    onLayout={e => {
      width.set(Math.round(e.bounds.size.width));
      height.set(Math.round(e.bounds.size.height));
    }}>
    <If when={!props.floating?.()} else={
      <View testID="audio-floating-placeholder"
        class="mt-6 flex-row items-center gap-3 rounded-2xl border border-border bg-muted/60 px-4 py-2.5">
        <Text class="text-[12.5px] text-muted-foreground">{t("media.floatingOnDesktop")}</Text>
        <View testID="desktop-subtitle-dock" role="button"
          accessibilityLabel={t("media.dockDesktopSubs")}
          onPress={() => props.onDock?.()}
          style={{ cursor: "pointer" }}
          class="rounded-lg border border-border bg-card px-2.5 py-1 hover:bg-accent active:opacity-75">
          <Text class="text-[12px] font-medium text-sip-accent">{t("media.dockDesktopSubs")}</Text>
        </View>
      </View>
    }>
      {/* 固定预留微岛高度，悬停显示时绝不引起字幕正文上下跳动 */}
      <View class="w-full items-center justify-center" style={{ height: toolbarSlotH(), flexShrink: 0, marginBottom: toolbarGap() }}>
        <If when={toolbarHovered()}>
          <View testID="audio-subtitle-toolbar"
            class="flex-row items-center gap-1.5 rounded-xl border border-border bg-card/95 px-2 py-1 shadow-sm">
            <FontStepButton testID="audio-sub-font-dec" label="A-"
              accessibilityLabel={t("media.smallerSubFont")}
              disabled={() => baseFont() <= SUB_FONT_MIN}
              onPress={() => stepSubFont(-1)} />
            <Text testID="audio-sub-font-value" class="min-w-[32px] text-center text-[11px] font-mono text-muted-foreground">
              {baseFont()}px
            </Text>
            <FontStepButton testID="audio-sub-font-inc" label="A+"
              accessibilityLabel={t("media.largerSubFont")}
              disabled={() => baseFont() >= SUB_FONT_MAX}
              onPress={() => stepSubFont(1)} />
            <View class="h-3.5 w-px bg-border mx-0.5" />
            <View testID="audio-sub-mode-cycle" role="button"
              accessibilityLabel={t("media.subtitleLanguage")}
              tooltip={<SipTooltip label={t("media.subtitleLanguage")} placement="top" />}
              onPress={cycleSubtitleMode}
              style={{ cursor: "pointer" }}
              class="h-[24px] px-2 items-center justify-center rounded-md border border-border bg-card hover:bg-accent active:opacity-75">
              <Text class="text-[11px] font-medium text-foreground">{subtitleModeLabel()}</Text>
            </View>
            <If when={props.canPopOut?.()}>
              <View class="h-3.5 w-px bg-border mx-0.5" />
              <SipIconButton testID="desktop-subtitle-toggle" icon={ArrowUpRight} iconSize={15}
                tooltipPlacement="top" tooltip={t("media.popOutSubs")}
                accessibilityLabel={t("media.popOutSubs")}
                iconClass="text-muted-foreground"
                onPress={() => props.onPopOut?.()} />
            </If>
          </View>
        </If>
      </View>
      <If
        when={!inLiveGap()}
        else={
          <View
            testID="audio-live-gap"
            class="flex-row items-center gap-2 rounded-full border border-border/70 bg-muted/60 px-3.5 py-1.5"
          >
            <SipSpinner size={12} color="rgba(233,111,26,0.9)" trackColor="rgba(233,111,26,0.2)" />
            <Text class="text-[12px] text-muted-foreground">{t("liveAsr.current")}</Text>
          </View>
        }
      >
        <If when={now()}>{cue => <Caption cue={cue} />}</If>
        <If when={showNext() && !waiting() && now() ? next() : null}>{cue =>
          <View class="w-full items-center" style={{ marginTop: Math.min(22, Math.max(10, Math.round(height() * 0.04))) }}>
            <Caption cue={cue} preview />
          </View>
        }</If>
      </If>
    </If>
  </View>;
}
