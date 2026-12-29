"""MCP 服务端（B 方案）：wiki 工具 + 智能体委托，挂进现有 FastAPI 的 /mcp。

工具面按 token 种类分（docs/plan/mcp-architecture.md）：
- 外部 API token：guide / read / list_wiki / search / lint / ingest_url /
  ingest_document / wiki_task / task_status。**看不到也调不了写工具**——
  知识编译一律由服务端 agent 代劳（list_tools 过滤 + 调用时再校验，双闸）。
- 内部 turn token（服务端 agent 回环）：全量工具，含 write/edit/delete/web_search/
  ingest_text。guide 由 runner 的 tool_filter 排除（库现状已注入 instructions）。

实现不另写一套：全部转发 app/agent/tools.py 的同一份实现与权限闸
（write_policy_error / edit_policy_error / …），store 写路径是唯一写者。
传输：streamable HTTP + stateless（lucasastorian 托管模式的生产选型：内存 session
活不过重部署、边缘代理掐空闲 SSE）。鉴权：WikiTokenVerifier（Bearer）。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Literal
from urllib.parse import urlparse

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations

from ..agent import tools as wiki_tools
from ..config import settings
from ..db import connect
from ..services import agent_tasks, scope
from ..wiki import store
from ..wiki_config import get_config
from .auth import McpIdentity, WikiTokenVerifier, identity_from_claims

logger = logging.getLogger("openllmwiki.mcp")

# 只对内部 turn token 开放的工具（外部客户端列表即隐藏，调用再拒一道）。
INTERNAL_ONLY = frozenset({
    "write_page", "edit_page", "delete_page", "web_search", "ingest_text",
})

NO_AUTH = "读不到：MCP 需要 Authorization: Bearer <token>（令牌在网页「管理 → MCP 接入」里签发）"
EXTERNAL_WRITE = (
    f"{wiki_tools.FAIL_TEXT}外部客户端不直接写页：知识编译由服务端 agent 统一负责。"
    "请用 wiki_task(instruction) 委托（摄入/建改页/治理/查询沉淀都可以），"
    "再用 task_status(task_id) 跟踪结果。"
)

_READ_ONLY = ToolAnnotations(read_only_hint=True)
_STATE_CHANGING = ToolAnnotations(read_only_hint=False)
_DESTRUCTIVE = ToolAnnotations(read_only_hint=False, destructive_hint=True)

INSTRUCTIONS = (
    "这是服务器端 LLM-wiki 知识库的 MCP 服务。知识库遵循 Karpathy LLM-wiki 约定"
    "（SCHEMA.md / index.md / log.md + 类型目录 + wikilink + 页级 sources），"
    "由服务端智能体统一维护。外部客户端请先调 guide() 了解领域约定与操作流程；"
    "读取用 read/list_wiki/search；要把知识写进库，用 wiki_task 委托服务端 agent，"
    "不要尝试直接写页。本地文件先经 POST /api/uploads（Bearer）上传，再摄入。"
)


class WikiMCPServer(MCPServer):
    """list_tools 按 token 种类过滤：外部客户端看不见内部写工具。"""

    async def list_tools(self):
        listed = await super().list_tools()
        token = get_access_token()
        kind = (token.claims or {}).get("kind") if token is not None else None
        if kind == "turn":
            return listed
        return [t for t in listed if t.name not in INTERNAL_ONLY]


wiki_mcp = WikiMCPServer(
    # 服务名来自 app.toml [mcp] server_name（默认 wiki）：fork 改配置即可换品牌。
    name=get_config().mcp_server_name,
    instructions=INSTRUCTIONS,
    token_verifier=WikiTokenVerifier(),
    # 令牌是自签的（/api/tokens），应用自己就是 issuer；resource 标识用于
    # RFC 9728 保护资源元数据（客户端发现）。不做 OAuth 授权码流（无 provider），
    # 也不按 resource 校验令牌（verifier 自己查库/验签，validate_token_resource=False）。
    auth=AuthSettings(
        issuer_url=settings.public_base_url,
        resource_server_url=settings.public_base_url.rstrip("/") + "/mcp",
        validate_token_resource=False,
    ),
)


def _identity() -> McpIdentity | None:
    token = get_access_token()
    if token is None or not token.claims:
        return None
    return identity_from_claims(token.claims)


def _actor(ident: McpIdentity) -> str:
    return ident.name or wiki_tools.AGENT_ACTOR


# --- 只读工具（内外部通用） -----------------------------------------------------


@wiki_mcp.tool(annotations=_READ_ONLY)
def guide() -> str:
    """开场先调这一个：领域约定（SCHEMA）、库现状、操作流程与外部客户端配方。

    返回知识库的领域约定、页数/标签/最近动作，以及"怎么读、怎么摄入、怎么委托"
    的完整工序。外部客户端不直接写页——所有知识编译由服务端 agent 负责。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    from ..agent import runner  # 延迟导入：避免装配期的重依赖链

    parts = [f"【知识库】{settings.site_name}", runner._library_state()]
    scope_text = scope.instructions()
    if scope_text:
        parts.append(scope_text)
    if ident.kind == "api":
        parts.append(GUIDE_EXTERNAL)
    else:
        parts.append("你是服务端维护智能体：按系统提示词里的技能正文工序执行。")
    return "\n\n".join(parts)


