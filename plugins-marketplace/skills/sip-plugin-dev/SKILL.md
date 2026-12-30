---
name: sip-plugin-dev
description: 开发、测试、打包并提交 Sip（细品）桌面端社区插件（sip-plugin/v2.2，兼容 v2）。支持 exporter、catalog、feed、importer、sync、comic、translator、assistant_tool 与 hook 九种无 UI 沙箱插件。
---

# Sip 插件开发与提交指南（Agent-First · `sip-plugin/v2.2`）

你正在为用户开发或魔改一个 **Sip（细品）社区插件（`sip-plugin/v2.2`）**。用户可能是零基础小白，请全程自主完成代码编写、校验、真实沙箱契约测试、本地试装与打包发布指引，只在需要用户提供 Token/仓库地址或确认风险时再简短提问。

完整协议规范见仓库内 `docs/PLUGIN-PROTOCOL.md`。

## 选择图标

先读用户在创作工坊选择的 `icon`，原样写入 `manifest.json` 顶层。没有指定时按用途选一个。插画用 `sip:observatory` 等，线性图标用 `lucide:book-open` 等。只用 `sip plugin skill` 末尾的名称（源码见 `plugins-marketplace/icons.json`）。不要写 URL、文件路径、SVG 或表情。用 `sip plugin validate` 校验，核对 `pack` 的 `registryEntry.icon` 与清单一致。

Lucide 的完整示例为 `"icon": "lucide:book-open@cobalt"`。只给 Lucide 添加一个 `@背景名`。从下方风格表（源码 `plugins-marketplace/icon-styles.json`）的键中取值。若用户要求随机方案，固定符号，抽取六个不重复的背景供比较。确认后固化完整字符串，运行时不随机。原创插画自带背景。

用户未指定图标时，先在 153 枚 `sip:` 插画里按用途找最贴切的物件。例如播客用 `sip:podcast`、听书用 `sip:headphones`、自动化用 `sip:bot`、云端下载用 `sip:cloud-download`。阅读、媒体、工具、生活四组插画自带构图与颜色，直接使用完整名称。需要自选背景时再比较 Lucide 方案。只使用末尾实际列出的名称。说明选择理由。

1. 用一句话说清插件最常做的事，选一个能直接联想到它的物件。论文检索可用天文台，书签整理可用书签，推送可用纸飞机。
2. 对照同类插件避免撞图。先定轮廓，再比较背景。如果选 Lucide，保留图形，比较六种不同的明度、色相和纹样。
3. 在浅底和深底分别查看 64、32、18 像素预览。淘汰小尺寸时轮廓粘连、线条消失和反差不足的方案。说明实际检查的尺寸和未验证项。
4. 将最易辨认的方案写入清单。不得替换用户已确认的图形或背景。此选择只影响插件，不修改 Sip 应用图标。

## 核心原则

1. **零 UI 代码**：插件只写纯数据逻辑（`main.js`）+ `manifest.json` 的 `settingsSchema`，Sip 会自动渲染原生设置表单、按钮、进度与就近反馈。
   - `settingsSchema[].kind` 支持：`string`、`url`、`number`、`textarea`、`secret`、`directory`、`boolean`、`select`、`multi-select`（v2.2）、`tags`（v2.2）。
   - 支持可选 `dynamicOptionsAction` 动态拉取选项列表。
2. **最小权限沙箱**：
   - `permissions.domains`：只声明插件真正需要的精确域名（例如 `["api.notion.com"]`）。只有接入任意自建地址时才可填 `["*"]`。
   - `permissions.localNetwork`：仅当需要访问局域网 NAS / 本机服务时设为 `true`。
   - `permissions.fs`：仅 `"none"` 或 `"user-picked-dir"`（用户通过系统选择器亲选的单个目录，严禁越界或软链接逃逸）。
   - `permissions.secrets`：所有 Token / 密码必须声明为 `kind: "secret"` 的设置项并列入 `permissions.secrets`，禁止硬编码。
3. **v2.2 Manifest 可选字段**（保持 `schemaVersion: 2`）：
   - `protocolVersion`: 新插件建议声明 `"2.2"`。
   - `minSipVersion`: 最低客户端版本（可选）。
   - `fundingUrl`: 赞助链接（仅允许 `https://`）。
   - `hookEvents`: 仅 `hook` 插件使用，白名单为 `["onArticleIngest", "onHighlightCreated", "onArticleRead", "onBookImported"]`。
