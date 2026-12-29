# MCP 接入指南

服务器知识库统一经 MCP（Model Context Protocol）对外服务：外部客户端（DSH / Claude /
Cursor 等）连 `/mcp` 读库、触发摄入、委托知识工作，**不直接写页**——知识编译与建改删页
一律由服务端 agent 代劳。本地 vault 双写架构已退役，服务器 `data/wiki` 是唯一事实源
（版本与备份见 [SYNC.md](SYNC.md)，决策记录见 [plan/mcp-architecture.md](plan/mcp-architecture.md)）。

## 地址与传输

- MCP 地址 = `PUBLIC_BASE_URL/mcp`，例如 `https://pm.example.com/mcp`。
- 传输：streamable HTTP，stateless（每请求独立，重部署不丢会话）；鉴权：`Authorization: Bearer <token>`。
- MCP 与应用同进程：生产必须单 worker（store 写锁、对话守卫、摄入队列都是进程内状态）。
- 服务名：`app.toml [mcp] server_name`（默认 `wiki`）——客户端配置的 mcpServers 键、
  工具前缀 `mcp__<name>__…` 与接入指令标题都跟它走；fork 改配置即可换品牌，
  下文示例以默认名为例。

## 签发令牌

外部客户端用 **API token**（`pmw_` 前缀）。令牌按人签发，身份就是所属用户：
role / `can_build_wiki` / `can_use_mcp` / 会话可见范围与网页登录完全一致。原文只在签发时出现一次
（库里只存 sha256），妥善保存；泄露即吊销重签。

- **网页（2026-12-29 起人人自助）**：登录后左下用户名菜单 →「MCP 接入」进个人设置页
  （`/settings#mcp`），**自己**签发/吊销自己的令牌；管理员也只签自己的。管理页
  「管理 → MCP 管理」（`/members#mcp`）查看**所有人**的令牌签发/使用情况并可吊销
  任意一张。按用户的 MCP 接入权限（`can_use_mcp`，人员页「权限与模块」列）被收回
  期间：既有令牌验真失败、不能新签；恢复后令牌复活。
  签发后摆「**一键接入**」面板（参照百炼一键接入形态）：**指令预览** + 主按钮
  「**一键复制指令**」+「可发送给」常见智能体（DSH / Claude Code / Cursor / Codex /
  Qoder 等）+ 次按钮「仅复制令牌」。指令是**通用自述式**：介绍服务本身、连接参数
  （HTTP Streamable / 地址 / Bearer 头）、参考配置与使用规矩，由各智能体按自己客户端的
  MCP 配置方式自行接入，不逐客户端举例。指令含令牌原文，同样只出现这一次。
- **CLI**（服务器上）：

```bash
python -m app.cli token-create --phone 13800000000 --name mac-dsh
python -m app.cli token-list            # 列出全部令牌（不含原文）
python -m app.cli token-revoke --id 3   # 吊销
```

- **REST**：`GET /api/tokens`、`POST /api/tokens`、`DELETE /api/tokens/{id}`
  （登录会话；签发只给自己——`user_id` 遗留字段只接受等于自己；`GET ?scope=own`
  让管理员也只看自己的；吊销成员自己的、管理员任意）。

另一种 `pmwt.` 前缀的 **turn token** 是服务端 agent 回环专用（每轮现签、时效 2 小时），
用户拿不到也不需要拿；写工具只认它（见下文「权限与治理」）。

## 客户端配置

### DSH

在 DSH profile 的 `cordis.patch.yml` 插入一条 `@deepseek-ai/dsh-mcp-client`
（分发给他人的多机场景可做成配置-only bundle，manifest 带 `dsh.bundle.patch`）：

```yaml
- insert:
    - id: mcp-wiki
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: wiki
        transport: streamable-http
        url: https://pm.example.com/mcp
        headers:
          Authorization: !!js '`Bearer ${process.env.WIKI_TOKEN}`'
        failOnStartupError: true
```

