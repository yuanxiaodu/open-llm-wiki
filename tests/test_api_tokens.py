"""MCP 接入令牌管理：成员自助 + 管理员全量；库存哈希、原文只出现一次。"""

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