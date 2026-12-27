"""MCP 鉴权：两种 Bearer token，同一个 TokenVerifier。

1. **API token**（外部客户端，`pmw_…`）：查 api_tokens 表（sha256），身份 = 所属用户。
   role / can_build_wiki / 会话可见范围与网页登录完全一致——判据仍只有 access 一处。
2. **Turn token**（服务端 agent 回环专用，`pmwt.…`）：itsdangerous 以 SESSION_SECRET
   签名，时效 2 小时，携带本轮身份快照 {uid, name, build, owner, sid, repair}。
   不落库、每轮现签；修复轮另签一张带 repair 范围的。**写工具只认这一种。**

AccessToken.claims 是工具侧取身份的唯一来源（get_access_token → current_identity）。
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from mcp.server.auth.provider import AccessToken

from ..config import settings
from ..db import connect
from ..services import access, api_tokens

TURN_PREFIX = "pmwt."
TURN_MAX_AGE = 7200          # 一轮跑几十秒到几分钟；2h 足够修复轮复用，过期即废
_TURN_SALT = "openllmwiki.mcp.turn"


@dataclass(frozen=True)
class McpIdentity:
    """一次 MCP 调用的操作者身份。kind 决定工具面（api=外部只读+委托，turn=内部全量）。"""

    user_id: int
    name: str
    role: str
    can_build: bool
    message_owner_id: int | None
    kind: str = "api"
    session_id: int | None = None
    repair_paths: frozenset[str] | None = None

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.session_secret or "unset", salt=_TURN_SALT)


def mint_turn_token(
    *, user_id: int | None, name: str, can_build: bool,
    message_owner_id: int | None, session_id: int,
    repair_paths: set[str] | None = None,
) -> str:
    """runner 每轮现签的回环令牌。repair_paths 给了就是修复轮（只许改这些页）。"""
    payload = {
        "uid": user_id, "name": name, "build": bool(can_build),
        "owner": message_owner_id, "sid": session_id,
        "repair": sorted(repair_paths) if repair_paths is not None else None,
    }
    return TURN_PREFIX + _serializer().dumps(payload)


def _turn_claims(token: str) -> dict | None:
    try:
        payload = _serializer().loads(token[len(TURN_PREFIX):], max_age=TURN_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(payload, dict):
        return None
    return {
        "kind": "turn",
        "uid": payload.get("uid"),
        "name": str(payload.get("name") or ""),
        "role": "member",            # turn token 的能力只看 build 快照，role 不参与
        "build": bool(payload.get("build", True)),
        "owner": payload.get("owner"),
        "sid": payload.get("sid"),
        "repair": payload.get("repair"),
    }


def _api_lookup(token: str) -> dict | None:
    """API token → 用户身份快照（含可见性过滤）。独立连接，查完即关。"""
    conn = connect()
    try:
        row = api_tokens.verify(conn, token)
        if row is None:
            return None
        return {
            "kind": "api",
            "uid": int(row["id"]),
            "name": str(row["name"]),
            "role": str(row["role"]),
            "build": access.can_build_wiki(row),
            "owner": access.message_owner_filter(conn, row),
            "sid": None,
            "repair": None,
        }
    finally:
        conn.close()


class WikiTokenVerifier:
    """mcp SDK 的 TokenVerifier 协议实现。无效一律 None → 401。"""

    async def verify_token(self, token: str) -> AccessToken | None:
        if not token:
            return None
        if token.startswith(TURN_PREFIX):
            claims = _turn_claims(token)
            if claims is None:
                return None
            uid = claims.get("uid")
            return AccessToken(
                token=token, client_id=f"turn:{uid}", scopes=[],
                subject=str(uid) if uid is not None else "agent", claims=claims,
            )
        claims = await asyncio.to_thread(_api_lookup, token)
        if claims is None:
            return None
        return AccessToken(
            token=token, client_id=f"api:{claims['uid']}", scopes=[],
            subject=str(claims["uid"]), claims=claims,
        )


def identity_from_claims(claims: dict) -> McpIdentity:
    repair = claims.get("repair")
    owner = claims.get("owner")
    sid = claims.get("sid")
    uid = claims.get("uid")
    return McpIdentity(
        user_id=int(uid) if uid is not None else 0,
        name=str(claims.get("name") or ""),
        role=str(claims.get("role") or "member"),
        can_build=bool(claims.get("build", True)),
        message_owner_id=None if owner is None else int(owner),
        kind=str(claims.get("kind") or "api"),
        session_id=None if sid is None else int(sid),
        repair_paths=frozenset(repair) if repair is not None else None,
    )