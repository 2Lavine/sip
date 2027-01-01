/**
 * [INPUT]: `PRIMARY_EXPLORE_ACTIONS`, `OVERFLOW_EXPLORE_ACTIONS`, `MASTER_CONCEPT_ENTRY`, `enabledAssistantToolPlugins`, `sipApi` (pluginAssistantTools, pluginAssistantCall), `Clipboard`, `busy`, `Popup`/`popupAnchor`/`SipPopoverCard`, callbacks for triggering master-concept and explore actions.
 * [OUTPUT]: `AssistantQuickActionsBar` compact 3-pill strip (`带我学透`, `每日新知`, `脑洞连线`) + upward overflow menu (`Ellipsis`) showing the remaining 4 explore actions with subtitles, plus conditional `插件工具` popover when assistant_tool plugins are enabled.
 * [POS]: Mounted above `AiUnifiedComposer` in `LearningAssistantView` so future explore actions scale without crowding the input area.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { enabledAssistantToolPlugins } from "../store/pluginStore";
import type { PluginAssistantTool } from "../types";
import { t } from "../utils/i18n";
import {
  OVERFLOW_EXPLORE_ACTIONS,
  PRIMARY_EXPLORE_ACTIONS,
  type AssistantExploreAction,
} from "../utils/assistantQuickActions";
import { MASTER_CONCEPT_ENTRY } from "../utils/quickPrompts";
import {
  Check,
  Columns2,
  Compass,
  Copy,
  Ellipsis,
  GitBranch,
  GraduationCap,
  Highlighter,
  Ico,
  Mail,
  Sun,
  Terminal,
  X,
} from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipButton } from "./SipButton";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

function iconForAction(icon: AssistantExploreAction["icon"]) {
  switch (icon) {
    case "sun":
      return Sun;
    case "git-branch":
      return GitBranch;
    case "columns":
      return Columns2;
    case "highlighter":
      return Highlighter;
    case "compass":
      return Compass;
    case "mail":
      return Mail;
  }
}

export interface AssistantQuickActionsBarProps {
  busy: () => boolean;
  onTriggerMasterConcept: () => void;
  onRunExploreAction: (action: AssistantExploreAction) => void;
}

export function AssistantQuickActionsBar(props: AssistantQuickActionsBarProps) {
  const moreOpen = signal(false);
  const moreAnchor = popupAnchor();
  const toolsOpen = signal(false);
  const toolsLoading = signal(false);
  const toolsList = signal<PluginAssistantTool[]>([]);
  const toolsError = signal<string | null>(null);
  const toolInputMap = signal<Record<string, string>>({});
  const runningToolKey = signal<string | null>(null);
  const toolResult = signal<{ key: string; ok: boolean; text: string } | null>(null);
  const copiedToolResult = signal(false);

  async function loadTools() {
    if (toolsLoading()) return;
    toolsLoading.set(true);
    toolsError.set(null);
    try {
      const res = await sipApi.pluginAssistantTools();
      toolsList.set(Array.isArray(res.tools) ? res.tools : []);
    } catch (e) {
      toolsError.set(e instanceof Error ? e.message : String(e));
    } finally {
      toolsLoading.set(false);
    }
  }

  function toggleToolsPopover() {
    const next = !toolsOpen();
    toolsOpen.set(next);
    if (next) {
      moreOpen.set(false);
      void loadTools();
    }
  }

  function toggleMoreMenu() {
    const next = !moreOpen();
    moreOpen.set(next);
    if (next) toolsOpen.set(false);
  }

  async function runTool(tool: PluginAssistantTool) {
    const key = `${tool.pluginId}:${tool.name}`;
    if (runningToolKey()) return;
    runningToolKey.set(key);
    try {
      const inputText = (toolInputMap()[key] ?? "").trim();
      const res = await sipApi.pluginAssistantCall({
        pluginId: tool.pluginId,
        tool: tool.name,
        name: tool.name,
        input: inputText,
        args: { input: inputText, query: inputText },
      });
      const data = res.data ?? {};
      const formatted =
        typeof data.result === "string"
          ? data.result
          : typeof data.text === "string"
            ? data.text
            : typeof data.message === "string"
              ? data.message
              : JSON.stringify(data, null, 2);
      toolResult.set({ key, ok: true, text: formatted });
    } catch (e) {
      toolResult.set({
        key,
        ok: false,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      runningToolKey.set(null);
    }
  }

  async function copyResult(text: string) {
    await Clipboard.write({ text });
    copiedToolResult.set(true);
    notify(t("plugins.assistantTools.copied"));
    setTimeout(() => copiedToolResult.set(false), 1600);
  }

  return (
    <View testID="assistant-quick-actions-bar" class="flex-row flex-wrap items-center gap-1.5 px-3 pb-1.5">
      <View
        role="button"
        testID="assistant-master-concept-btn"
        accessibilityLabel={MASTER_CONCEPT_ENTRY.title}
        tooltip={
          <SipTooltip label="一步步摸底、预测、讲解与检验，彻底吃透一个概念（也支持 /学透）" />
        }
        style={{
          cursor: props.busy() ? "default" : "pointer",
          opacity: props.busy() ? 0.55 : 1,
        }}
        onPress={() => {
          if (!props.busy()) props.onTriggerMasterConcept();
        }}
        class="flex-row items-center gap-1.5 rounded-full border border-border/75 bg-transparent hover:bg-secondary/45 px-2.5 py-1 active:opacity-75"
      >
        <Ico icon={GraduationCap} size={12.5} class="text-muted-foreground" />
        <Text class="text-[11.5px] font-medium text-muted-foreground">
          {MASTER_CONCEPT_ENTRY.title}
        </Text>
      </View>

      {PRIMARY_EXPLORE_ACTIONS.map((action) => (
        <View
          role="button"
          testID={`assistant-action-${action.id}`}
          accessibilityLabel={action.label}
          tooltip={<SipTooltip label={action.tooltip} />}
          style={{
            cursor: props.busy() ? "default" : "pointer",
            opacity: props.busy() ? 0.55 : 1,
          }}
          onPress={() => {
            if (!props.busy()) props.onRunExploreAction(action);
          }}
          class="flex-row items-center gap-1.5 rounded-full border border-border/75 bg-transparent hover:bg-secondary/45 px-2.5 py-1 active:opacity-75"
        >
          <Ico icon={iconForAction(action.icon)} size={12.5} class="text-muted-foreground" />
          <Text class="text-[11.5px] font-medium text-muted-foreground">
            {action.label}
          </Text>
        </View>
      ))}

      <View
        ref={moreAnchor.ref}
        role="button"
        testID="assistant-actions-more-btn"
        accessibilityLabel="更多探索"
        tooltip={<SipTooltip label="更多探索" />}
        style={{ cursor: "pointer" }}
        onPress={toggleMoreMenu}
        class={`flex-row items-center justify-center rounded-full border px-2 py-1 active:opacity-75 ${
          moreOpen()
            ? "border-foreground/25 bg-accent"
            : "border-border/75 bg-transparent hover:bg-secondary/45"
        }`}
      >
        <Ico
          icon={Ellipsis}
          size={13.5}
          class={moreOpen() ? "text-foreground" : "text-muted-foreground"}
        />
      </View>

      <If when={moreOpen()}>
        <Popup anchor={moreAnchor} close={() => moreOpen.set(false)} above align="end">
          <SipPopoverCard testID="assistant-actions-more-menu" class="p-1.5 gap-0.5" style={{ width: 292 }}>
            {OVERFLOW_EXPLORE_ACTIONS.map((action) => (
              <View
                role="button"
                testID={`assistant-action-${action.id}`}
                accessibilityLabel={action.label}
                style={{
                  cursor: props.busy() ? "default" : "pointer",
                  opacity: props.busy() ? 0.55 : 1,
                }}
                onPress={() => {
                  if (props.busy()) return;
                  moreOpen.set(false);
                  props.onRunExploreAction(action);
                }}
                class="flex-row items-start gap-2.5 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <View class="pt-0.5" style={{ flexShrink: 0 }}>
                  <Ico icon={iconForAction(action.icon)} size={13.5} class="text-muted-foreground" />
                </View>
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-[12.5px] font-medium text-foreground">{action.label}</Text>
                  <Text class="text-[11px] leading-[15px] text-muted-foreground">{action.subtitle}</Text>
                </View>
              </View>
            ))}
          </SipPopoverCard>
        </Popup>
      </If>

      <If when={enabledAssistantToolPlugins().length > 0}>
        <View
          role="button"
          testID="assistant-plugin-tools-btn"
          accessibilityLabel={t("plugins.assistantTools.button")}
          tooltip={<SipTooltip label={t("plugins.assistantTools.tooltip")} />}
          style={{ cursor: "pointer" }}
          onPress={toggleToolsPopover}
          class={`flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-75 ${
            toolsOpen()
              ? "border-foreground/25 bg-accent"
              : "border-border/75 bg-transparent hover:bg-secondary/45"
          }`}
        >
          <Ico icon={Terminal} size={12.5} class={toolsOpen() ? "text-foreground" : "text-muted-foreground"} />
          <Text class={`text-[11.5px] font-medium ${toolsOpen() ? "text-foreground" : "text-muted-foreground"}`}>
            {t("plugins.assistantTools.button")}
          </Text>
        </View>
      </If>

      <If when={enabledAssistantToolPlugins().length > 0 && toolsOpen()}>
          <View
            testID="assistant-plugin-tools-popover"
            class="w-full mt-1 rounded-2xl border border-border bg-card p-3.5 gap-2.5 shadow-lg"
          >
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-1.5">
                <Ico icon={Terminal} size={13.5} class="text-muted-foreground" />
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {t("plugins.assistantTools.title")}
                </Text>
              </View>
              <View
                role="button"
                accessibilityLabel={t("plugins.settings.close")}
                style={{ cursor: "pointer" }}
                onPress={() => toolsOpen.set(false)}
                class="rounded-md p-1 hover:bg-secondary active:opacity-75"
              >
                <Ico icon={X} size={13} class="text-muted-foreground" />
              </View>
            </View>

            <If when={toolsLoading()}>
              <View class="flex-row items-center gap-2 py-2">
                <SipSpinner size={12} />
                <Text class="text-[12px] text-muted-foreground">{t("plugins.assistantTools.loading")}</Text>
              </View>
            </If>

            <If when={toolsError() !== null}>
              <Text class="text-[12px] text-destructive">{toolsError()}</Text>
            </If>

            <If when={!toolsLoading() && !toolsError() && toolsList().length === 0}>
              <Text class="text-[12px] text-muted-foreground">{t("plugins.assistantTools.empty")}</Text>
            </If>

            <If when={toolsList().length > 0}>
              <Scroll style={{ maxHeight: 220 }}>
                <View class="gap-2 pr-1">
                  <Each of={toolsList()}>
                    {(tool) => {
                      const key = () => `${tool().pluginId}:${tool().name}`;
                      const busy = () => runningToolKey() === key();
                      const res = () =>
                        toolResult() && toolResult()!.key === key() ? toolResult() : null;
                      return (
                        <View class="rounded-xl border border-border bg-background p-2.5 gap-2">
                          <View class="gap-0.5">
                            <View class="flex-row items-center gap-2">
                              <Text class="text-[12.5px] font-medium text-foreground">
                                {tool().title || tool().name}
                              </Text>
                              <If when={Boolean(tool().pluginName || tool().pluginId)}>
                                <Text class="text-[10.5px] text-muted-foreground">
                                  {tool().pluginName || tool().pluginId}
                                </Text>
                              </If>
                            </View>
                            <If when={Boolean(tool().description)}>
                              <Text class="text-[11.5px] text-muted-foreground leading-snug">
                                {tool().description}
                              </Text>
                            </If>
                          </View>

                          <View class="flex-row items-center gap-2">
                            <Input
                              value={toolInputMap()[key()] ?? ""}
                              onChange={(e) =>
                                toolInputMap.update((prev) => ({ ...prev, [key()]: e.value }))
                              }
                              onSubmit={() => void runTool(tool())}
                              placeholder={tool().inputHint || t("plugins.assistantTools.inputPlaceholder")}
                              class="flex-1 px-2.5 py-1.5 rounded-lg border border-border bg-card text-[12px] text-foreground"
                            />
                            <SipButton
                              variant="primary"
                              loading={() => busy()}
                              label={() =>
                                busy()
                                  ? t("plugins.assistantTools.running")
                                  : t("plugins.assistantTools.run")
                              }
                              onPress={() => void runTool(tool())}
                            />
                          </View>

                          <If when={Boolean(res())}>
                            <View
                              class={`rounded-lg px-2.5 py-2 gap-1.5 ${
                                res()!.ok ? "bg-muted/60" : "bg-destructive/10"
                              }`}
                            >
                              <Text
                                class={`text-[11.5px] leading-snug ${
                                  res()!.ok ? "text-foreground" : "text-destructive"
                                }`}
                              >
                                {res()!.text}
                              </Text>
                              <If when={res()!.ok}>
                                <View class="flex-row justify-end">
                                  <SipButton
                                    variant="ghost"
                                    icon={copiedToolResult() ? Check : Copy}
                                    label={() =>
                                      copiedToolResult()
                                        ? t("plugins.assistantTools.copied")
                                        : t("plugins.assistantTools.copy")
                                    }
                                    onPress={() => void copyResult(res()!.text)}
                                  />
                                </View>
                              </If>
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            </If>
          </View>
        </If>
      </View>
  );
}
