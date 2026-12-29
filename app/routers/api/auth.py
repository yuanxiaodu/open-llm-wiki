"""身份接口：登录、退出、邀请查询、注册、健康检查、自助账户设置（改名/密码/模型 Key）。

逻辑都在 app/services/auth.py 里，这一层只做三件事：收参数、写 session、把
(过不过, 人话) 翻成状态码。Task 9 之后全站只有这一套身份接口（同源的 HTML 面
app/routers/public.py 已随旧链路删除）。

契约（裁定 R11）：请求体一律 JSON，不再收表单字段；错误一律 {"error": 人话}，
键名由 app/main.py 的 handler 统一，路由里只管 raise HTTPException。
"""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from ...config import settings
from ...deps import Conn, RequiredUser
from ...services import access, auth, llm_keys

router = APIRouter()


class LoginBody(BaseModel):
    """两个字段都给默认空串：漏填时走 auth.try_login 的人话 400，而不是 422。"""

    phone: str = ""
    password: str = ""


class RegisterBody(BaseModel):
    token: str
    phone: str
    password: str
    confirm: str


class RenameBody(BaseModel):
    name: str = ""


class PasswordBody(BaseModel):
    current_password: str = ""
    new_password: str = ""


class LlmKeyBody(BaseModel):
    """自定义模型 Key（OpenAI 兼容）。api_key 空串 = 沿用已存 Key（未配置过则 400）。"""

    base_url: str = ""
    api_key: str = ""
    model: str = ""


@router.post("/api/login")
def login(body: LoginBody, request: Request, conn: sqlite3.Connection = Conn):
    ok, payload = auth.try_login(conn, body.phone, body.password)
    if not ok:
        raise HTTPException(status_code=400, detail=payload)
    auth.login(request, payload["id"])
    return payload


@router.get("/api/me")
def me(user=RequiredUser, conn: sqlite3.Connection = Conn):
    """用服务端 session cookie 恢复当前身份。

    前端把身份放在 sessionStorage（每个标签页一份）；新标签页打开 /wiki 时
    sessionStorage 是空的，但 cookie 还在——这里让新标签页把 cookie 换成
    完整身份形状（含 plugins/token_quota/tokens_used），而不是误判成未登录。前端每次
    整页加载也会来刷一次，管理员改了权限/额度/模块之后不用重新登录。
    """
    return access.identity_payload(user, conn)


@router.post("/api/logout")
def logout(request: Request):
    auth.logout(request)
    return {"ok": True}


@router.post("/api/me/rename")
def rename_me(body: RenameBody, conn: sqlite3.Connection = Conn, user=RequiredUser):
    """改自己的名字（2026-12-29）：改名是用户自己的权利，管理员不再代改他人姓名。

    语义沿用 auth.rename_member：users.name 与邀请链接上的名字一起改（重设链接按
    user_id 绑人，改名不影响它可用）。空名字/超 NAME_MAX → 400 人话。改完成员页与
    历史消息里的显示名跟着变（user_name 是现查的），前端身份由 setIdentity 即时更新。
    """
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "填个姓名")
    if len(name) > auth.NAME_MAX:
        raise HTTPException(400, f"名字太长了（最长 {auth.NAME_MAX} 字）")
    auth.rename_member(conn, user["id"], name)
    return {"ok": True, "name": name}


@router.post("/api/me/password")
def change_password(body: PasswordBody, conn: sqlite3.Connection = Conn, user=RequiredUser):
    """自助修改密码（2026-12-29）：先验当前密码，再设新密码。

    与注册同口径：新密码至少 6 位。当前密码不对 → 400 人话（不泄漏哈希细节）。
    改完当前会话不受影响（session 只存 uid）；其它设备的旧会话也仍在——真要踢下线
    是另一档功能，这里不做。忘记密码走管理员的重置链接，不经过这条。
    """
    if not auth.verify_password(body.current_password, user["password_hash"]):
        raise HTTPException(400, "当前密码不对")
    if len(body.new_password) < 6:
        raise HTTPException(400, "新密码至少 6 位")
    conn.execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        (auth.hash_password(body.new_password), user["id"]),
    )
    return {"ok": True}


# --- 自定义模型 Key（迁移 0019）：自助配置，配了就不受本站额度限制 ----------------


@router.get("/api/me/llm-key")
def get_llm_key(user=RequiredUser, conn: sqlite3.Connection = Conn):
    """读自己的自定义 Key 配置：只回掩码（api_key_masked），全量 key 永不离库。

    未配置返回 null。前端额度节据此预填 base_url/model 并显示掩码。
    """
    return llm_keys.public_view(conn, user["id"])


@router.put("/api/me/llm-key")
def put_llm_key(body: LlmKeyBody, conn: sqlite3.Connection = Conn, user=RequiredUser):
    """设置/覆盖自己的 Key：校验失败 400 中文人话；成功回掩码视图。

    生效即时：下一轮对话/摄入就走用户自己的端点（各入口现查 llm_keys.get），
    额度闸 bypass（quota.check_entry）；身份 payload 折算成无限形状。
    """
    try:
        return llm_keys.upsert(conn, user["id"], body.base_url, body.api_key, body.model)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.delete("/api/me/llm-key")
def delete_llm_key(user=RequiredUser, conn: sqlite3.Connection = Conn):
    """移除自己的 Key（幂等）：恢复本站额度约束——累计用量不清零，可能当场用尽。"""
    llm_keys.delete(conn, user["id"])
    return {"ok": True}


@router.get("/api/invites/{token}")
def invite_info(token: str, conn: sqlite3.Connection = Conn):
    invite = auth.resolve_invite(conn, token)
    if invite is None:
        raise HTTPException(status_code=404, detail="这条链接用不了，找管理员再要一个")
    auth.mark_invite_opened(conn, invite["id"])
    return {
        "name": invite["name"],
        "purpose": invite["purpose"],
        "used": invite["used_count"] >= 1,
    }


@router.post("/api/register")
def register(body: RegisterBody, request: Request, conn: sqlite3.Connection = Conn):
    ok, payload = auth.register_with_invite(
        conn, body.token, body.phone, body.password, body.confirm
    )
    if not ok:
        raise HTTPException(status_code=400, detail=payload)
    auth.login(request, payload["id"])
    return {key: value for key, value in payload.items() if key != "reset"}


@router.get("/healthz")
def healthz():
    return {"ok": True, "base_url": settings.public_base_url}
