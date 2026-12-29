"""按用户 token 额度（2026-12-28）：判据、记账、各入口拦截、视觉用量汇。

口径（计划裁定）：终身累计，默认 1M（迁移 0018 起；此前 100M），管理员无限；
用尽只读保留、禁止新消耗。自定义 Key（迁移 0019）经 check_entry bypass。
计量侧的线格式（include_usage → usage_json → 账本）在 tests/test_runner_stream.py，
这里钉的是 quota 服务本身与 HTTP/任务入口的闸。模型调用一律 mock。
"""

from __future__ import annotations

import asyncio
import sqlite3

import pytest

from app.db import connect
from app.services import quota
from tests.conftest import fetch_one


def _exhaust(conn, user_id: int) -> None:
    """把已用摁到默认额度上（下一入口即拦）。"""
    conn.execute(
        "UPDATE users SET tokens_used = token_quota WHERE id = ?", (user_id,)
    )
    conn.commit()


def _user_row(user_id: int):
    conn = connect()
    try:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    finally:
        conn.close()


# --- 判据 ---------------------------------------------------------------------


def test_default_quota_is_1m_and_used_starts_at_zero(client, member):
    row = _user_row(member.user_id)
    assert row["token_quota"] == 1_000_000
    assert row["tokens_used"] == 0
    quota.check(row)  # 不抛


def test_admin_is_unlimited_even_when_used_is_huge(client, admin, conn):
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    conn.execute(
        "UPDATE users SET tokens_used = 999_999_999_999 WHERE id = ?", (admin_id,)
    )
    conn.commit()
    row = _user_row(admin_id)
    quota.check(row)  # 管理员恒过
    state = quota.state(row)
    assert state["unlimited"] is True and state["token_quota"] is None


def test_null_quota_means_unlimited_for_members_too(client, member, conn):
    conn.execute(
        "UPDATE users SET token_quota = NULL, tokens_used = 5 WHERE id = ?",
        (member.user_id,),
    )
    conn.commit()
    row = _user_row(member.user_id)
    quota.check(row)
    assert quota.state(row)["unlimited"] is True


def test_check_blocks_at_the_boundary_with_human_text(client, member, conn):
    _exhaust(conn, member.user_id)
    with pytest.raises(quota.QuotaBlocked) as exc:
        quota.check(_user_row(member.user_id))
    text = str(exc.value)
    assert "Token 额度已用完" in text and "管理员" in text
    # 差一个 token 都不拦（>= 才是用尽）
    conn.execute(
        "UPDATE users SET tokens_used = token_quota - 1 WHERE id = ?", (member.user_id,)
    )
    conn.commit()
    quota.check(_user_row(member.user_id))


def test_check_tolerates_rows_without_the_new_columns():
    """旧测试/脚本裸造的行没有新列：回退默认额度、0 已用，不把人锁死。"""
    quota.check({"id": 1, "role": "member"})
    assert quota.state({"id": 1, "role": "member"}) == {
        "token_quota": 1_000_000, "tokens_used": 0, "unlimited": False,
    }


# --- 自定义 Key bypass（check_entry） -------------------------------------------


def test_check_entry_bypasses_when_custom_key_configured(client, member, conn):
    """配了自定义 Key：用尽也过——调用走用户自己的端点，不消耗本站额度。"""
    from app.services import llm_keys

    _exhaust(conn, member.user_id)
    with pytest.raises(quota.QuotaBlocked):
        quota.check_entry(conn, _user_row(member.user_id))
    llm_keys.upsert(conn, member.user_id, "https://api.example.com/v1", "sk-test-123456789", "gpt-4o-mini")
    conn.commit()
    quota.check_entry(conn, _user_row(member.user_id))  # 不抛
    # 移除 Key 后按终身累计恢复拦截（可能当场用尽）
    llm_keys.delete(conn, member.user_id)
    conn.commit()
    with pytest.raises(quota.QuotaBlocked):
        quota.check_entry(conn, _user_row(member.user_id))


def test_check_entry_without_key_behaves_like_check(client, member, conn):
    _exhaust(conn, member.user_id)
    with pytest.raises(quota.QuotaBlocked):
        quota.check_entry(conn, _user_row(member.user_id))
    # 管理员/无限额度照旧过
    conn.execute("UPDATE users SET token_quota = NULL WHERE id = ?", (member.user_id,))
    conn.commit()
    quota.check_entry(conn, _user_row(member.user_id))


# --- 记账与清零 ----------------------------------------------------------------


def test_record_keeps_the_sum_invariant(client, member, conn):
    quota.record(conn, member.user_id, "chat", 10, 5, 15, session_id=1, message_id=2)
    quota.record(conn, member.user_id, "vision", 100, 20, 120)
    conn.commit()
    assert fetch_one(
        "SELECT tokens_used FROM users WHERE id = ?", (member.user_id,)
    )["tokens_used"] == 135
    total = fetch_one(
        "SELECT SUM(total_tokens) AS s FROM token_usage WHERE user_id = ?",
        (member.user_id,),
    )["s"]
    assert total == 135


