"""按用户自定义模型 Key（迁移 0019）：服务校验/掩码、自助 HTTP、身份折算、额度闸 bypass。

口径：配了 Key 的用户调用走自己的 OpenAI 兼容端点，不受本站额度限制（check_entry
bypass）；用量照记账本，移除 Key 后按终身累计恢复拦截。**全量 api_key 永不离库**：
HTTP 只回掩码，members 列表只带标志。模型路由的装配测试在 tests/test_llm_override.py
与 tests/test_runner_stream.py（真装配 + 假上游），这里不碰真上游。
"""

from __future__ import annotations

import asyncio

import pytest

from app.services import llm_keys, quota
from tests.conftest import fetch_one

KEY = "sk-test-1234567890abcd"
BASE = "https://api.example.com/v1"
MODEL = "gpt-4o-mini"


def _exhaust(conn, user_id: int) -> None:
    conn.execute(
        "UPDATE users SET tokens_used = token_quota WHERE id = ?", (user_id,)
    )
    conn.commit()


def _put_key(client, base_url=BASE, api_key=KEY, model=MODEL):
    return client.put(
        "/api/me/llm-key",
        json={"base_url": base_url, "api_key": api_key, "model": model},
    )


# --- 服务：校验 / 掩码 / 缺表 -----------------------------------------------------


def test_upsert_get_delete_roundtrip(client, member, conn):
    assert llm_keys.get(conn, member.user_id) is None
    view = llm_keys.upsert(conn, member.user_id, BASE, KEY, MODEL)
    conn.commit()
    assert view == {
        "base_url": BASE, "model": MODEL,
        "api_key_masked": "sk-…abcd", "updated_at": view["updated_at"],
    }
    assert llm_keys.get(conn, member.user_id) == {
        "base_url": BASE, "api_key": KEY, "model": MODEL,
    }
    # 覆盖更新：空 api_key 沿用已存 Key
    view2 = llm_keys.upsert(conn, member.user_id, "https://other.example/v1", "", "m2")
    conn.commit()
    assert view2["base_url"] == "https://other.example/v1" and view2["model"] == "m2"
    assert llm_keys.get(conn, member.user_id)["api_key"] == KEY
    llm_keys.delete(conn, member.user_id)
    conn.commit()
    assert llm_keys.get(conn, member.user_id) is None
    llm_keys.delete(conn, member.user_id)  # 幂等


def test_upsert_validates_shape(client, member, conn):
    for bad_url in ("", "ftp://x.com/v1", "不是地址", "https://user:pass@x.com/v1"):
        with pytest.raises(ValueError):
            llm_keys.upsert(conn, member.user_id, bad_url, KEY, MODEL)
    with pytest.raises(ValueError):
        llm_keys.upsert(conn, member.user_id, BASE, KEY, "")
    with pytest.raises(ValueError):
        llm_keys.upsert(conn, member.user_id, BASE, "", MODEL)  # 没存过，空 key 不行
    with pytest.raises(ValueError):
        llm_keys.upsert(conn, member.user_id, BASE, KEY, "m" * 129)
    with pytest.raises(ValueError):
        llm_keys.upsert(conn, member.user_id, "https://x.com/" + "a" * 512, KEY, MODEL)
    # 前后空白归一
    view = llm_keys.upsert(conn, member.user_id, f"  {BASE}  ", f"  {KEY}  ", f"  {MODEL}  ")
    conn.commit()
    assert view["base_url"] == BASE and view["model"] == MODEL
    assert llm_keys.get(conn, member.user_id)["api_key"] == KEY


def test_mask_hides_short_keys_entirely():
    assert llm_keys.mask("short") == "****"
    assert llm_keys.mask("12345678") == "****"
    assert llm_keys.mask("sk-123456789") == "sk-…6789"


def test_missing_table_falls_back_to_none(client, member, conn):
    """旧库还没迁移：读回 None、删静默——一切照旧不 500（denied_plugins 同口径）。"""
    conn.execute("DROP TABLE user_llm_keys")
    conn.commit()
    try:
        assert llm_keys.get(conn, member.user_id) is None
        assert llm_keys.public_view(conn, member.user_id) is None
        llm_keys.delete(conn, member.user_id)  # 不抛
        # 闸与身份也照旧：check_entry 回退 check，身份不带自定义标志
        _exhaust(conn, member.user_id)
        row = fetch_one("SELECT * FROM users WHERE id = ?", (member.user_id,))
        with pytest.raises(quota.QuotaBlocked):
            quota.check_entry(conn, row)
    finally:
        # 共享测试库：迁移只跑一次，DROP 掉的表需要补回来，别连坐后面的用例。
        from app import db as db_module

        conn.executescript(
            (db_module.MIGRATIONS_DIR / "0019_user_llm_keys.sql").read_text(encoding="utf-8")
        )
        conn.commit()


# --- HTTP：自助三接口 --------------------------------------------------------------


