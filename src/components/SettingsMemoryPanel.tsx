/**
 * [INPUT]: sipApi memory-index RPCs, openAiMemoryModal from ../store/aiMemory, settingsSubTab/notify from ../store/appStore, t from ../utils/i18n, SettingsSegmentedTabs/SettingsSecretField/SettingsSwitchRow from ./SettingsPrimitives, SipButton, SipSpinner, settingAnchor, Icons (no Sparkles/left-border bars)
 * [OUTPUT]: exports SettingsMemoryPanel with two tabs (向量引擎 / 索引与记忆): disabled/local/cloud embedding configuration, managed Qwen3-Embedding-0.6B model download & folder picker, Ollama/LM Studio switcher, cloud provider selector with reused AI key badge and privacy switches, proximity probe feedback, status summary, category counts, inline two-step clear/remove confirmation, 8 scope toggles, and reader memory profile shortcut
 * [POS]: Mounted as Settings › 记忆与索引 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { openAiMemoryModal } from "../store/aiMemory";
import { notify, settingsSubTab } from "../store/appStore";
import type {
  EmbeddingBackend,
  EmbeddingPreset,
  MemoryIndexPayload,
  MemoryIndexSettings,
  MemoryIndexStatus,
  MemoryProbeResult,
  MemoryScopeFlags,
} from "../types";
import { t } from "../utils/i18n";
import { sipColorTransition, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Cloud,
  Cpu,
  Download,
  EyeOff,
  FolderOpen,
  Ico,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Server,
  Trash2,
  X,
} from "./Icons";
import { settingAnchor } from "./SettingsJump";
import {
  SettingsSecretField,
  SettingsSegmentedTabs,
  SettingsSwitchRow,
} from "./SettingsPrimitives";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

const DEFAULT_QUANT = "Q8_0";
const OLLAMA_DEFAULT_URL = "http://127.0.0.1:11434";
const OLLAMA_DEFAULT_MODEL = "qwen3-embedding:0.6b";
const LMSTUDIO_DEFAULT_URL = "http://127.0.0.1:1234/v1";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function shortFingerprint(fp?: string | null): string {
  if (!fp) return "";
  const clean = fp.trim();
  if (clean.length <= 28) return clean;
  return `${clean.slice(0, 18)}…${clean.slice(-8)}`;
}

function cloneConfig(cfg: MemoryIndexSettings): MemoryIndexSettings {
  return {
    ...cfg,
    scopes: { ...cfg.scopes },
  };
}

function defaultScopes(): MemoryScopeFlags {
  return {
    highlights: true,
    weread: true,
    assistant: true,
    docNotes: true,
    obsidian: true,
    articles: false,
    episodes: false,
    books: false,
  };
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case "disabled":
      return t("memoryIndex.phaseDisabled");
    case "idle":
      return t("memoryIndex.phaseIdle");
    case "downloading":
      return t("memoryIndex.phaseDownloading");
    case "indexing":
      return t("memoryIndex.phaseIndexing");
    case "paused":
      return t("memoryIndex.phasePaused");
    case "ready":
      return t("memoryIndex.phaseReady");
    case "error":
      return t("memoryIndex.phaseError");
    default:
      return phase || t("memoryIndex.phaseIdle");
  }
}

function phasePillClasses(phase: string): { box: string; text: string } {
  switch (phase) {
    case "ready":
      return {
        box: "bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/70 dark:border-emerald-900/50",
        text: "text-emerald-700 dark:text-emerald-400",
      };
    case "indexing":
    case "downloading":
      return {
        box: "bg-sip-dot/12 border border-sip-dot/25",
        text: SIP_ACCENT.text,
      };
    case "error":
      return {
        box: "bg-red-50 dark:bg-red-950/50 border border-red-200/70 dark:border-red-900/50",
        text: "text-red-700 dark:text-red-400",
      };
    case "paused":
      return {
        box: "bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-900/50",
        text: "text-amber-700 dark:text-amber-400",
      };
    default:
      return {
        box: "bg-muted border border-border/60",
        text: "text-muted-foreground",
      };
  }
}

function ProbeFeedback(props: { result: () => MemoryProbeResult | null }) {
  const r = () => props.result();
  return (
    <If when={Boolean(r())}>
      <If
        when={Boolean(r()?.ok)}
        else={
          <View
            testID="memory-probe-result-error"
            class="flex-row items-center gap-1.5 rounded-lg border border-red-200/70 dark:border-red-900/50 bg-red-50/80 dark:bg-red-950/35 px-2.5 py-1.5 max-w-[360px]"
          >
            <Ico icon={AlertCircle} size={13} class="text-red-600 dark:text-red-400 shrink-0" />
            <Text class="text-[11.5px] text-red-700 dark:text-red-300">
              {r()?.error || t("memoryIndex.probeFailed")}
            </Text>
          </View>
        }
      >
        <View
          testID="memory-probe-result-ok"
          class="flex-row items-center gap-1.5 rounded-lg border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50/80 dark:bg-emerald-950/35 px-2.5 py-1.5"
        >
          <Ico icon={Check} size={13} class="text-emerald-600 dark:text-emerald-400 shrink-0" />
          <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
            {t("memoryIndex.probeOk", {
              dims: String(r()?.dimensions ?? "—"),
              ms: String(r()?.latencyMs ?? 0),
            })}
          </Text>
        </View>
      </If>
    </If>
  );
}

export function SettingsMemoryPanel() {
  const activeTab = () => (settingsSubTab() === "index" ? "index" : "engine");

  const loading = signal(true);
  const loadError = signal("");
  const payload = signal<MemoryIndexPayload | null>(null);

  // Draft state for engine editing
  const draftMode = signal<"disabled" | "local" | "cloud">("disabled");
  const localQuant = signal(DEFAULT_QUANT);
  const localModelDir = signal("");
  const localServerKind = signal<"ollama" | "lmstudio">("ollama");
  const localServerUrl = signal(OLLAMA_DEFAULT_URL);
  const localServerModel = signal(OLLAMA_DEFAULT_MODEL);

  const cloudProviderId = signal("siliconflow");
  const cloudModel = signal("");
  const cloudBaseUrl = signal("");
  const cloudKeyInput = signal("");
  const editingCloudKey = signal(false);
  const allowCloudDocuments = signal(false);
  const allowCloudQueries = signal(false);

  // Action states
  const savingKey = signal<"" | "disabled" | "managed" | "local_server" | "cloud" | "scope">("");
  const lastSavedTag = signal<"" | "disabled" | "managed" | "local_server" | "cloud" | "scope">("");
  const probingTarget = signal<"" | "local_server" | "cloud">("");
  const localProbe = signal<MemoryProbeResult | null>(null);
  const cloudProbe = signal<MemoryProbeResult | null>(null);

  const downloadingModel = signal(false);
  const cancellingDownload = signal(false);
  const removingModel = signal(false);
  const confirmRemoveModel = signal(false);
  let sawDownloading = false;

  const rebuilding = signal(false);
  const togglingPause = signal(false);
  const clearing = signal(false);
  const confirmClearIndex = signal(false);
  const scopeError = signal("");

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let savedFlashTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimers() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (savedFlashTimer !== null) {
      clearTimeout(savedFlashTimer);
      savedFlashTimer = null;
    }
  }

  cleanup(clearTimers);

  function flashSaved(tag: "disabled" | "managed" | "local_server" | "cloud" | "scope") {
    lastSavedTag.set(tag);
    if (savedFlashTimer !== null) clearTimeout(savedFlashTimer);
    savedFlashTimer = setTimeout(() => {
      if (lastSavedTag() === tag) lastSavedTag.set("");
      savedFlashTimer = null;
    }, 2400);
  }

  function hydrateFromPayload(data: MemoryIndexPayload, resetDrafts = true) {
    payload.set(data);
    if (!resetDrafts) return;
    const c = data.config;
    if (c.backend === "cloud") {
      draftMode.set("cloud");
    } else if (c.backend === "managed_local" || c.backend === "local_server") {
      draftMode.set("local");
    } else {
      draftMode.set("disabled");
    }
    localQuant.set(c.localQuantization || DEFAULT_QUANT);
    localModelDir.set(c.localModelDir || "");
    const kind = c.localServerKind === "lmstudio" ? "lmstudio" : "ollama";
    localServerKind.set(kind);
    localServerUrl.set(
      c.localServerUrl || (kind === "lmstudio" ? LMSTUDIO_DEFAULT_URL : OLLAMA_DEFAULT_URL),
    );
    localServerModel.set(c.localServerModel || (kind === "ollama" ? OLLAMA_DEFAULT_MODEL : ""));

    const cloudList = (data.presets ?? []).filter((p) => p.group === "cloud");
    const chosenId = c.cloudProviderId || cloudList[0]?.id || "siliconflow";
    cloudProviderId.set(chosenId);
    const preset = cloudList.find((p) => p.id === chosenId);
    cloudModel.set(c.cloudModel || preset?.defaultModel || "");
    cloudBaseUrl.set(c.cloudBaseUrl || preset?.baseUrl || "");
    allowCloudDocuments.set(Boolean(c.allowCloudDocuments));
    allowCloudQueries.set(Boolean(c.allowCloudQueries));
  }

  async function refreshStatusOnly() {
    const current = payload();
    if (!current) return;
    try {
      const nextStatus = await sipApi.memoryIndexStatus();
      payload.set({
        ...current,
        status: nextStatus,
      });
      const stillDownloading = Boolean(nextStatus.downloadActive) || nextStatus.phase === "downloading";
      if (stillDownloading) {
        sawDownloading = true;
      } else {
        downloadingModel.set(false);
        cancellingDownload.set(false);
        if (sawDownloading && nextStatus.managedModelReady) {
          sawDownloading = false;
          notify(t("memoryIndex.downloadReadyToast"));
        } else if (sawDownloading) {
          sawDownloading = false;
        }
      }
      schedulePollIfActive(nextStatus);
    } catch {
      // Keep polling quiet on transient errors
    }
  }

  function schedulePollIfActive(status: MemoryIndexStatus) {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (status.downloadActive || status.phase === "downloading") {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void refreshStatusOnly();
      }, 600);
    } else if (status.phase === "indexing") {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void refreshStatusOnly();
      }, 1200);
    }
  }

  async function loadInitial() {
    loading.set(true);
    loadError.set("");
    try {
      const data = await sipApi.memoryIndexGet();
      hydrateFromPayload(data, true);
      schedulePollIfActive(data.status);
    } catch (e) {
      loadError.set(String(e));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void loadInitial();
  });

  const savedConfig = computed<MemoryIndexSettings>(() =>
    payload()?.config ?? {
      backend: "disabled",
      localQuantization: DEFAULT_QUANT,
      localModelDir: null,
      localServerKind: "ollama",
      localServerUrl: OLLAMA_DEFAULT_URL,
      localServerModel: OLLAMA_DEFAULT_MODEL,
      cloudProviderId: "siliconflow",
      cloudModel: "BAAI/bge-m3",
      cloudBaseUrl: null,
      dimensions: 0,
      scopes: defaultScopes(),
      allowCloudDocuments: false,
      allowCloudQueries: false,
      paused: false,
    },
  );

  const status = computed<MemoryIndexStatus | null>(() => payload()?.status ?? null);

  const cloudPresets = computed<EmbeddingPreset[]>(() =>
    (payload()?.presets ?? []).filter((p) => p.group === "cloud"),
  );

  const localPresets = computed<EmbeddingPreset[]>(() =>
    (payload()?.presets ?? []).filter((p) => p.group === "local_server"),
  );

  const selectedCloudPreset = computed<EmbeddingPreset | undefined>(() =>
    cloudPresets().find((p) => p.id === cloudProviderId()) ?? cloudPresets()[0],
  );

  const discoveredLocalModels = computed<string[]>(() => {
    const discovered = payload()?.localServerModels ?? [];
    if (discovered.length > 0) return discovered;
    const preset = localPresets().find((p) => p.id === localServerKind());
    if (preset?.models?.length) return preset.models;
    if (localServerKind() === "ollama") return [OLLAMA_DEFAULT_MODEL];
    return [];
  });

  const isReusedAiKey = computed(() => {
    const p = selectedCloudPreset();
    if (!p) return false;
    return p.keySource === "ai" || (p.hasSharedKey && !p.hasDedicatedKey);
  });

  const hasSavedCloudKey = computed(() => {
    const p = selectedCloudPreset();
    if (!p) return false;
    return p.hasDedicatedKey;
  });

  function buildConfigForBackend(backend: EmbeddingBackend): MemoryIndexSettings {
    const base = cloneConfig(savedConfig());
    base.backend = backend;
    base.localQuantization = localQuant() || DEFAULT_QUANT;
    base.localModelDir = localModelDir().trim() || null;
    base.localServerKind = localServerKind();
    base.localServerUrl = localServerUrl().trim();
    base.localServerModel = localServerModel().trim();
    base.cloudProviderId = cloudProviderId();
    base.cloudModel = cloudModel().trim();
    base.cloudBaseUrl =
      cloudProviderId() === "custom" ? cloudBaseUrl().trim() || null : null;
    base.allowCloudDocuments = allowCloudDocuments();
    base.allowCloudQueries = allowCloudQueries();
    return base;
  }

  async function saveConfig(
    nextConfig: MemoryIndexSettings,
    tag: "disabled" | "managed" | "local_server" | "cloud" | "scope",
    apiKey?: string,
  ) {
    const current = payload();
    if (!current || savingKey() !== "") return;
    savingKey.set(tag);
    if (tag === "scope") scopeError.set("");
    try {
      const updated = await sipApi.memoryIndexConfigure({
        expectedRevision: current.status.revision,
        config: nextConfig,
        ...(apiKey?.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      hydrateFromPayload(updated, tag !== "scope");
      if (tag === "cloud") {
        cloudKeyInput.set("");
        editingCloudKey.set(false);
      }
      schedulePollIfActive(updated.status);
      flashSaved(tag);
      notify(t("memoryIndex.savedToast"));
    } catch (e) {
      const msg = String(e);
      if (tag === "scope") scopeError.set(msg);
      notify(t("memoryIndex.saveFailed", { error: msg }), "error");
    } finally {
      savingKey.set("");
    }
  }

  function switchLocalServerKind(kind: "ollama" | "lmstudio") {
    localServerKind.set(kind);
    localProbe.set(null);
    const preset = localPresets().find((p) => p.id === kind);
    if (kind === "ollama") {
      localServerUrl.set(preset?.baseUrl || OLLAMA_DEFAULT_URL);
      localServerModel.set(preset?.defaultModel || OLLAMA_DEFAULT_MODEL);
    } else {
      localServerUrl.set(preset?.baseUrl || LMSTUDIO_DEFAULT_URL);
      localServerModel.set(preset?.defaultModel || "");
    }
  }

  function selectCloudProvider(preset: EmbeddingPreset) {
    cloudProviderId.set(preset.id);
    cloudModel.set(preset.defaultModel || preset.models[0] || "");
    cloudBaseUrl.set(preset.id === "custom" ? preset.baseUrl || "" : preset.baseUrl || "");
    cloudKeyInput.set("");
    editingCloudKey.set(false);
    cloudProbe.set(null);
  }

  async function runProbe(target: "local_server" | "cloud") {
    if (probingTarget() !== "") return;
    probingTarget.set(target);
    if (target === "local_server") localProbe.set(null);
    else cloudProbe.set(null);
    try {
      const cfg = buildConfigForBackend(target);
      const res = await sipApi.memoryIndexProbe({
        config: cfg,
        ...(target === "cloud" && cloudKeyInput().trim()
          ? { apiKey: cloudKeyInput().trim() }
          : {}),
      });
      if (target === "local_server") localProbe.set(res);
      else cloudProbe.set(res);
    } catch (e) {
      const errRes: MemoryProbeResult = {
        ok: false,
        dimensions: null,
        batchSupported: false,
        latencyMs: 0,
        error: String(e),
      };
      if (target === "local_server") localProbe.set(errRes);
      else cloudProbe.set(errRes);
    } finally {
      probingTarget.set("");
    }
  }

  async function handleDownloadModel() {
    if (downloadingModel() || status()?.downloadActive) return;
    downloadingModel.set(true);
    cancellingDownload.set(false);
    sawDownloading = true;
    try {
      const res = await sipApi.memoryIndexDownloadModel(localQuant() || DEFAULT_QUANT);
      const current = payload();
      if (current) {
        payload.set({ ...current, status: res.status });
      }
      if (!res.status.downloadActive && res.status.phase !== "downloading") {
        downloadingModel.set(false);
        if (res.status.managedModelReady) {
          sawDownloading = false;
          notify(t("memoryIndex.downloadReadyToast"));
        }
      }
      schedulePollIfActive(res.status);
    } catch (e) {
      downloadingModel.set(false);
      sawDownloading = false;
      notify(t("memoryIndex.downloadFailed", { error: String(e) }), "error");
    }
  }

  async function handleCancelDownload() {
    if (cancellingDownload()) return;
    cancellingDownload.set(true);
    try {
      const res = await sipApi.memoryIndexCancelModelDownload();
      const current = payload();
      if (current) {
        payload.set({ ...current, status: res.status });
      }
      if (!res.status.downloadActive && res.status.phase !== "downloading") {
        downloadingModel.set(false);
        cancellingDownload.set(false);
        sawDownloading = false;
      } else {
        schedulePollIfActive(res.status);
      }
    } catch (e) {
      cancellingDownload.set(false);
      notify(String(e), "error");
    }
  }

  async function handleRemoveModel() {
    if (removingModel()) return;
    removingModel.set(true);
    try {
      const res = await sipApi.memoryIndexRemoveModel(localQuant() || DEFAULT_QUANT);
      const current = payload();
      if (current) {
        payload.set({ ...current, status: res.status });
      }
      confirmRemoveModel.set(false);
      notify(t("memoryIndex.removedToast"));
    } catch (e) {
      notify(t("memoryIndex.removeFailed", { error: String(e) }), "error");
    } finally {
      removingModel.set(false);
    }
  }

  async function handlePickModelFolder() {
    try {
      const picked = await sipApi.pickLocalFolder(t("memoryIndex.pickFolderPrompt"));
      if (!picked?.path) return;
      localModelDir.set(picked.path);
      const next = buildConfigForBackend(savedConfig().backend);
      next.localModelDir = picked.path;
      await saveConfig(next, "managed");
    } catch (e) {
      notify(t("memoryIndex.pickFolderFailed", { error: String(e) }), "error");
    }
  }

  async function handleRebuild() {
    const current = payload();
    if (!current || rebuilding()) return;
    rebuilding.set(true);
    try {
      const res = await sipApi.memoryIndexRebuild(current.status.revision);
      payload.set({ ...current, status: res.status });
      schedulePollIfActive(res.status);
      notify(t("memoryIndex.rebuildStarted"));
    } catch (e) {
      notify(t("memoryIndex.rebuildFailed", { error: String(e) }), "error");
    } finally {
      rebuilding.set(false);
    }
  }

  async function handleTogglePause() {
    const current = payload();
    if (!current || togglingPause()) return;
    togglingPause.set(true);
    try {
      const isPaused = current.status.phase === "paused" || current.config.paused;
      const res = isPaused
        ? await sipApi.memoryIndexResume()
        : await sipApi.memoryIndexPause();
      payload.set({
        ...current,
        config: { ...current.config, paused: !isPaused },
        status: res.status,
      });
      schedulePollIfActive(res.status);
    } catch (e) {
      notify(t("memoryIndex.pauseFailed", { error: String(e) }), "error");
    } finally {
      togglingPause.set(false);
    }
  }

  async function handleClearIndex() {
    const current = payload();
    if (!current || clearing()) return;
    clearing.set(true);
    try {
      const res = await sipApi.memoryIndexClear(current.status.revision, false);
      payload.set({ ...current, status: res.status });
      confirmClearIndex.set(false);
      notify(t("memoryIndex.clearedToast", { n: String(res.removedChunks) }));
    } catch (e) {
      notify(t("memoryIndex.clearFailed", { error: String(e) }), "error");
    } finally {
      clearing.set(false);
    }
  }

  async function toggleScope(key: keyof MemoryScopeFlags) {
    const current = payload();
    if (!current) return;
    const next = cloneConfig(current.config);
    next.scopes[key] = !next.scopes[key];
    await saveConfig(next, "scope");
  }

  const categoryCounts = computed(() => {
    const map = status()?.indexedByKind ?? {};
    return [
      { id: "highlights", label: t("memoryIndex.catHighlights"), count: (map.highlight ?? 0) + (map.doc_note ?? 0) },
      { id: "weread", label: t("memoryIndex.catWeRead"), count: (map.weread_highlight ?? 0) + (map.weread_book ?? 0) },
      { id: "articles", label: t("memoryIndex.catArticles"), count: map.article ?? 0 },
      { id: "episodes", label: t("memoryIndex.catEpisodes"), count: map.episode_sub ?? 0 },
      { id: "books", label: t("memoryIndex.catBooks"), count: map.book_passage ?? 0 },
      { id: "assistant", label: t("memoryIndex.catAssistant"), count: map.assistant_qa ?? 0 },
      { id: "obsidian", label: t("memoryIndex.catObsidian"), count: map.obsidian ?? 0 },
    ];
  });

  const scopeRows = computed<Array<{ key: keyof MemoryScopeFlags; title: string; desc: string }>>(() => [
    { key: "highlights", title: t("memoryIndex.scopeHighlights"), desc: t("memoryIndex.scopeHighlightsDesc") },
    { key: "weread", title: t("memoryIndex.scopeWeRead"), desc: t("memoryIndex.scopeWeReadDesc") },
    { key: "assistant", title: t("memoryIndex.scopeAssistant"), desc: t("memoryIndex.scopeAssistantDesc") },
    { key: "docNotes", title: t("memoryIndex.scopeDocNotes"), desc: t("memoryIndex.scopeDocNotesDesc") },
    { key: "obsidian", title: t("memoryIndex.scopeObsidian"), desc: t("memoryIndex.scopeObsidianDesc") },
    { key: "articles", title: t("memoryIndex.scopeArticles"), desc: t("memoryIndex.scopeArticlesDesc") },
    { key: "episodes", title: t("memoryIndex.scopeEpisodes"), desc: t("memoryIndex.scopeEpisodesDesc") },
    { key: "books", title: t("memoryIndex.scopeBooks"), desc: t("memoryIndex.scopeBooksDesc") },
  ]);

  const progressRatio = computed(() => {
    const st = status();
    if (!st) return 0;
    const total = st.totalIndexed + st.pending;
    if (total <= 0) return 0;
    return Math.max(0.04, Math.min(1, st.totalIndexed / total));
  });

  const managedActive = () => savedConfig().backend === "managed_local";
  const localServerActive = () => savedConfig().backend === "local_server";
  const cloudActive = () => savedConfig().backend === "cloud";
  const disabledActive = () => savedConfig().backend === "disabled";
  const isDownloading = () =>
    downloadingModel() || Boolean(status()?.downloadActive) || status()?.phase === "downloading";
  const downloadDoneBytes = () => Math.max(0, status()?.downloadDoneBytes ?? 0);
  const downloadTotalBytes = () => Math.max(0, status()?.downloadTotalBytes ?? 639_446_688);
  const downloadPercent = () => {
    const total = downloadTotalBytes();
    if (total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.floor((downloadDoneBytes() / total) * 100)));
  };
  const hasPartialDownload = () =>
    !status()?.managedModelReady && !isDownloading() && downloadDoneBytes() > 0;

  return (
    <View class="gap-4" testID="settings-memory-panel">
      <SettingsSegmentedTabs
        tabs={[
          { id: "engine", label: t("settings.tabs.memoryEngine") },
          { id: "index", label: t("settings.tabs.memoryIndex") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      <If
        when={!loading()}
        else={
          <View class="flex-row items-center gap-2.5 rounded-2xl border border-border bg-card p-5">
            <SipSpinner size={15} />
            <Text class="text-[13px] text-muted-foreground">{t("memoryIndex.loading")}</Text>
          </View>
        }
      >
        <If
          when={!loadError()}
          else={
            <View class="flex-row items-center justify-between gap-3 rounded-2xl border border-red-200/70 dark:border-red-900/50 bg-red-50/70 dark:bg-red-950/30 p-4">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <Ico icon={AlertCircle} size={15} class="text-red-600 dark:text-red-400 shrink-0" />
                <Text class="text-[12.5px] text-red-700 dark:text-red-300">
                  {t("memoryIndex.loadFailed", { error: loadError() })}
                </Text>
              </View>
              <SipButton
                label={t("memoryIndex.retry")}
                size="sm"
                variant="secondary"
                icon={RefreshCw}
                onPress={() => void loadInitial()}
              />
            </View>
          }
        >
          <If
            when={activeTab() === "index"}
            else={
              /* ── Tab 1: 向量引擎 ────────────────────────────────────────── */
              <View class="gap-4">
                {/* 3-option mode selector */}
                <View class="flex-row gap-3">
                  {/* Disabled */}
                  <View
                    testID="memory-mode-disabled"
                    role="button"
                    activeStyle={sipPressStyle(false, 0.98)}
                    style={{ cursor: "pointer", borderCurve: "continuous", ...sipColorTransition(120) }}
                    onPress={() => {
                      draftMode.set("disabled");
                      if (!disabledActive()) {
                        void saveConfig(buildConfigForBackend("disabled"), "disabled");
                      }
                    }}
                    class={
                      draftMode() === "disabled"
                        ? "flex-1 rounded-2xl border border-sip-dot/35 bg-sip-dot/[0.06] p-3.5 gap-1"
                        : "flex-1 rounded-2xl border border-border bg-card hover:bg-accent p-3.5 gap-1"
                    }
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={EyeOff} size={14} class={draftMode() === "disabled" ? SIP_ACCENT.icon : "text-muted-foreground"} />
                        <Text class="text-[13.5px] font-semibold text-foreground">{t("memoryIndex.modeDisabled")}</Text>
                      </View>
                      <If when={disabledActive()}>
                        <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2 py-0.5">
                          <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                          <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>{t("memoryIndex.activeBadge")}</Text>
                        </View>
                      </If>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground">{t("memoryIndex.modeDisabledDesc")}</Text>
                  </View>

                  {/* Local */}
                  <View
                    testID="memory-mode-local"
                    role="button"
                    activeStyle={sipPressStyle(false, 0.98)}
                    style={{ cursor: "pointer", borderCurve: "continuous", ...sipColorTransition(120) }}
                    onPress={() => draftMode.set("local")}
                    class={
                      draftMode() === "local"
                        ? "flex-1 rounded-2xl border border-sip-dot/35 bg-sip-dot/[0.06] p-3.5 gap-1"
                        : "flex-1 rounded-2xl border border-border bg-card hover:bg-accent p-3.5 gap-1"
                    }
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={Cpu} size={14} class={draftMode() === "local" ? SIP_ACCENT.icon : "text-muted-foreground"} />
                        <Text class="text-[13.5px] font-semibold text-foreground">{t("memoryIndex.modeLocal")}</Text>
                      </View>
                      <If when={managedActive() || localServerActive()}>
                        <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2 py-0.5">
                          <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                          <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>{t("memoryIndex.activeBadge")}</Text>
                        </View>
                      </If>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground">{t("memoryIndex.modeLocalDesc")}</Text>
                  </View>

                  {/* Cloud */}
                  <View
                    testID="memory-mode-cloud"
                    role="button"
                    activeStyle={sipPressStyle(false, 0.98)}
                    style={{ cursor: "pointer", borderCurve: "continuous", ...sipColorTransition(120) }}
                    onPress={() => draftMode.set("cloud")}
                    class={
                      draftMode() === "cloud"
                        ? "flex-1 rounded-2xl border border-sip-dot/35 bg-sip-dot/[0.06] p-3.5 gap-1"
                        : "flex-1 rounded-2xl border border-border bg-card hover:bg-accent p-3.5 gap-1"
                    }
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={Cloud} size={14} class={draftMode() === "cloud" ? SIP_ACCENT.icon : "text-muted-foreground"} />
                        <Text class="text-[13.5px] font-semibold text-foreground">{t("memoryIndex.modeCloud")}</Text>
                      </View>
                      <If when={cloudActive()}>
                        <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2 py-0.5">
                          <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                          <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>{t("memoryIndex.activeBadge")}</Text>
                        </View>
                      </If>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground">{t("memoryIndex.modeCloudDesc")}</Text>
                  </View>
                </View>

                {/* Disabled hint */}
                <If when={draftMode() === "disabled"}>
                  <View class="rounded-2xl border border-border bg-card p-5 gap-2">
                    <Text class="text-[13.5px] font-medium text-foreground">{t("memoryIndex.disabledSummaryTitle")}</Text>
                    <Text class="text-[12px] text-muted-foreground">{t("memoryIndex.disabledSummaryDesc")}</Text>
                  </View>
                </If>

                {/* Local mode: Card A (Managed Qwen3) + Card B (Ollama / LM Studio) */}
                <If when={draftMode() === "local"}>
                  <View class="gap-4">
                    {/* Card A: Built-in Qwen3-Embedding-0.6B */}
                    <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-row items-center gap-2">
                          <Ico icon={Cpu} size={15} class={SIP_ACCENT.icon} />
                          <Text class="text-[14px] font-semibold text-foreground">{t("memoryIndex.managedTitle")}</Text>
                        </View>
                        <View
                          class={
                            status()?.managedModelReady
                              ? "flex-row items-center gap-1 rounded-full border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5"
                              : isDownloading()
                                ? "flex-row items-center gap-1 rounded-full border border-sip-dot/25 bg-sip-dot/10 px-2.5 py-0.5"
                                : "flex-row items-center gap-1 rounded-full border border-border/60 bg-muted px-2.5 py-0.5"
                          }
                        >
                          <If when={status()?.managedModelReady}>
                            <Ico icon={Check} size={11} class="text-emerald-600 dark:text-emerald-400" />
                          </If>
                          <If when={isDownloading()}>
                            <SipSpinner size={10} />
                          </If>
                          <Text
                            class={
                              status()?.managedModelReady
                                ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
                                : isDownloading()
                                  ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                                  : "text-[11px] font-medium text-muted-foreground"
                            }
                          >
                            {status()?.managedModelReady
                              ? t("memoryIndex.modelReady")
                              : isDownloading()
                                ? t("memoryIndex.modelDownloading")
                                : t("memoryIndex.modelNotDownloaded")}
                          </Text>
                        </View>
                      </View>

                      <View class="flex-row flex-wrap items-center gap-2">
                        <View class="rounded-lg bg-muted px-2.5 py-1">
                          <Text class="text-[11.5px] font-mono text-muted-foreground">
                            {`${localQuant() || DEFAULT_QUANT} (~639 MB)`}
                          </Text>
                        </View>
                      <If when={Boolean(localModelDir().trim())}>
                        <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar px-2.5 py-1 max-w-[360px]">
                          <Ico icon={FolderOpen} size={12} class="text-muted-foreground shrink-0" />
                          <Text class="text-[11.5px] font-mono text-foreground">
                            {localModelDir()}
                          </Text>
                          <View
                            role="button"
                            style={{ cursor: "pointer" }}
                            onPress={() => {
                              localModelDir.set("");
                              const next = buildConfigForBackend(savedConfig().backend);
                              next.localModelDir = null;
                              void saveConfig(next, "managed");
                            }}
                            class="rounded p-0.5 hover:bg-accent"
                          >
                            <Ico icon={X} size={11} class="text-muted-foreground" />
                          </View>
                        </View>
                      </If>
                      </View>

                      <Text class="text-[12px] text-muted-foreground">{t("memoryIndex.managedDesc")}</Text>

                      <If when={isDownloading()}>
                        <View testID="memory-model-download-progress" class="gap-2 rounded-xl bg-muted/65 px-3.5 py-2.5">
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-2 flex-1 min-w-0">
                              <SipSpinner size={12} />
                              <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                                {() =>
                                  status()?.downloadStage === "verifying"
                                    ? t("memoryIndex.verifyingModel")
                                    : status()?.activeMessage || t("memoryIndex.downloadingModel")
                                }
                              </Text>
                            </View>
                            <Text
                              class="text-[12px] font-semibold text-foreground shrink-0"
                              style={{ fontVariant: ["tabular-nums"] }}
                            >
                              {() => `${downloadPercent()}%`}
                            </Text>
                          </View>
                          <View class="w-full h-[6px] rounded-full bg-background/80 overflow-hidden">
                            <View
                              class="h-full rounded-full bg-sip-dot"
                              style={{ width: `${downloadPercent()}%` }}
                            />
                          </View>
                          <View class="flex-row flex-wrap items-center justify-between gap-2">
                            <Text
                              class="text-[11px] text-muted-foreground"
                              style={{ fontVariant: ["tabular-nums"] }}
                            >
                              {() => {
                                const sizeText = `${formatBytes(downloadDoneBytes())} / ${formatBytes(downloadTotalBytes())}`;
                                const speed = status()?.downloadSpeedBps ?? 0;
                                return speed > 0
                                  ? `${sizeText} · ${formatBytes(speed)}/s · ${t("memoryIndex.downloadResumeSupported")}`
                                  : `${sizeText} · ${t("memoryIndex.downloadResumeSupported")}`;
                              }}
                            </Text>
                          </View>
                        </View>
                      </If>

                      <If when={hasPartialDownload()}>
                        <View testID="memory-model-resume-hint" class="gap-1.5 rounded-xl bg-muted/55 px-3.5 py-2.5">
                          <Text
                            class="text-[11.5px] text-foreground/85"
                            style={{ fontVariant: ["tabular-nums"] }}
                          >
                            {() =>
                              t("memoryIndex.downloadPausedHint", {
                                done: formatBytes(downloadDoneBytes()),
                                total: formatBytes(downloadTotalBytes()),
                                pct: String(downloadPercent()),
                              })
                            }
                          </Text>
                          <View class="w-full h-[4px] rounded-full bg-background/80 overflow-hidden">
                            <View
                              class="h-full rounded-full bg-sip-dot/70"
                              style={{ width: `${downloadPercent()}%` }}
                            />
                          </View>
                        </View>
                      </If>

                      <If when={!isDownloading() && !status()?.managedModelReady && Boolean(status()?.downloadError)}>
                        <View testID="memory-model-download-error" class="flex-row items-center gap-2 rounded-lg bg-red-50/80 dark:bg-red-950/35 px-3 py-2">
                          <Ico icon={AlertCircle} size={13} class="text-red-600 dark:text-red-400 shrink-0" />
                          <Text class="text-[11.5px] text-red-700 dark:text-red-300 flex-1 min-w-0">
                            {() => t("memoryIndex.downloadFailedInline", { error: status()?.downloadError || "" })}
                          </Text>
                        </View>
                      </If>

                      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-1">
                        <View class="flex-row flex-wrap items-center gap-2">
                          <If when={!status()?.managedModelReady}>
                            <If
                              when={isDownloading()}
                              else={
                                <SipButton
                                  testID="memory-model-download-btn"
                                  label={() =>
                                    hasPartialDownload()
                                      ? t("memoryIndex.resumeDownload")
                                      : t("memoryIndex.downloadModel")
                                  }
                                  icon={Download}
                                  size="sm"
                                  variant="secondary"
                                  slowThresholdMs={0}
                                  safetyTimeoutMs={0}
                                  onPress={() => void handleDownloadModel()}
                                />
                              }
                            >
                              <SipButton
                                testID="memory-model-pause-btn"
                                label={t("memoryIndex.pauseDownload")}
                                loadingLabel={t("memoryIndex.pausingDownload")}
                                icon={Pause}
                                size="sm"
                                variant="secondary"
                                loading={cancellingDownload}
                                disabled={() => status()?.downloadStage === "verifying"}
                                slowThresholdMs={0}
                                safetyTimeoutMs={0}
                                onPress={() => void handleCancelDownload()}
                              />
                            </If>
                          </If>
                          <SipButton
                            testID="memory-model-pick-folder-btn"
                            label={t("memoryIndex.pickLocalFolder")}
                            icon={FolderOpen}
                            size="sm"
                            variant="secondary"
                            onPress={() => void handlePickModelFolder()}
                          />
                          <If when={status()?.managedModelReady}>
                            <If
                              when={confirmRemoveModel()}
                              else={
                                <SipButton
                                  testID="memory-model-remove-btn"
                                  label={t("memoryIndex.removeModel")}
                                  icon={Trash2}
                                  size="sm"
                                  variant="ghost"
                                  onPress={() => confirmRemoveModel.set(true)}
                                />
                              }
                            >
                              <View class="flex-row items-center gap-1.5 rounded-lg border border-red-200/70 dark:border-red-900/50 bg-red-50/70 dark:bg-red-950/35 px-2 py-1">
                                <SipButton
                                  testID="memory-model-remove-confirm-btn"
                                  label={t("memoryIndex.confirmRemove")}
                                  loadingLabel={t("memoryIndex.removing")}
                                  size="xs"
                                  variant="danger"
                                  loading={removingModel}
                                  onPress={() => void handleRemoveModel()}
                                />
                                <SipButton
                                  label={t("memoryIndex.cancel")}
                                  size="xs"
                                  variant="ghost"
                                  onPress={() => confirmRemoveModel.set(false)}
                                />
                              </View>
                            </If>
                          </If>
                        </View>
                        <View class="flex-row items-center gap-2">
                          <If when={lastSavedTag() === "managed"}>
                            <Text class="text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                              {t("memoryIndex.savedInline")}
                            </Text>
                          </If>
                          <SipButton
                            testID="memory-managed-enable-btn"
                            label={() =>
                              managedActive()
                                ? t("memoryIndex.currentDefault")
                                : t("memoryIndex.enableManaged")
                            }
                            loadingLabel={t("memoryIndex.saving")}
                            done={managedActive}
                            doneLabel={t("memoryIndex.currentDefault")}
                            size="sm"
                            variant={() => (managedActive() ? "secondary" : "primary")}
                            disabled={managedActive}
                            loading={() => savingKey() === "managed"}
                            onPress={() => void saveConfig(buildConfigForBackend("managed_local"), "managed")}
                          />
                        </View>
                      </View>
                    </View>

                    {/* Card B: Local Server (Ollama / LM Studio) */}
                    <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-row items-center gap-2">
                          <Ico icon={Server} size={15} class={SIP_ACCENT.icon} />
                          <Text class="text-[14px] font-semibold text-foreground">{t("memoryIndex.localServerTitle")}</Text>
                        </View>
                        <If when={localServerActive()}>
                          <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2.5 py-0.5">
                            <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                            <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>{t("memoryIndex.activeBadge")}</Text>
                          </View>
                        </If>
                      </View>

                      {/* Ollama / LM Studio quick switch */}
                      <View class="flex-row items-center gap-2">
                        <Each of={[
                          { id: "ollama" as const, label: "Ollama" },
                          { id: "lmstudio" as const, label: "LM Studio" },
                        ]}>
                          {(item) => {
                            const active = () => localServerKind() === item().id;
                            return (
                              <View
                                testID={`memory-local-kind-${item().id}`}
                                role="button"
                                style={{ cursor: "pointer", ...sipColorTransition(120) }}
                                onPress={() => switchLocalServerKind(item().id)}
                                class={
                                  active()
                                    ? "rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-80"
                                    : "rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-80"
                                }
                              >
                                <Text
                                  class={
                                    active()
                                      ? "text-[12px] font-medium text-primary-foreground"
                                      : "text-[12px] text-muted-foreground"
                                  }
                                >
                                  {item().label}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>

                      <View class="gap-2.5">
                        <View class="gap-1">
                          <Text class="text-[11px] font-medium text-muted-foreground">{t("memoryIndex.serviceUrl")}</Text>
                          <View class="rounded-lg border border-border bg-background px-3 py-2">
                            <Input
                              testID="memory-local-url-input"
                              value={localServerUrl()}
                              placeholder={OLLAMA_DEFAULT_URL}
                              onChange={(e) => {
                                localServerUrl.set(e.value);
                                localProbe.set(null);
                              }}
                              class="text-[12.5px] font-mono text-foreground"
                            />
                          </View>
                        </View>
                        <View class="gap-1">
                          <Text class="text-[11px] font-medium text-muted-foreground">{t("memoryIndex.modelName")}</Text>
                          <View class="rounded-lg border border-border bg-background px-3 py-2">
                            <Input
                              testID="memory-local-model-input"
                              value={localServerModel()}
                              placeholder={OLLAMA_DEFAULT_MODEL}
                              onChange={(e) => {
                                localServerModel.set(e.value);
                                localProbe.set(null);
                              }}
                              class="text-[12.5px] font-mono text-foreground"
                            />
                          </View>
                        </View>
                        <If when={discoveredLocalModels().length > 0}>
                          <View class="flex-row flex-wrap gap-1.5">
                            <Each of={discoveredLocalModels()}>
                              {(modelId) => {
                                const selected = () => localServerModel().trim() === modelId();
                                return (
                                  <View
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    onPress={() => {
                                      localServerModel.set(modelId());
                                      localProbe.set(null);
                                    }}
                                    class={
                                      selected()
                                        ? "rounded-md border border-sip-dot/35 bg-sip-dot/12 px-2 py-1"
                                        : "rounded-md border border-border bg-sidebar hover:bg-accent px-2 py-1"
                                    }
                                  >
                                    <Text
                                      class={
                                        selected()
                                          ? `text-[11px] font-mono font-medium ${SIP_ACCENT.text}`
                                          : "text-[11px] font-mono text-muted-foreground"
                                      }
                                    >
                                      {modelId()}
                                    </Text>
                                  </View>
                                );
                              }}
                            </Each>
                          </View>
                        </If>
                      </View>

                      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-1">
                        <View class="flex-row flex-wrap items-center gap-2">
                          <SipButton
                            testID="memory-local-probe-btn"
                            label={t("memoryIndex.testConnection")}
                            loadingLabel={t("memoryIndex.testing")}
                            size="sm"
                            variant="secondary"
                            loading={() => probingTarget() === "local_server"}
                            onPress={() => void runProbe("local_server")}
                          />
                          <ProbeFeedback result={localProbe} />
                        </View>
                        <View class="flex-row items-center gap-2">
                          <If when={lastSavedTag() === "local_server"}>
                            <Text class="text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                              {t("memoryIndex.savedInline")}
                            </Text>
                          </If>
                          <SipButton
                            testID="memory-local-save-btn"
                            label={t("memoryIndex.saveAndEnable")}
                            loadingLabel={t("memoryIndex.saving")}
                            size="sm"
                            variant="primary"
                            loading={() => savingKey() === "local_server"}
                            onPress={() => void saveConfig(buildConfigForBackend("local_server"), "local_server")}
                          />
                        </View>
                      </View>
                    </View>
                  </View>
                </If>

                {/* Cloud mode */}
                <If when={draftMode() === "cloud"}>
                  <View class="rounded-2xl border border-border bg-card p-5 gap-4">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2">
                        <Ico icon={Cloud} size={15} class={SIP_ACCENT.icon} />
                        <Text class="text-[14px] font-semibold text-foreground">{t("memoryIndex.cloudTitle")}</Text>
                      </View>
                      <If when={isReusedAiKey()}>
                        <View
                          testID="memory-cloud-reused-key-badge"
                          class="flex-row items-center gap-1 rounded-full border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5"
                        >
                          <Ico icon={Check} size={11} class="text-emerald-600 dark:text-emerald-400" />
                          <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            {t("memoryIndex.reusedAiKey")}
                          </Text>
                        </View>
                      </If>
                    </View>

                    {/* Provider chips */}
                    <View class="flex-row flex-wrap gap-1.5">
                      <Each of={cloudPresets()}>
                        {(preset) => {
                          const active = () => cloudProviderId() === preset().id;
                          return (
                            <View
                              testID={`memory-cloud-provider-${preset().id}`}
                              role="button"
                              style={{ cursor: "pointer", ...sipColorTransition(120) }}
                              onPress={() => selectCloudProvider(preset())}
                              class={
                                active()
                                  ? "flex-row items-center gap-1 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-80"
                                  : "flex-row items-center gap-1 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-80"
                              }
                            >
                              <Text
                                class={
                                  active()
                                    ? "text-[12px] font-medium text-primary-foreground"
                                    : "text-[12px] text-muted-foreground"
                                }
                              >
                                {preset().name}
                              </Text>
                              <If when={preset().hasDedicatedKey || preset().hasSharedKey}>
                                <Ico
                                  icon={Check}
                                  size={11}
                                  class={active() ? "text-primary-foreground" : SIP_ACCENT.icon}
                                />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>

                    {/* Base URL for custom provider */}
                    <If when={cloudProviderId() === "custom"}>
                      <View class="gap-1">
                        <Text class="text-[11px] font-medium text-muted-foreground">{t("memoryIndex.baseUrl")}</Text>
                        <View class="rounded-lg border border-border bg-background px-3 py-2">
                          <Input
                            testID="memory-cloud-base-url-input"
                            value={cloudBaseUrl()}
                            placeholder="https://api.example.com/v1"
                            onChange={(e) => {
                              cloudBaseUrl.set(e.value);
                              cloudProbe.set(null);
                            }}
                            class="text-[12.5px] font-mono text-foreground"
                          />
                        </View>
                      </View>
                    </If>

                    {/* Model chips + custom input */}
                    <View class="gap-2">
                      <Text class="text-[11px] font-medium text-muted-foreground">{t("memoryIndex.modelName")}</Text>
                      <If when={(selectedCloudPreset()?.models ?? []).length > 0}>
                        <View class="flex-row flex-wrap gap-1.5">
                          <Each of={selectedCloudPreset()?.models ?? []}>
                            {(modelId) => {
                              const selected = () => cloudModel().trim() === modelId();
                              return (
                                <View
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  onPress={() => {
                                    cloudModel.set(modelId());
                                    cloudProbe.set(null);
                                  }}
                                  class={
                                    selected()
                                      ? "rounded-md border border-sip-dot/35 bg-sip-dot/12 px-2 py-1"
                                      : "rounded-md border border-border bg-sidebar hover:bg-accent px-2 py-1"
                                  }
                                >
                                  <Text
                                    class={
                                      selected()
                                        ? `text-[11px] font-mono font-medium ${SIP_ACCENT.text}`
                                        : "text-[11px] font-mono text-muted-foreground"
                                    }
                                  >
                                    {modelId()}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                      <View class="rounded-lg border border-border bg-background px-3 py-2">
                        <Input
                          testID="memory-cloud-model-input"
                          value={cloudModel()}
                          placeholder={selectedCloudPreset()?.defaultModel || "BAAI/bge-m3"}
                          onChange={(e) => {
                            cloudModel.set(e.value);
                            cloudProbe.set(null);
                          }}
                          class="text-[12.5px] font-mono text-foreground"
                        />
                      </View>
                    </View>

                    {/* API Key (optional override when reusing AI key) */}
                    <SettingsSecretField
                      testID="memory-cloud-api-key-field"
                      label={
                        isReusedAiKey()
                          ? t("memoryIndex.apiKeyOptionalLabel")
                          : t("memoryIndex.apiKeyLabel", {
                              name: selectedCloudPreset()?.name ?? cloudProviderId(),
                            })
                      }
                      hasSavedKey={hasSavedCloudKey}
                      editing={editingCloudKey}
                      onToggleEdit={(v) => editingCloudKey.set(v)}
                      value={cloudKeyInput}
                      onChange={(v) => {
                        cloudKeyInput.set(v);
                        cloudProbe.set(null);
                      }}
                      placeholder={() =>
                        isReusedAiKey()
                          ? t("memoryIndex.apiKeyOptionalPlaceholder")
                          : t("memoryIndex.apiKeyPlaceholder")
                      }
                    />

                    {/* Explicit privacy switches */}
                    <View class="rounded-xl border border-border bg-sidebar/50 overflow-hidden">
                      <SettingsSwitchRow
                        testID="memory-allow-cloud-docs"
                        title={t("memoryIndex.allowCloudDocs")}
                        desc={t("memoryIndex.allowCloudDocsDesc")}
                        checked={allowCloudDocuments}
                        onToggle={() => allowCloudDocuments.set(!allowCloudDocuments())}
                      />
                      <SettingsSwitchRow
                        testID="memory-allow-cloud-queries"
                        title={t("memoryIndex.allowCloudQueries")}
                        desc={t("memoryIndex.allowCloudQueriesDesc")}
                        checked={allowCloudQueries}
                        onToggle={() => allowCloudQueries.set(!allowCloudQueries())}
                        borderedTop
                      />
                    </View>

                    {/* Actions + proximity feedback */}
                    <View class="flex-row flex-wrap items-center justify-between gap-2 pt-1">
                      <View class="flex-row flex-wrap items-center gap-2">
                        <SipButton
                          testID="memory-cloud-probe-btn"
                          label={t("memoryIndex.testConnection")}
                          loadingLabel={t("memoryIndex.testing")}
                          size="sm"
                          variant="secondary"
                          loading={() => probingTarget() === "cloud"}
                          onPress={() => void runProbe("cloud")}
                        />
                        <ProbeFeedback result={cloudProbe} />
                      </View>
                      <View class="flex-row items-center gap-2">
                        <If when={lastSavedTag() === "cloud"}>
                          <Text class="text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                            {t("memoryIndex.savedInline")}
                          </Text>
                        </If>
                        <SipButton
                          testID="memory-cloud-save-btn"
                          label={t("memoryIndex.saveAndEnable")}
                          loadingLabel={t("memoryIndex.saving")}
                          size="sm"
                          variant="primary"
                          loading={() => savingKey() === "cloud"}
                          onPress={() =>
                            void saveConfig(
                              buildConfigForBackend("cloud"),
                              "cloud",
                              cloudKeyInput(),
                            )
                          }
                        />
                      </View>
                    </View>
                  </View>
                </If>
              </View>
            }
          >
            {/* ── Tab 2: 索引与记忆 ────────────────────────────────────────── */}
            <View class="gap-4" ref={settingAnchor("memory-index")} testID="settings-target-memory-index">
              {/* Status summary card */}
              <View class="rounded-2xl border border-border bg-card p-5 gap-4">
                <View class="flex-row items-center justify-between gap-3">
                  <View class="flex-row items-center gap-2">
                    <Ico icon={Layers} size={15} class={SIP_ACCENT.icon} />
                    <Text class="text-[14px] font-semibold text-foreground">{t("memoryIndex.statusTitle")}</Text>
                  </View>
                  <View
                    testID="memory-status-phase"
                    class={`flex-row items-center gap-1.5 rounded-full px-2.5 py-0.5 ${phasePillClasses(status()?.phase ?? "idle").box}`}
                  >
                    <If when={status()?.phase === "indexing" || status()?.phase === "downloading"}>
                      <SipSpinner size={10} />
                    </If>
                    <Text class={`text-[11px] font-medium ${phasePillClasses(status()?.phase ?? "idle").text}`}>
                      {phaseLabel(status()?.phase ?? "idle")}
                    </Text>
                  </View>
                </View>

                {/* Key metrics */}
                <View class="flex-row flex-wrap gap-3">
                  <View class="flex-1 min-w-[120px] rounded-xl bg-muted/60 px-3.5 py-2.5 gap-0.5">
                    <Text class="text-[11px] text-muted-foreground">{t("memoryIndex.totalChunks")}</Text>
                    <Text testID="memory-total-indexed" class="text-[18px] font-semibold font-mono text-foreground">
                      {String(status()?.totalIndexed ?? 0)}
                    </Text>
                  </View>
                  <View class="flex-1 min-w-[120px] rounded-xl bg-muted/60 px-3.5 py-2.5 gap-0.5">
                    <Text class="text-[11px] text-muted-foreground">{t("memoryIndex.dbSize")}</Text>
                    <Text class="text-[18px] font-semibold font-mono text-foreground">
                      {formatBytes(status()?.databaseBytes ?? 0)}
                    </Text>
                  </View>
                  <View class="flex-1 min-w-[140px] rounded-xl bg-muted/60 px-3.5 py-2.5 gap-0.5">
                    <Text class="text-[11px] text-muted-foreground">{t("memoryIndex.activeModelTag")}</Text>
                    <Text class="text-[12.5px] font-medium font-mono text-foreground">
                      {status()?.dimensions
                        ? `${status()!.dimensions}d${status()?.fingerprint ? ` · ${shortFingerprint(status()!.fingerprint)}` : ""}`
                        : shortFingerprint(status()?.fingerprint) || "—"}
                    </Text>
                  </View>
                </View>

                {/* Indexing progress bar */}
                <If when={status()?.phase === "indexing"}>
                  <View class="gap-1.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[12px] text-muted-foreground">
                        {status()?.activeMessage || t("memoryIndex.indexingProgress", { pending: String(status()?.pending ?? 0) })}
                      </Text>
                      <Text class="text-[11.5px] font-mono text-muted-foreground">
                        {`${Math.round(progressRatio() * 100)}%`}
                      </Text>
                    </View>
                    <View class="h-1.5 rounded-full bg-muted overflow-hidden">
                      <View
                        class="h-full rounded-full bg-sip-dot"
                        style={{ width: `${Math.round(progressRatio() * 100)}%` }}
                      />
                    </View>
                  </View>
                </If>

                {/* Error banner (no left vertical accent bar) */}
                <If when={status()?.phase === "error" || Boolean(status()?.lastError)}>
                  <View class="flex-row items-start gap-2 rounded-xl border border-red-200/70 dark:border-red-900/50 bg-red-50/70 dark:bg-red-950/30 p-3">
                    <Ico icon={AlertCircle} size={14} class="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    <Text class="text-[12px] text-red-700 dark:text-red-300 flex-1">
                      {status()?.lastError?.message || t("memoryIndex.phaseError")}
                    </Text>
                  </View>
                </If>

                {/* Per-category count grid */}
                <View class="flex-row flex-wrap gap-2">
                  <Each of={categoryCounts()}>
                    {(item) => (
                      <View class="min-w-[116px] flex-row items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5">
                        <Text class="text-[11.5px] text-muted-foreground">{item().label}</Text>
                        <Text class="text-[12px] font-mono font-medium text-foreground">{String(item().count)}</Text>
                      </View>
                    )}
                  </Each>
                </View>

                {/* Action controls + inline two-step clear confirmation */}
                <View class="flex-row flex-wrap items-center justify-between gap-2 pt-1">
                  <View class="flex-row flex-wrap items-center gap-2">
                    <SipButton
                      testID="memory-rebuild-btn"
                      label={t("memoryIndex.rebuild")}
                      loadingLabel={t("memoryIndex.rebuilding")}
                      icon={RefreshCw}
                      size="sm"
                      variant="primary"
                      loading={rebuilding}
                      disabled={() => savedConfig().backend === "disabled"}
                      onPress={() => void handleRebuild()}
                    />
                    <If
                      when={status()?.phase === "paused" || savedConfig().paused}
                      else={
                        <SipButton
                          testID="memory-pause-resume-btn"
                          label={t("memoryIndex.pause")}
                          icon={Pause}
                          size="sm"
                          variant="secondary"
                          loading={togglingPause}
                          disabled={() => savedConfig().backend === "disabled"}
                          onPress={() => void handleTogglePause()}
                        />
                      }
                    >
                      <SipButton
                        testID="memory-pause-resume-btn"
                        label={t("memoryIndex.resume")}
                        icon={Play}
                        size="sm"
                        variant="secondary"
                        loading={togglingPause}
                        disabled={() => savedConfig().backend === "disabled"}
                        onPress={() => void handleTogglePause()}
                      />
                    </If>
                  </View>

                  <If
                    when={confirmClearIndex()}
                    else={
                      <SipButton
                        testID="memory-clear-btn"
                        label={t("memoryIndex.clearIndex")}
                        icon={Trash2}
                        size="sm"
                        variant="ghost"
                        onPress={() => confirmClearIndex.set(true)}
                      />
                    }
                  >
                    <View
                      testID="memory-clear-confirm-box"
                      class="flex-row items-center gap-2 rounded-lg border border-red-200/70 dark:border-red-900/50 bg-red-50/75 dark:bg-red-950/35 px-2.5 py-1"
                    >
                      <Text class="text-[11.5px] text-red-700 dark:text-red-300">{t("memoryIndex.clearConfirmPrompt")}</Text>
                      <SipButton
                        testID="memory-clear-confirm-btn"
                        label={t("memoryIndex.confirmClear")}
                        loadingLabel={t("memoryIndex.clearing")}
                        size="xs"
                        variant="danger"
                        loading={clearing}
                        onPress={() => void handleClearIndex()}
                      />
                      <SipButton
                        testID="memory-clear-cancel-btn"
                        label={t("memoryIndex.cancel")}
                        size="xs"
                        variant="ghost"
                        onPress={() => confirmClearIndex.set(false)}
                      />
                    </View>
                  </If>
                </View>
              </View>

              {/* Scope toggles */}
              <View class="rounded-2xl border border-border bg-card overflow-hidden">
                <View class="flex-row items-center justify-between gap-2 px-4 py-3 border-b border-border/60">
                  <Text class="text-[13.5px] font-semibold text-foreground">{t("memoryIndex.scopesTitle")}</Text>
                  <If when={lastSavedTag() === "scope"}>
                    <Text class="text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                      {t("memoryIndex.savedInline")}
                    </Text>
                  </If>
                  <If when={Boolean(scopeError())}>
                    <Text class="text-[11.5px] text-red-600 dark:text-red-400">{scopeError()}</Text>
                  </If>
                </View>
                <Each of={scopeRows()}>
                  {(row, idx) => (
                    <SettingsSwitchRow
                      testID={`memory-scope-${row().key}`}
                      title={row().title}
                      desc={row().desc}
                      checked={() => Boolean(savedConfig().scopes[row().key])}
                      onToggle={() => void toggleScope(row().key)}
                      borderedTop={idx() > 0}
                    />
                  )}
                </Each>
              </View>

              {/* Quick link card: Reader memory profile (MEMORY.md) */}
              <View
                testID="memory-open-reader-profile"
                role="button"
                activeStyle={sipPressStyle(false, 0.99)}
                style={{ cursor: "pointer", borderCurve: "continuous", ...sipColorTransition(120) }}
                onPress={() => openAiMemoryModal()}
                class="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card hover:bg-accent px-5 py-4"
              >
                <View class="gap-0.5 flex-1 min-w-0">
                  <Text class="text-[13.5px] font-semibold text-foreground">{t("memoryIndex.readerProfileTitle")}</Text>
                  <Text class="text-[12px] text-muted-foreground">{t("memoryIndex.readerProfileDesc")}</Text>
                </View>
                <Ico icon={ChevronRight} size={16} class="text-muted-foreground shrink-0" />
              </View>
            </View>
          </If>
        </If>
      </If>
    </View>
  );
}