令牌经环境变量 `WIKI_TOKEN` 注入（`!!js` 是 DSH Loader 的表达式标签），
不要提交进仓库。连上后工具以 `mcp__wiki__guide`、`mcp__wiki__wiki_task`
等名字出现；服务端 instructions 会自动并入系统提示词。

**只想在某个项目里用**（DSH 的 MCP 连接是 profile 全局，没有项目级开关）：
给条目加 `toolLoading: on-demand`——工具默认不进任何对话的工具列表；再在该项目
的 `AGENTS.md` 写明「需要知识库时先调 `mcp__wiki__load_tools`，再按 guide→
search/read→wiki_task 工序」。其他项目默认用不了，本项目按指令自动启用。
要硬隔离就另建一个带 wiki 的 profile。

### Claude Code

```bash
claude mcp add --transport http wiki https://pm.example.com/mcp \
  --header "Authorization: Bearer pmw_…"
```

### Cursor

`~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "wiki": {
      "url": "https://pm.example.com/mcp",
      "headers": { "Authorization": "Bearer pmw_…" }
    }
  }
}
```

只支持 stdio 的客户端可用 `mcp-remote` 桥接：
`npx mcp-remote https://pm.example.com/mcp --header "Authorization: Bearer pmw_…"`。

### 给客户端 agent 的指令模板

连接配好后，把下面这段放进客户端工作区的 `AGENTS.md`（或预设指令/开场白），
让 agent 知道怎么用这个 wiki（以 DSH 的 `mcp__wiki__` 前缀为例，其他客户端
换成对应工具名）。**推荐项目级启用**：连接配成按需加载（如 DSH 的
`toolLoading: on-demand`），这段指令只放在需要 wiki 的项目里——其他项目默认
用不了，本项目按指令自动启用：

```markdown
## 服务器知识库（wiki MCP）
本机经 MCP 连着服务器知识库，工具前缀 mcp__wiki__。服务器是唯一事实源；
不要读写任何本地 wiki 镜像。
- 工具若不在你的工具列表（按需加载模式），先调 mcp__wiki__load_tools 加载。
  任务开场先调 mcp__wiki__guide，拿领域约定与库现状。
- 查：mcp__wiki__search 定位 → mcp__wiki__read 读全文；回答引用页面 path。
- 任何写入（摄入/建页/改页/合并/治理/沉淀查询结果）一律用
  mcp__wiki__wiki_task(instruction) 委托服务端 agent 执行；续话传 task_id。
  客户端没有写页工具，不要尝试自己写页。
- 本地文件（PDF/Office/文本）先上传拿 upload_id：
  curl -H "Authorization: Bearer $WIKI_TOKEN" -F "file=@/路径/文件.pdf" \
    https://pm.example.com/api/uploads
  长文档 → mcp__wiki__ingest_document(upload_id)；
  短材料 → wiki_task("把 upload/N 摄入知识库：读 raw、查重、建/改页、lint")。
  网页链接 → mcp__wiki__ingest_url(url)（服务端自动起编译任务）；
  深度研究批量摄入来源时传 compile=false 只归档，最后用一次 wiki_task 统一编译。
- 任务是分钟级：每隔 20–30 秒用 mcp__wiki__task_status(task_id) 查一次
  （running/done/failed），不要密集轮询；长文档用 mcp__wiki__read("jobs/N")
  看质量报告、read("jobs/N/candidates") 看待审候选。
- 权限随令牌所属账号：摄入/写类委托被拒时如实说明，不要反复重试。
```

## 工具面

外部 API token 可见 **9 个工具**；内部写工具对外部**列表即隐藏、调用再拒**（双闸）。

