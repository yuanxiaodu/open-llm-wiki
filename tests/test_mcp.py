"""MCP 服务全链路（B 方案）：真 streamable HTTP 路径，经 ASGITransport 单循环跑。

覆盖：鉴权（匿名/无效/吊销拒绝）、工具面按 token 种类过滤、写工具双闸、
权限分级、资源可见性、委托任务生命周期（起/续话/状态/护栏/归属）。
runner 经 MCP 跑轮的行为归 test_runner_stream.py（进程内双替）；这里验协议面。
"""

from __future__ import annotations

import asyncio
import json
import threading
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx2
import pytest
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app.agent import runner
from app.db import connect, init_db, utcnow
from app.main import app
from app.mcp.auth import mint_turn_token
from app.routers.api import chat as chat_router
from app.services import api_tokens, auth
from tests.conftest import _wipe


def _asgi_factory(headers=None, timeout=None, auth=None):
    return httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url="http://testserver",
        headers=headers, timeout=timeout, follow_redirects=False,
    )


@asynccontextmanager
async def _mcp_session(token: str | None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    client = _asgi_factory(headers=headers)
    async with streamable_http_client("http://testserver/mcp", http_client=client) as streams:
        async with ClientSession(streams[0], streams[1]) as session:
            await session.initialize()
            yield session


def _tool_names(result) -> set[str]:
    return {t.name for t in result.tools}


def _text(result) -> str:
    return result.content[0].text


@pytest.fixture
def world():
    """管理员 + 建设成员 + 使用成员，各一张 API token。不起 TestClient：
    每个用例在自己的 asyncio.run 循环里跑 lifespan（MCP manager 每次重建）。"""
    init_db()
    conn = connect()
    try:
        _wipe(conn)
        auth.throttle.reset()
        admin_id = auth.create_member_direct(conn, "管理员", "13900000001", "admin-pass-1")
        conn.execute("UPDATE users SET role='admin' WHERE id=?", (admin_id,))
        builder_id = auth.create_member_direct(conn, "张三", "13800000001", "member-local-1")
        reader_id = auth.create_member_direct(conn, "李四", "13800000002", "member-local-2")
        conn.execute("UPDATE users SET can_build_wiki=0 WHERE id=?", (reader_id,))
        conn.commit()
        tokens = {
            "admin": api_tokens.create_token(conn, admin_id, "admin-token")["token"],
            "builder": api_tokens.create_token(conn, builder_id, "builder-token")["token"],
            "reader": api_tokens.create_token(conn, reader_id, "reader-token")["token"],
        }
        yield SimpleNamespace(
            conn=conn, admin_id=admin_id, builder_id=builder_id, reader_id=reader_id,
            tokens=tokens,
        )
    finally:
        conn.close()
        chat_router.RUNNING.clear()


def _run(coro):
    return asyncio.run(coro)


# --- 鉴权 ---------------------------------------------------------------------


def test_anonymous_is_rejected(world):
    async def scenario():
        async with app.router.lifespan_context(app):
            with pytest.raises(Exception):
                async with _mcp_session(None) as session:
                    await session.list_tools()
    _run(scenario())


def test_invalid_token_is_rejected(world):
    async def scenario():
        async with app.router.lifespan_context(app):
            with pytest.raises(Exception):
                async with _mcp_session("pmw_not-a-real-token") as session:
                    await session.list_tools()
    _run(scenario())


def test_revoked_token_is_rejected(world):
    api_tokens.revoke_token(world.conn, 1)

    async def scenario():
        async with app.router.lifespan_context(app):
            with pytest.raises(Exception):
                async with _mcp_session(world.tokens["admin"]) as session:
                    await session.list_tools()
    _run(scenario())


# --- 工具面 -------------------------------------------------------------------


def test_external_surface_hides_write_tools(world):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                names = _tool_names(await session.list_tools())
                assert {"guide", "read", "list_wiki", "search", "lint",
                        "ingest_url", "ingest_document", "wiki_task",
                        "task_status"} <= names
                assert not (names & {"write_page", "edit_page", "delete_page",
                                     "web_search", "ingest_text"})
    _run(scenario())


def test_turn_token_sees_write_tools(world):
    token = mint_turn_token(
        user_id=world.builder_id, name="张三", can_build=True,
        message_owner_id=None, session_id=1,
    )

    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(token) as session:
                names = _tool_names(await session.list_tools())
                assert {"write_page", "edit_page", "delete_page"} <= names
    _run(scenario())


def test_external_write_call_is_refused_even_if_listed(world):
    """双闸的第二道：就算客户端拿着工具名硬调，也拒绝并指向 wiki_task。"""
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                result = await session.call_tool("write_page", {
                    "title": "外部硬写", "page_type": "concept", "body_md": "正文",
                })
                text = _text(result)
                assert text.startswith("没写成：")
                assert "wiki_task" in text
    _run(scenario())


def test_turn_write_creates_page_with_actor(world):
    token = mint_turn_token(
        user_id=world.builder_id, name="张三", can_build=True,
        message_owner_id=None, session_id=1,
    )

    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(token) as session:
                result = await session.call_tool("write_page", {
                    "title": "回环建页", "page_type": "concept",
                    "body_md": "正文 [[index]] [[schema]]",
                })
                text = _text(result)
                assert text.startswith("已生效：path=concepts/")
                path = text.split("path=")[1].split()[0]
                from app.wiki import store
                versions = store.versions(path)
                assert versions and versions[0]["actor"] == "张三"
    _run(scenario())


def test_reader_turn_token_limited_to_query_pages(world):
    token = mint_turn_token(
        user_id=world.reader_id, name="李四", can_build=False,
        message_owner_id=world.reader_id, session_id=1,
    )

    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(token) as session:
                denied = await session.call_tool("write_page", {
                    "title": "使用账号建实体", "page_type": "entity", "body_md": "正文",
                })
                assert _text(denied).startswith("没写成：")
                allowed = await session.call_tool("write_page", {
                    "title": "使用账号查询页", "page_type": "query",
                    "body_md": "正文 [[index]] [[schema]]",
                })
                assert _text(allowed).startswith("已生效：path=queries/")
    _run(scenario())


# --- 资源 ---------------------------------------------------------------------


def test_resources_schema_and_log_visibility(world):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                schema = await session.read_resource("wiki://schema")
                assert "Wiki Schema" in schema.contents[0].text
                log = await session.read_resource("wiki://log")
                assert "仅管理员" in log.contents[0].text
            async with _mcp_session(world.tokens["admin"]) as session:
                log = await session.read_resource("wiki://log")
                assert "仅管理员" not in log.contents[0].text
    _run(scenario())


# --- 委托任务 -----------------------------------------------------------------


@pytest.fixture
def fake_turn(monkeypatch):
    """把 runner.run_turn 换成"写一条封口回复"的假回合：任务机制测试不花模型配额。"""
    calls: list[dict] = []
    release = asyncio.Event()
    hold = {"value": False}

    async def fake_run_turn(conn, session_id, actor, max_turns=None):
        calls.append({"session_id": session_id, "actor": dict(actor)})
        if hold["value"]:
            await release.wait()
        lock = threading.Lock()
        mid = runner._open_agent_message(conn, session_id, lock)
        with lock:
            conn.execute(
                "UPDATE messages SET content=?, usage_json='{}', truncated=0 WHERE id=?",
                (f"已完成：{actor.get('name')} 的任务", mid),
            )
            conn.commit()

    monkeypatch.setattr(runner, "run_turn", fake_run_turn)
    return SimpleNamespace(calls=calls, release=release, hold=hold)


def test_wiki_task_runs_server_agent_under_token_identity(world, fake_turn):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                started = _text(await session.call_tool(
                    "wiki_task", {"instruction": "把 upload/1 摄入知识库"},
                ))
                assert "已起任务" in started
                task_id = int(started.split("task #")[1].split("（")[0])
                # 等假回合落地
                for _ in range(200):
                    status = json.loads(_text(await session.call_tool(
                        "task_status", {"task_id": task_id},
                    )))
                    if status["status"] == "done":
                        break
                    await asyncio.sleep(0.02)
                assert status["status"] == "done"
                assert "张三" in status["answer"]
                row = world.conn.execute(
                    "SELECT origin, user_id FROM chat_sessions WHERE id=?", (task_id,)
                ).fetchone()
                assert row["origin"] == "mcp"
                assert row["user_id"] == world.builder_id
                assert fake_turn.calls[0]["actor"]["name"] == "张三"
    _run(scenario())


def test_wiki_task_continuation_reuses_session(world, fake_turn):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                first = _text(await session.call_tool(
                    "wiki_task", {"instruction": "第一步"},
                ))
                task_id = int(first.split("task #")[1].split("（")[0])
                for _ in range(200):
                    status = json.loads(_text(await session.call_tool(
                        "task_status", {"task_id": task_id},
                    )))
                    if status["status"] == "done":
                        break
                    await asyncio.sleep(0.02)
                again = _text(await session.call_tool(
                    "wiki_task", {"instruction": "接着做第二步", "task_id": task_id},
                ))
                assert f"task #{task_id}" in again
                count = world.conn.execute(
                    "SELECT COUNT(*) AS n FROM messages WHERE session_id=? AND role='human'",
                    (task_id,),
                ).fetchone()["n"]
                assert count == 2
    _run(scenario())


def test_wiki_task_per_user_running_cap(world, fake_turn):
    fake_turn.hold["value"] = True

    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                ids = []
                for i in range(2):
                    text = _text(await session.call_tool(
                        "wiki_task", {"instruction": f"任务{i}"},
                    ))
                    ids.append(int(text.split("task #")[1].split("（")[0]))
                await asyncio.sleep(0.1)   # 让两个假回合都进入 hold
                third = _text(await session.call_tool(
                    "wiki_task", {"instruction": "第三个"},
                ))
                assert third.startswith("没写成：") and "上限" in third
                fake_turn.release.set()
                for task_id in ids:
                    for _ in range(200):
                        status = json.loads(_text(await session.call_tool(
                            "task_status", {"task_id": task_id},
                        )))
                        if status["status"] == "done":
                            break
                        await asyncio.sleep(0.02)
    _run(scenario())


def test_task_status_is_owner_scoped(world, fake_turn):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                text = _text(await session.call_tool(
                    "wiki_task", {"instruction": "张三的任务"},
                ))
                task_id = int(text.split("task #")[1].split("（")[0])
            async with _mcp_session(world.tokens["reader"]) as session:
                denied = _text(await session.call_tool(
                    "task_status", {"task_id": task_id},
                ))
                assert denied.startswith("读不到：")
            async with _mcp_session(world.tokens["admin"]) as session:
                ok = json.loads(_text(await session.call_tool(
                    "task_status", {"task_id": task_id},
                )))
                assert ok["task_id"] == task_id
    _run(scenario())


# --- 上传旁路（Bearer，上传即解析） ----------------------------------------------


def test_upload_with_bearer_parses_immediately(world, tmp_path):
    sample = tmp_path / "note.txt"
    sample.write_text("这是一份测试材料，漏单降到 1 单。", encoding="utf-8")

    async def scenario():
        async with app.router.lifespan_context(app):
            client = _asgi_factory(headers={
                "Authorization": f"Bearer {world.tokens['builder']}",
            })
            with sample.open("rb") as fh:
                resp = await client.post(
                    "/api/uploads", files={"file": ("note.txt", fh, "text/plain")},
                )
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["parse_status"] == "done"
            assert body["chars"] > 0
            await client.aclose()
    _run(scenario())


def test_upload_with_reader_token_is_refused(world, tmp_path):
    sample = tmp_path / "note.txt"
    sample.write_text("材料", encoding="utf-8")

    async def scenario():
        async with app.router.lifespan_context(app):
            client = _asgi_factory(headers={
                "Authorization": f"Bearer {world.tokens['reader']}",
            })
            with sample.open("rb") as fh:
                resp = await client.post(
                    "/api/uploads", files={"file": ("note.txt", fh, "text/plain")},
                )
            assert resp.status_code == 403
            await client.aclose()
    _run(scenario())


# --- ingest_url 的 compile 参数（深度研究批量摄入） ------------------------------


@pytest.fixture
def fake_fetch(monkeypatch):
    """把服务端抓取换成假结果：不联网，只验归档/起任务的分支。"""
    from app.services import web_ingest

    def fake_ingest(conn, url, user_id, actor_name):
        return {"title": "测试文章", "upload_id": 99, "url": url,
                "chars": 100, "raw_path": "raw/articles/test-article.md"}

    monkeypatch.setattr(web_ingest, "ingest_url", fake_ingest)


def test_ingest_url_compile_false_archives_without_task(world, fake_turn, fake_fetch):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                text = _text(await session.call_tool(
                    "ingest_url", {"url": "https://example.com/a", "compile": False},
                ))
                assert text.startswith("已摄入：")
                assert "只归档" in text
                assert "已自动起编译任务" not in text
                count = world.conn.execute(
                    "SELECT COUNT(*) AS n FROM chat_sessions WHERE origin='mcp'"
                ).fetchone()["n"]
                assert count == 0
    _run(scenario())


def test_ingest_url_default_starts_compile_task(world, fake_turn, fake_fetch):
    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["builder"]) as session:
                text = _text(await session.call_tool(
                    "ingest_url", {"url": "https://example.com/b"},
                ))
                assert text.startswith("已摄入：")
                assert "已自动起编译任务" in text
                count = world.conn.execute(
                    "SELECT COUNT(*) AS n FROM chat_sessions WHERE origin='mcp'"
                ).fetchone()["n"]
                assert count == 1
    _run(scenario())


def test_guide_carries_domain_scope(world, monkeypatch):
    """guide 输出【领域范围】块与域外拒绝规则；审核关闭时不出现。"""
    from app.services import scope

    async def scenario():
        async with app.router.lifespan_context(app):
            async with _mcp_session(world.tokens["reader"]) as session:
                monkeypatch.setattr(scope, "domain_text", lambda: "")
                out = _text(await session.call_tool("guide", {}))
                # GUIDE_EXTERNAL 本身就提到【领域范围】，关闭与否看注入块独有的句子。
                assert "本知识库的领域：" not in out
                monkeypatch.setattr(scope, "domain_text", lambda: "产品经理职业知识")
                out = _text(await session.call_tool("guide", {}))
                assert "【领域范围】" in out
                assert "产品经理职业知识" in out
                assert "域外材料会被摄入闸拒绝" in out
    _run(scenario())
