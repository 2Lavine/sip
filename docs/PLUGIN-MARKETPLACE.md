# Sip 桌面端社区插件市场（`sip-plugin/v2`）

## 设计理念

1. **Agent 优先、零 UI 负担**：插件只编写纯数据逻辑（`main.js`）并声明 `settingsSchema`，Sip 原生界面统一渲染设置表单、文件选择器、加载状态与就近反馈。
2. **Obsidian 式去中心化社区 + 责任隔离**：
   - 客户端默认开启**安全模式**，只有用户主动确认风险后才启用社区插件。
   - 社区索引目录只存元数据、固定 Tag/Commit 链接与 `sha256`，不托管第三方代码、不中转流量。
   - 提交者通过自有 GitHub 仓库与 PR 承担代码和合规责任，配合公开下架通道。
3. **移动端兼容预留**：插件可在 `manifest.json` 声明 `mobileCompatible: true`，未来移动端可通过同步仅复用兼容的纯网络/声明式插件元数据与非敏感配置。

## 四大能力槽位

| 槽位 | 说明 | 代表场景 |
| --- | --- | --- |
| `exporter` | 单条/批量导出 | Notion、Obsidian、Flomo、飞书、Anki、Webhook |
| `catalog` | 目录与网盘浏览器 | OpenList/AList、OPDS 1.2、私有书库、网盘 |
| `feed` | 自定义内容源 | 无 RSS 站点、专栏、私人收藏夹 |
| `sync` | 增量同步 | 外部知识库双向同步 |

## 小白 3 步用 Agent 写插件

1. 打开 Sip「社区插件市场」->「AI 写插件」。
2. 选择场景或写一句话需求，点击「一键复制发给我的 Agent」。
3. Agent 自动执行 `sip plugin init -> validate -> test -> install -> pack -> publish`。

## 相关目录

- `plugins-marketplace/official-plugins/`：3 个内置官方参考插件（Notion、Obsidian、OpenList/OPDS）
- `plugins-marketplace/registry/`：社区索引 JSON、责任政策、PR 模板与 CI 校验脚本
- `plugins-marketplace/worker/`：Cloudflare Worker + D1 统计与 CDN 缓存代理
- `plugins-marketplace/web/index.html`：独立静态网页市场
- `plugins-marketplace/skills/sip-plugin-dev/SKILL.md`：Agent Skill
