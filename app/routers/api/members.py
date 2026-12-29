"""成员管理：管理员唯一多出来的几条接口（Task 9 从旧 routers/admin.py 搬来，改 JSON）。

逻辑都在 app/services/auth.py，这一层只做收参数与翻状态码。全员 403 的口径由
RequiredAdmin 依赖把守；错误信封 {"error": 人话} 由 app/main.py 的 handler 统一出。

GET /api/members 的 users 一律剔掉 password_hash：接口是 JSON，字段给了就是发出去了，
scrypt 哈希再硬也不该离开库。users 还带 `can_build_wiki`（成员能否摄入材料、建/改/删页）。

invites **合并两种用途**（2026-10-30 委托人反馈：成员页原来成员/注册邀请/重置邀请三张表
太冗余）：返回 register + reset 全部邀请，按 id 倒序，带 purpose/user_id。注册与重置
链接都一次性；作废仍按 id 走，与用途无关。

人员权限只有一档：`can_build_wiki`。管理员恒有权限，也不能被改这一列。

改名不在这里（2026-12-29）：改名是用户自己的权利，走 `POST /api/me/rename`（自助），
管理员代改他人的路由已移除——管理员要改自己的名字也走同一条自助接口。

2026-12-28 起多了两档按用户的设置（判据仍只在 access/quota 两处）：
- **token 额度**：`PATCH .../quota`（null=无限）、`POST .../usage/reset`（清零，账本留痕）。
  users 行的 token_quota/tokens_used 随 SELECT * 自动带出；管理员恒无限，不能被改。
- **插件模块**：`PATCH .../plugins` 整组替换拒绝列表（无行=全部可见，默认开放）；
  GET 给每个用户附 denied_plugins。管理员恒有全部模块，不能被收回。
- **自定义模型 Key 标志**（迁移 0019）：GET 给每个用户附 custom_llm_key（bool）——
  管理员能看到谁在用自己的 Key（配了的人不受额度限制）。**只给标志，不给密钥**：
  密钥在独立表 user_llm_keys，SELECT * FROM users 带不出来，HTTP 只回掩码。
"""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Form, HTTPException
from pydantic import BaseModel

from ...db import utcnow
from ...deps import Conn, RequiredAdmin
from ... import plugins as plugins_module
from ...services import auth
from ...services import quota as quota_service

router = APIRouter()


class PermissionBody(BaseModel):
    """成员能力开关（2026-12-29 起两个，至少给一个）：建设 wiki 与 MCP 接入。

    只更新给出的字段；插件模块拒绝列表另走 PATCH .../plugins。
    """

    can_build_wiki: bool | None = None
    can_use_mcp: bool | None = None


class QuotaBody(BaseModel):
    """token 额度（2026-12-28）：null=无限，否则不小于 0 的整数（token 数）。"""

    token_quota: int | None = None


class PluginsBody(BaseModel):
    """插件模块拒绝列表（2026-12-28）：整组替换；空列表=全部可见。"""

    denied_plugins: list[str] = []


@router.get("/api/members")
def members(conn: sqlite3.Connection = Conn, user=RequiredAdmin):
    users = [
        {k: v for k, v in dict(r).items() if k != "password_hash"}
        for r in conn.execute("SELECT * FROM users ORDER BY id")
    ]
    # 按用户的插件拒绝列表（缺表回退空：旧库还没迁移时不 500）。
    denied: dict[int, list[str]] = {}
    try:
        for row in conn.execute(
            "SELECT user_id, plugin_id FROM user_plugin_denials ORDER BY plugin_id"
        ):
            denied.setdefault(int(row["user_id"]), []).append(str(row["plugin_id"]))
    except sqlite3.OperationalError:
        pass
    for person in users:
        person["denied_plugins"] = denied.get(int(person["id"]), [])
    # 按用户的自定义 Key 标志（缺表回退空：旧库还没迁移时不 500）。
    keyed: set[int] = set()
    try:
        for row in conn.execute("SELECT user_id FROM user_llm_keys"):
            keyed.add(int(row["user_id"]))
    except sqlite3.OperationalError:
        pass
    for person in users:
        person["custom_llm_key"] = int(person["id"]) in keyed
    invites = [
        dict(r) for r in conn.execute("SELECT * FROM invites ORDER BY id DESC")
    ]
    return {"users": users, "invites": invites}


