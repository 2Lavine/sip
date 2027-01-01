/**
 * [INPUT]: Renders SettingsMemoryPanel with isolated in-memory /memory-index/* stubs over sipApi.
 * [OUTPUT]: Minimal headless NSH test fixture for MemorySettings.test.tsx (zero disk/network side effects).
 * [POS]: Test fixture in tests/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Scroll } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SettingsMemoryPanel } from "../src/components/SettingsMemoryPanel";
import type { MemoryIndexPayload, MemoryIndexSettings, MemoryIndexStatus } from "../src/types";
import { applySipUiLanguage } from "../src/utils/i18n";

applySipUiLanguage("zh-CN");

let mockConfig: MemoryIndexSettings = {
  backend: "disabled",
  localQuantization: "Q8_0",
  localModelDir: null,
  localServerKind: "ollama",
  localServerUrl: "http://127.0.0.1:11434",
  localServerModel: "qwen3-embedding:0.6b",
  cloudProviderId: "siliconflow",
  cloudModel: "Qwen/Qwen3-Embedding-0.6B",
  cloudBaseUrl: null,
  dimensions: 512,
  scopes: {
    highlights: true,
    weread: true,
    assistant: true,
    docNotes: true,
    obsidian: true,
    articles: true,
    episodes: true,
    books: true,
  },
  allowCloudDocuments: false,
  allowCloudQueries: false,
  paused: false,
};

let mockStatus: MemoryIndexStatus = {
  revision: 1,
  phase: "ready",
  indexedByKind: {
    highlight: 12,
    weread_highlight: 18,
    weread_book: 3,
    article: 24,
    episode_sub: 15,
    book_passage: 9,
    assistant_qa: 7,
    doc_note: 4,
    obsidian: 6,
  },
  totalIndexed: 98,
  pending: 0,
  failed: 0,
  databaseBytes: 245760,
  fingerprint: "fp-test-512",
  dimensions: 512,
  keySource: "ai",
  managedModelReady: false,
  managedRuntimeReady: false,
};

const mockPresets: MemoryIndexPayload["presets"] = [
  {
    id: "siliconflow",
    name: "硅基流动",
    group: "cloud",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen3-Embedding-0.6B",
    models: ["Qwen/Qwen3-Embedding-0.6B", "BAAI/bge-m3"],
    maxBatch: 32,
    supportsDimensions: true,
    defaultDimensions: 512,
    keySource: "ai",
    hasSharedKey: true,
    hasDedicatedKey: false,
  },
  {
    id: "openai",
    name: "OpenAI",
    group: "cloud",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "text-embedding-3-small",
    models: ["text-embedding-3-small"],
    maxBatch: 64,
    supportsDimensions: true,
    defaultDimensions: 512,
    keySource: "none",
    hasSharedKey: false,
    hasDedicatedKey: false,
  },
  {
    id: "ollama",
    name: "Ollama",
    group: "local_server",
    baseUrl: "http://127.0.0.1:11434",
    defaultModel: "qwen3-embedding:0.6b",
    models: ["qwen3-embedding:0.6b", "bge-m3"],
    maxBatch: 32,
    supportsDimensions: true,
    defaultDimensions: 512,
    keySource: "none",
    hasSharedKey: false,
    hasDedicatedKey: false,
  },
];

function snapshot(): MemoryIndexPayload {
  return {
    config: { ...mockConfig, scopes: { ...mockConfig.scopes } },
    status: { ...mockStatus, indexedByKind: { ...mockStatus.indexedByKind } },
    presets: mockPresets.slice(),
    localServerModels: ["qwen3-embedding:0.6b", "bge-m3"],
  };
}

let dlPollStep = 0;
sipApi.memoryIndexDownloadModel = async () => {
  dlPollStep = 0;
  mockStatus = {
    ...mockStatus,
    phase: "downloading",
    downloadActive: true,
    downloadDoneBytes: 128 * 1024 * 1024,
    downloadTotalBytes: 640 * 1024 * 1024,
    downloadSpeedBps: 8 * 1024 * 1024,
    downloadStage: "downloading",
    downloadError: null,
    activeMessage: "正在从 Hugging Face 下载模型…",
  };
  return { taskId: "memory:model-download", status: { ...mockStatus } };
};
sipApi.memoryIndexCancelModelDownload = async () => {
  mockStatus = {
    ...mockStatus,
    phase: mockConfig.backend === "disabled" ? "disabled" : "idle",
    downloadActive: false,
    downloadSpeedBps: null,
    downloadStage: "paused",
    activeMessage: null,
  };
  return { status: { ...mockStatus } };
};
sipApi.memoryIndexStatus = async () => {
  if (mockStatus.downloadActive) {
    dlPollStep += 1;
    if (dlPollStep >= 2) {
      mockStatus = {
        ...mockStatus,
        phase: mockConfig.backend === "disabled" ? "disabled" : "idle",
        downloadActive: false,
        downloadDoneBytes: 640 * 1024 * 1024,
        downloadTotalBytes: 640 * 1024 * 1024,
        downloadSpeedBps: null,
        downloadStage: "done",
        managedModelReady: true,
        managedModelBytes: 640 * 1024 * 1024,
        activeMessage: null,
      };
    }
  }
  return { ...mockStatus, indexedByKind: { ...mockStatus.indexedByKind } };
};
sipApi.memoryIndexGet = async () => snapshot();
sipApi.memoryIndexConfigure = async (req) => {
  mockConfig = { ...req.config, scopes: { ...req.config.scopes } };
  mockStatus = { ...mockStatus, revision: mockStatus.revision + 1 };
  return snapshot();
};
sipApi.memoryIndexProbe = async () => ({
  ok: true,
  dimensions: 512,
  batchSupported: true,
  latencyMs: 42,
  model: mockConfig.cloudModel,
});
sipApi.memoryIndexClear = async (_expectedRevision, disable) => {
  const removed = mockStatus.totalIndexed;
  mockStatus = {
    ...mockStatus,
    revision: mockStatus.revision + 1,
    totalIndexed: 0,
    indexedByKind: {},
    phase: disable ? "disabled" : "idle",
  };
  if (disable) {
    mockConfig = { ...mockConfig, backend: "disabled" };
  }
  return { status: { ...mockStatus }, removedChunks: removed };
};

mount(() => (
  <Window id="main" title="Memory Settings Test" defaultSize={{ width: 1080, height: 820 }}>
    <Scroll class="flex-1 bg-background p-6">
      <SettingsMemoryPanel />
    </Scroll>
  </Window>
));
