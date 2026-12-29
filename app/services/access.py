"""可见性与成员能力的唯一判定出口。

四件事：

1. **建设权限**（`users.can_build_wiki`）：能摄入材料、建/改/删 wiki 页。管理员恒 true。
   只有使用权限的成员仍能查询、搜索、阅读；查询时智能体新建 query/comparison/summary
   沉淀页不算修改（运行时限制在 app/agent/tools.py，这里只给判据）。
2. **对话可见范围**（`site_settings.chat_visibility`）：`all` 时沿用"全员可见可发言"，
   `own` 时成员只能看自己的会话；管理员始终看全部。
3. **身份形状**：登录/`/api/me`/注册三处共用一个 payload，字段不会各写各的。
4. **插件模块权限**（`user_plugin_denials`，迁移 0015）：拒绝列表模型——无行 = 全部
   已启用插件可见可用（默认开放）；管理员恒有全部模块。HTTP 闸在核心挂载点注入
   （deps.make_plugin_guard），agent 工具按 actor 快照过滤，判据只在这里。

为什么单开一层而不是散在路由里：同一套判据要在 chat / search / wiki / agent 四处用，
各处自己写一份，改一处漏一处就会出现"列表挡住了、搜索没挡""详情 404、SSE 还能看"
这种半拉子隔离。
"""

from __future__ import annotations

import sqlite3

from .site_settings import (
    CHAT_VISIBILITY_OWN,
    get_chat_visibility,
)


def _field(user, key: str, default):
    """sqlite3.Row / dict 混着用：取不到键就回 default（旧测试裸造的行没有新列）。"""
    try:
        value = user[key]
    except (KeyError, IndexError, TypeError):
        return default
    return default if value is None else value


def is_admin(user) -> bool:
    return str(_field(user, "role", "")) == "admin"


def can_build_wiki(user) -> bool:
    """能不能建设 wiki（摄入 + 建/改/删页）。管理员恒 true。"""
    if is_admin(user):
        return True
    return bool(_field(user, "can_build_wiki", 1))


def can_use_mcp(user) -> bool:
    """能不能用 MCP 接入（自助签发令牌 / Bearer 连接）。管理员恒 true。

    收回期间既有令牌验真失败（api_tokens.verify 一处闸），恢复即复活。
    """
    if is_admin(user):
        return True
    return bool(_field(user, "can_use_mcp", 1))


def chat_visibility(conn: sqlite3.Connection) -> str:
    return get_chat_visibility(conn)


def sees_all_chats(conn: sqlite3.Connection, user) -> bool:
    """管理员始终看全部；否则看站点设置。"""
    if is_admin(user):
        return True
    return get_chat_visibility(conn) != CHAT_VISIBILITY_OWN


def can_view_session(conn: sqlite3.Connection, user, session_row) -> bool:
    """这一场会话对该用户可见吗。None（不存在）一律不可见。"""
    if session_row is None:
        return False
    if sees_all_chats(conn, user):
        return True
    return int(_field(session_row, "user_id", 0)) == int(_field(user, "id", 0))


def session_is_visible(conn: sqlite3.Connection, user, session_id: int) -> bool:
    row = conn.execute(
        "SELECT user_id FROM chat_sessions WHERE id = ?", (session_id,)
    ).fetchone()
    return can_view_session(conn, user, row)


def message_owner_filter(conn: sqlite3.Connection, user) -> int | None:
    """搜索消息命中时该按谁过滤：None = 不过滤（all/管理员），否则只看这个 user 的会话。"""
    return None if sees_all_chats(conn, user) else int(_field(user, "id", 0))


def denied_plugins(conn: sqlite3.Connection, user) -> set[str]:
    """这个用户被收回的插件 id 集合。管理员恒空；缺表（旧库）回退空 = 全部可见。"""
    if is_admin(user):
        return set()
    try:
        rows = conn.execute(
            "SELECT plugin_id FROM user_plugin_denials WHERE user_id = ?",
            (int(_field(user, "id", 0)),),
        ).fetchall()
    except sqlite3.OperationalError:
        return set()
    return {str(row["plugin_id"]) for row in rows}


def allowed_plugin_ids(conn: sqlite3.Connection, user) -> list[str]:
    """这个用户可见/可用的插件 id，按 get_plugins() 的启用顺序。"""
    from ..plugins import get_plugins

    denied = denied_plugins(conn, user)
    return [info.id for info in get_plugins() if info.id not in denied]


def can_use_plugin(conn: sqlite3.Connection, user, plugin_id: str) -> bool:
    """单个插件的可用性判据（挂载守卫用）。管理员恒 true。"""
    if is_admin(user):
        return True
    return plugin_id not in denied_plugins(conn, user)


def _flag(user, key: str) -> bool:
    """身份 payload 的能力字段：管理员恒 true；老行没有这一列时回退 true（保持旧行为）。"""
    if is_admin(user):
        return True
    return bool(_field(user, key, 1))


def identity_payload(user, conn: sqlite3.Connection | None = None) -> dict:
    """登录 / `/api/me` / 注册三处共用的身份形状。

    plugins 是该用户可见/可用的插件 id 列表（前端据此过滤导航与路由）；token_quota /
    tokens_used 是额度形状（quota.state：管理员/无限 → token_quota=None）。
    conn=None 是旧调用方/裸测试的兜底：插件按全部启用算、额度按行内列（缺列回退默认）。

    custom_llm_key（迁移 0019）：配了自定义模型 Key 时为 true，且额度折算成
    「null=无限」的既有形状——调用走用户自己的端点，不消耗本站额度；前端的
    禁发/用量行/圆环判据零改动。tokens_used 仍如实（账本照记，移除 Key 后恢复拦截）。
    """
    from . import llm_keys, quota as quota_service

    if conn is not None:
        plugins = allowed_plugin_ids(conn, user)
    else:
        from ..plugins import get_plugins

        plugins = [info.id for info in get_plugins()]
    state = quota_service.state(user)
    custom = conn is not None and llm_keys.get(conn, int(_field(user, "id", 0))) is not None
    if custom:
        state = {"token_quota": None, "tokens_used": state["tokens_used"], "unlimited": True}
    return {
        "id": int(_field(user, "id", 0)),
        "name": str(_field(user, "name", "")),
        "phone": str(_field(user, "phone", "")),
        "role": str(_field(user, "role", "member")),
        "can_build_wiki": _flag(user, "can_build_wiki"),
        "can_use_mcp": _flag(user, "can_use_mcp"),
        "plugins": plugins,
        "token_quota": state["token_quota"],
        "tokens_used": state["tokens_used"],
        "custom_llm_key": custom,
    }
