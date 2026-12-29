"""按用户 token 额度：判据、记账与视觉用量汇的唯一出口。

三件事：

1. **判据**（`check` / `check_entry` / `state`）：终身累计，默认 1M（迁移 0018 起的
   列默认值；0015–0017 时期是 100M），管理员恒无限（判据用 access.is_admin，与
   can_build_wiki 同口径）。额度用尽只挡"新消耗"（发消息、MCP 委托、长文摄入），
   阅读不受影响——拦的是入口，不是账号。**自定义 Key bypass**：配置了自定义模型
   Key（llm_keys，迁移 0019）的用户走 check_entry 直接过——调用走他自己的端点，
   不消耗本站额度；用量照记（第 2 条不变式不破），移除 Key 后按累计恢复拦截。
2. **记账**（`record` / `reset_usage`）：token_usage 账本 + users.tokens_used 累计，
   同一事务里写，`tokens_used == SUM(total_tokens)` 是不变式；管理员清零走一条
   kind='reset' 的负调整行，历史可审计。**不 commit，调用方提交**（与 site_settings
   同约定）。缺表/缺列（旧库还没迁移）只记日志不抛——记账是旁路，不许拖垮主路径。
3. **视觉用量汇**（`collecting` / `note`）：vision.describe_image 签名里没有身份，
   身份在调用链上游（uploads.finalize_upload 手里有 upload_files.user_id）。用
   contextvar 汇把 usage 带出来：上游开汇，describe_image 往汇里 note，上游聚合落账。
   仿 document_ingest._METRICS 的先例；media 的线程池要用 copy_context 把汇传进
   工作线程（contextvar 不自动跨线程）。

超额语义（计划裁定）：聊天轮允许跑完当前轮（最多超一轮），摄入 job 在块边界拦
（最多超一块）；下一入口即拦。进程被杀的半截轮漏计（启动封口不记账）。
"""

from __future__ import annotations

import logging
import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar

from ..db import utcnow
from . import access

logger = logging.getLogger("openllmwiki.quota")

DEFAULT_TOKEN_QUOTA = 1_000_000


class QuotaBlocked(Exception):
    """额度用尽。消息即人话：路由翻 403，MCP 翻 TaskError，摄入翻 job 失败原因。"""


def _blocked_text(used: int, quota: int) -> str:
    return (
        f"Token 额度已用完（已用 {used:,} / 上限 {quota:,}）。"
        "阅读不受影响；发消息、摄入材料请先找管理员提额。"
    )


def _quota_value(user):
    """读额度列：**NULL 是有意义的值（无限）**，与"缺列"分开——access._field 把
    None 当缺失回退默认，这里不能复用（否则管理员授予的无限会被读成 1M）。
    缺列（旧库/裸行）才回退默认额度。
    """
    try:
        return user["token_quota"]
    except (KeyError, IndexError, TypeError):
        return DEFAULT_TOKEN_QUOTA


def state(user) -> dict:
    """身份 payload 用的额度形状。管理员/NULL 额度 → unlimited，token_quota 为 None。

    老行没有新列时回退默认（access._field 的口径）：默认额度、0 已用——与迁移前
    "人人可发"的行为一致，不因缺列把人锁死。
    """
    used = int(access._field(user, "tokens_used", 0))
    if access.is_admin(user):
        return {"token_quota": None, "tokens_used": used, "unlimited": True}
    quota = _quota_value(user)
    if quota is None:
        return {"token_quota": None, "tokens_used": used, "unlimited": True}
    return {"token_quota": int(quota), "tokens_used": used, "unlimited": False}


def check(user) -> None:
    """入口预检：非管理员、有限额度且已用 >= 上限 → 抛 QuotaBlocked（人话）。

    纯判据，不查库：调用方交来的必须是**现查的用户行**（请求依赖/入口现 SELECT），
    别拿缓存的旧行判。管理员与无限额度直接过。
    """
    if access.is_admin(user):
        return
    quota = _quota_value(user)
    if quota is None:
        return
    used = int(access._field(user, "tokens_used", 0))
    if used >= int(quota):
        raise QuotaBlocked(_blocked_text(used, int(quota)))


