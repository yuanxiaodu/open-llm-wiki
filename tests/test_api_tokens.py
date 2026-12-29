"""MCP 接入令牌管理：人人自助自己的 + 管理员全量查看/吊销；库存哈希、原文只出现一次。

2026-12-29：管理员代签退场（只签自己的）；scope=own 给个人设置页；按用户 MCP 权限
收回期间令牌验真失败、新签 403，恢复复活。
"""

from __future__ import annotations

from app.services import api_tokens


def test_member_creates_and_lists_own_token(client, member_login):
    resp = client.post("/api/tokens", json={"name": "mac-dsh"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["token"].startswith("pmw_")
    assert body["name"] == "mac-dsh"

    listing = client.get("/api/tokens").json()["tokens"]
    assert len(listing) == 1
    assert listing[0]["user_name"] == "张三"
    assert "token" not in listing[0] and "token_hash" not in listing[0]


def test_raw_token_is_not_stored(client, member_login, conn):
    raw = client.post("/api/tokens", json={"name": "x"}).json()["token"]
    row = conn.execute("SELECT token_hash FROM api_tokens").fetchone()
    assert row["token_hash"] != raw
    assert row["token_hash"] == api_tokens.token_hash(raw)
    assert api_tokens.verify(conn, raw) is not None
    assert api_tokens.verify(conn, "pmw_wrong") is None


def test_member_cannot_issue_for_others(client, member_login, other_login):
    resp = client.post("/api/tokens", json={"name": "x", "user_id": other_login.user_id})
    assert resp.status_code == 403


def test_member_cannot_revoke_others_token(client, member_login, other_login, browser):
    other = browser()
    other.cookies.update(other_login.cookies)
    token_id = other.post("/api/tokens", json={"name": "李四的"}).json()["id"]
    assert client.delete(f"/api/tokens/{token_id}").status_code == 403
    assert other.delete(f"/api/tokens/{token_id}").status_code == 200


def test_admin_sees_and_manages_all(client, admin, browser, conn):
    from tests.conftest import make_member

    who, _identity = make_member(browser, client, "张三", "13800000001")
    token = who.post("/api/tokens", json={"name": "张三的"}).json()
    listing = client.get("/api/tokens").json()["tokens"]
    assert any(t["id"] == token["id"] for t in listing)
    assert client.delete(f"/api/tokens/{token['id']}").status_code == 200
    assert api_tokens.verify(conn, token["token"]) is None


def test_revoked_token_fails_verification(client, member_login, conn):
    body = client.post("/api/tokens", json={"name": "x"}).json()
    assert api_tokens.verify(conn, body["token"]) is not None
    client.delete(f"/api/tokens/{body['id']}")
    assert api_tokens.verify(conn, body["token"]) is None


def test_anonymous_cannot_manage_tokens(client):
    assert client.get("/api/tokens").status_code == 401
    assert client.post("/api/tokens", json={"name": "x"}).status_code == 401


def test_admin_cannot_issue_for_others_either(client, admin, member):
    """2026-12-29：管理员也只签自己的；代签退场。"""
    resp = client.post("/api/tokens", json={"name": "x", "user_id": member.user_id})
    assert resp.status_code == 403
    assert resp.json()["error"] == "只能给自己签发令牌"
    assert client.post("/api/tokens", json={"name": "admin-own"}).status_code == 200


def test_scope_own_limits_admin_to_own_tokens(client, admin, browser):
    from tests.conftest import make_member

    who, _ = make_member(browser, client, "张三", "13800000001")
    who.post("/api/tokens", json={"name": "张三的"})
    client.post("/api/tokens", json={"name": "admin的"})
    everyone = client.get("/api/tokens").json()["tokens"]
    own = client.get("/api/tokens", params={"scope": "own"}).json()["tokens"]
    assert len(everyone) == 2
    assert len(own) == 1 and own[0]["user_name"] == "管理员"


def test_mcp_permission_revocation_blocks_and_revives(client, member_login, browser, conn):
    body = client.post("/api/tokens", json={"name": "x"}).json()
    assert api_tokens.verify(conn, body["token"]) is not None
    conn.execute(
        "UPDATE users SET can_use_mcp = 0 WHERE id = ?", (member_login.user_id,)
    )
    conn.commit()
    # 既有令牌立刻验真失败；REST Bearer 与 MCP 共用 verify 这一道闸
    assert api_tokens.verify(conn, body["token"]) is None
    stranger = browser()
    assert stranger.get(
        "/api/uploads", headers={"Authorization": f"Bearer {body['token']}"}
    ).status_code == 401
    # 新签发 403（会话登录也拦）
    resp = client.post("/api/tokens", json={"name": "y"})
    assert resp.status_code == 403
    assert "收回" in resp.json()["error"]
    # 恢复权限：令牌复活（行没删）
    conn.execute(
        "UPDATE users SET can_use_mcp = 1 WHERE id = ?", (member_login.user_id,)
    )
    conn.commit()
    assert api_tokens.verify(conn, body["token"]) is not None


def test_admin_mcp_permission_column_is_ignored(client, admin, conn):
    body = client.post("/api/tokens", json={"name": "a"}).json()
    conn.execute("UPDATE users SET can_use_mcp = 0 WHERE role = 'admin'")
    conn.commit()
    assert api_tokens.verify(conn, body["token"]) is not None
