"""服务端 git 备份推送（2026-12-26 架构调整后的收窄形态）。

本地 vault 双写退役后 git_sync 只剩备份 push，覆盖：
1. 没有 remote / WIKI_AUTO_SYNC=0 时 skip，不挡单机 vault / 测试；
2. 服务端写页后 push，bare remote 上能看到提交；
3. 远端领先（退役写者残留一类异常）→ push 报错，**不自动 pull 合并**，
   服务器 HEAD 与工作区原样不动；
4. push_after_turn 失败只报告，不抛（旁路不拖垮回合）。
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from app.config import settings
from app.services import git_sync
from app.wiki import repo, store


def _git(cwd: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ("git", *args), cwd=cwd, capture_output=True, text=True, check=True,
    )


@pytest.fixture
def pair(tmp_wiki, conn, tmp_path) -> tuple[Path, Path]:
    """server（settings.wiki_dir）+ bare remote；初始 main 已推上去。"""
    remote = tmp_path / "remote.git"
    _git(tmp_path, "init", "-q", "--bare", str(remote))
    _git(tmp_wiki, "remote", "add", "origin", str(remote))
    store.ensure_vault(conn)
    _git(tmp_wiki, "push", "-q", "-u", "origin", "main")
    return tmp_wiki, remote


def test_status_and_push_skip_without_remote(tmp_wiki):
    report = git_sync.status()
    assert report["ok"] is True and report["skipped"] == "no-remote"
    report = git_sync.push()
    assert report["ok"] is True and report["skipped"] == "no-remote"


def test_skip_when_auto_sync_disabled(tmp_wiki):
    # settings 是 frozen dataclass：monkeypatch.setattr 会 FrozenInstanceError，
    # 与 tests/test_runner_stream.py 的 _set_settings 同一个手法。
    old = settings.wiki_auto_sync
    object.__setattr__(settings, "wiki_auto_sync", False)
    try:
        assert git_sync.push()["skipped"] == "auto-sync-disabled"
        assert git_sync.status()["skipped"] == "auto-sync-disabled"
    finally:
        object.__setattr__(settings, "wiki_auto_sync", old)


def test_push_carries_server_commits_to_remote(pair, conn):
    server, remote = pair
    store.write_page_sync(
        conn, path=None, title="备份演示页", page_type="concept",
        body_md="正文 [[index]] [[schema]]", actor="张三",
    )
    head = _git(server, "rev-parse", "HEAD").stdout.strip()
    report = git_sync.push(reason="test")
    assert report["ok"] is True and report["pushed"] is True
    remote_head = _git(remote, "rev-parse", "main").stdout.strip()
    assert remote_head == head


def test_push_rejected_when_remote_ahead_does_not_pull(pair, conn, tmp_path):
    """单写者下远端领先是异常：报告给人处理，绝不把退役写者的内容拉回事实源。"""
    server, remote = pair
    # 模拟残留写者：另一个 clone 抢先推一个提交
    other = tmp_path / "other"
    _git(tmp_path, "clone", "-q", str(remote), str(other))
    _git(other, "config", "user.email", "ghost@local")
    _git(other, "config", "user.name", "Ghost")
    (other / "ghost.md").write_text("# 残留\n", encoding="utf-8")
    _git(other, "add", "ghost.md")
    _git(other, "commit", "-qm", "ghost commit")
    _git(other, "push", "-q", "origin", "main")

    before = _git(server, "rev-parse", "HEAD").stdout.strip()
    report = git_sync.push(reason="test")
    assert report["ok"] is False
    assert "备份 push 失败" in report["error"]
    # 服务器 HEAD 不动、工作区不引入 ghost 文件、没有 rebase 半途
    assert _git(server, "rev-parse", "HEAD").stdout.strip() == before
    assert not (server / "ghost.md").exists()
    assert not repo.rebase_in_progress()


def test_push_after_turn_reports_without_raising(pair, conn):
    report = git_sync.push_after_turn(conn)
    assert report["ok"] is True