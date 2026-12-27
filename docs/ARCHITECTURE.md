# 架构

## 两个 Git 仓库

| 仓库 | 内容 | 谁维护 |
|---|---|---|
| 项目仓库（本仓库） | `app/`、`web/`、`tests/`、`scripts/`、`deploy/`、`docs/`、`app.toml`、`plugins/` | 开发者 |
| wiki 仓库（`WIKI_DIR`，默认 `data/wiki`） | `SCHEMA.md`、`index.md`、`log.md`、页面、`raw/` | 服务端 agent（唯一写者） |

- 服务器 wiki 仓库是**唯一事实源**；配置 remote 时它只是**异地备份镜像**（回合结束 push，从不 pull）。
- 项目仓库不跟踪 `WIKI_DIR`；单机部署可把 `WIKI_DIR` 直指本地 Obsidian vault（见 [OBSIDIAN.md](OBSIDIAN.md)）。
- `SCHEMA.md`/`index.md`/`log.md` 是 wiki 自己的文件，跟页面一起跟踪（git 历史/备份）。
- `WIKI_CONFIG`（默认 `app.toml`）是项目侧应用配置；它不渲染、不写入 `SCHEMA.md`。`SCHEMA.md` 属于 wiki 仓库。

## 后端模块

```
app/
  main.py            FastAPI 装配、lifespan、/mcp 挂载、SPA 回退、错误信封
  config.py          环境变量 → Settings（含 WIKI_DIR / WIKI_MCP_INTERNAL_URL）
  wiki_config.py     app.toml 解析 / 校验 / /api/site payload
  plugins.py         插件发现、生命周期、路由/工具、/api/site 插件列表
  db.py              SQLite 连接、迁移、封口
  deps.py            登录/权限依赖（会话 + Bearer API token）
  routers/api/       auth / chat / wiki / ingest / uploads / tokens / search / members / admin / site
  services/          chat、llm、uploads、document_ingest、web_ingest、search、auth、access、
                     api_tokens（MCP 令牌）、agent_tasks（委托任务）、git_sync（备份 push）
  mcp/               MCP 服务端：server.py（工具面/资源/挂载）、auth.py（两种 token）
  wiki/              vault 读写（store）、Git 提交（repo）、index/log、lint、quality、migrate
  agent/             Agent 装配、技能、hooks、MCP 回环客户端、流式落库
plugins/<id>/        可选插件（后端 + 前端入口）
```

## 一次对话回合

1. `POST /api/chat/{id}/messages` 把人话落库，后台 `asyncio.create_task(run_turn)`。
   MCP 委托任务（`wiki_task`）= `origin='mcp'` 的会话，走同一个 `run_turn`。
2. `run_turn` 现签一张 turn token（携带触发者身份/权限/会话），经
   `MCPServerStreamableHttp` 连本机 `/mcp`；连不上这一轮失败封口，不硬跑。
3. 装配 Agent（技能 + `app.toml` persona/rules + 库现状 + 本轮权限）；核心 wiki 工具
   一律经 MCP 回环，插件工具仍进程内直挂。
4. 工具在 worker 线程执行，经 `/mcp` → store 写 `agent_events` / 页面 / Git 提交。
5. 正文增量写 `messages`，SSE 端点从另一条连接尾读，断线可续读。
6. 回合结束封口；lint 还有 error 就追加修复轮（另签带 repair 范围的 turn token，
   只许改本轮动过的页）；错误按配额/上游/内部错误分别落 system/error 事件。
7. 回合结束 `git push` 备份（有 remote 时）；被拒只告警，不 pull。

## 写页与 Git

- 页面 path 形如 `{dir}/{slug}.md`，type 决定目录；slug/path 由服务端发。
- 写路径先做形状/并发/恒等校验，再落盘；页面 + `index.md` + `log.md` 一次 commit。
- `SCHEMA.md` 是 wiki 自己的 schema（默认来自 llm-wiki 模板），跟页面一起跟踪（git 历史/备份）；
  `app.toml` 不生成、不覆盖它。
