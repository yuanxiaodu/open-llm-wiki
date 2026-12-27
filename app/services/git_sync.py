"""服务端 git 备份推送（2026-12-26 架构调整后的收窄形态）。

本地 vault 双写架构退役后，服务器 wiki 是唯一事实源，**不再有 pull**：
回合开始/启动时对齐远端的逻辑已删除（那会把已删除的本地 vault 内容拉回来）。

剩下的职责只有一件：每个 agent 回合结束，把 store 的提交 `git push` 到 remote，
作为**异地备份镜像**。没有 remote 的单机 vault/测试自动跳过；`WIKI_AUTO_SYNC=0`
可整体关闭。push 被拒（远端领先——单写者下属于异常，例如旧本地 vault 残留提交）
只报告、不自动 pull 合并：让人看见并处理，绝不把退役写者的内容悄悄拉回事实源。

git 提交历史本身不受影响：store 每次写页照常 commit（版本号/乐观锁的基础）。
手动备份/状态：`python -m app.cli git-push` / `git-status`。
"""

from __future__ import annotations

import logging
from typing import Any

from ..config import settings
from ..wiki import repo

logger = logging.getLogger("openllmwiki.git_sync")

_REMOTE = "origin"
_BRANCH = "main"


def _remote() -> str:
    return settings.wiki_git_remote or _REMOTE


def _branch() -> str:
    return settings.wiki_git_branch or _BRANCH


def _skip(reason: str) -> dict[str, Any]:
    return {"ok": True, "skipped": reason, "remote": _remote(), "branch": _branch()}


def _error(message: str, **extra: Any) -> dict[str, Any]:
    return {"ok": False, "error": message, "remote": _remote(), "branch": _branch(), **extra}


def status() -> dict[str, Any]:
    """fetch + 报告 ahead/behind；不改工作区。单写者下 behind>0 是异常信号。"""
    if not settings.wiki_auto_sync:
        return _skip("auto-sync-disabled")
    if not repo.has_remote(_remote()):
        return _skip("no-remote")
    try:
        repo.fetch_branch(_remote(), _branch())
        behind, ahead = repo.ahead_behind(_remote(), _branch())
    except (repo.GitError, ValueError) as exc:
        return _error(f"读取远端状态失败：{exc}")
    return {
        "ok": True,
        "remote": _remote(),
        "branch": _branch(),
        "behind": behind,
        "ahead": ahead,
        "dirty": not repo.is_clean(),
        "rebase_in_progress": repo.rebase_in_progress(),
    }


def push(conn=None, *, reason: str = "manual") -> dict[str, Any]:
    """标准 `git push`（备份语义）。被拒不 pull 重试：单写者下远端领先是异常，
    报告给人处理（见模块 docstring）。conn 参数保留兼容旧调用方，不再使用。
    """
    if not settings.wiki_auto_sync:
        return _skip("auto-sync-disabled")
    if not repo.has_remote(_remote()):
        return _skip("no-remote")

    with repo.wiki_write_lock():
        if repo.rebase_in_progress():
            return _error("仓库卡在 rebase/merge 半途，先处理干净再推送")
        try:
            repo.push_head(_remote(), _branch())
            return {
                "ok": True, "reason": reason, "pushed": True,
                "remote": _remote(), "branch": _branch(),
            }
        except repo.GitError as exc:
            return _error(
                f"备份 push 失败：{exc}。单写者下远端领先属于异常"
                "（例如退役的本地 vault 残留提交）：请人工核对远端后再推，不要 force push。"
            )
        except (OSError, ValueError) as exc:
            return _error(f"备份 push 失败：{exc}")


def push_after_turn(conn=None) -> dict[str, Any]:
    """agent 回合结束：把这一轮 store 的提交推到备份镜像；失败只记日志。"""
    report = push(conn, reason="turn-end")
    if not report.get("ok"):
        logger.warning("回合结束备份 push 失败：%s", report.get("error"))
    return report