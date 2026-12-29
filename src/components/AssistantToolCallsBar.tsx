/**
 * [INPUT]: `calls` getter returning `AssistantToolCall[]` on an assistant message.
 * [OUTPUT]: `AssistantToolCallsBar` collapsed single-line progressive disclosure trigger expanding into a calm, JSON-free step list.
 * [POS]: Mounted inside `AssistantConversation` above assistant prose so built-in and external MCP tool calls stay unobtrusive until inspected.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import type { AssistantToolCall } from "../types";
import {
  cleanToolSummary,
  humanizeToolLabel,
  summarizeToolCallsHeader,
} from "../utils/toolCallDisplay";
import { AlertCircle, Check, ChevronDown, ChevronRight, Ico } from "./Icons";

export interface AssistantToolCallsBarProps {
  calls: () => AssistantToolCall[];
}

export function AssistantToolCallsBar(props: AssistantToolCallsBarProps) {
  const expanded = signal(false);
  const header = () => summarizeToolCallsHeader(props.calls());

  return (
    <If when={props.calls().length > 0}>
      <View testID="assistant-tool-calls-bar" class="gap-1.5 self-start max-w-full">
        <View
          role="button"
          testID="assistant-tool-calls-toggle"
          accessibilityLabel={header().text}
          onPress={() => expanded.set(!expanded())}
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-secondary/60 active:opacity-75 self-start"
        >
          <Ico
            icon={header().failedCount > 0 ? AlertCircle : Check}
            size={12}
            class={
              header().failedCount > 0
                ? "text-red-500"
                : "text-emerald-600 dark:text-emerald-400"
            }
          />
          <Text
            class={
              header().failedCount > 0
                ? "text-[11.5px] font-medium text-red-600 dark:text-red-400"
                : "text-[11.5px] text-muted-foreground"
            }
          >
            {header().text}
          </Text>
          <Ico
            icon={expanded() ? ChevronDown : ChevronRight}
            size={12}
            class="text-muted-foreground/80"
          />
        </View>

        <If when={expanded()}>
          <View
            testID="assistant-tool-calls-list"
            class="rounded-lg bg-secondary/45 border border-border/60 px-3 py-2 gap-1.5"
          >
            {props.calls().map((tc) => {
              const title = humanizeToolLabel(tc.tool, tc.label);
              const detail = cleanToolSummary(tc.summary, tc.ok);
              const showDetail = Boolean(detail && detail !== tc.label && detail !== title);
              return (
                <View class="flex-row items-start gap-1.5">
                  <View class="pt-0.5" style={{ flexShrink: 0 }}>
                    <Ico
                      icon={tc.ok ? Check : AlertCircle}
                      size={11}
                      class={
                        tc.ok
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-red-500"
                      }
                    />
                  </View>
                  <Text
                    class={
                      tc.ok
                        ? "text-[11.5px] leading-[17px] text-muted-foreground flex-1"
                        : "text-[11.5px] leading-[17px] text-red-600 dark:text-red-400 flex-1"
                    }
                  >
                    {showDetail ? `${title} · ${detail}` : title}
                  </Text>
                </View>
              );
            })}
          </View>
        </If>
      </View>
    </If>
  );
}
