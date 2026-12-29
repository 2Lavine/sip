# sync_v2/
> L2 | Parent: ../../AGENTS.md

books.rs - 按设备清单核对书目和逐本批注。书目、书内批注和按需下载。只写入变化的划线。同一书籍按文件摘要关联。
subscriptions.rs - 订阅、分组和节目。按用户授权拆分订阅与媒体，过滤回流媒体镜像并保留社交平台字段。
reading.rs - 阅读进度、划线与生词。保留本机章节和链接。播放进度需要额外授权。
content.rs - 双语字幕、剪藏正文与桌面抓取条目快照（`feed_items`）。索引只引用对应目录的内容。
settings.rs - 阅读记忆、界面与模型偏好。共享键白名单隔离快捷提示词。
keys.rs - 独立口令加密的模型密钥迁移。用户主动备份或恢复。

[PROTOCOL]: Update this header on change, then check AGENTS.md
