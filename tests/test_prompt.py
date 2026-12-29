"""技能（系统提示词）的契约测试：本项目是"一个智能体 + 一份技能"，不是 skill 库。

这些断言钉的是"技能与 harness 不许各说各话"：

1. 技能文件里的 `tools:` 清单必须与 `tools.WIKI_TOOLS` **完全一致**——任何一边加了
   工具忘了另一边，模型要么看不见工具、要么看见不存在的工具。
2. 硬规则必须还在（逐字引注、真实 slug/标题、base_commit、lint 修到 0）。
3. 不给隐私条款留口子（裁定 5：全站语料可见，判据只有"逐字对得上"）。
4. BASE_STYLE 就是技能正文，frontmatter 不喂给模型（版本号不该出现在指令里）。
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

import pytest

from app.agent import prompt
from app.agent.tools import TOOL_NAMES, WIKI_TOOLS


def test_skill_is_the_bound_file_not_a_runtime_skill_library():
    """技能从 app/agent/skill/llm-wiki.md 构建期装配；没有运行时加载这一层。"""
    assert prompt.SKILL_PATH == Path(prompt.__file__).parent / "skill" / "llm-wiki.md"
    assert prompt.SKILL_PATH.is_file()
    raw = prompt.SKILL_PATH.read_text(encoding="utf-8")
    assert raw.startswith("---\n")
    assert prompt.SKILL_VERSION == "2.1.0"
    assert prompt.SKILL_BODY
    # frontmatter 不进 BASE_STYLE：模型不该看到 version/tools 这些元数据行。
    assert "version:" not in prompt.BASE_STYLE
    assert "scope:" not in prompt.BASE_STYLE
    assert prompt.BASE_STYLE == prompt.SKILL_BODY


def test_skill_is_a_dsh_2_1_0_adapter():
    """上游是 DSH 原版 llm-wiki 2.1.0，服务端只是工具层适配，不再引用 Hermes 版本。"""
    raw = prompt.SKILL_PATH.read_text(encoding="utf-8")
    assert "DSH 原版 `llm-wiki` 2.1.0" in prompt.BASE_STYLE
    assert "Hermes" not in raw
    front = raw.split("---", 2)[1]
    match = re.search(
        r"^upstream:\s*dsh-llm-wiki@(\S+)\s+sha256:([0-9a-f]{64})\s*$",
        front,
        re.MULTILINE,
    )
    assert match, "frontmatter 需要声明 upstream: dsh-llm-wiki@<版本> sha256:<指纹>"
    assert match.group(1) == prompt.SKILL_VERSION
    # 本机有 DSH 技能时核对指纹；服务器/CI 没有 ~/.dsh，跳过。
    dsh_skill = Path.home() / ".dsh" / "skills" / "llm-wiki" / "SKILL.md"
    if not dsh_skill.is_file():
        pytest.skip("本机没有安装 DSH llm-wiki 技能，跳过上游指纹核对")
    digest = hashlib.sha256(dsh_skill.read_bytes()).hexdigest()
    assert digest == match.group(2), (
        "DSH 的 llm-wiki 技能变了（或不是原版）：请对照新版本更新服务端适配技能，"
        "再更新 upstream 指纹。"
    )


def test_skill_tool_inventory_matches_the_harness_exactly():
    """防漂移：技能声明的工具 == WIKI_TOOLS（名字与顺序都比）。"""
    assert [tool.name for tool in WIKI_TOOLS] == list(prompt.SKILL_TOOLS)
    assert set(prompt.SKILL_TOOLS) == set(TOOL_NAMES)
    # 每个工具在正文里都要出现一次，模型才知道什么时候用它。
    for name in TOOL_NAMES:
        assert name in prompt.BASE_STYLE, name


def test_skill_keeps_the_hard_rules():
    """安全与正确性的底线，压缩措辞可以，删掉不行。"""
    text = prompt.BASE_STYLE
    # 对齐原版 LLM-wiki：来源是页级 sources，不要求句子级引注。
    assert "sources" in text
    assert "不要写句子级引注" in text
    assert "citations" not in text
    # slug：服务端发，不许凭印象造；目标页还没建时用标题链接（本次修复的工序）。
    assert "不能凭印象造" in text
    assert "[[页面标题]]" in text
    # 改页的并发保护。
    assert "base_commit" in text and "并发保护" in text
    # 收尾：lint 有 error 修到 0；修不掉要如实说"还剩 N 处"（系统记待修）。
    assert "lint()" in text and "error" in text and "还剩 N 处" in text
    # 本轮材料一轮内吸收完：批量建页，别一页一轮（MAX_TURNS 预算的教训）。
    assert "同一轮" in text
    # 执行纪律（2026-10-30 会话 27 的反复请示 + 假合并之后加的硬规则）。
    assert "执行纪律" in text
    assert "直接调工具开工" in text
    assert "不许把没做的说成做了" in text
    assert "本轮未改动" in text
    assert "list_wiki() 获取目录" in text
    # P0 协议（2026-10-30 体检）：标题链接必须归一化、每页 ≥2 出链、entity 判定。
    assert "必须改回 `[[slug]]`" in text
    assert "每页至少 2 个出链" in text
    assert "entity 只给真实体" in text
    assert "confidence" in text
    assert "摄入覆盖率" in text and "source_coverage" in text
    # 预算意识（会话 28：7 轮全花在定位上，wrap-up 说"再调一次 write_page 即可"）。
    assert "预算意识" in text
    assert "普通轮次最多 30 次模型调用" in text
    assert "查询结果是否沉淀由你自己判断" in text
    assert "写页优先于凑清单" in text
    assert "SCHEMA.md" in text and "index.md" in text and "log.md" in text
    # 2026-12-26（B 方案）：本地 vault 双写退役，外部客户端经 MCP 委托，不直接写页。
    assert "外部客户端（MCP 委托）" in text
    assert "不直接写页" in text
    assert "origin='mcp'" in text
    # 领域相关性审核（2026-12-29）：无关提问提示+引导、域外不沉淀、不绕摄入闸。
    assert "领域范围" in text
    assert "与领域无关" in text
    assert "永不沉淀" in text
    assert "绕过摄入闸" in text


def test_skill_never_reintroduces_private_chat_isolation():
    """裁定 5 / R-S5-5：语料没有私聊隔离，提示词里不许出现"私聊"。"""
    assert "私聊" not in prompt.BASE_STYLE
