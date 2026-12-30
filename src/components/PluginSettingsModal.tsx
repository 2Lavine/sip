/**
 * [INPUT]: pluginStore (pluginSettingsTarget, upsertInstalledLocal), sipApi (savePluginSettings, testCommunityPlugin, pickLocalFolder), SipDialog, SipButton, Icons
 * [OUTPUT]: exports PluginSettingsModal — declarative settings form renderer for sip-plugin/v2 with Picker-First directory fields, masked secret inputs, and inline Test Connection proximity feedback
 * [POS]: Modal dialog opened from PluginMarketplaceView or PluginCatalogBrowserModal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { pluginSettingsTarget, upsertInstalledLocal } from "../store/pluginStore";
import type { PluginSettingFieldSpec } from "../types";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { AlertCircle, Check, CheckCircle2, FolderOpen, Ico, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function PluginSettingsModal() {
  const formValues = signal<Record<string, unknown>>({});
  const secretDrafts = signal<Record<string, string>>({});
  const saving = signal(false);
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string; logs: string[] } | null>(null);
  const saveOkText = signal<string | null>(null);

  effect(() => {
    const target = pluginSettingsTarget();
    if (!target) return;
    const init: Record<string, unknown> = {};
    for (const field of target.manifest.settingsSchema) {
      if (field.kind === "secret") continue;
      if (field.key in target.settings) {
        init[field.key] = target.settings[field.key];
      } else if (field.default !== undefined) {
        init[field.key] = field.default;
      } else if (field.kind === "boolean") {
        init[field.key] = false;
      } else {
        init[field.key] = "";
      }
    }
    formValues.set(init);
    secretDrafts.set({});
    testResult.set(null);
    saveOkText.set(null);
  });

  function updateField(key: string, value: unknown) {
    formValues.update((prev) => ({ ...prev, [key]: value }));
    saveOkText.set(null);
  }

  function updateSecret(key: string, value: string) {
    secretDrafts.update((prev) => ({ ...prev, [key]: value }));
    saveOkText.set(null);
  }

  async function pickDirectory(field: PluginSettingFieldSpec) {
    try {
      const picked = await sipApi.pickLocalFolder(field.label);
      if (picked.path) {
        updateField(field.key, picked.path);
      }
    } catch (e) {
      notify(String(e), "error");
    }
  }

  async function persist(): Promise<boolean> {
    const target = pluginSettingsTarget();
    if (!target) return false;
    saving.set(true);
    saveOkText.set(null);
    try {
      const nonEmptySecrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(secretDrafts())) {
        if (v.trim()) nonEmptySecrets[k] = v.trim();
      }
      const updated = await sipApi.savePluginSettings(
        target.manifest.id,
        formValues(),
        nonEmptySecrets,
      );
      upsertInstalledLocal(updated);
      secretDrafts.set({});
      saveOkText.set(t("plugins.settings.saved"));
      return true;
    } catch (e) {
      notify(String(e), "error");
      return false;
    } finally {
      saving.set(false);
    }
  }

  async function runTest() {
    const target = pluginSettingsTarget();
    if (!target || testing()) return;
    const saved = await persist();
    if (!saved) return;
    testing.set(true);
    testResult.set(null);
    try {
      const res = await sipApi.testCommunityPlugin(target.manifest.id);
      const msg = typeof res.data?.message === "string"
        ? res.data.message
        : t("plugins.settings.testOk", { ms: res.elapsedMs });
      testResult.set({ ok: true, text: `${msg} · ${res.elapsedMs} ms`, logs: res.logs ?? [] });
    } catch (e) {
      testResult.set({
        ok: false,
        text: t("plugins.settings.testFail", { error: e instanceof Error ? e.message : String(e) }),
        logs: [],
      });
    } finally {
      testing.set(false);
    }
  }

  return (
    <If when={pluginSettingsTarget() !== null}>
      {(() => {
        const target = pluginSettingsTarget()!;
        const schema = target.manifest.settingsSchema;
        return (
          <SipDialog
            open={true}
            onClose={() => pluginSettingsTarget.set(null)}
            testID="plugin-settings-dialog"
            width={560}
            title={t("plugins.settings.title", { name: target.manifest.name })}
            subtitle={target.manifest.tagline || target.manifest.description}
          >
            <Scroll class="flex-col" style={{ maxHeight: 420 }}>
              <View class="gap-4 pr-1">
                <Each of={schema}>
                  {(field) => {
                    const f = () => field();
                    const isSecretSaved = () =>
                      target.configuredSecrets.includes(f().key);
                    return (
                      <View class="gap-1.5">
                        <View class="flex-row items-center gap-1.5">
                          <Text class="text-[13px] font-medium text-foreground">{f().label}</Text>
                          <If when={f().required}>
                            <Text class="text-[11px] text-destructive">*</Text>
                          </If>
                          <If when={f().kind === "secret" && isSecretSaved()}>
                            <Text class="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                              {t("plugins.settings.secretSaved")}
                            </Text>
                          </If>
                        </View>
                        <If when={!!f().description}>
                          <Text class="text-[12px] text-muted-foreground leading-snug">
                            {f().description}
                          </Text>
                        </If>

                        <If when={f().kind === "directory"}>
                          <View class="flex-row items-center gap-2">
                            <View class="flex-1 min-w-0 px-3 py-2 rounded-lg border border-border bg-muted/40">
                              <Text class="text-[12.5px] text-foreground line-clamp-1">
                                {String(formValues()[f().key] || "未选择目录")}
                              </Text>
                            </View>
                            <SipButton
                              testID={`plugin-pick-dir-${f().key}`}
                              variant="secondary"
                              onPress={() => void pickDirectory(f())}
                              label={t("plugins.settings.pickDir")}
                              icon={FolderOpen}
                            />
                          </View>
                        </If>

                        <If when={f().kind === "boolean"}>
                          <View
                            testID={`plugin-toggle-${f().key}`}
                            role="button"
                            onPress={() => updateField(f().key, !Boolean(formValues()[f().key]))}
                            style={{ cursor: "pointer" }}
                            class={`self-start flex-row items-center gap-2 px-3 py-1.5 rounded-lg border ${
                              Boolean(formValues()[f().key])
                                ? "bg-foreground/10 border-foreground/25"
                                : "bg-background border-border"
                            }`}
                          >
                            <If when={Boolean(formValues()[f().key])}>
                              <Ico icon={Check} size={13} class={SIP_ACCENT.icon} />
                            </If>
                            <Text class="text-[12.5px] text-foreground">
                              {Boolean(formValues()[f().key]) ? "已开启" : "已关闭"}
                            </Text>
                          </View>
                        </If>

                        <If when={f().kind === "select"}>
                          <View class="flex-row flex-wrap gap-1.5">
                            <Each of={f().options ?? []}>
                              {(opt) => {
                                const selected = () =>
                                  String(formValues()[f().key] ?? f().default ?? "") === opt().value;
                                return (
                                  <View
                                    role="button"
                                    onPress={() => updateField(f().key, opt().value)}
                                    style={{ cursor: "pointer" }}
                                    class={`px-3 py-1.5 rounded-lg border ${
                                      selected()
                                        ? "bg-accent border-foreground/25"
                                        : "bg-background border-border hover:bg-accent"
                                    }`}
                                  >
                                    <Text class={`text-[12.5px] ${selected() ? `${SIP_ACCENT.text} font-medium` : "text-foreground"}`}>
                                      {opt().label}
                                    </Text>
                                  </View>
                                );
                              }}
                            </Each>
                          </View>
                        </If>

                        <If when={f().kind === "secret"}>
                          <Input
                            testID={`plugin-field-${f().key}`}
                            masked
                            value={secretDrafts()[f().key] ?? ""}
                            onChange={(e) => updateSecret(f().key, e.value)}
                            placeholder={isSecretSaved() ? t("plugins.settings.secretSaved") : (f().placeholder ?? "")}
                            class="px-3 py-2 rounded-lg border border-border bg-background text-[13px] text-foreground"
                          />
                        </If>

                        <If
                          when={
                            f().kind === "string" ||
                            f().kind === "url" ||
                            f().kind === "number" ||
                            f().kind === "textarea"
                          }
                        >
                          <Input
                            testID={`plugin-field-${f().key}`}
                            value={String(formValues()[f().key] ?? "")}
                            onChange={(e) => updateField(f().key, e.value)}
                            placeholder={f().placeholder ?? ""}
                            class="px-3 py-2 rounded-lg border border-border bg-background text-[13px] text-foreground"
                          />
                        </If>
                      </View>
                    );
                  }}
                </Each>

                <If when={testResult() !== null}>
                  <View
                    testID="plugin-test-result"
                    class={`p-3 rounded-xl gap-1.5 ${
                      testResult()!.ok ? "bg-emerald-500/10" : "bg-destructive/10"
                    }`}
                  >
                    <View class="flex-row items-center gap-2">
                      <Ico
                        icon={testResult()!.ok ? CheckCircle2 : AlertCircle}
                        size={14}
                        class={testResult()!.ok ? "text-emerald-600" : "text-destructive"}
                      />
                      <Text class={`text-[12.5px] font-medium flex-1 ${testResult()!.ok ? "text-emerald-700" : "text-destructive"}`}>
                        {testResult()!.text}
                      </Text>
                    </View>
                    <If when={testResult()!.logs.length > 0}>
                      <View class="gap-0.5 pt-1">
                        <Each of={testResult()!.logs.slice(0, 6)}>
                          {(line) => (
                            <Text class="text-[11px] text-muted-foreground">{line()}</Text>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                </If>
              </View>
            </Scroll>

            <View class="flex-row items-center justify-between pt-4 mt-3 border-t border-border">
              <View class="flex-row items-center gap-2">
                <SipButton
                  testID="plugin-test-btn"
                  variant="secondary"
                  loading={() => testing()}
                  label={() => (testing() ? t("plugins.settings.testing") : t("plugins.settings.test"))}
                  icon={RefreshCw}
                  onPress={() => void runTest()}
                />
                <If when={saveOkText() !== null}>
                  <Text class="text-[12px] text-emerald-600">{saveOkText()}</Text>
                </If>
              </View>
              <View class="flex-row items-center gap-2">
                <SipButton
                  variant="ghost"
                  label={t("plugins.settings.close")}
                  onPress={() => pluginSettingsTarget.set(null)}
                />
                <SipButton
                  testID="plugin-save-btn"
                  variant="primary"
                  loading={() => saving()}
                  label={() => (saving() ? t("plugins.settings.saving") : t("plugins.settings.save"))}
                  onPress={() => void persist()}
                />
              </View>
            </View>
          </SipDialog>
        );
      })()}
    </If>
  );
}
