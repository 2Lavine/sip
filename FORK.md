# 2Lavine/sip — 自有 fork

上游：[joeseesun/sip](https://github.com/joeseesun/sip)（AGPL-3.0-only）
本仓：[2Lavine/sip](https://github.com/2Lavine/sip)
本地路径：`/Users/sour/projects/sip`

fork 的目的有两个：

1. 有一套自己能改的 Sip 源码（同步上游，改动走自己的 `main`）。
2. 用 `sip` CLI 直接掌控本机 Sip 数据（文章、划线、生词、播客、电子书）。

## 同步上游

```bash
git fetch upstream
git checkout main
git merge --ff-only upstream/main
git push origin main
```

- `origin` = 2Lavine/sip（自己的）
- `upstream` = joeseesun/sip（上游）

## 本地数据

数据目录：`~/Library/Application Support/ai.qiaomu.sip`

| 文件 | 内容 |
|---|---|
| `sip-rss.db` | articles、highlights、read_state、study_pulse、hn_discussions、shows/episodes 等 |
| `sip-books.db` | books、book_bookmarks、book_chats 等 |
| `storage.json` | 界面与偏好设置 |

不想动真数据时：把 db 复制到临时目录，设置 `SIP_DATA_DIR=<tmp>` 再跑 `sip ...`。

## CLI：`sip`

- 入口：`~/.local/bin/sip` → `ext/sip-cli/target/release/sip-cli`（本 fork 源码编译出来的版本）
- 官方 app 自带那份在 `/Applications/Sip.app/Contents/MacOS/sip-cli`（同一份 0.5.3 源码，可随时切回）
- 两者都是 headless 直连三库，不占 41937 端口
- 源码：`ext/sip-cli/`；首次构建要先 `bash scripts/prepare.sh`（生成示例 `hackerbooks.bin`），并需要 cmake：

```bash
bash scripts/prepare.sh
cargo build --release --manifest-path ext/sip-cli/Cargo.toml --target-dir ext/sip-cli/target
```

### 掌控本地数据的常用命令

```bash
sip doctor                                    # 体检：DB、AI、网络
sip stats --json                              # 跨模态阅读统计
sip ls shows|articles|books|highlights|vocab  # 列表（--json 机读）
sip ls articles --unread --limit 20 --json
sip search "关键词" --on local --limit 10 --json
sip fetch art:<id> | ep:<id> | book:<id>       # 取正文 / 字幕 / 书
sip ep show <show>:latest                      # 单集详情与转写
sip books detail <book-id>
sip highlight list|add|edit|delete             # 划线增删改
sip mark <article-id> --read --bookmark --labels "ai" --note "…" --triage later
sip ep update <episode> --watched --favorite --progress 12:30
sip vocab list|due|rate|add|delete
sip sub list|add|remove|refresh|import-opml|export-opml
sip cap list                                   # 45 个官方 MCP 能力
sip cap run <capability> '<json>'
sip rpc <route> '<json>'                       # 任意原生 JSON-RPC 路由
```

所有命令加 `--json` 得到机读输出。