def test_record_without_user_is_system_account(client, conn):
    quota.record(conn, None, "document_ingest", 1, 2, 3, job_id=7)
    conn.commit()
    row = fetch_one("SELECT * FROM token_usage WHERE job_id = 7")
    assert row["user_id"] is None and row["total_tokens"] == 3


def test_reset_usage_zeroes_counter_and_leaves_an_audit_row(client, member, conn):
    quota.record(conn, member.user_id, "chat", 10, 5, 15)
    conn.commit()
    quota.reset_usage(conn, member.user_id, member.user_id)
    conn.commit()
    assert fetch_one(
        "SELECT tokens_used FROM users WHERE id = ?", (member.user_id,)
    )["tokens_used"] == 0
    rows = fetch_one(
        "SELECT SUM(total_tokens) AS s FROM token_usage WHERE user_id = ?",
        (member.user_id,),
    )
    assert rows["s"] == 0  # 15 + (-15)，不变式不破
    reset = fetch_one(
        "SELECT * FROM token_usage WHERE user_id = ? AND kind = 'reset'",
        (member.user_id,),
    )
    assert reset["total_tokens"] == -15


def test_set_quota_validates(client, member, conn):
    assert quota.set_quota(conn, member.user_id, 5_000_000) == 5_000_000
    assert quota.set_quota(conn, member.user_id, None) is None
    assert quota.set_quota(conn, member.user_id, 0) == 0
    for bad in (-1, 1.5, "100", True):
        with pytest.raises(ValueError):
            quota.set_quota(conn, member.user_id, bad)


# --- 入口拦截 ------------------------------------------------------------------


def test_post_message_is_403_when_exhausted_but_reads_still_work(client, conn, member_login):
    _exhaust(conn, member_login.user_id)
    resp = client.post(
        f"/api/chat/{member_login.session_id}/messages", data={"content": "还能发吗"}
    )
    assert resp.status_code == 403, resp.text
    assert "Token 额度已用完" in resp.json()["error"]
    # 人话没落库（闸在 append_human 之前）
    assert fetch_one(
        "SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND content = '还能发吗'",
        (member_login.session_id,),
    )["n"] == 0
    # 只读保留：详情、会话列表照常
    assert client.get(f"/api/chat/{member_login.session_id}").status_code == 200
    assert client.get("/api/chat/sessions").status_code == 200


def test_admin_can_still_post_when_members_are_blocked(client, admin, conn, member):
    # 注意别用 member_login：它会把 client 的登录态从管理员顶成张三。
    _exhaust(conn, member.user_id)
    admin_id = fetch_one("SELECT id FROM users WHERE role = 'admin'")["id"]
    conn.execute(
        "UPDATE users SET tokens_used = 999_999_999 WHERE id = ?", (admin_id,)
    )
    conn.commit()
    # 管理员在自己的会话里发（all 模式也能进别人的会话，这里用 member 的会话验 bypass）
    resp = client.post(
        f"/api/chat/{member.session_id}/messages", data={"content": "管理员照发"}
    )
    assert resp.status_code == 200, resp.text


def test_mcp_task_is_blocked_before_append_human(client, conn, member):
    from app.mcp.auth import McpIdentity
    from app.services import agent_tasks

    _exhaust(conn, member.user_id)
    identity = McpIdentity(
        user_id=member.user_id, name="张三", role="member",
        can_build=True, message_owner_id=None,
    )
    with pytest.raises(agent_tasks.TaskError) as exc:
        asyncio.run(agent_tasks._start_on_loop(identity, "帮我整理一下", None))
    assert "Token 额度已用完" in str(exc.value)
    # 会话与人话都没建（闸在 append_human 之前）
    assert fetch_one("SELECT COUNT(*) AS n FROM chat_sessions WHERE origin = 'mcp'")["n"] == 0


def test_ingest_document_endpoint_is_403_when_exhausted(client, conn, member_login):
    _exhaust(conn, member_login.user_id)
    resp = client.post("/api/ingest/document", json={"upload_id": 1})
    assert resp.status_code == 403, resp.text
    assert "Token 额度已用完" in resp.json()["error"]


def test_start_job_and_retry_job_check_quota(client, conn, member):
    from app.services import document_ingest

    _exhaust(conn, member.user_id)
    with pytest.raises(quota.QuotaBlocked):
        document_ingest.start_job(conn, 1, member.user_id)
    # 造一条 failed 的旧任务（外键要真指着份材料），retry 同样被拦
    conn.execute(
        "INSERT INTO upload_files (id, user_id, orig_filename, stored_path, size, sha256,"
        " parse_status, created_at) VALUES (1, ?, '长文.pdf', 'u/1.pdf', 10, 'x',"
        " 'done', '2026-01-01T00:00:00+00:00')",
        (member.user_id,),
    )
    conn.execute(
        "INSERT INTO ingest_jobs (upload_id, actor_id, title, status, created_at, updated_at)"
        " VALUES (1, ?, '旧任务', 'failed', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')",
        (member.user_id,),
    )
    conn.commit()
    job_id = fetch_one("SELECT MAX(id) AS m FROM ingest_jobs")["m"]
    with pytest.raises(quota.QuotaBlocked):
        document_ingest.retry_job(conn, job_id)