4. **结构化错误码**：需要向宿主传达可恢复错误时，抛出以下标准前缀：
   - `new Error("NOT_CONFIGURED: ...")`
   - `new Error("AUTH_EXPIRED: ...")`
   - `new Error("RATE_LIMITED: ...")`
   - `new Error("UPSTREAM_ERROR: ...")`
5. **禁止危险 API**：严禁使用 `eval()`、`new Function()`、`import()`、`require()`、`process.`、`child_process`。
6. **合规与责任边界**：仅开发合法、不绕过付费墙、不侵权的插件。提交到社区市场时必须由提交者本人通过 GitHub PR 或自动收录接口签署作者责任声明。

## 沙箱宿主 API（`globalThis.sip` 与 `ctx`）

`ctx` 结构：`{ pluginId, version, protocolVersion: "2.2", settings, userDir }`

- `sip.http.fetch({ url, method?, headers?, body?, responseType?: "text" | "base64" })` → `{ ok, status, url, headers, body, bodyBase64? }`
  - 同步返回，支持系统代理、域名白名单、重定向跳点校验（≤ 5 跳）、单次最多 16 次请求、16 MB 上限。
- `sip.html.select(html, cssSelector)` → `[{ text, html, attrs }]`（基于 `dom_query`，最多返回 500 条）
- `sip.xml.parse(xml)` → `{ tag, attrs, text, children }`（基于 `roxmltree`，最大深度 32 / 节点数 5000）
- `sip.fs.writeText(relPath, content)` / `readText(relPath)` / `exists(relPath)` / `mkdir(relPath)` / `listDir(relPath)`
  - 仅在 `permissions.fs === "user-picked-dir"` 且用户已授权目录后可用。
- `sip.kv.get(key)` / `sip.kv.set(key, value)` / `sip.kv.delete(key)`
  - 按 `pluginId` 隔离的持久化键值存储（测试时为内存隔离）。
- `sip.log.info(msg)` / `warn(msg)` / `error(msg)`
  - 执行日志（宿主自动脱敏所有 Secret，最多 80 条）。
- `sip.utils.slugify(str)` / `sha256(str)` / `hmacSha256(key, data)` / `base64Encode(str)` / `base64Decode(str)`

## 必须导出的钩子（挂载到 `globalThis.plugin` 或 `module.exports`）

- 通用：`testConnection(ctx)` → `{ ok: true, message: "..." }`
- `exporter`：`exportItem(ctx, item)`、`exportBatch(ctx, { items })`
  - `item` 字段：`{ kind, id, title, url, author, tags, quoteOrig, quoteZh, note, markdown, highlights }`
- `catalog`：`catalogList(ctx, { path?, cursor? })`、`catalogSearch(ctx, { query, page?, cursor? })`、`catalogResolveDownload(ctx, { id, name? })`
  - `catalogList` / `catalogSearch` 返回 `{ path, title?, subtitle?, breadcrumbs?: [{ label, path }], items: [...], hasMore?, nextCursor? }`，其中 `title` 与 `breadcrumbs` 用于全幅工作台顶部面包屑与标题，避免向用户暴露内部路径 ID。
  - `CatalogItem` 支持可选富化字段：`coverUrl`、`subtitle`、`summary`、`reason`、`language`、`badge`、`tags`、`year`、`formats`、`publishedAt`、`stats`、`webUrl`、`itemCount`、`meta: [{ label, value }]`，以及分页 `hasMore`、`nextCursor`。Sip 会在全幅工作台的右侧详情栏完整展示这些内容并提供「导入并立即阅读」闭环。
- `feed`：`feedFetchItems(ctx, { cursor?, limit? })` → `{ feedTitle?, groupName?, siteUrl?, avatarUrl?, items: [{ id, title, url, author?, summary?, html?, markdown?, image?, audioUrl?, videoUrl?, tags?, publishedAt? }], nextCursor? }`
  - Sip 会自动创建/维护虚拟订阅源 `sip-plugin://<pluginId>`，接入「全部订阅」和定时/手动刷新，并按确定性 `id` 去重入库。
- `importer`：`importBatch(ctx, { cursor?, limit? })` → `{ feedTitle?, groupName?, articles: [...], highlights: [...], nextCursor?, hasMore }`
  - Sip 按确定性 ID 与 `externalId` 幂等写入文章、收藏和知识本划线，自动保存游标实现增量同步。