| 工具 | 说明 |
|---|---|
| `guide()` | 开场先调这一个：SCHEMA 领域约定、库现状、操作流程与外部客户端配方 |
| `read(path, offset?, limit?)` | 读 wiki 页 / raw 材料 / SCHEMA / index / log / `upload/N` 解析文本 / `jobs/N` 摄入报告；页面带现行版本号，可分页续读 |
| `list_wiki()` | 全库目录：页面（path/类型/tags/摘要）与 raw 材料 |
| `search(query, scope?)` | 全文搜索：wiki 正文、raw 材料、可见范围内的会话；scope=wiki/raw/all |
| `lint(semantic?)` | 只读体检：断链、孤儿页、未知 tag、来源缺失等，不改任何文件 |
| `ingest_url(url, compile?)` | 抓网页归档，默认**自动起服务端编译任务**，返回 upload_id + task_id；`compile=false` 只归档不起任务（批量研究摄入用，需建设权限） |
| `ingest_document(upload_id)` | 长文档/整本书后台分块摄入，返回 job 号；`read("jobs/N")` 跟踪（需建设权限） |
| `wiki_task(instruction, task_id?)` | 委托服务端 agent 做知识工作；传 task_id 续话 |
| `task_status(task_id)` | 任务状态 + 回答全文 + 改动页清单 + lint 余错 |

内部 turn token（服务端 agent 回环）另有：`write_page` / `edit_page` / `delete_page` /
`web_search` / `ingest_text`，以及同一套读工具。外部客户端调写工具会收到明确拒绝，
并被指向 `wiki_task`。

## 资源

| URI | 内容 |
|---|---|
| `wiki://index` | index.md 目录 |
| `wiki://schema` | SCHEMA.md 领域约定 |
| `wiki://log` | log.md 行动日志（仅管理员可见） |
| `wiki://page/{path}` | 页面正文，如 `wiki://page/entities/baoming.md` |

## 摄入配方

### 网页 URL

直接 `ingest_url(url)`：服务端抓取归档后自动起编译任务，用返回的 task_id 调
`task_status` 跟踪。只支持 http/https；抓不到会给中文原因。
批量摄入多个来源（深度研究）时传 `compile=false`：只归档、不起任务，
避免撞每用户并发上限（2）；来源齐了用一次 `wiki_task` 统一编译。

### 本地文件（PDF / Office / 图片 / 文本）

先经 HTTP 上传——与网页同一条解析管线，**令牌上传即解析**（网页是发送时才解析）：

```bash
curl -H "Authorization: Bearer pmw_…" \
  -F "file=@/路径/书.pdf" \
  https://pm.example.com/api/uploads
# → {"upload_id": 12, "orig_filename": "书.pdf", "parse_status": "done", ...}
```

然后按材料长短二选一：

- **长文档/整本书**：`ingest_document(12)` → 服务端后台分块摄入（串行 job）；
  `read("jobs/N")` 看质量报告，`read("jobs/N/candidates")` 看待审候选。
- **短材料**：`wiki_task("把 upload/12 摄入知识库：读 raw、search 查重、建/改页、lint")`。

粘贴文字：存成 `.txt`/`.md` 文件走同一条上传，来源性质=上传材料。

上传需要建设权限（使用权限账号 403）；单文件 ≤50 MB（超限 413）。支持格式与网页一致：
PDF / EPUB / Word / PPT / Excel / 图片 / 文本。

### 深度研究（客户端研究 + 服务端编译）

深题推荐混合式：客户端（DSH 等）用自己的模型/工具做研究（可互动、不受服务端轮次
预算限制），服务端只负责归档与编译，标准不破：

1. 研究中认定的一手来源 URL，逐个 `ingest_url(url, compile=false)` 归档进 raw；
2. 客户端的综述报告存成 `.md` 经 REST 上传（性质=二手综述，仅作线索）；
3. 一次 `wiki_task("基于新摄入的 raw 来源（upload/…）与综述 upload/M，对主题 X
   建/改页：以一手 raw 为据、综述仅作线索、交叉核对、标 confidence、lint")`；
4. `task_status` 轮询，向用户汇报。

纪律：综述不能直接当事实来源——raw 是一手语料，客户端自己写的文字是二手线索。
轻题目（一两个来源说得清）直接 `wiki_task("对 X 做研究并补充 wiki")` 全委托即可，
服务端 agent 用自己的 web_search + ingest_url 完成。