GUIDE_EXTERNAL = """【外部客户端工序】
1. 读：search(query, scope) 定位 → read(path) 读全文；list_wiki() 看全库目录；
   read("SCHEMA.md") 看领域约定与标签 taxonomy。
2. 摄入网页链接：ingest_url(url) —— 服务端抓取归档后**自动起编译任务**，
   返回里的 task_id 用 task_status 跟踪。
3. 摄入本地文件（PDF/Office/图片/文本）：先用 HTTP 上传（与网页同一条解析管线）：
   curl -H "Authorization: Bearer <你的令牌>" -F "file=@/路径/文件.pdf" <站点>/api/uploads
   返回 upload_id（上传即解析）。然后：
   - 长文档/整本书：ingest_document(upload_id) → 服务端后台分块摄入，read("jobs/N") 跟踪；
   - 短材料：wiki_task("把 upload/N 摄入知识库：读 raw、search 查重、建/改页、lint")。
   粘贴文字：存成 .txt/.md 文件走上传，来源性质=上传材料。
4. 其它知识工作（建页/改页/合并/治理/查询沉淀）：wiki_task(instruction) 委托服务端
   agent；续话传 task_id。结果用 task_status(task_id) 轮询（running/done/failed）。
5. 你不直接写页：write_page/edit_page/delete_page 不对外部客户端开放。wiki 标准由
   服务端统一保证；你负责理解用户意图、读取核对、发起委托、汇报结果。
6. 权限与网页一致：令牌所属账号没有建设权限时，摄入与写类委托会被拒绝，
   只能查询/阅读/沉淀 query/comparison。
7. 领域相关性：本库有领域范围（见上方【领域范围】）。域外材料会被摄入闸拒绝；
   无关提问请引导用户问领域内问题，不要委托域外内容。"""


@wiki_mcp.tool(annotations=_READ_ONLY)
def read(path: str, offset: int = 0, limit: int = wiki_tools.READ_MAX) -> str:
    """读一页 wiki 正文、一份 raw 材料、特殊文件、上传材料解析文本或摄入任务报告。

    path 的形状（vault 相对路径）：
    - `entities/{slug}.md` / `concepts/…` / `comparisons/…` / `queries/…`：wiki 页面；
    - `raw/…`：raw 层材料原文；
    - `index.md` / `SCHEMA.md` / `log.md`：索引、领域约定、行动日志；
    - `upload/{编号}`：上传材料的解析文本；
    - `jobs/{编号}` / `jobs/{编号}/candidates`：长文摄入任务的质量报告/待审候选。
    读一页会拿到标题、类型、tags、sources、现行版本号、正文、互链与最近版本。
    可传 offset / limit 分页续读。

    Args:
        path: 要读的路径，例如 entities/baoming.md、raw/articles/x.md、index.md、jobs/3。
        offset: 起始字符偏移（分页用），≥0。
        limit: 窗口长度，1..20000。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    conn = connect()
    try:
        return wiki_tools._guard("读不到：", wiki_tools._read, conn, path, offset, limit)
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_READ_ONLY)
def list_wiki(offset: int = 0, limit: int = wiki_tools.LIST_MAX) -> str:
    """列出现在有些什么：全部 wiki 页（path、类型、tags、摘要）与全部 raw 材料。

    不知道要搜什么、或想知道知识库已经写到哪儿了，就先调这一个。
    页的 path 与材料的 upload 编号都在里面，read/search 要用。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    conn = connect()
    try:
        return wiki_tools._guard("读不到：", wiki_tools._list_wiki, conn, offset, limit)
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_READ_ONLY)
def search(query: str, scope: Literal["wiki", "raw", "all"] = "all") -> str:
    """在共享语料里搜：wiki 已生效的正文、raw 材料、（可见范围内的）会话人话。

    先定位相关知识，再 read 完整上下文；片段不能替代证据核对。
    一行一条 `【类别 定位符】标题：片段`：页面定位符是 path，材料编号用于 read(upload/编号)。

    Args:
        query: 要搜的话，最好是原话里的一串字。
        scope: wiki=只搜页面，raw=只搜原始材料，all=都搜。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    conn = connect()
    try:
        return wiki_tools._guard(
            "读不到：", wiki_tools._search, conn, query, scope, ident.message_owner_id,
        )
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_READ_ONLY)
def lint(semantic: bool = False) -> str:
    """给整个知识库做体检：断链、孤儿页、index 缺失、frontmatter、未知 tag、
    raw 来源缺失、过长页、矛盾标记等。只读，不改任何文件。

    semantic=True 会附带语义复核候选（需读双方与来源后判断，不自动覆盖）。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    conn = connect()
    try:
        return wiki_tools._guard("读不到：", wiki_tools._lint, conn, semantic)
    finally:
        conn.close()