def test_llm_key_endpoints_require_login(client):
    assert client.get("/api/me/llm-key").status_code == 401
    assert _put_key(client).status_code == 401
    assert client.delete("/api/me/llm-key").status_code == 401


def test_llm_key_http_lifecycle(client, member_login):
    assert client.get("/api/me/llm-key").json() is None
    resp = _put_key(client)
    assert resp.status_code == 200, resp.text
    view = resp.json()
    assert view["base_url"] == BASE and view["model"] == MODEL
    assert view["api_key_masked"] == "sk-…abcd"
    # 全量 key 永不离库：响应文本里不许出现
    assert KEY not in resp.text
    got = client.get("/api/me/llm-key")
    assert got.json() == view and KEY not in got.text
    # 空 api_key 沿用已存 Key（改 base_url/model 不必重输）
    resp2 = _put_key(client, base_url="https://other.example/v1", api_key="", model="m2")
    assert resp2.status_code == 200, resp2.text
    assert resp2.json()["api_key_masked"] == "sk-…abcd"
    assert client.delete("/api/me/llm-key").json() == {"ok": True}
    assert client.get("/api/me/llm-key").json() is None
    assert client.delete("/api/me/llm-key").json() == {"ok": True}  # 幂等


def test_llm_key_put_rejects_bad_shape_with_chinese(client, member_login):
    resp = _put_key(client, base_url="不是地址")
    assert resp.status_code == 400
    assert "base_url" in resp.json()["error"]
    resp = _put_key(client, api_key="")
    assert resp.status_code == 400
    assert "api_key" in resp.json()["error"]


# --- 身份折算与成员列表 -------------------------------------------------------------


def test_identity_collapses_to_unlimited_with_key(client, conn, member_login):
    _exhaust(conn, member_login.user_id)
    body = client.get("/api/me").json()
    assert body["token_quota"] == 1_000_000 and body["custom_llm_key"] is False
    assert _put_key(client).status_code == 200
    body = client.get("/api/me").json()
    # 折算成既有「null=无限」形状：前端禁发/用量行/圆环判据零改动
    assert body["token_quota"] is None and body["custom_llm_key"] is True
    assert body["tokens_used"] == 1_000_000  # 累计如实（账本照记）
    assert client.delete("/api/me/llm-key").status_code == 200
    body = client.get("/api/me").json()
    assert body["token_quota"] == 1_000_000 and body["custom_llm_key"] is False


def test_members_list_carries_flag_not_key(client, admin, conn, member):
    llm_keys.upsert(conn, member.user_id, BASE, KEY, MODEL)
    conn.commit()
    resp = client.get("/api/members")
    assert resp.status_code == 200
    by_id = {u["id"]: u for u in resp.json()["users"]}
    assert by_id[member.user_id]["custom_llm_key"] is True
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    assert by_id[admin_id]["custom_llm_key"] is False
    assert KEY not in resp.text  # 只带标志，不带密钥


# --- 额度闸 bypass（各入口） --------------------------------------------------------


def test_exhausted_member_can_post_with_key(client, conn, member_login):
    _exhaust(conn, member_login.user_id)
    resp = client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "还能发吗"}
    )
    assert resp.status_code == 403
    assert _put_key(client).status_code == 200
    resp = client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "自定义 Key 照发"}
    )
    assert resp.status_code == 200, resp.text
    # 移除 Key：终身累计仍在，下一入口即拦
    assert client.delete("/api/me/llm-key").status_code == 200
    resp = client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "又不行了"}
    )
    assert resp.status_code == 403


def test_exhausted_member_passes_ingest_gate_with_key(client, conn, member_login):
    """闸过了才轮到材料校验：upload 不存在给 400（而不是 403）——证明 bypass 生效。"""
    _exhaust(conn, member_login.user_id)
    resp = client.post("/api/ingest/document", json={"upload_id": 1})
    assert resp.status_code == 403
    assert _put_key(client).status_code == 200
    resp = client.post("/api/ingest/document", json={"upload_id": 1})
    assert resp.status_code == 400, resp.text
    assert "没有可摄入的正文" in resp.json()["error"]


def test_mcp_task_bypasses_with_key(client, conn, member, monkeypatch):
    from app.mcp.auth import McpIdentity
    from app.routers.api import chat as chat_router
    from app.services import agent_tasks

    _exhaust(conn, member.user_id)
    llm_keys.upsert(conn, member.user_id, BASE, KEY, MODEL)
    conn.commit()
    # 起轮那一步换空转（真跑会拿假 key 打真上游）；RUNNING 收尾清掉别连坐下条用例。
    async def _noop_drive(*args, **kwargs):
        return None
    monkeypatch.setattr(chat_router, "_drive_turn", _noop_drive)
    identity = McpIdentity(
        user_id=member.user_id, name="张三", role="member",
        can_build=True, message_owner_id=None,
    )
    try:
        got = asyncio.run(agent_tasks._start_on_loop(identity, "帮我整理一下", None))
        assert got["task_id"] > 0  # 闸过了：任务会话建出来了
    finally:
        chat_router.RUNNING.clear()
