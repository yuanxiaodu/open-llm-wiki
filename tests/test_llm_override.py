"""自定义 Key 的路由装配：装配点读 llm.client_config，入口按 actor 现查现挂。

不打真上游：openai.OpenAI 换成捕获替身（记构造 kwargs 与 create kwargs）。
runner 的全链路路由（真装配 + mock 服务器）在 tests/test_runner_stream.py。
入口接线钉三件事：finalize_upload 按上传者解析、_run_job 按 job 触发者解析且
**逐 job 还原**（worker 串行跑多 job，不许串用上一个用户的 Key）、摄入三入口的
领域审核段各自挂 actor 的 override（MCP 回环是 HTTP，context 不过去，必须自解析）。
"""

from __future__ import annotations

import json

import pytest

from app.config import settings
from app.services import llm, llm_keys

CFG = {"api_key": "my-key", "base_url": "https://my.example/v1", "model": "my-model"}
# 一份对三个调用方都合法的响应正文：vision 当文本、scope 读 relevant、摄入读 pages。
CONTENT = json.dumps({"relevant": True, "reason": "", "pages": []}, ensure_ascii=False)


class _FakeUsage:
    prompt_tokens = 7
    completion_tokens = 3
    total_tokens = 10


class _FakeResponse:
    usage = _FakeUsage()

    class choices_item:
        class message:
            content = CONTENT

    choices = [choices_item()]


_CAPTURED: list = []


class _FakeOpenAI:
    """openai.OpenAI 替身：记构造 kwargs；chat.completions.create 记调用 kwargs。"""

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.calls: list[dict] = []
        _CAPTURED.append(self)
        outer = self

        class _Completions:
            @staticmethod
            def create(**kw):
                outer.calls.append(kw)
                return _FakeResponse()

        class _Chat:
            completions = _Completions()

        self.chat = _Chat()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


@pytest.fixture(autouse=True)
def _capture_openai(monkeypatch):
    _CAPTURED.clear()
    monkeypatch.setattr("openai.OpenAI", _FakeOpenAI)
    yield
    _CAPTURED.clear()


# --- 三个同步装配点 ---------------------------------------------------------------


def test_vision_uses_the_override(tmp_path):
    from app.services import vision

    path = tmp_path / "pic.png"
    path.write_bytes(b"\x89PNG fake bytes")
    with llm.using_override(CFG):
        assert vision.describe_image(path) == CONTENT
    assert _CAPTURED[-1].kwargs["api_key"] == "my-key"
    assert _CAPTURED[-1].kwargs["base_url"] == "https://my.example/v1"
    assert _CAPTURED[-1].calls[0]["model"] == "my-model"
    # 块外回站点配置
    vision.describe_image(path)
    assert _CAPTURED[-1].kwargs["api_key"] == settings.llm_api_key
    assert _CAPTURED[-1].calls[0]["model"] == settings.text_model


def test_scope_uses_the_override_and_skips_deepseek_thinking():
    from app.services import scope

    with llm.using_override(CFG):
        data, usage = scope._call_model([{"role": "user", "content": "一段材料"}])
    assert data["relevant"] is True and usage["total_tokens"] == 10
    assert _CAPTURED[-1].kwargs["api_key"] == "my-key"
    call = _CAPTURED[-1].calls[0]
    assert call["model"] == "my-model"
    assert "extra_body" not in call  # OpenAI 官方端拒未知参数
    # 无 override：思考开关照旧显式关
    scope._call_model([{"role": "user", "content": "一段材料"}])
    assert _CAPTURED[-1].calls[0]["extra_body"] == {"thinking": {"type": "disabled"}}


def test_document_ingest_uses_the_override_and_skips_deepseek_thinking():
    from app.services import document_ingest

    with llm.using_override(CFG):
        data = document_ingest._call_model([{"role": "user", "content": "一块材料"}])
    assert data["pages"] == []
    assert _CAPTURED[-1].kwargs["base_url"] == "https://my.example/v1"
    call = _CAPTURED[-1].calls[0]
    assert call["model"] == "my-model" and "extra_body" not in call
    document_ingest._call_model([{"role": "user", "content": "一块材料"}])
    assert _CAPTURED[-1].calls[0]["extra_body"] == {"thinking": {"type": "disabled"}}


# --- 入口接线 ---------------------------------------------------------------------


def test_finalize_upload_resolves_the_uploader_key(client, conn, member, monkeypatch):
    from app.services import uploads

    llm_keys.upsert(conn, member.user_id, CFG["base_url"], CFG["api_key"], CFG["model"])
    conn.commit()
    stored = settings.data_dir / "override-test" / "pic.png"
    stored.parent.mkdir(parents=True, exist_ok=True)
    stored.write_bytes(b"\x89PNG fake bytes")
    conn.execute(
        "INSERT INTO upload_files (user_id, orig_filename, stored_path, size, sha256,"
        " parse_status, created_at) VALUES (?, 'pic.png', 'override-test/pic.png', 17, 'x',"
        " 'none', '2026-01-01T00:00:00+00:00')",
        (member.user_id,),
    )
    conn.commit()
    upload_id = conn.execute("SELECT MAX(id) AS m FROM upload_files").fetchone()["m"]

    seen: list = []

    def fake_extract(path):
        seen.append(llm.current_override())
        return "解析出的文本", {}

    monkeypatch.setattr(uploads, "extract", fake_extract)
    fin = uploads.finalize_upload(conn, upload_id)
    conn.commit()
    assert fin["parse_status"] == "done"
    assert seen == [CFG]
    assert llm.current_override() is None  # 退出还原


