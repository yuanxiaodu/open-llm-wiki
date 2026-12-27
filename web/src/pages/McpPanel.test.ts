// MCP 接入面板的源码钉子（与 wiki-ui.test.ts、members 那组同一路数：没有 jsdom，
// 也不为一个测试引依赖）。纯函数那一面在 mcp.test.ts 真跑断言；这里钉"跑不起来
// 但承重"的形状：嵌进管理页「MCP 接入」Tab（tabpanel 保留 id=mcp 锚点）、/mcp 重定向、
// 三个接口的用法、接入指令面板（常驻指令预览/一键复制指令/可发送给/仅复制令牌）、
// 吊销二次确认、管理员才打 /api/members。
import { describe, expect, it } from "vitest";

import APP from "../App.tsx?raw";
import APPSHELL from "../components/AppShell.tsx?raw";
import MCP from "../mcp.ts?raw";
import MCP_PANEL from "./McpPanel.tsx?raw";
import MEMBERS_PAGE from "./MembersPage.tsx?raw";

describe("路由与导航：MCP 接入收进管理模块（基础四模块 对话/wiki/日志/管理）", () => {
  it("/mcp 重定向到 /members#mcp（旧链接可用），不再渲染独立 MCP 页", () => {
    expect(APP).toContain('path="mcp"');
    expect(APP).toContain('<Navigate to="/members#mcp" replace />');
    expect(APP).not.toContain("McpPage");
    expect(APP).not.toContain("<McpPanel");
  });

  it("侧栏核心导航没有独立的「MCP 接入」项", () => {
    expect(APPSHELL).not.toContain('to: "/mcp"');
    expect(APPSHELL).not.toContain('label: "MCP 接入"');
    expect(APPSHELL).not.toContain('key: "mcp"');
  });

  it("管理页「MCP 接入」Tab 渲染 McpPanel，tabpanel 容器保留 id=mcp 锚点", () => {
    expect(MEMBERS_PAGE).toContain('import { McpPanel } from "./McpPanel.tsx";');
    expect(MEMBERS_PAGE).toContain("<McpPanel />");
    expect(MEMBERS_PAGE).toContain('{ key: "mcp", label: "MCP 接入", panelId: "mcp" }');
    expect(MEMBERS_PAGE).toContain('{tab === "mcp" && <McpPanel />}');
  });

  it("落 /members#mcp 激活 MCP Tab（深链替代旧的 scrollIntoView）", () => {
    expect(MEMBERS_PAGE).toContain("useLocation()");
    expect(MEMBERS_PAGE).toContain('hash === "#mcp"');
    expect(MEMBERS_PAGE).toContain('setTab("mcp")');
    expect(MEMBERS_PAGE).not.toContain("scrollIntoView");
  });

  it("面板没有独立页外壳：无 paper-page/h1，子块标题降为 h3", () => {
    expect(MCP_PANEL).not.toContain("paper-page");
    expect(MCP_PANEL).not.toContain("<h1");
    expect(MCP_PANEL).toContain("<h3");
    expect(MCP_PANEL).toContain('id="mcp-tokens-title"');
  });

  it("文案是管理员口径：管理员签发/管理令牌，不再讲成员自助", () => {
    expect(MCP_PANEL).toContain("归属用户");
    expect(MCP_PANEL).toContain("管理员专属");
    expect(MCP_PANEL).not.toContain("成员自助");
    expect(MCP_PANEL).not.toContain("所有登录用户");
    expect(MCP_PANEL).not.toContain("我的令牌");
  });
});

describe("三个接口的用法（契约：app/routers/api/tokens.py）", () => {
  it("列表走 loadMcpTokens（GET /api/tokens + 归一化），不自己 fetch", () => {
    expect(MCP_PANEL).toContain("loadMcpTokens()");
    expect(MCP).toContain('apiGet<unknown>("/api/tokens")');
    expect(MCP_PANEL).not.toContain("fetch(");
  });

  it("签发是 JSON POST /api/tokens；给自己不传 user_id，给他人管理员才传", () => {
    expect(MCP_PANEL).toContain('apiPost<unknown>("/api/tokens", body)');
    expect(MCP_PANEL).toContain("if (target !== null && target !== meId) body.user_id = target;");
    expect(MCP_PANEL).toContain("if (!isAdmin) return null;");
  });

  it("吊销是 DELETE /api/tokens/{id}", () => {
    expect(MCP_PANEL).toContain("apiDelete<{ ok: boolean }>(`/api/tokens/${revokeTarget.id}`)");
  });

  it("用户下拉走现成的 /api/members，且只有管理员才打；没有新造后端接口", () => {
    expect(MCP_PANEL).toContain('apiGet<unknown>("/api/members")');
    expect(MCP_PANEL).toContain("if (!isAdmin) return;");
    // 除 /api/tokens* 与 /api/members 外不碰别的接口
    expect(MCP_PANEL).not.toContain("/api/wiki/sync");
    expect(MCP_PANEL).not.toContain("/api/admin/");
  });
});

