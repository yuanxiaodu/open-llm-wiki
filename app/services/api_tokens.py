"""MCP 接入令牌的签发 / 列表 / 吊销（2026-12-26 架构调整）。

外部客户端（本地 DSH / Claude / Cursor）用 `Authorization: Bearer pmw_…` 连 /mcp。
令牌绑定到 users 行：MCP 里的身份与权限就是该用户在网页上的身份与权限
（role / can_build_wiki / 会话可见范围），判据不另开一套（access 一处）。

安全口径：
- 原文 = `pmw_` + secrets.token_urlsafe(32)（256-bit 熵），只在签发时返回一次；
- 库里只存 sha256 hex——高熵随机串不需要 scrypt 一类慢哈希（那是给低熵口令的）；
- 吊销是软删（revoked_at），审计留痕；验证时 revoked 一律拒。
"""

from __future__ import annotations

import hashlib
import secrets
import sqlite3

from ..db import utcnow
from . import access

TOKEN_PREFIX = "pmw_"
NAME_MAX = 60


def token_hash(raw: str) -> str:
    return hashlib.sha256((raw or "").encode("utf-8")).hexdigest()


def create_token(conn: sqlite3.Connection, user_id: int, name: str) -> dict:
    """给某个用户签一张令牌，返回 {id, name, token, created_at}（token 只此一次）。"""
    label = " ".join((name or "").split())[:NAME_MAX] or "MCP 客户端"
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    now = utcnow()
    cur = conn.execute(
        "INSERT INTO api_tokens (user_id, name, token_hash, created_at)"
        " VALUES (?, ?, ?, ?)",
        (user_id, label, token_hash(raw), now),
    )
    conn.commit()
    return {"id": int(cur.lastrowid), "name": label, "token": raw, "created_at": now}


def list_tokens(conn: sqlite3.Connection, user_id: int | None = None) -> list[dict]:
    """令牌清单（不含原文/哈希）。user_id 给了只看那个人的。"""
    sql = (
        "SELECT t.id, t.user_id, u.name AS user_name, t.name, t.created_at,"
        " t.last_used_at, t.revoked_at FROM api_tokens t JOIN users u ON u.id = t.user_id"
    )
    params: tuple = ()
    if user_id is not None:
        sql += " WHERE t.user_id = ?"
        params = (user_id,)
    sql += " ORDER BY t.id DESC"
    return [dict(row) for row in conn.execute(sql, params)]


def revoke_token(conn: sqlite3.Connection, token_id: int) -> bool:
    """吊销一张令牌（幂等：已吊销的再吊一次返回 False）。"""
    cur = conn.execute(
        "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        (utcnow(), token_id),
    )
    conn.commit()
    return cur.rowcount > 0


def verify(conn: sqlite3.Connection, raw: str) -> sqlite3.Row | None:
    """按原文查有效令牌，连带用户行返回；无效/已吊销/用户已停用返回 None。

    命中时顺手更新 last_used_at（尽力而为：写失败不影响鉴权结论）。
    """
    if not (raw or "").startswith(TOKEN_PREFIX):
        return None
    row = conn.execute(
        "SELECT t.id AS token_id, t.name AS token_name, u.* FROM api_tokens t"
        " JOIN users u ON u.id = t.user_id"
        " WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.deactivated_at IS NULL",
        (token_hash(raw),),
    ).fetchone()
    if row is None:
        return None
    # MCP 接入权限闸（2026-12-29）：被收回期间令牌一律验真失败——MCP 与 REST
    # Bearer 共用 verify 这一道口，一处覆盖两面。恢复权限后令牌复活（行没删）。
    if not access.can_use_mcp(row):
        return None
    try:
        conn.execute(
            "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
            (utcnow(), row["token_id"]),
        )
        conn.commit()
    except sqlite3.Error:
        pass
    return row
