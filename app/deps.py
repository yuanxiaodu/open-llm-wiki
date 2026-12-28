from __future__ import annotations

import sqlite3

from fastapi import Depends, HTTPException, Request

from .db import get_conn
from .services import access, auth

Conn = Depends(get_conn)


class NeedsLogin(HTTPException):
    """没登录。Task 9 之后全站只剩 /api 一个面：走 main.py 的 HTTPException
    handler 翻成 401 {"error": "请先登录"}，不再有 302 那条分支。"""

    def __init__(self):
        super().__init__(401, "请先登录")


class NeedsAdmin(HTTPException):
    """登录了但不是管理员。翻成 403 {"error": 人话}，口径同 NeedsLogin。"""

    def __init__(self):
        super().__init__(403, "只有管理员能看这一块")


class NeedsWikiBuilder(HTTPException):
    """登录了但没有「建设 wiki」权限（2026-10-30 裁定）。

    摄入材料与建/改/删 wiki 页共用这一道闸；管理员恒有权限。
    """

    def __init__(self):
        super().__init__(403, "当前账号只能使用 wiki，不能摄入材料或修改知识库")


def current_user(request: Request, conn: sqlite3.Connection = Conn):
    return auth.current_user(request, conn)


CurrentUser = Depends(current_user)


def current_user_bearer(request: Request, conn: sqlite3.Connection = Conn):
    """会话优先，Bearer API token 兜底（B 方案：MCP 客户端经 REST 上传本地文件）。

    令牌身份 = 所属用户（api_tokens.verify 连带用户行返回，多带 token_id/token_name
    两个键——路由据此区分"令牌调用"，做上传即解析）。判据不另开一套：
    can_build_wiki / 可见性与网页登录完全一致。
    """
    user = auth.current_user(request, conn)
    if user is not None:
        return user
    header = request.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        from .services import api_tokens

        return api_tokens.verify(conn, header[7:].strip())
    return None


def require_user_bearer(user=Depends(current_user_bearer)):
    if user is None:
        raise NeedsLogin()
    return user


def require_wiki_builder_bearer(user=Depends(require_user_bearer)):
    if not access.can_build_wiki(user):
        raise NeedsWikiBuilder()
    return user


RequiredWikiBuilderBearer = Depends(require_wiki_builder_bearer)


def require_user(user=CurrentUser):
    if user is None:
        raise NeedsLogin()
    return user


def require_admin(user=Depends(require_user)):
    if user["role"] != "admin":
        raise NeedsAdmin()
    return user


def require_wiki_builder(user=Depends(require_user)):
    """能摄入材料、能建/改/删 wiki 页的成员。管理员恒通过。"""
    if not access.can_build_wiki(user):
        raise NeedsWikiBuilder()
    return user


RequiredUser = Depends(require_user)
RequiredAdmin = Depends(require_admin)
RequiredWikiBuilder = Depends(require_wiki_builder)


def make_plugin_guard(plugin_id: str):
    """按用户的插件模块闸（2026-12-28）：工厂返回一个依赖，挂载时注入该插件的全部路由。

    在核心挂载点（app/routers/api/__init__.py）统一注入，插件自身代码不改：
    未登录 401（与全站同口径）；登录了但被收回这个模块 → 403 人话；管理员恒过。
    身份走 current_user_bearer：网页 session 与 Bearer API token 同一套判据。
    conn 与 current_user_bearer 共用同一个 get_conn 依赖实例（FastAPI 请求内缓存）。
    """

    def guard(conn: sqlite3.Connection = Conn, user=Depends(current_user_bearer)):
        if user is None:
            raise NeedsLogin()
        if not access.can_use_plugin(conn, user, plugin_id):
            raise HTTPException(403, "当前账号没有开通这个模块，找管理员开通")
        return user

    return guard