describe("一次性原文与二次确认（与邀请链接同一条纪律）", () => {
  it("签发成功摆一次性面板：原文 + 复制 + 「只显示这一次」", () => {
    expect(MCP_PANEL).toContain("token-panel");
    expect(MCP_PANEL).toContain("<CopyButton");
    expect(MCP_PANEL).toContain("只显示这一次");
    expect(MCP_PANEL).toContain("normalizeCreatedToken");
    // 坏响应（没有原文）不摆面板
    expect(MCP_PANEL).toContain("if (got === null) throw");
  });

  it("指令预览常驻（Bearer 占位符）+ 可发送给常见智能体", () => {
    expect(MCP_PANEL).toContain("指令预览");
    expect(MCP_PANEL).toContain("mcp-kit-preview");
    // 常驻预览用占位符，不含任何真令牌
    expect(MCP_PANEL).toContain('agentConnectionKit(url, "<令牌>", serverName)');
    // 可发送给：常见智能体芯片
    expect(MCP_PANEL).toContain("可发送给");
    for (const n of ["DSH", "Claude Code", "Cursor", "Codex", "Qoder"]) {
      expect(MCP_PANEL).toContain(`"${n}"`);
    }
    expect(MCP).toContain("export function agentConnectionKit");
  });

  it("签发后一次性面板：一键复制指令填入真令牌（主按钮）", () => {
    expect(MCP_PANEL).toContain("agentConnectionKit(url, panel.token, serverName)");
    expect(MCP_PANEL).toContain('label="一键复制指令"');
    expect(MCP_PANEL).toMatch(
      /label="一键复制指令"\s*className="btn pri"/,
    );
    expect(MCP_PANEL).toContain("指令含令牌原文，只显示这一次");
  });

  it("服务名来自站点配置（app.toml [mcp] server_name），不在面板里写死", () => {
    expect(MCP_PANEL).toContain('import { useSiteConfig } from "../site.ts";');
    expect(MCP_PANEL).toContain("useSiteConfig().mcp_server_name");
    expect(MCP_PANEL).not.toContain('"pmwiki"');
    expect(MCP_PANEL).not.toContain('"pm-wiki"');
  });

  it("次按钮「仅复制令牌」功能不变；一次性纪律保留", () => {
    const kit = MCP_PANEL.indexOf('label="一键复制指令"');
    const tokenOnly = MCP_PANEL.indexOf('label="仅复制令牌"');
    expect(kit).toBeGreaterThan(-1);
    expect(tokenOnly).toBeGreaterThan(kit);
    expect(MCP_PANEL).toContain('<CopyButton text={panel.token} label="仅复制令牌"');
    expect(MCP_PANEL).not.toContain('label="复制令牌"');
    expect(MCP_PANEL).toContain("只显示这一次");
  });

  it("手动配置退场：无折叠区、无复制地址/复制配置按钮", () => {
    expect(MCP_PANEL).not.toContain("mcp-manual");
    expect(MCP_PANEL).not.toContain('label="复制地址"');
    expect(MCP_PANEL).not.toContain('label="复制配置"');
    expect(MCP_PANEL).not.toContain("mcpConfigJson");
    expect(MCP_PANEL).toContain("mcpUrl(originOf())");
  });

  it("吊销走 Modal 二次确认（danger），busy 时不许半截关掉", () => {
    expect(MCP_PANEL).toContain("<Modal");
    expect(MCP_PANEL).toContain('confirmLabel="吊销"');
    expect(MCP_PANEL).toContain("danger");
    expect(MCP_PANEL).toContain("吊销后这张令牌立刻失效");
    expect(MCP_PANEL).toContain("if (busy) return;");
  });

  it("错误一律后端人话（errText），401 交给 apiGet 整页跳登录", () => {
    expect(MCP_PANEL).toContain("errText(e, ");
    expect(MCP_PANEL).toContain("e.status === 401");
    // 管理员闸在 MembersPage 页面层：面板不自带整页拦截
    expect(MCP_PANEL).not.toContain("只有管理员能看这一块");
    expect(MEMBERS_PAGE).toContain("只有管理员能看这一块");
  });
});
