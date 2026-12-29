"""MCP 接入令牌管理（B 方案）：人人自助签发/吊销自己的（2026-12-29 起管理员也只
能签自己的）；管理员另可在「管理 → MCP 管理」查看所有人的并吊销任意一张。

令牌原文只在签发响应里出现一次（库里只存 sha256）。身份与权限就是令牌所属用户
在网页上的那套（access 一处判据）。MCP 地址 = 站点 origin + /mcp，前端自己拼。
MCP 接入权限被收回的用户：签发 403，既有令牌验真失败（api_tokens.verify 闸）。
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
    user_id: int | None = None     # 遗留字段：只接受等于自己；代签已退场（2026-12-29）


def _may_manage(conn: sqlite3.Connection, user, token_id: int) -> None:
    row = conn.execute("SELECT user_id FROM api_tokens WHERE id = ?", (token_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "没有这张令牌")
    if int(row["user_id"]) != int(user["id"]) and not access.is_admin(user):
        raise HTTPException(403, "只能管理自己的令牌")


@router.get("/api/tokens")
def list_tokens(conn: sqlite3.Connection = Conn, user=RequiredUser, scope: str = ""):
    """管理员默认看全部；scope=own 强制只看自己的（个人设置页用）。成员恒自己的。"""
    if access.is_admin(user) and scope != "own":
        rows = api_tokens.list_tokens(conn, None)
    else:
        rows = api_tokens.list_tokens(conn, int(user["id"]))
    return {"tokens": rows}


@router.post("/api/tokens")
def create_token(body: CreateBody, conn: sqlite3.Connection = Conn, user=RequiredUser):
    """签一张令牌，只能给自己签（管理员同口径）。MCP 权限被收回 → 403。"""
    if not access.can_use_mcp(user):
        raise HTTPException(403, "MCP 接入权限已被收回，找管理员开通")
    target = int(user["id"])
    if body.user_id is not None and int(body.user_id) != target:
        raise HTTPException(403, "只能给自己签发令牌")
    return api_tokens.create_token(conn, target, body.name)


@router.delete("/api/tokens/{token_id}")
def revoke_token(token_id: int, conn: sqlite3.Connection = Conn, user=RequiredUser):
    _may_manage(conn, user, token_id)
    api_tokens.revoke_token(conn, token_id)
    return {"ok": True, "id": token_id}
