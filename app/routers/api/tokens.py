"""MCP 接入令牌管理（B 方案）：成员自助签发/吊销自己的，管理员可管所有人的。

令牌原文只在签发响应里出现一次（库里只存 sha256）。身份与权限就是令牌所属用户
在网页上的那套（access 一处判据）。MCP 地址 = 站点 origin + /mcp，前端自己拼。
"""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...deps import Conn, RequiredUser
from ...services import access, api_tokens

router = APIRouter()


class CreateBody(BaseModel):
    name: str = ""
    user_id: int | None = None     # 只有管理员能给他人签发


def _may_manage(conn: sqlite3.Connection, user, token_id: int) -> None:
    row = conn.execute("SELECT user_id FROM api_tokens WHERE id = ?", (token_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "没有这张令牌")
    if int(row["user_id"]) != int(user["id"]) and not access.is_admin(user):
        raise HTTPException(403, "只能管理自己的令牌")


@router.get("/api/tokens")
def list_tokens(conn: sqlite3.Connection = Conn, user=RequiredUser):
    """管理员看全部；成员只看自己的。不含原文/哈希。"""
    rows = api_tokens.list_tokens(conn, None if access.is_admin(user) else int(user["id"]))
    return {"tokens": rows}


@router.post("/api/tokens")
def create_token(body: CreateBody, conn: sqlite3.Connection = Conn, user=RequiredUser):
    """签一张令牌。成员只能给自己签；管理员可传 user_id 给他人签。"""
    target = int(user["id"])
    if body.user_id is not None and int(body.user_id) != target:
        if not access.is_admin(user):
            raise HTTPException(403, "只能给自己签发令牌")
        target = int(body.user_id)
        row = conn.execute(
            "SELECT id FROM users WHERE id = ? AND deactivated_at IS NULL", (target,)
        ).fetchone()
        if row is None:
            raise HTTPException(404, "没有这个用户")
    return api_tokens.create_token(conn, target, body.name)


@router.delete("/api/tokens/{token_id}")
def revoke_token(token_id: int, conn: sqlite3.Connection = Conn, user=RequiredUser):
    _may_manage(conn, user, token_id)
    api_tokens.revoke_token(conn, token_id)
    return {"ok": True, "id": token_id}