# --- 摄入触发（建设权限；外部自动接编译任务） -----------------------------------


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def ingest_url(url: str, compile: bool = True) -> str:
    """把网页链接抓进知识库：服务端抓正文 → 存材料 → 归 raw 层。

    外部客户端：默认归档后**自动起服务端编译任务**，返回里带 task_id，用 task_status 跟踪。
    深度研究批量摄入多个来源时传 compile=false：只归档、不起任务（避免撞每用户并发上限），
    全部来源摄入完后用一次 wiki_task 统一编译。
    只支持 http/https；抓不到/被站点拒绝/没有正文会给中文原因。
    需要建设权限（令牌所属账号）。

    Args:
        url: 要摄入的网页链接（http/https）。
        compile: 归档后是否自动起编译任务，默认 true；批量研究摄入传 false。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    err = wiki_tools.build_policy_error(ident.can_build, "摄入网页材料")
    if err:
        return err
    conn = connect()
    try:
        out = wiki_tools._guard(
            wiki_tools.FAIL_TEXT, wiki_tools._ingest_url, conn, url,
            _actor(ident), ident.user_id or None,
        )
    finally:
        conn.close()
    if ident.kind == "api" and out.startswith("已摄入："):
        if not compile:
            return out + "\n（compile=false：只归档，未起编译任务。来源齐了用一次 wiki_task 统一编译。）"
        hit = re.search(r"upload_id：(\d+)", out)
        if hit is not None:
            upload_id = hit.group(1)
            try:
                task = agent_tasks.start_task(
                    ident,
                    f"把 upload/{upload_id} 摄入知识库：先 read raw 材料原文，"
                    "search 既有页查重，按工序建/改页（sources 用真实 raw 路径），lint 收尾。",
                )
                out += (
                    f"\n已自动起编译任务：task #{task['task_id']}（服务端 agent 后台执行）。"
                    f"用 task_status({task['task_id']}) 跟踪。"
                )
            except agent_tasks.TaskError as exc:
                out += f"\nraw 已归档，但编译任务没起成：{exc}。可用 wiki_task 手动委托。"
    return out


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def ingest_document(upload_id: int) -> str:
    """把一整本书/长文档（已上传且解析成功的材料）交给服务端后台分块摄入。

    前置：材料 parse_status='done'（上传即解析；list_wiki 可查）。起完任务就返回
    job 号，摄入在后台串行跑；用 read("jobs/N") 看质量报告、read("jobs/N/candidates")
    看待审候选。需要建设权限。

    Args:
        upload_id: 材料编号（上传返回 / list_wiki 里的 upload/{编号}）。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    err = wiki_tools.build_policy_error(ident.can_build, "摄入长文档材料")
    if err:
        return err
    conn = connect()
    try:
        return wiki_tools._guard(
            wiki_tools.FAIL_TEXT, wiki_tools._ingest_document, conn, upload_id,
            _actor(ident), ident.user_id or None,
        )
    finally:
        conn.close()


