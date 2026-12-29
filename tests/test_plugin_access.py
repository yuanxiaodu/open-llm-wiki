"""按用户的插件模块权限（2026-12-28）：判据、身份 payload、挂载守卫、管理 API。

拒绝列表模型：无行 = 全部已启用插件可见可用（默认开放，书稿默认全员可见）；
管理员恒有全部模块。核心仓库 enabled=[]（不启用真插件），这里用 FakePlugin
（monkeypatch get_plugins）钉机制；真插件的 HTTP 全链路矩阵在 fork 覆盖层
tests/test_book_plugin.py（那边启用 book）。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.deps import make_plugin_guard
from app.plugins import PluginInfo
from app.services import access
from tests.conftest import api_login, fetch_one


def _fake_book():
    return PluginInfo(
        id="book", name="书稿阅读器",
        nav={"key": "book", "to": "/book", "label": "书稿", "short": "书"},
        instance=None,
    )


@pytest.fixture
def fake_plugins(monkeypatch):
    """把 get_plugins 换成只含 book 的假插件清单（access/site 都在请求时现读）。"""
    import app.plugins as plugins_module

    info = _fake_book()
    monkeypatch.setattr(plugins_module, "get_plugins", lambda: [info])
    return info


def _deny(conn, user_id: int, plugin_id: str = "book") -> None:
    conn.execute(
        "INSERT INTO user_plugin_denials (user_id, plugin_id, created_at, created_by)"
        " VALUES (?, ?, '2026-01-01T00:00:00+00:00', NULL)",
        (user_id, plugin_id),
    )
    conn.commit()


def _row(user_id: int):
    from app.db import connect

    conn = connect()
    try:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    finally:
        conn.close()


# --- 判据（access 是唯一出口） --------------------------------------------------


def test_default_is_open_to_everyone(client, conn, member, fake_plugins):
    row = _row(member.user_id)
    assert access.denied_plugins(conn, row) == set()
    assert access.allowed_plugin_ids(conn, row) == ["book"]
    assert access.can_use_plugin(conn, row, "book") is True


def test_denial_hides_the_plugin_from_that_user_only(client, conn, member, other_login,
                                                     fake_plugins):
    _deny(conn, member.user_id)
    row = _row(member.user_id)
    assert access.allowed_plugin_ids(conn, row) == []
    assert access.can_use_plugin(conn, row, "book") is False
    # 别人不受影响
    other = _row(other_login.user_id)
    assert access.allowed_plugin_ids(conn, other) == ["book"]


def test_admin_always_has_every_plugin(client, admin, conn, fake_plugins):
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    _deny(conn, admin_id)  # 就算库里被塞了行，管理员也恒过
    row = _row(admin_id)
    assert access.denied_plugins(conn, row) == set()
    assert access.allowed_plugin_ids(conn, row) == ["book"]
    assert access.can_use_plugin(conn, row, "book") is True


def test_denials_tolerate_a_missing_table(client, conn, member, fake_plugins):
    """缺表回退全部可见。用独立的内存库演"没有这张表"——别 DROP 共享测试库的表，
    那会把后面所有用例一起带崩（client fixture 只清行不重建表）。"""
    import sqlite3

    bare = sqlite3.connect(":memory:")
    bare.row_factory = sqlite3.Row
    row = _row(member.user_id)
    try:
        assert access.denied_plugins(bare, row) == set()
        assert access.allowed_plugin_ids(bare, row) == ["book"]
    finally:
        bare.close()


# --- 身份 payload ---------------------------------------------------------------


def test_identity_payload_carries_plugins_and_quota(client, conn, member, fake_plugins):
    row = _row(member.user_id)
    payload = access.identity_payload(row, conn)
    assert payload["plugins"] == ["book"]
    assert payload["token_quota"] == 1_000_000
    assert payload["tokens_used"] == 0
    assert payload["custom_llm_key"] is False
    _deny(conn, member.user_id)
    assert access.identity_payload(_row(member.user_id), conn)["plugins"] == []


def test_identity_payload_without_conn_falls_back_to_all_enabled(client, member, fake_plugins):
    payload = access.identity_payload(_row(member.user_id))
    assert payload["plugins"] == ["book"]


def test_me_reflects_denials_after_admin_change(client, conn, member, browser, fake_plugins):
    who = browser()
    api_login(who, "13800000001", "member-local-1")
    assert who.get("/api/me").json()["plugins"] == ["book"]
    _deny(conn, member.user_id)
    assert who.get("/api/me").json()["plugins"] == []


def test_site_payload_stays_global(client, fake_plugins):
    """/api/site 是公开的全局启用清单（前端按身份过滤导航）；形状不因权限而变。"""
    body = client.get("/api/site").json()
    assert [p["id"] for p in body["plugins"]] == ["book"]


# --- 挂载守卫（deps.make_plugin_guard） -----------------------------------------


def test_guard_allows_member_with_access(client, conn, member, fake_plugins):
    guard = make_plugin_guard("book")
    assert guard(conn, _row(member.user_id)) is not None


def test_guard_401_for_anonymous(client, conn, fake_plugins):
    guard = make_plugin_guard("book")
    with pytest.raises(HTTPException) as exc:
        guard(conn, None)
    assert exc.value.status_code == 401


def test_guard_403_for_denied_member(client, conn, member, fake_plugins):
    _deny(conn, member.user_id)
    guard = make_plugin_guard("book")
    with pytest.raises(HTTPException) as exc:
        guard(conn, _row(member.user_id))
    assert exc.value.status_code == 403
    assert "没有开通这个模块" in exc.value.detail


def test_guard_passes_admin(client, admin, conn, fake_plugins):
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    _deny(conn, admin_id)
    guard = make_plugin_guard("book")
    assert guard(conn, _row(admin_id)) is not None


# --- 管理 API ------------------------------------------------------------------


def test_members_list_carries_quota_and_denials(client, admin, member, conn, fake_plugins):
    _deny(conn, member.user_id)
    body = client.get("/api/members").json()
    by_id = {u["id"]: u for u in body["users"]}
    assert by_id[member.user_id]["token_quota"] == 1_000_000
    assert by_id[member.user_id]["tokens_used"] == 0
    assert by_id[member.user_id]["denied_plugins"] == ["book"]
    assert by_id[member.user_id]["custom_llm_key"] is False
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    assert by_id[admin_id]["denied_plugins"] == []


def test_patch_quota_sets_value_and_unlimited(client, admin, member):
    resp = client.patch(
        f"/api/members/{member.user_id}/quota", json={"token_quota": 5_000_000}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": True, "token_quota": 5_000_000}
    assert fetch_one(
        "SELECT token_quota FROM users WHERE id = ?", (member.user_id,)
    )["token_quota"] == 5_000_000
    # null = 无限
    assert client.patch(
        f"/api/members/{member.user_id}/quota", json={"token_quota": None}
    ).status_code == 200
    assert fetch_one(
        "SELECT token_quota FROM users WHERE id = ?", (member.user_id,)
    )["token_quota"] is None


def test_patch_quota_rejects_bad_values_and_admin_target(client, admin, member):
    assert client.patch(
        f"/api/members/{member.user_id}/quota", json={"token_quota": -1}
    ).status_code == 400
    assert client.patch("/api/members/9999/quota", json={"token_quota": 1}).status_code == 404
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    resp = client.patch(f"/api/members/{admin_id}/quota", json={"token_quota": 1})
    assert resp.status_code == 400
    assert resp.json()["error"] == "管理员额度不受限制"


def test_usage_reset_zeroes_and_keeps_audit(client, admin, member, conn):
    from app.services import quota

    quota.record(conn, member.user_id, "chat", 10, 5, 15)
    conn.commit()
    resp = client.post(f"/api/members/{member.user_id}/usage/reset")
    assert resp.status_code == 200, resp.text
    assert fetch_one(
        "SELECT tokens_used FROM users WHERE id = ?", (member.user_id,)
    )["tokens_used"] == 0
    assert fetch_one(
        "SELECT total_tokens FROM token_usage WHERE user_id = ? AND kind = 'reset'",
        (member.user_id,),
    )["total_tokens"] == -15
    assert client.post("/api/members/9999/usage/reset").status_code == 404


def test_patch_plugins_replaces_denials(client, admin, member, fake_plugins):
    resp = client.patch(
        f"/api/members/{member.user_id}/plugins", json={"denied_plugins": ["book"]}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": True, "denied_plugins": ["book"]}
    assert fetch_one(
        "SELECT COUNT(*) AS n FROM user_plugin_denials WHERE user_id = ?",
        (member.user_id,),
    )["n"] == 1
    # 整组替换：空列表 = 恢复全部可见
    assert client.patch(
        f"/api/members/{member.user_id}/plugins", json={"denied_plugins": []}
    ).status_code == 200
    assert fetch_one(
        "SELECT COUNT(*) AS n FROM user_plugin_denials WHERE user_id = ?",
        (member.user_id,),
    )["n"] == 0


def test_patch_plugins_rejects_unknown_id_and_admin_target(client, admin, member, fake_plugins):
    resp = client.patch(
        f"/api/members/{member.user_id}/plugins", json={"denied_plugins": ["nope"]}
    )
    assert resp.status_code == 400
    assert resp.json()["error"] == "没有这个模块：nope"
    assert client.patch("/api/members/9999/plugins", json={"denied_plugins": []}).status_code == 404
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    resp = client.patch(f"/api/members/{admin_id}/plugins", json={"denied_plugins": ["book"]})
    assert resp.status_code == 400
    assert resp.json()["error"] == "管理员始终拥有全部模块"


def test_members_endpoints_require_admin(client, member_login):
    assert client.patch(
        f"/api/members/{member_login.user_id}/quota", json={"token_quota": 1}
    ).status_code == 403
    assert client.post(
        f"/api/members/{member_login.user_id}/usage/reset"
    ).status_code == 403
    assert client.patch(
        f"/api/members/{member_login.user_id}/plugins", json={"denied_plugins": []}
    ).status_code == 403


# --- actor 快照（agent 工具过滤的输入） -----------------------------------------


def test_post_message_actor_carries_allowed_plugins(client, conn, member_login,
                                                    fake_plugins, monkeypatch):
    import app.routers.api.chat as chat_route

    captured: list[dict] = []
    monkeypatch.setattr(chat_route, "_start_turn", lambda sid, actor: captured.append(actor))
    client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "看看插件快照"}
    )
    assert captured[-1]["plugins"] == ["book"]
    _deny(conn, member_login.user_id)
    client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "收回之后"}
    )
    assert captured[-1]["plugins"] == []
