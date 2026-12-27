# 架构调整：只保留服务器 wiki，MCP 封装智能体（B 方案，2026-12-26）

> **状态：已实现并验证（2026-12-26）。** 后端 pytest 与前端 vitest / tsc / build 全绿；
> 真 socket 端到端探针通过（真 MCP HTTP 客户端 +
> 网页对话经真 agent 回环回合 + Bearer 上传）。接入指南见 docs/MCP.md。

## 决策记录（委托人逐轮确认）

1. **取消本地 vault + 服务器 wiki 双写架构**。本地 Obsidian vault 由委托人自行删除；
   应用侧删除全部本地同步脚本与回合开始/启动时的 `git pull`。服务器 `data/wiki`
   是唯一事实源。git 提交历史保留（版本号/乐观锁的基础）；配置了 remote 时回合结束
   仍自动 `git push`，语义改为**纯异地备份**（不再 pull 回本地内容）。
2. **MCP 参照双源**（B 方案确定后更新，见下表）：
   - **委托模式参照 [nashsu/llm_wiki](https://github.com/nashsu/llm_wiki) 的 `llm_wiki_chat`**：
     MCP 工具把整件事委托给内置 agent（session_id 续话、返回 references/usage/toolEvents）。
     GPL-3.0，只借鉴设计不抄代码。
   - **服务器 MCP 工程参照 [lucasastorian/llmwiki](https://github.com/lucasastorian/llmwiki) 托管模式**：
     官方 Python mcp SDK、streamable HTTP 挂进现有 FastAPI、`stateless_http=True`、
     TokenVerifier 鉴权、`guide` 运行时下发规范、长任务异步化。Apache-2.0。
     **注意其工具面是 A 形态（客户端 agent 自己 create/edit 写页），与 B 相悖，不采纳**；
     只取传输/鉴权/多用户工程。
3. **wiki 标准保留现有 Karpathy / DSH 原版 llm-wiki 2.1.0 体系**（SCHEMA.md / index.md /
   log.md、类型目录、wikilink、页级 sources、git 版本历史）。不采纳 lucasastorian 的
   改造标准（overview hub、脚注引用）。
4. **拓扑 = B：agent 封装进 MCP**。目标场景是**多人经网页/各自客户端操作同一个 wiki**。
   外部客户端（DSH/Claude/Cursor）**不直接写页**——知识编译与建改删页一律由服务端
   agent 代劳；外部客户端只做读取、触发摄入、委托任务、轮询结果。
   理由：各客户端模型判断力不一，统一由服务端智能 + 服务端写闸保证 wiki 标准，
   杜绝"不守规矩的客户端把库改乱"。
5. **服务端 agent 走 MCP 回环**（委托人明确选择）：runner 经
   `MCPServerStreamableHttp` 调本机 `/mcp`，与外部客户端同一个协议面；
   写工具只对内部 turn token 开放。

## 四项目调研结论（B 方案确定后更新）

初版判断（A 倾向时）把 lucasastorian 列为唯一主参照、nashsu 的 MCP 评为"不能照搬"。
拓扑定为 B（agent 封装进 MCP、外部不直接写页）后，参照价值重排：

| 项目 | 形态 | MCP | B 方案下的借鉴 |
|---|---|---|---|
| nashsu/llm_wiki（GPL-3.0，22.5k★） | 桌面 Tauri 应用 | stdio→桌面 loopback；12 工具，**核心是 `llm_wiki_chat(message, session_id, mode)` 委托内置 Rust agent**，返回 references/usage/toolEvents；另有 reviews 待审队列工具 | **委托模式首要参照**：wiki_task 的 session 续话、结果形状（回答+引用+改动）照此设计；reviews 队列对应我们的待审候选（后续可加专用工具）。传输形态（stdio 瘦代理、单用户）不取；GPL 只借鉴思路 |
| lucasastorian/llmwiki（Apache-2.0，1.85k★，活跃） | FastAPI SaaS/自托管 | **streamable HTTP stateless + TokenVerifier + 多用户隔离**；guide 下发规范；delete elicitation 审批 | **服务器 MCP 工程主参照**（传输/鉴权/多用户/guide/异步）。**其工具面是 A 形态**（create/edit/append 交给客户端 agent 写），B 方案明确不采纳；nightly Claude Routine 也是外部 agent 驱动，非服务端封装 |
| Astro-Han/karpathy-llm-wiki（MIT，2.9k★） | 纯 skill + lint 脚本 | 无（README 明确排除） | 价值不变但位置后移：B 方案下编译只出自服务端单一技能，"客户端不守标准"问题已被拓扑消解；其 Grounding Invariant 逐字证据校验脚本转为**服务端写闸/lint 的增强素材** |
| sdyckjq-lab/llm-wiki-skill（v3.7.0 收官） | skill + 本地工作台原型（Hono+pi-agent+React） | 无（ADR-0005 拒绝，理由是本地单用户） | **与 B 理念同源**：ADR-0019"弱模型不调工具，后端检索+代劳"、workbench 的 `/api/prompt`（agent 在后端、客户端只收 SSE）正是"智能在服务端"的非 MCP 版本；借鉴其工具 safety 三级分类、SSE 事件契约（schemaVersion/streamId/seq）、检索预算参数 |

**一句话结论**：wiki 标准留我们的（nashsu 验证同构）；委托工具学 nashsu 的
`llm_wiki_chat`；服务器 MCP 工程学 lucasastorian 的托管模式；"智能收归服务端"的
理念与 sdyckjq workbench 互相印证；Astro-Han 的证据校验留作 lint 增强。

## 目标拓扑

```
网页对话 ──▶ /api/chat ──▶ 服务端 agent（runner）──MCP 回环（turn token）──▶ /mcp 写工具 ──▶ store/git
外部客户端 ──Bearer──▶ /mcp
                      ├─ 只读：guide read list_wiki search lint
                      ├─ 摄入触发：ingest_url（抓+归档+自动编译任务） ingest_document（服务端后台 job）
                      └─ 委托：wiki_task（起服务端 agent 任务） task_status（轮询）
本地文件 ──Bearer multipart──▶ /api/uploads（上传即解析，同一管线）
```

- 单进程单写者约束不变：MCP、agent、摄入 job 都在同一进程，store 写锁/乐观锁照旧。
- **智能全部在服务端**：外部客户端的模型只负责理解用户、读库、发起委托、汇报结果。
- 归属/权限/审计与网页完全一致：任务以令牌用户身份运行，git actor = 该用户，
  can_build_wiki 判据同一套（access 一处）。

## 鉴权（两种 Bearer token，同一个 TokenVerifier）

1. **API token**（外部客户端）：`pmw_` + 43 字符随机串；库存 sha256。`api_tokens` 表
   （migration 0014）。**成员自助签发/吊销自己的，管理员可管所有人的**
   （`/api/tokens` + `app.cli token-*` + 管理面板）。身份 = 所属用户。
2. **Turn token**（agent 回环专用）：itsdangerous 以 SESSION_SECRET 签名，前缀 `pmwt.`，
   时效 2h，携带 {uid, name, build, owner, sid, repair}。不落库、每轮现签；
   修复轮另签带 repair 范围的 token。**写工具只认 turn token**。

## MCP 工具面（按 token 种类可见/可用）

| 工具 | 外部 API token | 内部 turn token | 说明 |
|---|---|---|---|
| guide | ✓ | （filter 排除） | SCHEMA + 库现状 + 工序 + 外部客户端配方（上传/委托/轮询） |
| read / list_wiki / search / lint | ✓ | ✓ | 同现实现；消息可见性按 token 身份过滤 |
| ingest_url | ✓（建设权限） | ✓（仅归档） | 外部：抓取+归档+**自动起编译任务**，返 {upload_id, task_id}；内部：归档后由本轮 agent 编译 |
| ingest_document | ✓（建设权限） | ✓ | 服务端后台 job（分块/候选/合并/待审），返 job_id；read("jobs/N") 跟踪 |
| wiki_task | ✓ | ✗ | 委托服务端 agent：instruction 自然语言；返 task_id；权限=令牌用户 |
| task_status | ✓ | ✗ | running/done/failed + 回答全文 + 改动页清单 + lint_errors |
| write_page / edit_page / delete_page | **✗（列表即隐藏）** | ✓ | 服务端 agent 专用；base_commit 乐观锁照旧 |
| web_search / ingest_text | ✗ | ✓ | 内部工序工具 |

- 工具列表按 token 种类过滤（MCPServer 子类覆写 list_tools，读 auth contextvar）；
  调用时再校验一道（双闸）。annotations：读类 read_only_hint，delete destructive_hint。
- 资源：wiki://index|schema|log（log 仅管理员）|page/{path}。

## 委托任务（wiki_task）实现：复用会话机制，不另开任务表

- 每个任务 = 一场 `origin='mcp'` 的 chat_session（migration 0014 加 origin 列）+
  一条 human 消息（instruction）+ 现成的 `runner.run_turn`。
- **续话**（借鉴 nashsu `llm_wiki_chat` 的 session_id）：`wiki_task(instruction, task_id?)`
  传既有 task_id 时在同一会话续跑，服务端 agent 带着该任务的历史上下文继续干；
  不传则新开任务。会话历史/字符预算照 runner 现有机制。
- 历史/事件/封口/修复轮/outcome/取消 全部复用；审计与网页回合同一条链。
- task_status 从该会话的 agent 消息（封口判据）+ outcome 事件组装。
- 结果形状（借鉴 nashsu 的 references/usage/toolEvents）：
  {status, answer, pages:[{path,action}], lint_errors, error?}；usage 后续可加。
- 并发护栏：每用户同时 running 的任务数上限（默认 2）；同会话 409 闸照旧。
- 网页会话列表显示 MCP 任务会话（origin 徽标），管理员可审计。
- 成本提示：委托任务消耗服务端 LLM 额度（文档写明）。

## PDF 摄入两条流程（验收场景）

**网页**：上传（会话，暂存）→ 发送时解析 → run_turn（turn token=登录者）→
agent 经回环 read/ingest_document → 服务端编译 → 修复轮/lint → SSE 报告。

**DSH**：guide() → `curl -H "Authorization: Bearer pmw_…" -F file=@x.pdf /api/uploads`
（令牌上传即解析，同一 extract 管线）→ MCP ingest_document(upload_id)（长）或
wiki_task("把 upload/N 摄入知识库")（短）→ 服务端编译 → task_status / read("jobs/N")
轮询 → 汇报。URL：直接 MCP ingest_url → 自动编译任务。粘贴文字：存 .txt 走上传。

## runner 改动

- 回合开始：不再 `git pull`；签 turn token → `MCPServerStreamableHttp.connect()`；
  连不上按原 SYNC_TEXT 口径失败封口。
- `_build_agent`：`Agent(tools=插件工具, mcp_servers=[server])`；核心工具一律经 MCP。
- hooks：MCP 结果 `{"type":"text","text":…}` 先解包再判 FAIL_PREFIX；工具名不加前缀，
  白名单/写标记/outcome 解析照旧。
- 修复轮：另签 repair token + 新 server（tool_filter 只留 read/list_wiki/search/edit_page/lint）。
- 回合结束：`git_sync.push_after_turn` 保留（备份语义；push 被拒不再 pull 重试，只告警）。
- 回环地址：`WIKI_MCP_INTERNAL_URL`，默认 `http://127.0.0.1:{PORT:-8000}/mcp`；
  测试注入 httpx2.ASGITransport 工厂，不走真 socket。

## 写入治理（四层防线，B 方案下外部暴露面进一步收窄）

1. 结构闸（现有 store）：服务端发 slug、type↔目录、frontmatter 序列化、
   index/log/SCHEMA/raw 无工具可改、同标题拒建、乐观锁。
2. 写入时校验（本次加强）：tags 白名单拒收、sources 真实性拒收、写后即时 scoped lint。
3. 引导：guide + 工具 description + MCP instructions（对内部 agent 是技能正文）。
4. 事后可治可回滚：lint 工具、服务端治理任务、git revert、质量信号。
**B 方案额外保证**：外部客户端连 write_page 都看不到——编译判断只出自服务端 agent。

## 删除清单

- `scripts/sync-local.sh`（fork 自己的本地同步脚本一并退役；非 wiki 导入脚本保留）。
- `app/services/wiki_sync.py`、`app.cli sync`、`tests/test_wiki_sync.py`。
- `git_sync.pull*`、`POST /api/wiki/sync`、前端「同步 wiki」按钮。
- `.env.example` ⑤ 本地 vault 段、`WIKI_LOCAL_VAULT` 相关文档。
- 技能「第二写者（本地 DSH）」节 → MCP 委托说明。
- migration 0014 顺带 drop `wiki_sync_runs` / `wiki_sync_state`。

## 实施顺序

1. 后端基础：0014 迁移（api_tokens + sessions.origin + drop 旧表）、api_tokens 服务（已建）、
   MCP 鉴权（auth.py）、MCP 服务端（server.py：工具/资源/list_tools 过滤）、挂载 + lifespan。
2. 委托任务：agent_tasks 服务（建会话/起轮/状态组装）、wiki_task/task_status 工具、并发护栏。
3. runner 回环 + hooks 解包 + 修复轮 token；git_sync 改备份 push；上传路由 Bearer + 即解析。
4. 移除本地同步（脚本/CLI sync/git-pull/路由 sync/技能节）；token 管理 API/CLI。
5. 后端测试：test_mcp（鉴权/工具面/过滤/委托生命周期，mock 模型）、test_api_tokens、
   runner 回环改造、git_sync 重写、conftest 更新。
6. 前端：移除同步按钮；令牌自助/管理面板；MCP 会话徽标；契约再生成；vitest/tsc/build。
7. 文档：docs/MCP.md（接入指南 + 配方 + 工具表 + 成本/治理说明）、SYNC.md 重写为版本与备份、
   ARCHITECTURE / OBSIDIAN / CONFIGURATION / DEPLOYMENT_CASE 更新。
8. 集成验证：pytest 全量 + 前端三件套 + 真实 MCP 客户端探针（initialize/list_tools/call_tool）。