def _upload_with_text(conn, user_id: int, text: str) -> int:
    settings.extracted_text_dir.mkdir(parents=True, exist_ok=True)
    path = settings.extracted_text_dir / f"override-{user_id}-{conn.execute('SELECT COUNT(*) FROM upload_files').fetchone()[0]}.txt"
    path.write_text(text, encoding="utf-8")
    rel = str(path.relative_to(settings.data_dir))
    return int(conn.execute(
        "INSERT INTO upload_files (user_id, orig_filename, stored_path, size, sha256,"
        " parse_status, parsed_text_path, created_at)"
        " VALUES (?, '文档.md', 'uploads/1/document.pdf', ?, 'sha-x', 'done', ?,"
        " '2026-01-01T00:00:00')",
        (user_id, len(text), rel),
    ).lastrowid)


def test_run_job_resolves_actor_key_and_resets_after(client, conn, vault, member, monkeypatch):
    from app.services import document_ingest, scope

    llm_keys.upsert(conn, member.user_id, CFG["base_url"], CFG["api_key"], CFG["model"])
    conn.commit()
    up_id = _upload_with_text(conn, member.user_id, "这一句是文档内容。" * 100)
    seen: list = []

    def fake_model(messages):
        seen.append(llm.current_override())
        return {"pages": []}

    monkeypatch.setattr(document_ingest, "_call_model", fake_model)
    monkeypatch.setattr(document_ingest, "_spawn", lambda job_id: None)
    monkeypatch.setattr(
        scope, "check_relevance",
        lambda text, title="": {"relevant": True, "reason": "", "usage": None},
    )
    job_id = document_ingest.start_job(conn, up_id, member.user_id)["job_id"]
    document_ingest._run_job(job_id)
    assert document_ingest.get_job(conn, job_id)["status"] == "done"
    assert seen and all(cfg == CFG for cfg in seen)
    assert llm.current_override() is None  # worker 退出还原，不串给下一个 job


def test_run_job_does_not_leak_key_between_jobs(client, conn, vault, member, monkeypatch):
    """两个触发者：第一个配了 Key，第二个没配——第二个 job 必须回站点配置。"""
    from app.services import auth, document_ingest, scope

    other = auth.create_member_direct(conn, "李婷", "13700000002", "member-local-2")
    llm_keys.upsert(conn, member.user_id, CFG["base_url"], CFG["api_key"], CFG["model"])
    conn.commit()
    up1 = _upload_with_text(conn, member.user_id, "第一份文档的内容。" * 100)
    up2 = _upload_with_text(conn, other, "第二份文档的内容。" * 100)
    seen: list = []

    def fake_model(messages):
        seen.append(llm.current_override())
        return {"pages": []}

    monkeypatch.setattr(document_ingest, "_call_model", fake_model)
    monkeypatch.setattr(document_ingest, "_spawn", lambda job_id: None)
    monkeypatch.setattr(
        scope, "check_relevance",
        lambda text, title="": {"relevant": True, "reason": "", "usage": None},
    )
    job1 = document_ingest.start_job(conn, up1, member.user_id)["job_id"]
    job2 = document_ingest.start_job(conn, up2, other)["job_id"]
    document_ingest._run_job(job1)
    document_ingest._run_job(job2)
    assert seen[0] == CFG
    assert seen[-1] is None and all(cfg is None for cfg in seen[1:])


def test_text_ingest_scope_segment_uses_actor_key(client, conn, vault, member, monkeypatch):
    from app.services import scope, text_ingest

    llm_keys.upsert(conn, member.user_id, CFG["base_url"], CFG["api_key"], CFG["model"])
    conn.commit()
    seen: list = []

    def fake_relevance(text, title=""):
        seen.append(llm.current_override())
        return {"relevant": True, "reason": "", "usage": None}

    monkeypatch.setattr(scope, "check_relevance", fake_relevance)
    text_ingest.ingest_message(conn, member.session_id, member.user_id, "张三")
    assert seen == [CFG]
    assert llm.current_override() is None


def test_web_ingest_scope_segment_uses_actor_key(client, conn, vault, member, monkeypatch):
    from app.services import scope, web_ingest

    llm_keys.upsert(conn, member.user_id, CFG["base_url"], CFG["api_key"], CFG["model"])
    conn.commit()
    seen: list = []

    def fake_relevance(text, title=""):
        seen.append(llm.current_override())
        return {"relevant": True, "reason": "", "usage": None}

    monkeypatch.setattr(scope, "check_relevance", fake_relevance)
    monkeypatch.setattr(
        web_ingest, "fetch_page",
        lambda url: {"title": "一个网页", "text": "网页正文", "url": url},
    )
    web_ingest.ingest_url(conn, "https://example.com/post", member.user_id, "张三")
    assert seen == [CFG]
    assert llm.current_override() is None
