/**
 * [INPUT]: 依赖 nsh 原语、readerLinkMenu 域名格式化、i18n 词典、Icons、SipSpinner、tokens 与 motion 动效
 * [OUTPUT]: 导出方案 B 轻纸链接气泡卡组件 LinkActionPopover（抓取网页主按钮、打开原网页、复制链接、后台稍后读、可选 AI 速览与快捷键提示）
 * [POS]: 正文左键点击 http/https 外链时在点击位置弹出的轻量交互浮卡，与 SelectionBar 共享轻纸视觉体系
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { t } from "../utils/i18n";
import { isMacPlatform } from "../utils/desktopPlatform";
import { sipButtonTransition, sipColorTransition, sipEnterMotion, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { formatLinkDisplayUrl } from "../utils/readerLinkMenu";
import { SIP_ACCENT } from "../utils/tokens";
import { Copy, Download, ExternalLink, Feather, Globe, Ico, Inbox, X } from "./Icons";
import { SipSpinner } from "./SipArt";

export interface LinkActionPopoverProps {
  url: () => string;
  onClose: () => void;
  onClipAndOpen: (url: string) => Promise<void>;
  onClipBackground: (url: string) => void;
  onOpenOriginal: (url: string) => void;
  onCopyLink: (url: string) => void;
  onAiQuickRead?: (url: string) => Promise<void>;
}

export function LinkActionPopover(props: LinkActionPopoverProps) {
  const enterMotion = sipEnterMotion();
  const clipping = signal(false);
  const summarizing = signal(false);
  const busy = () => clipping() || summarizing();
  const displayUrl = () => formatLinkDisplayUrl(props.url(), 36);
  const bypassHint = () => t(isMacPlatform() ? "linkMenu.bypassHintMac" : "linkMenu.bypassHintOther");

  async function handleClipAndOpen() {
    if (busy()) return;
    const target = props.url().trim();
    if (!target) return;
    clipping.set(true);
    try {
      await props.onClipAndOpen(target);
      props.onClose();
    } finally {
      clipping.set(false);
    }
  }

  async function handleAiQuickRead() {
    if (busy() || !props.onAiQuickRead) return;
    const target = props.url().trim();
    if (!target) return;
    summarizing.set(true);
    try {
      await props.onAiQuickRead(target);
      props.onClose();
    } finally {
      summarizing.set(false);
    }
  }

  return (
    <View
      testID="link-action-popover"
      class="rounded-[16px] border border-border bg-card p-2.5 gap-2 shadow-lg"
      style={[enterMotion.style, { width: 276, borderCurve: "continuous" }]}
    >
      {/* 顶部域名预览条 + 轻关闭 */}
      <View class="flex-row items-center gap-1.5 rounded-lg bg-muted/65 pl-2 pr-1 py-1">
        <View style={{ width: 12, height: 12, flexShrink: 0 }} class="items-center justify-center">
          <Ico icon={Globe} size={12} class="text-muted-foreground" />
        </View>
        <Text
          testID="link-popover-url"
          class="flex-1 min-w-0 text-[11.5px] leading-[16px] text-muted-foreground line-clamp-1"
        >
          {displayUrl()}
        </Text>
        <View
          testID="link-popover-close-btn"
          role="button"
          accessibilityLabel="关闭"
          onPress={() => { if (!busy()) props.onClose(); }}
          activeStyle={sipIconPressStyle(busy())}
          style={{
            width: 20,
            height: 20,
            flexShrink: 0,
            cursor: busy() ? "default" : "pointer",
            opacity: busy() ? 0.45 : 1,
            ...sipColorTransition(120),
          }}
          class="items-center justify-center rounded-md hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
        >
          <Ico icon={X} size={12} class="text-muted-foreground" />
        </View>
      </View>

      {/* 品牌琥珀橙主按钮：抓取网页 */}
      <View
        testID="link-popover-clip-btn"
        role="button"
        accessibilityLabel={t("linkMenu.clipWebpage")}
        accessibilityState={{ disabled: busy(), busy: clipping() }}
        onPress={() => void handleClipAndOpen()}
        activeStyle={busy() ? undefined : sipPressStyle(false, 0.985)}
        hoverStyle={busy() ? undefined : { opacity: 0.92 }}
        style={{
          backgroundColor: SIP_ACCENT.mark,
          cursor: busy() ? "default" : "pointer",
          opacity: summarizing() ? 0.6 : 1,
          ...sipButtonTransition(),
        }}
        class="w-full flex-row items-center gap-2.5 rounded-[10px] px-3 py-2.5"
      >
        <View style={{ width: 16, height: 16, flexShrink: 0 }} class="items-center justify-center">
          <If when={clipping()} else={<Ico icon={Download} size={15} class="text-white" />}>
            <SipSpinner size={14} color="#FFFFFF" />
          </If>
        </View>
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-[13.5px] font-semibold leading-[17px] text-white">
            {clipping() ? t("linkMenu.clipping") : t("linkMenu.clipWebpage")}
          </Text>
          <Text class="text-[11px] leading-[14px]" style={{ color: "rgba(255,255,255,0.84)" }}>
            {t("linkMenu.clipWebpageDesc")}
          </Text>
        </View>
      </View>

      {/* 次级并排双按钮 */}
      <View class="flex-row gap-1.5">
        <View
          testID="link-popover-open-btn"
          role="button"
          accessibilityLabel={t("linkMenu.openOriginal")}
          onPress={() => {
            if (busy()) return;
            const target = props.url().trim();
            props.onClose();
            if (target) props.onOpenOriginal(target);
          }}
          activeStyle={busy() ? undefined : sipPressStyle(false, 0.98)}
          style={{
            cursor: busy() ? "default" : "pointer",
            opacity: busy() ? 0.55 : 1,
            ...sipColorTransition(120),
          }}
          class="flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] border border-border bg-secondary hover:bg-accent px-2 py-2"
        >
          <Ico icon={ExternalLink} size={13} class="text-foreground/80" />
          <Text class="text-[12px] font-medium text-foreground line-clamp-1">
            {t("linkMenu.openOriginal")}
          </Text>
        </View>
        <View
          testID="link-popover-copy-btn"
          role="button"
          accessibilityLabel={t("linkMenu.copyLink")}
          onPress={() => {
            if (busy()) return;
            const target = props.url().trim();
            props.onClose();
            if (target) props.onCopyLink(target);
          }}
          activeStyle={busy() ? undefined : sipPressStyle(false, 0.98)}
          style={{
            cursor: busy() ? "default" : "pointer",
            opacity: busy() ? 0.55 : 1,
            ...sipColorTransition(120),
          }}
          class="flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] border border-border bg-secondary hover:bg-accent px-2 py-2"
        >
          <Ico icon={Copy} size={13} class="text-foreground/80" />
          <Text class="text-[12px] font-medium text-foreground line-clamp-1">
            {t("linkMenu.copyLink")}
          </Text>
        </View>
      </View>

      {/* 底部分隔轻延伸动作 */}
      <View class="pt-1 border-t border-border/75 gap-0.5">
        <View
          testID="link-popover-later-btn"
          role="button"
          accessibilityLabel={t("linkMenu.readLater")}
          onPress={() => {
            if (busy()) return;
            const target = props.url().trim();
            props.onClose();
            if (target) props.onClipBackground(target);
          }}
          activeStyle={busy() ? undefined : sipPressStyle(false, 0.985)}
          style={{
            cursor: busy() ? "default" : "pointer",
            opacity: busy() ? 0.55 : 1,
            ...sipColorTransition(120),
          }}
          class="flex-row items-center gap-2 rounded-[8px] px-2.5 py-1.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <Ico icon={Inbox} size={13} class="text-muted-foreground" />
          <Text class="text-[12.5px] text-foreground">{t("linkMenu.readLater")}</Text>
        </View>
        <If when={Boolean(props.onAiQuickRead)}>
          <View
            testID="link-popover-ai-btn"
            role="button"
            accessibilityLabel={t("linkMenu.aiQuickRead")}
            accessibilityState={{ disabled: busy(), busy: summarizing() }}
            onPress={() => void handleAiQuickRead()}
            activeStyle={busy() ? undefined : sipPressStyle(false, 0.985)}
            style={{
              cursor: busy() ? "default" : "pointer",
              opacity: clipping() ? 0.55 : 1,
              ...sipColorTransition(120),
            }}
            class="flex-row items-center gap-2 rounded-[8px] px-2.5 py-1.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <View style={{ width: 13, height: 13, flexShrink: 0 }} class="items-center justify-center">
              <If when={summarizing()} else={<Ico icon={Feather} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} />
              </If>
            </View>
            <Text class="text-[12.5px] text-foreground">
              {summarizing() ? t("linkMenu.aiQuickReading") : t("linkMenu.aiQuickRead")}
            </Text>
          </View>
        </If>
      </View>

      {/* 极淡快捷键提示 */}
      <Text class="text-[11px] leading-[15px] text-muted-foreground text-center pt-0.5">
        {bypassHint()}
      </Text>
    </View>
  );
}
