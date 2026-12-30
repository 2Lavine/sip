---
name: sip-plugin-dev
description: 开发、测试、打包并提交 Sip（细品）桌面端社区插件（sip-plugin/v2）。支持 exporter（Notion/Obsidian/Flomo/飞书等导出）、catalog（OPDS/OpenList/arXiv/网盘浏览器）、feed（自定义订阅内容源）、importer（Raindrop/Cubox/Readwise/Telegram 等增量导入文章与划线）与 sync（双向同步）五种无 UI 沙箱插件。
---

# Sip 插件开发与提交指南（Agent-First）

你正在为用户开发一个 **Sip（细品）社区插件（`sip-plugin/v2`）**。用户可能是零基础小白，请全程自主完成代码编写、校验、真实沙箱测试、本地试装与打包发布指引，只在需要用户提供 Token/仓库地址或确认风险时再简短提问。

## 核心原则

1. **零 UI 代码**：插件只写纯数据逻辑（`main.js`）+ `manifest.json` 的 `settingsSchema`，Sip 会自动渲染高颜值原生设置表单、按钮、进度与结果反馈。
2. **最小权限沙箱**：
   - `permissions.domains`：只声明插件真正需要的精确域名（例如 `["api.notion.com"]`）。只有接入任意自建地址（如私有 OPDS/OpenList）时才可填 `["*"]`。
   - `permissions.localNetwork`：仅当需要访问局域网 NAS / 本机服务时设为 `true`。
   - `permissions.fs`：仅 `"none"` 或 `"user-picked-dir"`（用户通过系统选择器亲选的单个目录，严禁越界或软链接逃逸）。
   - `permissions.secrets`：所有 Token / 密码必须声明为 `kind: "secret"` 的设置项，禁止硬编码。
3. **禁止危险 API**：严禁使用 `eval()`、`new Function()`、`import()`、`require()`、`process.`、`child_process`。
4. **合规与责任边界**：仅开发合法、不绕过付费墙、不侵权的插件。提交到社区市场时必须由提交者本人通过 GitHub PR 签署作者责任声明。

## 沙箱宿主 API（`globalThis.sip`）

- `sip.http.fetch({ url, method?, headers?, body? })` → `{ ok, status, headers, body }`
  - 同步返回，自动校验证书、域名白名单、重定向目标与 16 MB 体积上限。
- `sip.fs.writeText(relPath, content)` / `readText(relPath)` / `exists(relPath)` / `mkdir(relPath)` / `listDir(relPath)`
  - 仅在 `permissions.fs === "user-picked-dir"` 且用户已在设置页选择目录后可用。
- `sip.kv.get(key)` / `sip.kv.set(key, value)` / `sip.kv.delete(key)`
  - 按 `pluginId` 隔离的持久化键值存储（测试时为内存隔离）。
- `sip.log.info(msg)` / `warn(msg)` / `error(msg)`
  - 执行日志（宿主会自动脱敏所有 Secret）。
- `sip.utils.slugify(str)` / `sha256(str)` / `base64Encode(str)` / `base64Decode(str)`

## 必须导出的钩子（挂载到 `globalThis.plugin`）

- 通用：`testConnection(ctx)` → `{ ok: true, message: "..." }`
- `exporter`：`exportItem(ctx, item)`、`exportBatch(ctx, payload)`
  - `item` 字段：`{ kind, id, title, url, author, tags, quoteOrig, quoteZh, note, markdown, highlights }`
- `catalog`：`catalogList(ctx, { path, cursor })`、`catalogSearch(ctx, { query, page })`、`catalogResolveDownload(ctx, { id, name })`
- `feed`：`feedFetchItems(ctx, { cursor, limit })` → `{ feedTitle?, groupName?, siteUrl?, avatarUrl?, items: [{ id, title, url, author?, summary?, html?, markdown?, image?, audioUrl?, videoUrl?, tags?, publishedAt? }], nextCursor? }`
  - Sip 会自动创建/维护虚拟订阅源 `sip-plugin://<pluginId>`，接入「全部订阅」和定时/手动刷新，并按确定性 `id` 去重入库。
- `importer`：`importBatch(ctx, { cursor, limit })` → `{ feedTitle?, groupName?, articles: [{ id, title, url, markdown?, html?, bookmarked?, tags?, publishedAt? }], highlights: [{ externalId, sourceTitle, sourceUrl, quoteOrig, quoteZh?, note?, tags?, color?, createdAt? }], nextCursor?, hasMore }`
  - Sip 按确定性 ID 与 `externalId` 幂等写入文章、收藏和知识本划线，自动保存游标实现增量同步。
- `sync`：`syncPush(ctx, payload)`、`syncPull(ctx, payload)`

`ctx` 结构：`{ pluginId, version, settings, userDir }`

## 标准端到端命令流（使用本机 `sip` CLI）

```bash
# 1. 初始化脚手架（可选 exporter | catalog | feed | sync）
sip plugin init my-plugin --kind exporter

# 2. 静态校验 manifest、权限与安全扫描
sip plugin validate ./my-plugin

# 3. 在真实 Sip Rust Boa 沙箱中试跑（使用内置模拟数据）
sip plugin test ./my-plugin --action exportItem --config '{"key":"value"}'

# 4. 本地试装到用户的 Sip 桌面端立即体验
sip plugin install ./my-plugin

# 5. 计算 SHA-256 并生成社区索引条目 + sip:// 一键安装链接
sip plugin pack ./my-plugin

# 6. 提交到社区市场（方式 A：直接调用自动化收录接口，推送固定 Tag 后分钟级上线）
curl -X POST https://sip-plugins.qiaomu.ai/api/submissions \
  -H "Content-Type: application/json" \
  -d '{"manifestUrl":"https://raw.githubusercontent.com/<owner>/<repo>/<tag>/manifest.json","repository":"https://github.com/<owner>/<repo>","liabilityAccepted":true}'

# 或方式 B：生成 GitHub PR 提交流程（加 --dry-run 可先预览）
sip plugin publish ./my-plugin --repo <owner>/<repo> --tag v1.0.0 --dry-run
```

## 交付给用户时的汇报规范

完成后用大白话简短说明：
1. 插件放在哪个目录、有哪些配置项；
2. `sip plugin validate` 与 `sip plugin test` 的真实结果；
3. 如果需要上架社区市场，引导用户建一个公开 GitHub 仓库打 Tag 后提 PR（提醒法律与合规责任由提交者自行承担）。