### 其它知识工作

建页、改页、合并、治理、查询沉淀：`wiki_task(instruction)` 委托，`task_status` 收结果。

## 委托任务（wiki_task）

- 每个任务 = 一场 `origin='mcp'` 的会话，复用网页回合全套机制：历史/事件/封口/修复轮/
  outcome/取消；归属记在令牌所属用户名下（git actor = 该用户），审计与网页同一条链。
- **起**：`wiki_task("…")` 立即返回 task #N，服务端 agent 后台执行（分钟级）。
- **续话**：`wiki_task("…", task_id=N)` 在同一会话带历史上下文继续；上一轮没跑完不能续话。
- **轮询**：`task_status(N)` → `{status: running/done/failed/interrupted, answer,
  pages: [{path, action}], lint_errors}`。隔一阵查一次，不要密集轮询。
- **并发上限**：每用户同时 running 的任务最多 **2** 个，超了等完成再委托。
- **成本提示：委托任务消耗服务端 LLM 额度**（与网页对话同一个模型账户）；长文档、
  大任务先估量再发起。
- 任务会话出现在网页会话列表（origin='mcp'），管理员可审计。

## 权限与治理

权限与网页同一套判据（access 一处）：

- 建设权限账号：摄入 + 各类委托任务。
- 使用权限账号：读/搜/委托查询沉淀（query/comparison）；摄入与建改删会被拒绝。
- 管理员：另可看 `wiki://log`、管所有人的令牌与任务。

写入治理四层：

1. **结构闸（store 强制）**：服务端发 slug/path、type↔目录、frontmatter 序列化、
   index/log/SCHEMA/raw 无工具可改、同标题拒建、`base_commit` 乐观锁（改/删必填）。
2. **写入时校验（写后即时提示 + lint 检查）**：写页成功串即附本页断链、taxonomy 之外
   的标签、raw 里不存在的来源三类提示，模型当场看见当场修；lint 留痕。
   tags 白名单拒收、sources 真实性拒收是计划中的加强项，**尚未强制**。
3. **引导**：guide + 工具说明书 + MCP instructions（对服务端 agent 是技能正文）。
4. **事后可治可回滚**：lint、服务端治理任务、git revert（提交历史完整保留）。

B 方案的额外保证：外部客户端连 `write_page` 都看不到——编译判断只出自服务端 agent，
杜绝不守规矩的客户端把库改乱。

## 故障排查

| 现象 | 原因与处理 |
|---|---|
| 401 | 令牌缺失/写错/已吊销，或所属账号已停用。检查 `Authorization: Bearer` 头；在「管理 → MCP 接入」重签 |
| 503 `{"error":"MCP 服务还没就绪"}` | 应用还在启动（lifespan 未就绪）；起来后重试 |
| 调写工具被拒 | 设计如此：外部不直接写页，改用 `wiki_task` 委托 |
| 摄入/委托被拒「只有使用权限」 | 令牌所属账号没有建设权限，找管理员授予 |
| 「已有 2 个任务在跑」 | 每用户并发上限；等完成再委托 |
| 网页回合报「知识库 MCP 服务连不上」 | 服务端 agent 回环失败：核对 `WIKI_MCP_INTERNAL_URL`（默认 `http://127.0.0.1:${PORT:-8000}/mcp`）与实际监听端口；保持单 worker |
| 经反代连接被拒 | Host/Origin 白名单由 `PUBLIC_BASE_URL` 推：填对外域名；loopback 地址另行放行 |

## 相关文档

- [ARCHITECTURE.md](ARCHITECTURE.md) —— 拓扑与后端模块
- [SYNC.md](SYNC.md) —— 版本与备份
- [CONFIGURATION.md](CONFIGURATION.md) —— `WIKI_MCP_INTERNAL_URL` / `WIKI_AUTO_SYNC`
- [plan/mcp-architecture.md](plan/mcp-architecture.md) —— B 方案决策记录
