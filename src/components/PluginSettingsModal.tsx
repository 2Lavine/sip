/**
 * [INPUT]: pluginStore (pluginSettingsTarget, upsertInstalledLocal, pluginUsageHint), sipApi (savePluginSettings, testCommunityPlugin, pluginSettingOptions, pickLocalFolder, discoverObsidianVaults), SipDialog, SipButton, Icons
 * [OUTPUT]: exports PluginSettingsModal — declarative settings form renderer for sip-plugin/v2.2 with Obsidian vault auto-detection chips, Picker-First directory fields, multi-select pills, tags chip input, dynamic option refresh, masked secret inputs, inline validation, usage guidance, Save & Close flow, and Test Connection proximity feedback
 * [POS]: Modal dialog opened from PluginMarketplaceView, SettingsPluginsPanel, PluginDeepLinkModal, or PluginCatalogView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  isPluginShownInSidebar,
  PLUGIN_SIDEBAR_NAME_KEY,
  PLUGIN_SIDEBAR_VISIBLE_KEY,
  pluginDisplayName,
  pluginSettingsTarget,
  pluginUsageHint,
  supportsSidebarPin,
  upsertInstalledLocal,
} from "../store/pluginStore";
import { SipSwitch } from "./SipMotion";
import type { PluginSettingFieldSpec, PluginSettingOption } from "../types";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  FolderOpen,
  Ico,
  Info,
  Plus,
  RefreshCw,
  X,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

function isVaultDirectoryField(pluginId: string, field: PluginSettingFieldSpec): boolean {
  if (field.kind !== "directory") return false;
  const hay = `${pluginId} ${field.key} ${field.label}`.toLowerCase();
  return hay.includes("obsidian") || hay.includes("vault");
}

export function PluginSettingsModal() {
  const formValues = signal<Record<string, unknown>>({});
  const secretDrafts = signal<Record<string, string>>({});
  const saving = signal(false);
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string; logs: string[] } | null>(null);
  const saveOkText = signal<string | null>(null);
  const validationError = signal<string | null>(null);
  const discoveredVaults = signal<Array<{ name: string; path: string }>>([]);
  const discoveringVaults = signal(false);
  const dynamicOptions = signal<Record<string, PluginSettingOption[]>>({});
  const refreshingOptionKey = signal<string | null>(null);
  const tagDrafts = signal<Record<string, string>>({});
  let vaultReqSeq = 0;

  effect(() => {
    const target = pluginSettingsTarget();
    const mySeq = ++vaultReqSeq;
    if (!target) {
      discoveredVaults.set([]);
      discoveringVaults.set(false);
      return;
    }
    const init: Record<string, unknown> = {};
    // Preserve host-managed underscore-prefixed preferences (e.g. sidebar pin & custom display name).
    for (const [k, v] of Object.entries(target.settings ?? {})) {
      if (k.startsWith("_")) init[k] = v;
    }
    if (supportsSidebarPin(target) && typeof init[PLUGIN_SIDEBAR_VISIBLE_KEY] !== "boolean") {
      init[PLUGIN_SIDEBAR_VISIBLE_KEY] = isPluginShownInSidebar(target);
    }
    let wantsVaultDiscovery = false;
    for (const field of target.manifest.settingsSchema) {
      if (isVaultDirectoryField(target.manifest.id, field)) {
        wantsVaultDiscovery = true;
      }
      if (field.kind === "secret") continue;
      if (field.key in target.settings) {
        init[field.key] = target.settings[field.key];
      } else if (field.default !== undefined) {
        init[field.key] = field.default;
      } else if (field.kind === "boolean") {
        init[field.key] = false;
      } else if (field.kind === "multi-select" || field.kind === "tags") {
        init[field.key] = [];
      } else {
        init[field.key] = "";
      }
    }
    formValues.set(init);
    secretDrafts.set({});
    dynamicOptions.set({});
    refreshingOptionKey.set(null);
    tagDrafts.set({});
    testResult.set(null);
    saveOkText.set(null);
    validationError.set(null);
    discoveredVaults.set([]);

    if (wantsVaultDiscovery) {
      discoveringVaults.set(true);
      void sipApi
        .discoverObsidianVaults()
        .then((res) => {
          if (mySeq !== vaultReqSeq) return;
          const seen = new Set<string>();
          const list: Array<{ name: string; path: string }> = [];
          for (const v of res.vaults ?? []) {
            const p = (v.path ?? "").trim();
            if (!p || seen.has(p)) continue;
            seen.add(p);
            list.push({ name: v.name || p, path: p });
          }
          discoveredVaults.set(list);
        })
        .catch(() => {
          if (mySeq === vaultReqSeq) discoveredVaults.set([]);
        })
        .finally(() => {
          if (mySeq === vaultReqSeq) discoveringVaults.set(false);
        });
    } else {
      discoveringVaults.set(false);
    }
  });

  function updateField(key: string, value: unknown) {
    formValues.update((prev) => ({ ...prev, [key]: value }));
    saveOkText.set(null);
    validationError.set(null);
  }

  function updateSecret(key: string, value: string) {
    secretDrafts.update((prev) => ({ ...prev, [key]: value }));
    saveOkText.set(null);
    validationError.set(null);
  }

  function stringArrayValue(key: string): string[] {
    const raw = formValues()[key];
    if (!Array.isArray(raw)) return [];
    return raw.map((v) => String(v ?? "").trim()).filter(Boolean);
  }

  function toggleMultiSelectOption(key: string, value: string) {
    const cur = stringArrayValue(key);
    const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
    updateField(key, next);
  }

  function addTagValue(key: string) {
    const draft = (tagDrafts()[key] ?? "").trim();
    if (!draft) return;
    const cur = stringArrayValue(key);
    if (!cur.includes(draft)) {
      updateField(key, [...cur, draft]);
    }
    tagDrafts.update((prev) => ({ ...prev, [key]: "" }));
  }

  function removeTagValue(key: string, value: string) {
    updateField(
      key,
      stringArrayValue(key).filter((v) => v !== value),
    );
  }

  function fieldOptions(field: PluginSettingFieldSpec): PluginSettingOption[] {
    return dynamicOptions()[field.key] ?? field.options ?? [];
  }

  async function refreshDynamicOptions(field: PluginSettingFieldSpec) {
    const target = pluginSettingsTarget();
    if (!target || !field.dynamicOptionsAction || refreshingOptionKey()) return;
    refreshingOptionKey.set(field.key);
    try {
      const res = await sipApi.pluginSettingOptions({
        id: target.manifest.id,
        pluginId: target.manifest.id,
        fieldKey: field.key,
        action: field.dynamicOptionsAction,
        settings: formValues(),
      });
      const rawOpts = Array.isArray(res.data?.options) ? res.data.options : [];
      const parsed: PluginSettingOption[] = rawOpts
        .map((item) => {
          if (typeof item === "string") return { value: item, label: item };
          if (item && typeof item === "object") {
            const obj = item as Record<string, unknown>;
            const value = String(obj.value ?? obj.id ?? "").trim();
            const label = String(obj.label ?? obj.name ?? value).trim();
            if (value) return { value, label };
          }
          return null;
        })
        .filter((x): x is PluginSettingOption => x !== null);
      dynamicOptions.update((prev) => ({ ...prev, [field.key]: parsed }));
      notify(t("plugins.settings.optionsRefreshed", { count: parsed.length }));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      refreshingOptionKey.set(null);
    }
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

  function validateRequiredFields(): string | null {
    const target = pluginSettingsTarget();
    if (!target) return null;
    for (const field of target.manifest.settingsSchema) {
      if (!field.required) continue;
      if (field.kind === "secret") {
        const hasDraft = Boolean((secretDrafts()[field.key] ?? "").trim());
        const hasSaved = target.configuredSecrets.includes(field.key);
        if (!hasDraft && !hasSaved) {
          return t("plugins.settings.requiredField", { label: field.label });
        }
      } else if (field.kind === "multi-select" || field.kind === "tags") {
        if (stringArrayValue(field.key).length === 0) {
          return t("plugins.settings.requiredField", { label: field.label });
        }
      } else {
        const raw = formValues()[field.key];
        if (typeof raw !== "boolean" && !String(raw ?? "").trim()) {
          return t("plugins.settings.requiredField", { label: field.label });
        }
      }
    }
    return null;
  }

  async function persist(opts: { closeOnSuccess: boolean }): Promise<boolean> {
    const target = pluginSettingsTarget();
    if (!target) return false;
    const err = validateRequiredFields();
    if (err) {
      validationError.set(err);
      return false;
    }
    saving.set(true);
    saveOkText.set(null);
    validationError.set(null);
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
      if (opts.closeOnSuccess) {
        pluginSettingsTarget.set(null);
        const hint = pluginUsageHint(
          updated.manifest.capabilities,
          updated.manifest.exportTargets,
        );
        notify(
          t("plugins.settings.savedWithHint", {
            name: pluginDisplayName(updated),
            hint,
          }),
        );
      } else {
        saveOkText.set(t("plugins.settings.saved"));
      }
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
    const saved = await persist({ closeOnSuccess: false });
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
        const usageHint = pluginUsageHint(
          target.manifest.capabilities,
          target.manifest.exportTargets,
        );
        return (
          <SipDialog
            open={true}
            onClose={() => pluginSettingsTarget.set(null)}
            testID="plugin-settings-dialog"
            width={580}
            title={t("plugins.settings.title", { name: pluginDisplayName(target) })}
            subtitle={target.manifest.tagline || target.manifest.description}
          >
            <Scroll class="flex-col" style={{ maxHeight: 460 }}>
              <View class="gap-4 pr-1">
                {/* Concise "Where to Use" banner (no left vertical accent bar) */}
                <View class="rounded-xl bg-muted/60 px-3.5 py-2.5 flex-row items-start gap-2">
                  <Ico icon={Info} size={14} class="text-muted-foreground mt-0.5 shrink-0" />
                  <Text class="flex-1 text-[12px] text-muted-foreground leading-relaxed">
                    {usageHint}
                  </Text>
                </View>

                <If when={supportsSidebarPin(target)}>
                  <View class="rounded-xl border border-border bg-card p-3.5 gap-3">
                    <Text class="text-[12px] font-semibold text-foreground/85">
                      {t("plugins.sidebar.sectionTitle")}
                    </Text>

                    <View class="flex-row items-center justify-between gap-3">
                      <View class="flex-1 min-w-0 gap-0.5">
                        <Text class="text-[13px] font-medium text-foreground">
                          {t("plugins.sidebar.showInSidebar")}
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground leading-snug">
                          {t("plugins.sidebar.showInSidebarDesc")}
                        </Text>
                      </View>
                      <SipSwitch
                        testID="plugin-sidebar-visible-switch"
                        checked={() => Boolean(formValues()[PLUGIN_SIDEBAR_VISIBLE_KEY])}
                        onToggle={() =>
                          updateField(
                            PLUGIN_SIDEBAR_VISIBLE_KEY,
                            !Boolean(formValues()[PLUGIN_SIDEBAR_VISIBLE_KEY]),
                          )
                        }
                        accessibilityLabel={t("plugins.sidebar.showInSidebar")}
                      />
                    </View>

                    <View class="gap-1.5 pt-2 border-t border-border/60">
                      <Text class="text-[12.5px] font-medium text-foreground">
                        {t("plugins.sidebar.displayNameLabel")}
                      </Text>
                      <Input
                        testID="plugin-sidebar-name-input"
                        value={String(formValues()[PLUGIN_SIDEBAR_NAME_KEY] ?? "")}
                        onChange={(e) => updateField(PLUGIN_SIDEBAR_NAME_KEY, e.value)}
                        placeholder={t("plugins.sidebar.displayNamePlaceholder", {
                          name: target.manifest.name,
                        })}
                        class="px-3 py-1.5 rounded-lg border border-border bg-background text-[13px] text-foreground"
                      />
                      <Text class="text-[11.5px] text-muted-foreground leading-snug">
                        {t("plugins.sidebar.displayNameDesc")}
                      </Text>
                    </View>
                  </View>
                </If>

                <Each of={schema}>
                  {(field) => {
                    const f = () => field();
                    const isSecretSaved = () =>
                      target.configuredSecrets.includes(f().key);
                    const showVaultChips = () =>
                      isVaultDirectoryField(target.manifest.id, f()) &&
                      discoveredVaults().length > 0;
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
                          <View class="gap-2">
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

                            <If when={showVaultChips()}>
                              <View class="gap-1.5 pt-0.5">
                                <Text class="text-[11.5px] font-medium text-muted-foreground">
                                  {t("plugins.settings.detectedVaults")}
                                </Text>
                                <View class="gap-1.5">
                                  <Each of={discoveredVaults()}>
                                    {(vault, idx) => {
                                      const v = () => vault();
                                      const selected = () =>
                                        String(formValues()[f().key] ?? "") === v().path;
                                      return (
                                        <View
                                          testID={`plugin-vault-chip-${idx()}`}
                                          role="button"
                                          onPress={() => updateField(f().key, v().path)}
                                          style={{ cursor: "pointer" }}
                                          class={`flex-row items-center gap-2.5 px-3 py-2 rounded-xl border ${
                                            selected()
                                              ? "bg-accent border-foreground/25"
                                              : "bg-card border-border hover:bg-accent/60"
                                          }`}
                                        >
                                          <Ico
                                            icon={selected() ? CheckCircle2 : FolderOpen}
                                            size={14}
                                            class={selected() ? SIP_ACCENT.icon : "text-muted-foreground"}
                                          />
                                          <View class="flex-1 min-w-0">
                                            <Text class={`text-[12.5px] font-medium line-clamp-1 ${selected() ? SIP_ACCENT.text : "text-foreground"}`}>
                                              {v().name}
                                            </Text>
                                            <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                              {v().path}
                                            </Text>
                                          </View>
                                          <If when={selected()}>
                                            <Text class="text-[11px] px-2 py-0.5 rounded-full bg-background/80 text-foreground/80">
                                              {t("plugins.settings.vaultSelected")}
                                            </Text>
                                          </If>
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </View>
                              </View>
                            </If>

                            <If
                              when={
                                isVaultDirectoryField(target.manifest.id, f()) &&
                                discoveringVaults()
                              }
                            >
                              <Text class="text-[11.5px] text-muted-foreground">
                                {t("plugins.settings.detectingVaults")}
                              </Text>
                            </If>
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
                          <View class="gap-2">
                            <View class="flex-row flex-wrap items-center gap-1.5">
                              <Each of={fieldOptions(f())}>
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
                              <If when={Boolean(f().dynamicOptionsAction)}>
                                <SipButton
                                  testID={`plugin-refresh-options-${f().key}`}
                                  variant="ghost"
                                  icon={RefreshCw}
                                  loading={() => refreshingOptionKey() === f().key}
                                  label={() =>
                                    refreshingOptionKey() === f().key
                                      ? t("plugins.settings.refreshingOptions")
                                      : t("plugins.settings.refreshOptions")
                                  }
                                  onPress={() => void refreshDynamicOptions(f())}
                                />
                              </If>
                            </View>
                          </View>
                        </If>

                        <If when={f().kind === "multi-select"}>
                          <View class="gap-2">
                            <View class="flex-row flex-wrap items-center gap-1.5">
                              <Each of={fieldOptions(f())}>
                                {(opt) => {
                                  const selected = () => stringArrayValue(f().key).includes(opt().value);
                                  return (
                                    <View
                                      testID={`plugin-multiselect-${f().key}-${opt().value}`}
                                      role="button"
                                      onPress={() => toggleMultiSelectOption(f().key, opt().value)}
                                      style={{ cursor: "pointer" }}
                                      class={`flex-row items-center gap-1 px-3 py-1.5 rounded-full border ${
                                        selected()
                                          ? "bg-accent border-foreground/25"
                                          : "bg-background border-border hover:bg-accent"
                                      }`}
                                    >
                                      <If when={selected()}>
                                        <Ico icon={Check} size={11.5} class={SIP_ACCENT.icon} />
                                      </If>
                                      <Text class={`text-[12px] ${selected() ? `${SIP_ACCENT.text} font-medium` : "text-foreground"}`}>
                                        {opt().label}
                                      </Text>
                                    </View>
                                  );
                                }}
                              </Each>
                              <If when={Boolean(f().dynamicOptionsAction)}>
                                <SipButton
                                  testID={`plugin-refresh-options-${f().key}`}
                                  variant="ghost"
                                  icon={RefreshCw}
                                  loading={() => refreshingOptionKey() === f().key}
                                  label={() =>
                                    refreshingOptionKey() === f().key
                                      ? t("plugins.settings.refreshingOptions")
                                      : t("plugins.settings.refreshOptions")
                                  }
                                  onPress={() => void refreshDynamicOptions(f())}
                                />
                              </If>
                            </View>
                          </View>
                        </If>

                        <If when={f().kind === "tags"}>
                          <View class="gap-2">
                            <If when={stringArrayValue(f().key).length > 0}>
                              <View class="flex-row flex-wrap gap-1.5">
                                <Each of={stringArrayValue(f().key)}>
                                  {(tag) => (
                                    <View class="flex-row items-center gap-1 px-2.5 py-1 rounded-full bg-muted border border-border">
                                      <Text class="text-[12px] text-foreground">{tag()}</Text>
                                      <View
                                        role="button"
                                        accessibilityLabel={t("plugins.settings.removeTag", { tag: tag() })}
                                        style={{ cursor: "pointer" }}
                                        onPress={() => removeTagValue(f().key, tag())}
                                        class="rounded-full p-0.5 hover:bg-accent active:opacity-75"
                                      >
                                        <Ico icon={X} size={11} class="text-muted-foreground" />
                                      </View>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </If>
                            <View class="flex-row items-center gap-2">
                              <Input
                                testID={`plugin-tag-input-${f().key}`}
                                value={tagDrafts()[f().key] ?? ""}
                                onChange={(e) => tagDrafts.update((prev) => ({ ...prev, [f().key]: e.value }))}
                                onSubmit={() => addTagValue(f().key)}
                                placeholder={f().placeholder ?? t("plugins.settings.tagPlaceholder")}
                                class="flex-1 px-3 py-1.5 rounded-lg border border-border bg-background text-[12.5px] text-foreground"
                              />
                              <SipButton
                                testID={`plugin-tag-add-${f().key}`}
                                variant="secondary"
                                icon={Plus}
                                label={t("plugins.settings.addTag")}
                                onPress={() => addTagValue(f().key)}
                              />
                            </View>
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

                <If when={validationError() !== null}>
                  <View
                    testID="plugin-validation-error"
                    class="p-3 rounded-xl bg-destructive/10 flex-row items-center gap-2"
                  >
                    <Ico icon={AlertCircle} size={14} class="text-destructive" />
                    <Text class="text-[12.5px] text-destructive flex-1">
                      {validationError()}
                    </Text>
                  </View>
                </If>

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
                  label={() => (saving() ? t("plugins.settings.saving") : t("plugins.settings.saveAndClose"))}
                  onPress={() => void persist({ closeOnSuccess: true })}
                />
              </View>
            </View>
          </SipDialog>
        );
      })()}
    </If>
  );
}