def test_runner_backstop_seals_with_system_event_when_exhausted(client, conn, member):
    """入口预检之后额度被烧穿的竞态兜底：run_turn 开口后现查再判，system 事件封口。"""
    from app.agent import runner

    _exhaust(conn, member.user_id)
    writer = connect()
    try:
        asyncio.run(runner.run_turn(
            writer, member.session_id, {"id": member.user_id, "name": "张三"},
        ))
    finally:
        writer.close()
    row = fetch_one(
        "SELECT truncated, usage_json, content FROM messages"
        " WHERE session_id = ? AND role = 'agent'", (member.session_id,),
    )
    assert row["truncated"] == 1 and row["usage_json"] is None and row["content"] == ""
    event = fetch_one(
        "SELECT type, payload_json FROM agent_events WHERE session_id = ? ORDER BY seq DESC",
        (member.session_id,),
    )
    assert event["type"] == "system"
    assert "Token 额度已用完" in event["payload_json"]


# --- 视觉用量汇 ----------------------------------------------------------------


class _FakeUsage:
    prompt_tokens = 7
    completion_tokens = 3
    total_tokens = 10


class _FakeResponse:
    usage = _FakeUsage()

    class choices_item:
        class message:
            content = "图里的文字"

    choices = [choices_item()]


class _FakeClient:
    def __init__(self, **kwargs):
        pass

    class chat:
        class completions:
            @staticmethod
            def create(**kwargs):
                return _FakeResponse()


def test_describe_image_notes_usage_into_the_sink(client, tmp_path, monkeypatch):
    monkeypatch.setattr("openai.OpenAI", _FakeClient)
    from app.services import vision

    path = tmp_path / "pic.png"
    path.write_bytes(b"\x89PNG fake bytes")
    with quota.collecting() as sink:
        text = vision.describe_image(path)
    assert text == "图里的文字"
    assert sink == [{"input_tokens": 7, "output_tokens": 3, "total_tokens": 10}]
    # 没开汇时静默跳过（脚本/旧测试裸调不记账）
    assert vision.describe_image(path) == "图里的文字"


def test_media_threads_inherit_the_sink(client, monkeypatch):
    """media 的 4 线程池必须把汇传进去（copy_context），否则内嵌图用量漏计。"""
    monkeypatch.setattr("openai.OpenAI", _FakeClient)
    from app.services.media import ImageDescriptions

    desc = ImageDescriptions()
    desc.add("图1", b"a" * 2048, ".png")
    desc.add("图2", b"b" * 2048, ".png")
    with quota.collecting() as sink:
        results = desc.describe()
    assert [label for label, _ in results] == ["图1", "图2"]
    assert len(sink) == 2
    assert sum(item["total_tokens"] for item in sink) == 20


def test_finalize_upload_records_vision_usage_for_the_uploader(client, conn, member, monkeypatch):
    monkeypatch.setattr("openai.OpenAI", _FakeClient)
    from app.config import settings
    from app.services import uploads

    stored = settings.data_dir / "quota-test" / "pic.png"
    stored.parent.mkdir(parents=True, exist_ok=True)
    stored.write_bytes(b"\x89PNG fake bytes")
    conn.execute(
        "INSERT INTO upload_files (user_id, orig_filename, stored_path, size, sha256,"
        " parse_status, created_at) VALUES (?, 'pic.png', 'quota-test/pic.png', 17, 'x',"
        " 'none', '2026-01-01T00:00:00+00:00')",
        (member.user_id,),
    )
    conn.commit()
    upload_id = fetch_one("SELECT MAX(id) AS m FROM upload_files")["m"]

    fin = uploads.finalize_upload(conn, upload_id)
    conn.commit()
    assert fin["parse_status"] == "done"
    row = fetch_one(
        "SELECT * FROM token_usage WHERE user_id = ? AND kind = 'vision'",
        (member.user_id,),
    )
    assert row is not None
    assert (row["input_tokens"], row["output_tokens"], row["total_tokens"]) == (7, 3, 10)
    assert fetch_one(
        "SELECT tokens_used FROM users WHERE id = ?", (member.user_id,)
    )["tokens_used"] == 10
    # 幂等：已 done 的再 finalize 不重复记账
    uploads.finalize_upload(conn, upload_id)
    conn.commit()
    assert fetch_one(
        "SELECT COUNT(*) AS n FROM token_usage WHERE user_id = ?", (member.user_id,)
    )["n"] == 1
