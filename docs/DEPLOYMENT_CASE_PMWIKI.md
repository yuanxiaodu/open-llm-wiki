# 部署案例：PM_wiki

这是一个真实使用 open-llm-wiki 的私有部署案例，用来说明“项目仓库 / wiki 仓库 / 插件”如何组合。案例本身不随开源仓库发布代码，也不包含任何私有数据或服务器信息。

## 绑定关系与同步纪律

PM_wiki 是 open-llm-wiki 的**真实 demo**：上游核心 + 覆盖层（配置/插件/部署/文档）即可还原该部署。两仓库约定：

- 核心文件逐字节一致；fork 专属内容只放**新增**的覆盖层文件，站点身份/品牌经
  `app.toml`（如 `[mcp] server_name`）注入，不改核心。
- **任何核心改动（新功能/修 bug）都必须同步到另一仓库**：两边测试全绿、分别提交；
  公开上游推 GitHub。fork 侧用 `scripts/pmwiki/check_core_parity.sh`（覆盖层脚本，
  不在上游）核对核心一致。
- 两仓库历史是平行移植（同内容不同提交号），升级按文件移植核心差异，不直接 merge。

## 拓扑

```
open-llm-wiki (public project)
        │  fork + merge upstream
PM_wiki (private project fork)
        │  WIKI_DIR
PM_wiki wiki repo (separate git, 唯一事实源)
        │  回合结束 push（可选）
backup remote (bare 仓库，异地备份镜像)

外部客户端（DSH / Claude / Cursor）──Bearer──▶ /mcp（只读 + 摄入触发 + 委托）
本地 Obsidian（可选）：只读镜像，git clone 后只 pull 不 push
```

- **项目仓库**：与上游 core 保持一致；只新增部署覆盖层。
- **wiki 仓库**：独立 Git 仓库，存页面、`SCHEMA.md`、`index.md`、`log.md`、`raw/`；
  服务器上的它是唯一事实源，remote 只作异地备份（回合结束 push，从不 pull）。
- **外部客户端**：经 MCP（`/mcp`）读库、触发摄入、委托知识工作，不直接写页；
  接入见 [MCP.md](MCP.md)。
- **本地 Obsidian**：可选的只读镜像（clone 后只 pull 不 push），不再是同步端；
  见 [OBSIDIAN.md](OBSIDIAN.md)。

## 覆盖层

PM_wiki fork 相对上游只新增以下内容（不改 `app/`、`web/src/`、`tests/` 等 core 文件）：

```
app.pmwiki.toml           # 站点/UI/agent/欢迎语；[plugins] enabled = ["book"]
plugins/book/             # 书稿阅读器插件（私有二次开发）
deploy/pmwiki/            # 真实部署的 systemd/nginx/备份模板
scripts/pmwiki/           # 书稿同步/备份与测试脚本
README.pmwiki.md          # 本部署说明
tests/test_book_plugin.py # 书稿插件测试
```

`.env` 与 `data/` 被 Git 忽略；`WIKI_DIR=./data/wiki` 指向上面的独立 wiki 仓库。

## 书稿插件

书稿阅读器是 fork 自己的插件示例，不在开源仓库中：

- 后端：`plugins/book/__init__.py` 导出 `plugin`，提供 `/api/book/*` 只读路由；`[plugins.book] data_dir` 可配置书稿目录。
- 前端：`plugins/book/web/index.tsx` 默认导出 `{ id: "book", routes }`；核心的 `import.meta.glob` 自动发现，`/api/site` 启用后才挂载 `/book` 与导航。
- 数据：`data/book/` 是普通只读目录，不是 Git 仓库；可用 rsync/脚本从本地 Obsidian 导入。

这验证了插件契约：核心不需要知道书稿、`/book` 或任何书稿数据；禁用 `[plugins] enabled = ["book"]` 后，路由与导航都不出现。

## 配置

```toml
# app.pmwiki.toml（项目仓库）
[site]
name = "示例知识库"

[ui.type_labels]
entity = "实体"
concept = "概念"
comparison = "对比"
query = "查询"

[plugins]
enabled = ["book"]

[plugins.book]
data_dir = "./book"
```

```dotenv
# .env（不提交）
WIKI_CONFIG=app.pmwiki.toml
WIKI_DIR=./data/wiki
WIKI_OBSIDIAN_VAULT=$HOME/Documents/Knowledge   # 书稿导入脚本用，不是 wiki
# WIKI_AUTO_SYNC=1                # 回合结束备份 push（默认开；无 remote 自动跳过）
# WIKI_MCP_INTERNAL_URL=http://127.0.0.1:8000/mcp   # agent 回环地址，默认按 PORT 推
```

## MCP 接入

外部客户端（DSH / Claude / Cursor）统一经 `/mcp` 操作知识库：只读 + 触发摄入 +
委托任务（`wiki_task`），不直接写页。

- 令牌：管理员在网页「管理 → MCP 接入」块签发；服务器上也可
  `.venv/bin/python -m app.cli token-create --phone <手机号> --name <用途>`
  （`token-list` / `token-revoke` 管理）。身份/权限与网页一致。
- 回环地址：服务端 agent 经 `WIKI_MCP_INTERNAL_URL` 调本机 `/mcp`，默认
  `http://127.0.0.1:${PORT:-8000}/mcp`；应用监听别处时显式设置。
- 本地文件摄入：`POST /api/uploads`（Bearer，上传即解析）→ MCP `ingest_document` /
  `wiki_task`。完整配方与故障排查见 [MCP.md](MCP.md)。

## 升级

两仓库历史是平行移植（同内容不同提交号），不直接 `git merge`：`git fetch upstream`
后按文件移植核心差异，或用 upstream/main + 覆盖层重建。覆盖层只新增文件、不改 core，
所以核心逐字节一致可用脚本核对；插件路由不进核心 OpenAPI，`web/openapi.json` 也不会漂移。

## 备份

- 项目仓库：正常 `git` + 部署目录备份。
- wiki 仓库：`tar` 整个 `WIKI_DIR`（含 `.git`）+ `app.cli backup`；配置了 remote 时
  每个 agent 回合结束自动 push 作异地备份（被拒不自动 pull，报告给人处理；
  手动 `app.cli git-push` / `git-status`，见 [SYNC.md](SYNC.md)）。
- 本地 Obsidian 只读镜像：它只是阅读端，按需重新 clone。

## 不包含什么

本案例文档不包含：真实域名/IP、服务器凭据、wiki 页面内容、书稿内容、`.env`。书稿插件代码只存在于私有 fork。