- `sync`：`syncPush(ctx, payload)`、`syncPull(ctx, payload)`
- `comic`（v2.2）：
  - `comicBrowse(ctx, { page?, category?, sort?, filters? })` → `{ items, hasMore?, nextCursor?, defaultHeaders? }`
  - `comicSearch(ctx, { query, page?, filters? })` → `{ items, hasMore?, nextCursor?, defaultHeaders? }`
  - `comicDetail(ctx, { seriesId })` → `{ id, title, altTitles?, coverUrl?, description?, authors?, tags?, status?, readingDirection?: "webtoon"|"rtl"|"ltr", chapters: [{ id, title, number?, volume?, language?, publishedAt? }] }`
  - `comicChapterPages(ctx, { seriesId, chapterId })` → `{ chapterId, readingDirection?, defaultHeaders?, pages: [{ index, url, headers?, width?, height? }] }`
  - 宿主自动把 `coverUrl` 与 `pages[].url` 重写为票据化代理 `/plugin-asset?ticket=...&token=...`（200 MB LRU 缓存于 `plugin-comic-cache/`）并剥离原始请求头。
- `translator`（v2.2）：
  - `translateBatch(ctx, { texts, from?, to })` → `{ translations, detectedLang? }`
  - `lookupTerm(ctx, { term, context?, targetLang? })` → `{ term, phonetic?, summary, definitions?: [{ pos?, meaning, example? }], extraMarkdown? }`
- `assistant_tool`（v2.2）：
  - `listTools(ctx, {})` → `{ tools: [{ name, description, parametersSchema? }] }`
  - `callTool(ctx, { name, arguments })` → `{ content, markdown?, data? }`
- `hook`（v2.2）：
  - `transformContent(ctx, { item })` → `{ item }`
  - `onEvent(ctx, { event, data })` → `{ ok, summary? }`

## 本地 `.cbz` 归档规范（参考）

本地 `.cbz` 为 ZIP 压缩包，内含自然排序图片（`.jpg/.jpeg/.png/.webp/.gif/.avif`）与可选 `ComicInfo.xml`（识别 `Title`、`Series`、`Writer`、`Manga=YesAndRightToLeft` -> `rtl`、`Format=Webtoon` -> `webtoon`）。宿主通过 `GET /cbz-page/<bookId>/<index>?token=<tok>` 按页流式读取。

## 标准端到端命令流（使用本机 `sip` CLI）

```bash
# 1. 初始化脚手架
# 可选 --kind: exporter | catalog | feed | importer | sync | comic | translator | assistant_tool | hook
sip plugin init my-plugin --kind comic

# 2. 静态校验 manifest、权限与安全扫描
sip plugin validate ./my-plugin

# 3. 在真实 Sip Rust Boa 沙箱中试跑并自动执行 v2.2 契约断言（加 --offline 禁用外网）
sip plugin test ./my-plugin --action comicBrowse --config '{}'
sip plugin test ./my-plugin --action comicDetail
sip plugin test ./my-plugin --action comicChapterPages

# 4. 本地试装到用户的 Sip 桌面端立即体验
sip plugin install ./my-plugin

# 5. 计算 SHA-256 并生成社区索引条目 + sip:// 一键安装链接
sip plugin pack ./my-plugin --repo <owner>/<repo> --tag v1.0.0

# 6. 提交到社区市场（方式 A：自动化收录接口，推送固定 Tag 后分钟级上线）
curl -X POST https://sip-plugins.qiaomu.ai/api/submissions \
  -H "Content-Type: application/json" \
  -d '{"manifestUrl":"https://raw.githubusercontent.com/<owner>/<repo>/<tag>/manifest.json","repository":"https://github.com/<owner>/<repo>","liabilityAccepted":true}'

# 或方式 B：生成 GitHub PR 提交流程（加 --dry-run 可先预览）
sip plugin publish ./my-plugin --repo <owner>/<repo> --tag v1.0.0 --dry-run
```

## 交付给用户时的汇报规范

完成后用大白话简短说明：
1. 插件放在哪个目录、有哪些配置项、声明了哪些权限；
2. `sip plugin validate` 与 `sip plugin test`（含契约校验）的真实结果；
3. 如果需要上架社区市场，引导用户建一个公开 GitHub 仓库打固定 Tag 后提 PR 或提交收录接口（提醒法律与合规责任由提交者自行承担）。