# --- 委托任务（B 方案核心：外部客户端的知识工作入口） -----------------------------


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def wiki_task(instruction: str, task_id: int | None = None) -> str:
    """把知识工作委托给服务端 agent：摄入整理、建页改页、合并、治理、查询沉淀等。

    服务端 agent 用它自己的模型与统一技能执行，遵守同一套 wiki 标准与权限
    （权限=令牌所属账号）。任务在后台跑（分钟级），立即返回 task_id；
    用 task_status(task_id) 轮询结果。传 task_id 可在同一任务里续话（带历史上下文）。
    每用户同时 running 的任务有上限；上一轮没跑完不能续话。

    Args:
        instruction: 要服务端 agent 做的事（自然语言，说清对象与期望）。
        task_id: 续话时传既有任务号；不传则新开任务。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    try:
        res = agent_tasks.start_task(ident, instruction, task_id)
    except agent_tasks.TaskError as exc:
        return f"{wiki_tools.FAIL_TEXT}{exc}"
    return (
        f"已起任务：task #{res['task_id']}（服务端 agent 后台执行）。"
        f"用 task_status({res['task_id']}) 跟踪；续话：wiki_task(instruction, task_id={res['task_id']})。"
    )


@wiki_mcp.tool(annotations=_READ_ONLY)
def task_status(task_id: int) -> str:
    """查委托任务的状态与结果：running/done/failed/interrupted + 回答全文 +
    改动页清单 + lint 余错。任务分钟级，隔一阵查一次，不要密集轮询。

    Args:
        task_id: wiki_task 返回的任务号。
    """
    ident = _identity()
    if ident is None:
        return NO_AUTH
    conn = connect()
    try:
        res = agent_tasks.task_status(conn, ident, task_id)
    except agent_tasks.TaskError as exc:
        return f"读不到：{exc}"
    finally:
        conn.close()
    return json.dumps(res, ensure_ascii=False, indent=2)


# --- 内部工具（仅 turn token；外部列表即隐藏、调用再拒） -------------------------


def _internal_only(ident: McpIdentity | None) -> str | None:
    if ident is None:
        return NO_AUTH
    if ident.kind != "turn":
        return EXTERNAL_WRITE
    return None


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def write_page(
    title: str,
    page_type: Literal["entity", "concept", "comparison", "query"],
    body_md: str,
    tags: list[str] | None = None,
    sources: list[str] | None = None,
    confidence: str = "",
    contested: bool = False,
    contradictions: list[str] | None = None,
) -> str:
    """建一页新的知识库页面（服务端 agent 专用）。path/slug 由服务端按 page_type 发。

    正文 markdown，互链 [[slug]]，来源写 sources（真实 raw 路径或 URL）；
    同标题已存在会退回，改用 edit_page。正文至少 2 个 [[wikilink]]。
    使用权限账号只许 query/comparison。

    Args:
        title: 页标题，最长 120 字。
        page_type: entity=实体，concept=概念，comparison=对比，query=查询。
        body_md: 整页正文（markdown）。
        tags: 标签清单，只取 SCHEMA.md taxonomy 的值。
        sources: 来源清单（raw 路径或 URL）。
        confidence: high/medium/low；省略按来源广度给默认。
        contested: 有争议时置 true。
        contradictions: 对方页 slug 清单。
    """
    ident = _identity()
    err = _internal_only(ident)
    if err:
        return err
    err = wiki_tools.write_policy_error(ident.can_build, page_type, ident.repair_paths)
    if err:
        return err
    conn = connect()
    try:
        return wiki_tools._guard(
            wiki_tools.FAIL_TEXT, wiki_tools._write_page, conn, title, page_type,
            body_md, tags, sources, confidence, _actor(ident), contested, contradictions,
        )
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def edit_page(
    path: str,
    body_md: str,
    tags: list[str] | None = None,
    sources: list[str] | None = None,
    base_commit: str = "",
    confidence: str | None = None,
    contested: bool | None = None,
    contradictions: list[str] | None = None,
) -> str:
    """改一页已有页面（服务端 agent 专用）：整页正文换掉，标题/类型沿用。

    base_commit 必填（read 给出的现行版本号）；有人先改过会退回，重 read 再改。
    tags/sources 省略保留原值。使用权限账号只许改 query/comparison。

    Args:
        path: 要改的页，例如 entities/baoming.md。
        body_md: 整页新正文。
        tags: 新标签清单；省略=保留。
        sources: 新来源清单；省略=保留。
        base_commit: 必填，现行版本号。
        confidence: high/medium/low；省略=保留现行。
        contested: 省略=保留现行。
        contradictions: 省略=保留现行。
    """
    ident = _identity()
    err = _internal_only(ident)
    if err:
        return err
    conn = connect()
    try:
        page = store.get_page(conn, path)
        err = wiki_tools.edit_policy_error(
            ident.can_build, page["page_type"] if page else None, path, ident.repair_paths,
        )
        if err:
            return err
        return wiki_tools._guard(
            wiki_tools.FAIL_TEXT, wiki_tools._edit_page, conn, path, body_md,
            tags, sources, base_commit, confidence, _actor(ident), contested, contradictions,
        )
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_DESTRUCTIVE)
def delete_page(path: str, base_commit: str = "") -> str:
    """删除一页（服务端 agent 专用，仅用户明确要删时）。历史留在 git，可回滚。

    base_commit 必填（read 给出的现行版本号）。需要建设权限。

    Args:
        path: 要删的页。
        base_commit: 必填，现行版本号。
    """
    ident = _identity()
    err = _internal_only(ident)
    if err:
        return err
    err = wiki_tools.delete_policy_error(ident.can_build, ident.repair_paths)
    if err:
        return err
    conn = connect()
    try:
        return wiki_tools._guard(
            wiki_tools.FAIL_TEXT, wiki_tools._delete_page, conn, path, base_commit,
            _actor(ident),
        )
    finally:
        conn.close()


@wiki_mcp.tool(annotations=_READ_ONLY)
def web_search(query: str, count: int = 5) -> str:
    """用服务端内置搜索找网页来源（服务端 agent 专用）：返回 标题｜URL｜摘要。

    搜索结果只是线索：挑 URL 调 ingest_url 抓进 raw，再从 raw 正文引用。

    Args:
        query: 搜索词，1–128 字。
        count: 结果条数，1–50。
    """
    ident = _identity()
    err = _internal_only(ident)
    if err:
        return err
    err = wiki_tools.build_policy_error(ident.can_build, "搜索网页来源")
    if err:
        return err
    return wiki_tools._guard("读不到：", wiki_tools._web_search, query, count)


@wiki_mcp.tool(annotations=_STATE_CHANGING)
def ingest_text(message_id: int | None = None) -> str:
    """归档会话里的真实人类原文到 raw（服务端 agent 专用，需会话上下文）。

    message_id 省略=本会话最新人类消息；不接受模型生成的文字冒充来源。

    Args:
        message_id: 可访问的消息编号；省略取本会话最新。
    """
    ident = _identity()
    err = _internal_only(ident)
    if err:
        return err
    err = wiki_tools.build_policy_error(ident.can_build, "摄入文字材料")
    if err:
        return err
    if ident.session_id is None:
        return f"{wiki_tools.FAIL_TEXT}没有会话上下文：这张令牌不绑定会话，无法归档会话消息"
    from ..services.text_ingest import ingest_message

    conn = connect()
    try:
        result = ingest_message(
            conn, ident.session_id, ident.user_id, _actor(ident),
            message_id, ident.message_owner_id,
        )
        conn.commit()
        return "已摄入真实消息：" + json.dumps(result, ensure_ascii=False)
    except Exception as exc:  # noqa: BLE001 —— 与 agent 工具同口径：失败翻中文串，不抛
        return f"{wiki_tools.FAIL_TEXT}{exc}"
    finally:
        conn.close()


# --- 资源（只读视图） -----------------------------------------------------------


@wiki_mcp.resource("wiki://index", name="index", mime_type="text/markdown")
def res_index() -> str:
    got = store.read_special("index")
    return got["body_md"] if got else "（索引还没生成）"


@wiki_mcp.resource("wiki://schema", name="schema", mime_type="text/markdown")
def res_schema() -> str:
    got = store.read_special("schema")
    return got["body_md"] if got else "（还没有 SCHEMA.md）"


@wiki_mcp.resource("wiki://log", name="log", mime_type="text/markdown")
def res_log() -> str:
    ident = _identity()
    if ident is None or not ident.is_admin:
        return "（行动日志仅管理员可见）"
    got = store.read_special("log")
    return got["body_md"] if got else "（日志还没生成）"


@wiki_mcp.resource("wiki://page/{path}", name="page", mime_type="text/markdown")
def res_page(path: str) -> str:
    conn = connect()
    try:
        page = store.get_page(conn, path)
        if page is None:
            return f"（没有这一页：{path}）"
        return page["body_md"]
    finally:
        conn.close()


# --- 挂载 -----------------------------------------------------------------------


def build_mcp_asgi():
    """造可挂进 FastAPI 的 ASGI 子应用（app.mount("/mcp", build_mcp_asgi())）。

    DNS-rebinding 防护的白名单从 PUBLIC_BASE_URL 推（反代后 Host 是公网域名），
    另留 loopback 供 agent 回环与本机调试。stateless：每请求独立，重部署不丢会话。
    """
    base = urlparse(settings.public_base_url)
    host = base.hostname or "localhost"
    port = base.port
    allowed_hosts = [host, f"{host}:*", "127.0.0.1:*", "localhost:*", "[::1]:*"]
    origin = f"{base.scheme}://{host}" + (f":{port}" if port else "")
    allowed_origins = [
        origin, "http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*",
    ]
    return wiki_mcp.streamable_http_app(
        streamable_http_path="/",
        stateless_http=True,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=allowed_hosts,
            allowed_origins=allowed_origins,
        ),
    )
