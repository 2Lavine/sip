// [INPUT]: 统一设置给出本机模型。任务列表提供扩展和桌面共用的下载进度。
// [OUTPUT]: 默认展示两个轻量模型、已安装项与当前选择。下载不切换音色。逐项确认删除本机副本。
// [POS]: SettingsTtsSection 负责试听、导入和保存。这里管理本机模型。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
import { computed, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { activeTasks, notify, refreshActiveTasksNow, unifiedSettings } from "../store/appStore";
import { localModels } from "../utils/ttsCatalog";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

export function LocalVoiceModels(props: {
  current: () => string;
  select: (model: string) => void;
  removed: (id: string) => void;
}) {
  const expanded = signal(false);
  const busy = signal(false);
  const pending = signal<{ id: string; label: string } | null>(null);
  const models = computed(localModels);
  const neu = computed(() => !!unifiedSettings()?.ttsPresets?.some(p => p.id === "neutts"));
  const task = computed(() => activeTasks().find(task => task.id.startsWith("local-tts:") && !task.done));
  const visible = computed(() => models().filter(m =>
    expanded() || m.id === "pokka" || m.id === "mili" || m.installed || props.current() === m.id || task()?.id === "local-tts:" + m.id
  ));
  const canExpand = computed(() => models().some(m => !m.installed && m.id !== "pokka" && m.id !== "mili" && props.current() !== m.id));
  async function remove() {
    const target = pending();
    if (!target || busy()) return;
    busy.set(true);
    try {
      const settings = await sipApi.deleteLocalVoice(target.id);
      const current = unifiedSettings();
      if (current) unifiedSettings.set({
        ...current, localTts: settings.localTts, ttsPresets: settings.ttsPresets,
        neuttsInstalled: settings.neuttsInstalled,
      });
      if (target.id !== "neutts" || !settings.ttsPresets.some(p => p.id === "neutts")) {
        props.removed(target.id);
      }
      pending.set(null);
    } catch {
      notify(t("offlineVoice.removeFailed"), "error");
    } finally { busy.set(false); }
  }

  async function download(id: string, cancel: boolean) {
    if (busy()) return;
    busy.set(true);
    try {
      if (cancel) await sipApi.cancelLocalVoice(id);
      else await sipApi.downloadLocalVoice(id);
      await refreshActiveTasksNow();
    } catch (error) {
      notify(String(error), "error");
    } finally { busy.set(false); }
  }
  return (
    <View class="gap-2 rounded-xl bg-sidebar p-3">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-xs font-medium text-foreground">{t("offlineVoice.hint")}</Text>
        <If when={canExpand()}>
          <SipButton testID="tts-local-more" variant="secondary" size="xs"
            label={() => expanded() ? t("offlineVoice.less") : t("offlineVoice.more")}
            onPress={() => expanded.set(!expanded())} />
        </If>
      </View>
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={neu()}>
          <View class="flex-row items-center gap-1">
            <SipButton testID="tts-engine-neutts" size="sm" variant={() => props.current() === "neutts" ? "primary" : "secondary"}
              label="NeuTTS Mini 1" onPress={() => props.select("neutts")} />
            <If when={!!unifiedSettings()?.neuttsInstalled}>
              <SipButton testID="tts-remove-neutts" size="xs" variant="ghost" disabled={busy}
                label={t("offlineVoice.remove")} onPress={() => pending.set({ id: "neutts", label: "NeuTTS Mini 1" })} />
            </If>
          </View>
        </If>
        <Each of={visible()}>
          {(item) => {
            const running = () => task()?.id === "local-tts:" + item().id;
            const label = () => {
              const m = item();
              if (m.installed) return m.label;
              if (running()) return m.label + " · " + Math.floor((task()?.progress ?? 0) * 100) + "% · " + t("offlineVoice.cancel");
              return t("offlineVoice.download") + " " + m.label + " · " + Math.ceil(m.bytes / 1e6) + " MB";
            };
            return (
              <View class="flex-row items-center gap-1">
                <SipButton testID={`tts-local-${item().id}`} size="sm" label={label}
                  disabled={() => !item().installed && (busy() || (!!task() && !running()))}
                  variant={() => props.current() === item().id && item().installed ? "primary" : "secondary"}
                  onPress={() => item().installed ? props.select(item().id) : void download(item().id, running())} />
                <If when={item().installed && !running()}>
                  <SipButton testID={`tts-remove-${item().id}`} size="xs" variant="ghost" disabled={busy}
                    label={t("offlineVoice.remove")} onPress={() => pending.set(item())} />
                </If>
              </View>
            );
          }}
        </Each>
      </View>
      <If when={!!pending()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="flex-1 text-xs text-foreground">{t("offlineVoice.confirmRemove", { label: pending()?.label ?? "" })}</Text>
          <SipButton testID="tts-remove-cancel" size="xs" variant="secondary" disabled={busy}
            label={t("offlineVoice.cancel")} onPress={() => pending.set(null)} />
          <SipButton testID="tts-remove-confirm" size="xs" variant="danger" disabled={busy}
            label={t("offlineVoice.remove")} onPress={() => void remove()} />
        </View>
      </If>
    </View>
  );
}
