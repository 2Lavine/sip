/**
 * [INPUT]: `ASSISTANT_EXPLORE_ACTIONS`, `MASTER_CONCEPT_ENTRY`, `Storage`, `draft`, `busy`, callbacks for triggering master-concept and explore actions.
 * [OUTPUT]: `AssistantQuickActionsBar` collapsible lightweight pill strip above the Learning Assistant composer with persisted expand/collapse state.
 * [POS]: Mounted above `AiUnifiedComposer` in `LearningAssistantView` so future explore actions scale without crowding the input area.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage, Text, View } from "nsh";
import {
  ASSISTANT_EXPLORE_ACTIONS,
  type AssistantExploreAction,
} from "../utils/assistantQuickActions";
import { MASTER_CONCEPT_ENTRY } from "../utils/quickPrompts";
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Compass,
  GitBranch,
  GraduationCap,
  Highlighter,
  Ico,
  Layers,
  Mail,
  Sun,
} from "./Icons";
import { SipTooltip } from "./SipTooltip";

const COLLAPSED_STORAGE_KEY = "sip.assistant.quickActionsCollapsed.v1";

function writeCollapsed(collapsed: boolean) {
  try {
    void Storage.setItem(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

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
  const collapsed = signal(false);
  const totalCount = 1 + ASSISTANT_EXPLORE_ACTIONS.length;
  let userToggled = false;

  void Storage.getItem(COLLAPSED_STORAGE_KEY)
    .then((val) => {
      if (!userToggled && val === "1") {
        collapsed.set(true);
      }
    })
    .catch(() => {});

  function toggleCollapsed() {
    userToggled = true;
    const next = !collapsed();
    collapsed.set(next);
    writeCollapsed(next);
  }

  return (
    <If
      when={!collapsed()}
      else={
        <View class="flex-row items-center px-3 pb-1">
          <View
            role="button"
            testID="assistant-actions-expand-btn"
            accessibilityLabel={`展开探索按钮，共 ${totalCount} 项`}
            tooltip={<SipTooltip label={`展开全部 ${totalCount} 个探索按钮`} />}
            style={{ cursor: "pointer" }}
            onPress={toggleCollapsed}
            class="flex-row items-center gap-1 rounded-full bg-transparent px-1.5 py-0.5 hover:bg-secondary/45 active:opacity-75"
          >
            <Ico icon={Layers} size={11.5} class="text-muted-foreground" />
            <Text class="text-[11px] font-medium text-muted-foreground">
              {`探索 · ${totalCount}`}
            </Text>
            <Ico icon={ChevronDown} size={11.5} class="text-muted-foreground" />
          </View>
        </View>
      }
    >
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

        {ASSISTANT_EXPLORE_ACTIONS.map((action) => (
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
          role="button"
          testID="assistant-actions-collapse-btn"
          accessibilityLabel="收起探索按钮"
          tooltip={<SipTooltip label="收起快捷探索按钮" />}
          style={{ cursor: "pointer" }}
          onPress={toggleCollapsed}
          class="flex-row items-center gap-0.5 rounded-full bg-transparent px-1.5 py-1 hover:bg-secondary/45 active:opacity-75"
        >
          <Text class="text-[11px] text-muted-foreground/85">收起</Text>
          <Ico icon={ChevronUp} size={11.5} class="text-muted-foreground/85" />
        </View>
      </View>
    </If>
  );
}