@router.patch("/api/members/{user_id}/permissions")
def set_permissions(
    user_id: int,
    body: PermissionBody,
    conn: sqlite3.Connection = Conn,
    user=RequiredAdmin,
):
    """设置成员的「可建设 wiki」权限：开=能摄入材料 + 建/改/删页；关=只能查询阅读。

    管理员恒有权限，不允许被改成受限；这样不会出现"唯一的管理员把自己锁成只读"。
    """
    if body.can_build_wiki is None and body.can_use_mcp is None:
        raise HTTPException(400, "没给要改的权限")
    person = conn.execute(
        "SELECT id, role FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if person is None:
        raise HTTPException(404, "没有这个人")
    if person["role"] == "admin":
        raise HTTPException(400, "管理员始终拥有全部权限")
    if body.can_build_wiki is not None:
        conn.execute(
            "UPDATE users SET can_build_wiki = ? WHERE id = ?",
            (1 if body.can_build_wiki else 0, user_id),
        )
    if body.can_use_mcp is not None:
        conn.execute(
            "UPDATE users SET can_use_mcp = ? WHERE id = ?",
            (1 if body.can_use_mcp else 0, user_id),
        )
    row = conn.execute(
        "SELECT can_build_wiki, can_use_mcp FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    return {
        "ok": True,
        "can_build_wiki": bool(row["can_build_wiki"]),
        "can_use_mcp": bool(row["can_use_mcp"]),
    }


@router.patch("/api/members/{user_id}/quota")
def set_quota(
    user_id: int,
    body: QuotaBody,
    conn: sqlite3.Connection = Conn,
    user=RequiredAdmin,
):
    """设置成员的 token 额度：null=无限，否则不小于 0 的整数。

    管理员恒无限，不允许被改（与 permissions 同口径）；额度低于已用时立即生效
    （下一入口即拦），已用不清零——清零是另一条显式动作（usage/reset）。
    """
    person = conn.execute(
        "SELECT id, role FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if person is None:
        raise HTTPException(404, "没有这个人")
    if person["role"] == "admin":
        raise HTTPException(400, "管理员额度不受限制")
    try:
        value = quota_service.set_quota(conn, user_id, body.token_quota)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "token_quota": value}


@router.post("/api/members/{user_id}/usage/reset")
def reset_usage(user_id: int, conn: sqlite3.Connection = Conn, user=RequiredAdmin):
    """用量清零：账本插一条负调整行（历史保留、SUM 不变式不破），累计归零。"""
    try:
        quota_service.reset_usage(conn, user_id, user["id"])
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"ok": True}


@router.patch("/api/members/{user_id}/plugins")
def set_plugins(
    user_id: int,
    body: PluginsBody,
    conn: sqlite3.Connection = Conn,
    user=RequiredAdmin,
):
    """整组替换成员的插件拒绝列表：空列表=全部可见（默认开放）。

    管理员恒有全部模块，不允许被收回；未知插件 id 400（只认当前启用的插件）。
    """
    person = conn.execute(
        "SELECT id, role FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if person is None:
        raise HTTPException(404, "没有这个人")
    if person["role"] == "admin":
        raise HTTPException(400, "管理员始终拥有全部模块")
    # 请求时现读（与 access.allowed_plugin_ids 同口径）：启用清单是进程级缓存，
    # 但引用走模块属性，测试/运维换得动。
    enabled = {info.id for info in plugins_module.get_plugins()}
    denied: list[str] = []
    for plugin_id in body.denied_plugins:
        if plugin_id not in enabled:
            raise HTTPException(400, f"没有这个模块：{plugin_id}")
        if plugin_id not in denied:
            denied.append(plugin_id)
    conn.execute("DELETE FROM user_plugin_denials WHERE user_id = ?", (user_id,))
    conn.executemany(
        "INSERT INTO user_plugin_denials (user_id, plugin_id, created_at, created_by)"
        " VALUES (?, ?, ?, ?)",
        [(user_id, plugin_id, utcnow(), user["id"]) for plugin_id in denied],
    )
    return {"ok": True, "denied_plugins": denied}


@router.post("/api/members/invites")
def make_invite(conn: sqlite3.Connection = Conn, user=RequiredAdmin, name: str = Form("")):
    name = name.strip()
    if not name:
        raise HTTPException(400, "填个姓名")
    return {"token": auth.create_invite(conn, name, user["id"])}


@router.post("/api/members/invites/{invite_id}/revoke")
def revoke(invite_id: int, conn: sqlite3.Connection = Conn, user=RequiredAdmin):
    auth.revoke_invite(conn, invite_id)
    return {"ok": True}


@router.post("/api/members/{user_id}/remove")
def remove(user_id: int, conn: sqlite3.Connection = Conn, user=RequiredAdmin):
    if not auth.deactivate(conn, user_id, user["id"]):
        raise HTTPException(400, "不能停用管理员或不存在的人")
    return {"ok": True}


@router.post("/api/members/{user_id}/reset-login")
def reset_login(user_id: int, conn: sqlite3.Connection = Conn, user=RequiredAdmin):
    person = conn.execute(
        "SELECT id, deactivated_at FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if person is None:
        raise HTTPException(404, "没有这个人")
    if person["deactivated_at"]:
        # 停用账号不能重置：给它发链接既解不开（登录被 deactivated 挡住），
        # 注册那一步也会撞"账号已停用"。直接在这里说清楚。
        raise HTTPException(400, "这个成员已停用，不能重置口令")
    token = auth.create_reset_invite(conn, user_id, user["id"])
    if token is None:
        raise HTTPException(404, "没有这个人")
    return {"token": token}
