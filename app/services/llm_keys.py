"""按用户的自定义模型 Key：存储、校验与掩码的唯一出口。

配置后该用户的模型调用走自己的 OpenAI 兼容端点（llm.using_override / set_override），
额度闸放行（quota.check_entry）；用量照记账本——tokens_used == SUM(账本) 的不变式不破，
移除 Key 后按终身累计恢复拦截（可能当场用尽，文案已说明）。

三条纪律：

1. **全量 api_key 永不离库**：HTTP 只回 public_view 的掩码；日志也不许打。
2. **独立成表**（迁移 0019）而不是 users 加列：members 列表 SELECT * FROM users
   不会把密钥带出去。
3. **缺表回 None**（旧库还没迁移）：一切照旧不 500，与 access.denied_plugins 同口径。

校验只挡形状（http(s)/带 host/无 userinfo/长度）：本站是邀请制可信成员，不做内网
地址黑名单（SSRF 风险由部署侧承担，计划假设里写明）。更新时 api_key 传空串 =
沿用已存 Key（改 base_url/model 不必重输密钥）；没存过时空串报错。
"""

from __future__ import annotations

import sqlite3
from urllib.parse import urlsplit

from ..db import utcnow

BASE_URL_MAX = 512
API_KEY_MAX = 512
MODEL_MAX = 128


def get(conn: sqlite3.Connection, user_id: int) -> dict | None:
    """读这个用户的自定义 Key 配置；无行/缺表 → None。

    返回 {base_url, api_key, model}——给模型装配用（llm.client_config 的上游），
    **不是**给 HTTP 的（那走 public_view，只回掩码）。
    """
    try:
        row = conn.execute(
            "SELECT base_url, api_key, model FROM user_llm_keys WHERE user_id = ?",
            (int(user_id),),
        ).fetchone()
    except sqlite3.OperationalError:
        return None
    if row is None:
        return None
    return {"base_url": row["base_url"], "api_key": row["api_key"], "model": row["model"]}


def public_view(conn: sqlite3.Connection, user_id: int) -> dict | None:
    """HTTP 形状：{base_url, model, api_key_masked, updated_at}；未配置/缺表 → None。"""
    try:
        row = conn.execute(
            "SELECT base_url, api_key, model, updated_at FROM user_llm_keys WHERE user_id = ?",
            (int(user_id),),
        ).fetchone()
    except sqlite3.OperationalError:
        return None
    if row is None:
        return None
    return {
        "base_url": row["base_url"],
        "model": row["model"],
        "api_key_masked": mask(row["api_key"]),
        "updated_at": row["updated_at"],
    }


def mask(key: str) -> str:
    """掩码：留前 3 后 4（sk-…abcd）；≤8 位全掩——短密钥留头尾等于没掩。"""
    if len(key) <= 8:
        return "****"
    return f"{key[:3]}…{key[-4:]}"


def _clean_base_url(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        raise ValueError("填一下 base_url（OpenAI 兼容端点，如 https://api.openai.com/v1）")
    if len(value) > BASE_URL_MAX:
        raise ValueError(f"base_url 太长了（最长 {BASE_URL_MAX} 字符）")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError("base_url 要是带主机名的 http(s) 地址")
    if parts.username or parts.password:
        raise ValueError("base_url 里不要带账号密码（user:pass@ 那种）")
    return value


def upsert(conn: sqlite3.Connection, user_id: int,
           base_url: str, api_key: str, model: str) -> dict:
    """设置/覆盖这个用户的 Key，返回 public_view。调用方负责 commit。

    api_key 空串 = 沿用已存 Key（没存过则报错）；其余字段非法抛 ValueError（路由翻 400）。
    """
    url = _clean_base_url(base_url)
    name = (model or "").strip()
    if not name:
        raise ValueError("填一下 model（如 gpt-4o-mini）")
    if len(name) > MODEL_MAX:
        raise ValueError(f"model 太长了（最长 {MODEL_MAX} 字符）")
    key = (api_key or "").strip()
    if len(key) > API_KEY_MAX:
        raise ValueError(f"api_key 太长了（最长 {API_KEY_MAX} 字符）")
    if not key:
        existing = get(conn, user_id)
        if existing is None:
            raise ValueError("填一下 api_key")
        key = existing["api_key"]
    now = utcnow()
    conn.execute(
        "INSERT INTO user_llm_keys (user_id, base_url, api_key, model, updated_at)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT(user_id) DO UPDATE SET base_url = excluded.base_url,"
        " api_key = excluded.api_key, model = excluded.model, updated_at = excluded.updated_at",
        (int(user_id), url, key, name, now),
    )
    return {"base_url": url, "model": name, "api_key_masked": mask(key), "updated_at": now}


def delete(conn: sqlite3.Connection, user_id: int) -> None:
    """移除这个用户的 Key（幂等；缺表静默）。调用方负责 commit。"""
    try:
        conn.execute("DELETE FROM user_llm_keys WHERE user_id = ?", (int(user_id),))
    except sqlite3.OperationalError:
        pass
