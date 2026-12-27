"""服务端 agent 的 MCP 回环客户端（B 方案，委托人确认的"agent 也走 MCP"）。

runner 每轮现签一张 turn token（携带触发者身份/权限/会话），经
MCPServerStreamableHttp 调本机 /mcp——与外部客户端同一个协议面、同一套工具实现。
写工具只对 turn token 开放（app/mcp/server.py 双闸）。

测试注入点：`client_factory` 换成返回 httpx2.AsyncClient(transport=ASGITransport(app))
的工厂，回环走 ASGI 直连，不开真 socket（TestClient 没有监听端口）。
生产默认 None → 真 HTTP 回环，地址 settings.mcp_internal_url。
"""

from __future__ import annotations

from agents.mcp import MCPServerStreamableHttp, create_static_tool_filter

from ..config import settings

# 测试注入的 httpx 客户端工厂（签名：headers=, timeout=, auth= → httpx2.AsyncClient）。
client_factory = None

# 工具调用可能跑满 lint/大页写入：客户端读超时给足，别把慢工具误判成断流。
_TIMEOUT = 120
_SSE_READ_TIMEOUT = 600
_SESSION_TIMEOUT = 120


def make_server(
    token: str, *, allowed_tools: list[str] | None = None, name: str = "wiki",
) -> MCPServerStreamableHttp:
    """造一个已配置好鉴权头的回环 server（尚未 connect；调用方负责 connect/cleanup）。

    allowed_tools 给了就只暴露这些工具（修复轮只留 read/list_wiki/search/edit_page/lint）。
    """
    params: dict = {
        "url": settings.mcp_internal_url,
        "headers": {"Authorization": f"Bearer {token}"},
        "timeout": _TIMEOUT,
        "sse_read_timeout": _SSE_READ_TIMEOUT,
    }
    if client_factory is not None:
        params["httpx_client_factory"] = client_factory
    return MCPServerStreamableHttp(
        params,
        name=name,
        cache_tools_list=True,
        client_session_timeout_seconds=_SESSION_TIMEOUT,
        tool_filter=(
            create_static_tool_filter(allowed_tool_names=allowed_tools)
            if allowed_tools else None
        ),
    )