- `index.md` 是目录，跟页面一起跟踪；服务端写页只 upsert 对应条目，不整体重写。
- `log.md` 是追加式文件；`.gitattributes` 里 `merge=union`。
- 服务端是唯一写者：回合开始/启动时**不再 `git pull`**；回合结束 `git push` 到 remote
  作异地备份（`WIKI_AUTO_SYNC` 默认开，无 remote 自动跳过）。
- push 被拒不自动 pull 重试：单写者下远端领先是异常，报告给人处理；永不 force push。
- 本地 vault 双写架构已退役（`scripts/sync-local.sh` 等已删除）；外部客户端一律经 MCP
  接入，见 [MCP.md](MCP.md) 与 [SYNC.md](SYNC.md)。
- 项目仓库与 wiki 仓库的提交互不影响。

## MCP（B 方案）

```
网页对话 ──▶ /api/chat ──▶ 服务端 agent（runner）──MCP 回环（turn token）──▶ /mcp 写工具 ──▶ store/git
外部客户端 ──Bearer（pmw_…）──▶ /mcp
                       ├─ 只读：guide read list_wiki search lint
                       ├─ 摄入触发：ingest_url（自动接编译任务） ingest_document（后台 job）
                       └─ 委托：wiki_task（起服务端 agent 任务） task_status（轮询）
本地文件 ──Bearer multipart──▶ /api/uploads（令牌上传即解析，同一管线）
```

- 传输：streamable HTTP 挂 `/mcp`，stateless，Bearer 鉴权；与应用同进程，单 worker。
  工程参照 lucasastorian/llmwiki 托管模式，委托模式参照 nashsu llm_wiki_chat；
  wiki 标准保留 Karpathy / DSH 原版 llm-wiki 2.1.0。
- 两种 token：**API token**（`pmw_…`，外部客户端，按人签发，身份=所属用户）与
  **turn token**（`pmwt.…`，runner 每轮现签、时效 2h、回环专用；修复轮另签带 repair
  范围）。**写工具只认 turn token**。
- 工具面：外部 9 个（guide / read / list_wiki / search / lint / ingest_url /
  ingest_document / wiki_task / task_status）；内部另有 write_page / edit_page /
  delete_page / web_search / ingest_text。`list_tools` 按 token 种类过滤 + 调用时再校验（双闸）。
- 委托任务：每个 `wiki_task` = 一场 `origin='mcp'` 会话，复用 runner 全套（历史/事件/
  修复轮/outcome）；每用户并发上限 2；消耗服务端 LLM 额度。
- 接入指南、工具表、摄入配方见 [MCP.md](MCP.md)；决策记录见 [plan/mcp-architecture.md](plan/mcp-architecture.md)。

## 插件

- 后端：`app.toml [plugins] enabled` → `plugins.<id>` 包导出 `plugin` 对象 → 路由、工具、lifecycle。
- 前端：`plugins/<id>/web/index.tsx` 由 Vite `import.meta.glob` 构建期发现；`/api/site` 的 `plugins` 决定是否挂载路由/nav。
- 插件路由默认不进核心 OpenAPI schema。
- 详见 [PLUGINS.md](PLUGINS.md)。

## 权限与单进程约束

- 登录用户分管理员/成员；成员可被授予建设权限。
- MCP API token 的身份 = 所属用户：role / `can_build_wiki` / 会话可见范围与网页完全一致
  （access 一处判据）。网页签发入口在「管理 → MCP 接入」（管理员）；`/api/tokens` API
  仍允许成员管自己的令牌（脚本/CLI 场景），管理员可管所有人的。
- 信息架构：基础模块只有**对话、wiki、日志、管理**四个；MCP 接入在管理模块内，
  书稿等其他模块一律以插件形式接入或二次开发。
- 浏览器 wiki 默认只读（`WIKI_READONLY=1`）；写只走智能体工具（经 MCP 回环）。
- SQLite + 进程内锁/队列，生产必须单 worker（MCP、agent、摄入 job 同进程）。