def check_entry(conn: sqlite3.Connection, user) -> None:
    """入口预检 + 自定义 Key bypass：配了 Key 直接过，否则走 check。

    四处入口（chat POST / runner 兜底 / MCP 委托 / 摄入 job）的**唯一判据**：
    各处只调它，别另写一份 bypass 判断。Key 现查（llm_keys.get），缺表回 None
    → 照旧 check，旧库行为不变。user 仍须是现查的行（check 的口径）。
    """
    from . import llm_keys

    uid = access._field(user, "id", None)
    if uid is not None and llm_keys.get(conn, int(uid)) is not None:
        return
    check(user)


def record(
    conn: sqlite3.Connection,
    user_id: int | None,
    kind: str,
    input_tokens: int,
    output_tokens: int,
    total_tokens: int,
    *,
    session_id: int | None = None,
    message_id: int | None = None,
    job_id: int | None = None,
) -> None:
    """记一笔消耗：账本一行 + 用户累计自增（原子 UPDATE）。调用方负责 commit。

    user_id 为 None（系统/脚本）只记账本。缺表/缺列只记日志不抛：记账是旁路，
    封口/解析/摄入的主路径不许被它拖垮。
    """
    try:
        conn.execute(
            "INSERT INTO token_usage (user_id, kind, session_id, message_id, job_id,"
            " input_tokens, output_tokens, total_tokens, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, kind, session_id, message_id, job_id,
             int(input_tokens), int(output_tokens), int(total_tokens), utcnow()),
        )
        if user_id is not None:
            conn.execute(
                "UPDATE users SET tokens_used = tokens_used + ? WHERE id = ?",
                (int(total_tokens), user_id),
            )
    except sqlite3.OperationalError as exc:
        logger.warning("token 用量没记上（user=%s kind=%s）：%r", user_id, kind, exc)


def record_sink(
    conn: sqlite3.Connection,
    user_id: int | None,
    kind: str,
    sink: list[dict],
    *,
    session_id: int | None = None,
    message_id: int | None = None,
    job_id: int | None = None,
) -> None:
    """把汇里的条目聚合成一笔落账（一次附件解析的视觉调用合计一行）。空汇不落。"""
    if not sink:
        return
    record(
        conn, user_id, kind,
        sum(int(item.get("input_tokens", 0)) for item in sink),
        sum(int(item.get("output_tokens", 0)) for item in sink),
        sum(int(item.get("total_tokens", 0)) for item in sink),
        session_id=session_id, message_id=message_id, job_id=job_id,
    )


def set_quota(conn: sqlite3.Connection, user_id: int, value: int | None) -> int | None:
    """设置额度：None=无限，否则不小于 0 的整数。非法抛 ValueError（路由翻 400）。

    调用方负责 commit；管理员目标由路由挡（与 permissions 同口径）。
    """
    if value is not None:
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError("额度只能是不小于 0 的整数，或 null（无限）")
    conn.execute("UPDATE users SET token_quota = ? WHERE id = ?", (value, user_id))
    return value


def reset_usage(conn: sqlite3.Connection, user_id: int, actor_id: int | None) -> int:
    """用量清零：插一条 kind='reset' 的负调整行并置 tokens_used=0，返回清掉的量。

    账本历史保留（SUM 不变式不破）；调用方负责 commit。查无此人抛 ValueError。
    """
    row = conn.execute(
        "SELECT tokens_used FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    if row is None:
        raise ValueError("没有这个人")
    used = int(row["tokens_used"])
    record(conn, user_id, "reset", 0, 0, -used)
    conn.execute("UPDATE users SET tokens_used = 0 WHERE id = ?", (user_id,))
    return used


# --- 视觉用量汇（contextvar） -------------------------------------------------

_SINK: ContextVar[list | None] = ContextVar("openllmwiki_token_sink", default=None)


@contextmanager
def collecting():
    """开一个用量汇：with 块里的 quota.note 都落进 yield 出来的 list。

    上游（finalize_upload）开汇并在结束后 record_sink 落账；嵌套开汇时内层覆盖外层，
    退出还原（ContextVar token 语义）。
    """
    sink: list[dict] = []
    token = _SINK.set(sink)
    try:
        yield sink
    finally:
        _SINK.reset(token)


def note(input_tokens: int, output_tokens: int, total_tokens: int) -> None:
    """记一次模型调用的用量进当前汇；没开汇就静默跳过（脚本/测试裸调不记账）。"""
    sink = _SINK.get()
    if sink is not None:
        sink.append({
            "input_tokens": int(input_tokens or 0),
            "output_tokens": int(output_tokens or 0),
            "total_tokens": int(total_tokens or 0),
        })
