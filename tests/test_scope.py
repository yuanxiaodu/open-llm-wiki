"""领域相关性审核（2026-12-29）：领域解析、指令块、相关性分类、用量落账。

模型调用一律 mock：注入口子是 `app.services.scope._call_model`（与
document_ingest 同约定）。领域解析走真配置/真 vault：monkeypatch scope.get_config
换带 [scope] 的配置，或直接写 vault 的 SCHEMA.md。
"""

from __future__ import annotations

import dataclasses

import pytest

from app.services import scope
from app.wiki_config import get_config


def _with_domain(monkeypatch, domain: str, examples=()):
    """把 scope 看到的配置换成带指定领域的版本（其余字段保持真配置）。"""
    config = dataclasses.replace(
        get_config(), scope_domain=domain, scope_examples=tuple(examples),
    )
    monkeypatch.setattr(scope, "get_config", lambda: config)
    return config


def _verdict_stub(monkeypatch, payload, usage=None):
    calls: list[list[dict]] = []

    def fake(messages):
        calls.append(messages)
        return payload, usage

    monkeypatch.setattr(scope, "_call_model", fake)
    return calls


# --- 领域解析：[scope].domain > SCHEMA Domain > 关闭 ----------------------------


def test_domain_prefers_config_over_schema(vault, monkeypatch):
    (vault / "SCHEMA.md").write_text(
        "# Wiki Schema\n\n## Domain\n\nSCHEMA 里的领域。\n\n## Tag Taxonomy\n\n- 概念\n",
        encoding="utf-8",
    )
    _with_domain(monkeypatch, "配置里的领域")
    assert scope.domain_text() == "配置里的领域"


def test_domain_falls_back_to_schema_domain(vault, monkeypatch):
    _with_domain(monkeypatch, "")
    (vault / "SCHEMA.md").write_text(
        "# Wiki Schema\n\n## Domain\n\n产品经理职业知识。\n\n## Tag Taxonomy\n\n- 概念\n",
        encoding="utf-8",
    )
    assert scope.domain_text() == "产品经理职业知识。"


def test_placeholder_schema_domain_means_disabled(vault, monkeypatch):
    """默认骨架的 Domain 是"（待补充…）"占位：视为未填，审核关闭。"""
    _with_domain(monkeypatch, "")
    assert scope.domain_text() == ""


def test_domain_empty_without_schema(monkeypatch):
    _with_domain(monkeypatch, "")
    assert scope.domain_text() == ""


# --- 示例问题：[scope].examples > 欢迎卡 ----------------------------------------


def test_examples_prefer_config(monkeypatch):
    _with_domain(monkeypatch, "某领域", examples=["问题一", "问题二"])
    assert scope.examples() == ("问题一", "问题二")


def test_examples_fall_back_to_welcome_cards(monkeypatch):
    _with_domain(monkeypatch, "某领域")
    samples = scope.examples()
    assert samples  # 默认欢迎卡有 ask/find/digest 示例
    assert "这个知识库主要记录什么？" in samples


# --- 指令块 -------------------------------------------------------------------


def test_instructions_carry_domain_rules_and_examples(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识", examples=["产品经理实习一般做什么？"])
    text = scope.instructions()
    assert text.startswith("【领域范围】")
    assert "产品经理职业知识" in text
    assert "产品经理实习一般做什么？" in text
    assert "不调任何工具" in text
    assert "永不沉淀" in text
    assert "绕过摄入闸" in text
    assert "永远算领域内" in text  # 元问题放行


def test_instructions_empty_when_disabled(monkeypatch):
    _with_domain(monkeypatch, "")
    assert scope.instructions() == ""


# --- 相关性分类 ---------------------------------------------------------------


def test_check_relevance_disabled_never_calls_model(monkeypatch):
    _with_domain(monkeypatch, "")

    def boom(messages):
        raise AssertionError("审核关闭时不该打模型")

    monkeypatch.setattr(scope, "_call_model", boom)
    verdict = scope.check_relevance("任意材料")
    assert verdict == {"relevant": True, "reason": "", "usage": None}


def test_check_relevance_passes_relevant_material(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")
    usage = {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
    calls = _verdict_stub(monkeypatch, {"relevant": True, "reason": "讲产品实习"}, usage)
    verdict = scope.check_relevance("产品经理实习做什么", title="实习指南")
    assert verdict["relevant"] is True
    assert verdict["reason"] == "讲产品实习"
    assert verdict["usage"] == usage
    # 分类提示词带上领域与标题采样
    assert "产品经理职业知识" in calls[0][0]["content"]
    assert "《实习指南》" in calls[0][1]["content"]


def test_check_relevance_rejects_off_domain_material(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")
    _verdict_stub(monkeypatch, {"relevant": False, "reason": "这是国际新闻"})
    verdict = scope.check_relevance("今天美国和古巴的新闻")
    assert verdict["relevant"] is False
    assert verdict["reason"] == "这是国际新闻"


def test_check_relevance_fails_open_on_model_error(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")

    def boom(messages):
        raise RuntimeError("上游炸了")

    monkeypatch.setattr(scope, "_call_model", boom)
    verdict = scope.check_relevance("任意材料")
    assert verdict["relevant"] is True
    assert verdict["reason"] == "相关性审核不可用"


def test_check_relevance_fails_open_on_bad_output(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")
    _verdict_stub(monkeypatch, {"reason": "没有 relevant 字段"})
    verdict = scope.check_relevance("任意材料")
    assert verdict["relevant"] is True
    assert verdict["reason"] == "相关性审核不可用"


def test_check_relevance_samples_head_and_middle_of_long_text(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")
    calls = _verdict_stub(monkeypatch, {"relevant": True, "reason": ""})
    head = "开头内容。" * 500          # 2500 字 > SAMPLE_HEAD
    middle = "中段独特标记XYZ。"
    tail = "结尾内容。" * 3000
    text = head + middle * 2000 + tail  # 远超 LONG_TEXT_THRESHOLD
    scope.check_relevance(text)
    sample = calls[0][1]["content"]
    assert sample.startswith("开头内容。")
    assert "中段独特标记XYZ" in sample
    assert len(sample) < len(text)     # 不是整份塞进去


def test_check_relevance_clips_long_reason(monkeypatch):
    _with_domain(monkeypatch, "产品经理职业知识")
    _verdict_stub(monkeypatch, {"relevant": False, "reason": "长" * 500})
    verdict = scope.check_relevance("材料")
    assert len(verdict["reason"]) <= scope.REASON_MAX


# --- 用量落账 -----------------------------------------------------------------


def test_record_usage_writes_one_scope_ledger_row(conn, member):
    usage = {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
    scope.record_usage(conn, member.user_id, usage)
    row = conn.execute(
        "SELECT kind, user_id, input_tokens, output_tokens, total_tokens"
        " FROM token_usage ORDER BY id DESC LIMIT 1"
    ).fetchone()
    assert (row["kind"], row["user_id"]) == ("scope", member.user_id)
    assert (row["input_tokens"], row["output_tokens"], row["total_tokens"]) == (10, 5, 15)


def test_record_usage_skips_missing_usage(conn, member):
    before = conn.execute("SELECT COUNT(*) FROM token_usage").fetchone()[0]
    scope.record_usage(conn, member.user_id, None)
    assert conn.execute("SELECT COUNT(*) FROM token_usage").fetchone()[0] == before
