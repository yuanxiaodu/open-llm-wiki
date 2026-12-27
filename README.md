# Open LLM Wiki

[![CI](https://github.com/yuanxiaodu/open-llm-wiki/actions/workflows/ci.yml/badge.svg)](https://github.com/yuanxiaodu/open-llm-wiki/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

一个可自托管、由 AI 智能体维护的知识库：聊天对话、摄入材料、写 wiki 页面、维护互链与 Git 历史。页面是普通 Markdown，可直接用 Obsidian 打开。

An open-source, self-hosted knowledge base maintained by an AI agent. Chat with it, feed it documents and links, and it writes linked Markdown pages into a Git-backed vault you can open in Obsidian. Plugins can extend the backend and the web UI.

- 后端：Python 3.11 / FastAPI / SQLite / OpenAI Agents SDK
- 前端：React 19 / TypeScript / Vite
- wiki 存储：Markdown + Git（独立仓库，Obsidian 兼容）
- 许可：MIT

真实生产 demo：[PM_wiki 部署案例](docs/DEPLOYMENT_CASE_PMWIKI.md)——私有 fork + 书稿阅读器插件，上游核心 + 配置覆盖层即可还原。

## 特性

- **智能体维护 wiki**：`read` / `search` / `write_page` / `edit_page` / `lint` 等工具，写页自动维护 `index.md` / `log.md` 并提交 Git；`SCHEMA.md` 是 wiki 自己的 schema，跟页面一起跟踪（git 历史/备份）。
- **MCP 统一接入**：外部客户端（DSH / Claude / Cursor）经 `/mcp` 读库、触发摄入、委托知识工作（`wiki_task`）；不直接写页，知识编译由服务端 agent 统一负责。令牌按人签发，权限与网页一致；管理页可生成**一键接入指令**，粘给任何支持 MCP 的智能体即完成配置，见 [docs/MCP.md](docs/MCP.md)。
- **版本与备份**：服务器 wiki 是唯一事实源；git 历史/版本号/乐观锁照旧；配置了 remote 时回合结束自动 push 作异地备份，被拒报告给人处理，不 pull、不 force push。
- **多来源摄入**：PDF、Word、PPT、Excel、图片、网页、粘贴文字；长文档走后台分块编译（`ingest_document`）。
- **多用户**：登录、邀请注册、管理员、只读/建设权限、对话可见范围。
- **SSE 流式对话**：工具事件、断线续读、消息落库。
- **可配置应用**：`app.toml` 定义站名、描述、页面类型中文名、智能体人设、长文摄入提示词、欢迎语和插件；wiki schema 不在这里。
- **插件系统**：后端插件包 + 构建期前端入口；默认不启用任何功能插件。
- **独立 wiki 仓库**：项目代码与知识库数据是两个 Git 仓库；`WIKI_DIR` 可指向任意独立 vault，包括本地 Obsidian vault。

## 架构：两个 Git 仓库

```
project repo (this repo)                 wiki repo (WIKI_DIR)
  app/ web/ tests/ scripts/                SCHEMA.md index.md log.md
  deploy/ docs/ app.toml                   entities/ concepts/ raw/ ...
        │                                       ▲
        └──────────── 应用运行时读写 ────────────┘
```

- **项目仓库**只放代码、配置、部署、文档、`app.toml`。
- **wiki 仓库**只放页面、`SCHEMA.md`、`index.md`、`log.md`、`raw/`；它有独立提交历史、remote 和备份。
- `WIKI_CONFIG` 指向项目侧配置；`WIKI_DIR` 指向 wiki 仓库（默认 `DATA_DIR/wiki`）。
- `SCHEMA.md` 是 wiki 自己的 schema，跟页面一起跟踪（git 历史/备份）；`app.toml` 不生成、不覆盖它。

如果希望应用直接读写本地 Obsidian vault（单机），把 `WIKI_DIR` 指过去即可；多机部署时本地 Obsidian 只作只读镜像（clone 后只 pull 不 push），写入一律经 MCP / 网页，见 [docs/OBSIDIAN.md](docs/OBSIDIAN.md)。

## 快速开始

要求 Python 3.11、Node 22、pnpm（版本由 `web/package.json` 的 `packageManager` 决定）。

```bash
git clone https://github.com/yuanxiaodu/open-llm-wiki.git
cd open-llm-wiki

python -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt

cp .env.example .env
# 必填：SESSION_SECRET、ADMIN_PHONE、ADMIN_PASSWORD、LLM_API_KEY
# LLM 默认走 DeepSeek 端点；LLM_BASE_URL / LLM_MODEL 可换任意 OpenAI 兼容端点
# 可选：WIKI_DIR / WIKI_CONFIG（正常不需要 SITE_NAME）

python -m app.cli seed   # 建管理员账号 + 初始化 wiki vault（SCHEMA/index/log）
uvicorn app.main:app --reload
```

另开一个终端：

```bash
cd web
pnpm install --frozen-lockfile
pnpm dev
```

打开 Vite 给出的地址（默认 `http://localhost:5173`），用 `.env` 里的管理员账号登录。

`WIKI_READONLY=1`（默认）时浏览器只能读 wiki，写只由智能体工具完成；本地要用 `/api/wiki` 写接口造数据时设 `WIKI_READONLY=0`。

智能体的工具经应用自身的 `/mcp` 回环（默认 `http://127.0.0.1:8000/mcp`）；uvicorn
监听别的端口时把 `WIKI_MCP_INTERNAL_URL` 设成实际地址，否则对话会报「MCP 服务连不上」。

## 接入你自己的 Agent（MCP）

知识库不只给网页用：DSH / Claude Code / Cursor 等外部客户端经 `/mcp` 读库、触发摄入、
委托知识工作（`wiki_task`）——不直接写页，知识编译由服务端 agent 统一负责。

1. **签发令牌**：网页「管理 → MCP 接入」给用户签发，**一键复制接入指令**（含地址、
   Bearer 头与使用规矩），粘给你的智能体即完成配置；服务器上也可以：

   ```bash
   python -m app.cli token-create --phone <用户手机号> --name my-agent
   ```

2. **客户端连** `http://<站点>/mcp`（streamable HTTP + `Authorization: Bearer pmw_…`）。
   令牌的身份/权限就是所属用户在网页上的那套；原文只在签发时出现一次。

工具表、摄入配方（本地文件 / URL / 深度研究）、任务轮询与故障排查见 [docs/MCP.md](docs/MCP.md)。

## 配置 wiki

编辑项目根 `app.toml`，重启应用即可：

```toml
[site]
name = "知识库"
description = "一个由 AI 维护、可自托管的个人知识库"

[ui.type_labels]
entity = "实体"
concept = "概念"
comparison = "对比"
query = "查询"
```

完整字段见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。`app.toml` 只影响应用侧（站点名/UI/人设/插件）；`SCHEMA.md` 由 wiki 维护者/agent 编辑。

## 服务端 LLM-wiki 技能

服务端智能体的内置技能是 [`app/agent/skill/llm-wiki.md`](app/agent/skill/llm-wiki.md)。它是
**DSH 原版 `llm-wiki` 2.1.0**（`~/.dsh/skills/llm-wiki/SKILL.md`）的服务端工具适配版：
知识库结构、来源与写作约定跟原版一致，差异只在运行环境——本地 agent 直接读写文件，
服务端用 `read` / `list_wiki` / `write_page` 等工具完成同样的动作。Hermes 的 `llm-wiki`
定制版不再作为上游。

frontmatter 的 `upstream:` 记录对齐的原版版本与 `sha256` 指纹；`tests/test_prompt.py`
在本机装有 DSH 技能时会核对指纹。原版技能更新后，对照新版更新适配正文与 `upstream:`
指纹即可。

## 插件

插件是 `plugins/<id>/` 下的 Python 包 + 可选 `web/index.tsx`。默认 `[plugins] enabled = []`，本仓库不附带任何功能插件。

```toml
[plugins]
enabled = ["my-plugin"]

[plugins.my-plugin]
# 传给 plugin.configure() 的选项
```

后端接口、生命周期、前端路由/nav、测试与 OpenAPI 约定见 [docs/PLUGINS.md](docs/PLUGINS.md)。插件路由默认不进入核心 OpenAPI schema，避免 fork 升级时生成文件冲突。

## 开发与测试

```bash
python -m pytest -q

cd web
pnpm test
pnpm exec tsc --noEmit
pnpm build
```

改后端 API 后重新生成契约：

```bash
python scripts/export_openapi.py --out web/openapi.json
cd web && pnpm gen:api
```

## 部署

- 通用部署（systemd + Caddy/nginx、单 worker、备份）见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- MCP 接入（外部客户端读库/摄入/委托、令牌签发）见 [docs/MCP.md](docs/MCP.md)。
- 版本与备份（git 历史、备份 push、本地备份档）见 [docs/SYNC.md](docs/SYNC.md)。
- 项目与 wiki 仓库的边界、Obsidian 只读镜像见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/OBSIDIAN.md](docs/OBSIDIAN.md)。
- 一个真实部署案例（私有 fork + 书稿阅读器插件）见 [docs/DEPLOYMENT_CASE_PMWIKI.md](docs/DEPLOYMENT_CASE_PMWIKI.md)。

生产环境必须使用单 worker：写锁、对话执行守卫和后台摄入队列都是进程内状态。

## 安全

- 永不提交 `.env`、`data/`、wiki 内容或密钥。
- 首次部署后更换管理员密码与 `SESSION_SECRET`。
- 邀请 token 会出现在访问日志里；生产请启用 HTTPS 并只私发链接。
- 细节见 [SECURITY.md](SECURITY.md)。

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交信息用中文或英文描述“改了什么、为什么”，PR 请写清验证方式。

## License

[MIT](LICENSE)
