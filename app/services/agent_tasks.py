"""MCP 委托任务（B 方案）：外部客户端把知识工作整包交给服务端 agent。

每个任务 = 一场 `origin='mcp'` 的会话 + 一条 human 消息（instruction）+ 现成的
`runner.run_turn`。历史/事件/封口/修复轮/outcome/审计与网页回合同一条链，不另开
任务表（docs/plan/mcp-architecture.md）。

线程模型：MCP 工具是同步函数，跑在 anyio worker 线程；起轮必须在主事件循环上
（asyncio.create_task 只认当前线程的循环）。所以 start_task 把"建会话/落人话/起轮"
整段经 run_coroutine_threadsafe 交给主循环原子执行——重入闸（chat.RUNNING）的
检查与置位之间没有 await，与网页 POST messages 同一套并发口径。

护栏：每用户同时 running 的 MCP 任务 ≤ MAX_RUNNING_PER_USER；同一任务续话要等
上一轮跑完（复用 chat.RUNNING，网页往任务会话里发消息也受同一道闸）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3

from ..db import connect
from . import access, chat as chat_service, quota

logger = logging.getLogger("openllmwiki.mcp.tasks")

# 主事件循环的引用：main.py lifespan 里挂载。MCP worker 线程靠它把起轮交回循环。
MAIN_LOOP: asyncio.AbstractEventLoop | None = None

MAX_RUNNING_PER_USER = 2
INSTRUCTION_MAX = 8000
TITLE_MAX = 30


class TaskError(RuntimeError):
    """任务起不来/查不到（中文人话，MCP 工具翻成失败串）。"""


def _loop() -> asyncio.AbstractEventLoop:
    loop = MAIN_LOOP
    if loop is None or not loop.is_running():
        raise TaskError("任务服务还没就绪（事件循环未挂载），稍后再试")
    return loop


async def _start_on_loop(identity, instruction: str, task_id: int | None) -> dict:
    """在主循环上原子完成：校验 → 建/续会话 → 落人话 → 起轮。"""
    from ..routers.api import chat as chat_router

    conn = connect()
    try:
        # 额度闸（2026-12-28）：与网页 POST messages 同口径，排在**建会话之前**——
        # 用尽的成员连任务会话都不建。身份 = token 所属用户；现查用户行判
        # （别拿 token 签发时的旧快照）。
        user_row = conn.execute(
            "SELECT * FROM users WHERE id = ?", (identity.user_id,)
        ).fetchone()
        if user_row is not None:
            try:
                quota.check_entry(conn, user_row)
            except quota.QuotaBlocked as exc:
                raise TaskError(str(exc)) from exc
        if task_id is not None:
            row = chat_service.session_row(conn, int(task_id))
            if row is None or row["origin"] != "mcp":
                raise TaskError(f"没有这个任务（task_id={task_id}）")
            if int(row["user_id"]) != identity.user_id and not identity.is_admin:
                raise TaskError("这个任务不是你的，不能续话")
            if row["status"] != "active":
                raise TaskError("这个任务已归档，不能再续话")
            sid = int(task_id)
        else:
            own = [
                int(r["id"]) for r in conn.execute(
                    "SELECT id FROM chat_sessions"
                    " WHERE origin='mcp' AND user_id=? AND status='active'",
                    (identity.user_id,),
                )
            ]
            busy = [s for s in own if s in chat_router.RUNNING]
            if len(busy) >= MAX_RUNNING_PER_USER:
                raise TaskError(
                    f"你已有 {len(busy)} 个任务在跑（上限 {MAX_RUNNING_PER_USER}），"
                    "等它们完成再委托新的"
                )
            sid = chat_service.create_session(conn, identity.user_id)
            conn.execute(
                "UPDATE chat_sessions SET origin='mcp', title=? WHERE id=?",
                (instruction[:TITLE_MAX], sid),
            )
            conn.commit()
        if sid in chat_router.RUNNING:
            raise TaskError("这个任务的上一轮还在跑，等它完成再续话")
        chat_service.append_human(conn, sid, identity.user_id, instruction)
        conn.commit()
        actor = {
            "id": identity.user_id, "name": identity.name,
            "can_build_wiki": identity.can_build,
            "message_owner_id": identity.message_owner_id,
            "plugins": access.allowed_plugin_ids(conn, user_row) if user_row is not None else None,
        }
        run_conn = connect()
        chat_router.RUNNING.add(sid)
        task = asyncio.create_task(chat_router._drive_turn(run_conn, sid, actor))
        chat_router._TASKS.add(task)
        task.add_done_callback(chat_router._TASKS.discard)
        return {"task_id": sid}
    finally:
        conn.close()


def start_task(identity, instruction: str, task_id: int | None = None) -> dict:
    """起一个委托任务（或续话）。同步入口，供 MCP worker 线程调用。"""
    text = " ".join((instruction or "").split())
    if not text:
        raise TaskError("instruction 是空的：给一句要服务端 agent 做的事")
    if len(text) > INSTRUCTION_MAX:
        raise TaskError(f"instruction 太长了（最长 {INSTRUCTION_MAX} 字）")
    fut = asyncio.run_coroutine_threadsafe(
        _start_on_loop(identity, text, task_id), _loop(),
    )
    return fut.result(timeout=15)


def task_status(conn: sqlite3.Connection, identity, task_id: int) -> dict:
    """任务状态：running/done/failed/interrupted + 回答全文 + 改动页 + lint 余错。

    判据与网页 SSE 的 done 完全一致（usage_json IS NULL AND truncated=0 = 还在跑），
    外加进程内 RUNNING 集合区分"在跑"与"进程被杀留下的半截"（interrupted）。
    """
    from ..routers.api import chat as chat_router

    row = chat_service.session_row(conn, int(task_id))
    if row is None or row["origin"] != "mcp":
        raise TaskError(f"没有这个任务（task_id={task_id}）")
    if int(row["user_id"]) != identity.user_id and not identity.is_admin:
        raise TaskError("这个任务不是你的")
    msg = conn.execute(
        "SELECT id, content, truncated, usage_json FROM messages"
        " WHERE session_id=? AND role='agent' ORDER BY seq DESC LIMIT 1",
        (int(task_id),),
    ).fetchone()
    running = int(task_id) in chat_router.RUNNING
    error = None
    if msg is None:
        status = "running" if running else "pending"
        answer = ""
    elif msg["usage_json"] is None and msg["truncated"] == 0:
        status = "running" if running else "interrupted"
        answer = msg["content"] or ""
    elif msg["truncated"]:
        status = "failed"
        answer = msg["content"] or ""
        err_row = conn.execute(
            "SELECT payload_json FROM agent_events"
            " WHERE message_id=? AND type='error' ORDER BY seq DESC LIMIT 1",
            (msg["id"],),
        ).fetchone()
        if err_row is not None:
            try:
                error = json.loads(err_row["payload_json"]).get("text")
            except ValueError:
                error = None
    else:
        status = "done"
        answer = msg["content"] or ""
    pages: list = []
    lint_errors = None
    out_row = conn.execute(
        "SELECT payload_json FROM agent_events"
        " WHERE session_id=? AND type='system' AND payload_json LIKE '%outcome%'"
        " ORDER BY seq DESC LIMIT 1",
        (int(task_id),),
    ).fetchone()
    if out_row is not None:
        try:
            payload = json.loads(out_row["payload_json"])
            if isinstance(payload, dict) and payload.get("kind") == "outcome":
                pages = payload.get("pages") or []
                lint_errors = payload.get("lint_errors")
        except ValueError:
            pass
    return {
        "task_id": int(task_id), "title": row["title"], "status": status,
        "answer": answer, "pages": pages, "lint_errors": lint_errors,
        **({"error": error} if error else {}),
    }
