/**
 * [INPUT]: xiaowai 提供匹配依据和协作进度。助理页面负责原句回跳。
 * [OUTPUT]: 查看本机依据，提交选读或原句核对请求。保留分工回执。
 * [POS]: 小歪专属对话的尾部。用户明确提交前不调用云模型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { assistantBusy, assistantConfig, switchingSession } from "../store/assistant";
import { cancelTeam, checkXiaowai, dismissItem, saveTeam, savingTask, startTeam, task, teamBusy, xiaowaiItem } from "../store/xiaowai";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

export function XiaowaiPanel(props: { hasDraft: () => boolean; quickRead: () => void; open: () => void; maxWidth: () => number }) {
  const sources = signal(false);
  const workers = signal(false);
  const item = xiaowaiItem;
  const canRecall = () => assistantConfig().learningHistoryEnabled !== false && !assistantConfig().privateSessions?.includes("0");
  const busy = () => switchingSession() || assistantBusy() || savingTask();
  const start = () => {
    const hit = item();
    if (!hit || busy()) return;
    const question = t("xiaowai.request", { title: hit.title });
    void startTeam(question, hit.quote);
  };
  return (
    <View testID="xiaowai-panel" class="w-full gap-2" style={{ maxWidth: props.maxWidth() }}>
      <If when={!task() && canRecall() && !!item()}>
        <View testID="xiaowai-item" class="gap-2">
          <Text class="text-[13px] text-muted-foreground">{item()?.reason ?? ""}</Text>
          <Text class="text-[16px] font-semibold text-foreground">{item()?.title ?? ""}</Text>
          <If when={!!item()?.quote}>
            <Text class="text-[14px] leading-[23px] text-foreground line-clamp-4">{item()?.quote ?? ""}</Text>
          </If>
          <If when={sources()}>
            <Text testID="xiaowai-evidence" class="text-[13px] leading-[21px] text-muted-foreground">{item()?.signals.join("\n") ?? ""}</Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <SipButton size="sm" testID="xiaowai-read" label={t("xiaowai.read")} onPress={props.open} />
            <SipButton size="sm" variant="secondary" testID="xiaowai-check-source" disabled={busy}
              label={t("xiaowai.check")} onPress={start} />
            <SipButton size="sm" testID="xiaowai-why" label={t("xiaowai.why")} variant="ghost" onPress={() => sources.update(v => !v)} />
            <SipButton size="sm" testID="xiaowai-ignore" label={t("xiaowai.ignore")} variant="ghost" onPress={dismissItem} />
          </View>
        </View>
      </If>
      <If when={!task() && canRecall()}>
        <If when={!!item() && !props.hasDraft()}>
          <Text class="w-full text-[12px] leading-[19px] text-muted-foreground">{t("xiaowai.hint")}</Text>
        </If>
        <If when={!item()}>
          <View class="flex-row flex-wrap gap-2 items-center justify-center">
            <SipButton size="sm" testID="xiaowai-check" variant="secondary" label={t("xiaowai.find")} onPress={() => void checkXiaowai(true)} />
            <SipButton size="sm" testID="xiaowai-quick" variant="secondary" label={t("assistant.quickFive")} disabled={busy} onPress={props.quickRead} />
          </View>
        </If>
      </If>
      <If when={!!task()}>
        <View class="gap-2" testID="xiaowai-task">
          <Text class="text-[14px] font-semibold text-foreground line-clamp-3">{task()?.question ?? ""}</Text>
          <If when={teamBusy()}>
            <Text class="text-[13px] leading-[21px] text-muted-foreground">
              {task()?.stage === "synthesizing" ? t("xiaowai.synthesis") : t("xiaowai.working")}
            </Text>
          </If>
          <If when={!!task()?.error}>
            <Text class="text-[13px] leading-[21px] text-muted-foreground">{task()?.error ?? ""}</Text>
          </If>
          <If when={!!task()?.report}>
            <Text testID="xiaowai-answer" class="text-[15px] leading-[25px] text-foreground">{task()?.report?.answer ?? ""}</Text>
            <If when={workers()}>
              <Text class="text-[14px] leading-[23px] text-foreground">
                {[...(task()?.report?.workers.map(w => w.name + "\n" + w.answer) ?? []), ...(task()?.report?.sources ?? [])].join("\n\n")}
              </Text>
            </If>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <If when={!!task()?.report}>
              <SipButton testID="xiaowai-save" size="sm" label={t("xiaowai.save")} disabled={busy} onPress={() => void saveTeam()} />
              <SipButton testID="xiaowai-workers" size="sm" variant="secondary" label={t("xiaowai.workers")} onPress={() => workers.update(v => !v)} />
            </If>
            <If when={!!task()?.error}>
              <SipButton size="sm" label={t("xiaowai.retry")} disabled={busy} onPress={() => void startTeam(task()?.question ?? "", task()?.context)} />
            </If>
            <SipButton testID="xiaowai-cancel" size="sm" variant="ghost" disabled={savingTask}
              label={() => teamBusy() ? t("xiaowai.cancel") : t("xiaowai.close")} onPress={cancelTeam} />
          </View>
        </View>
      </If>
    </View>
  );
}
