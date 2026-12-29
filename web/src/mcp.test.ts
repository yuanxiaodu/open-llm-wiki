// MCP 接入的纯函数与读路径：令牌归一化、地址/配置示例拼接、状态/时间人话、名称校验，
// 以及 loadMcpTokens（stub fetch，不依赖真实网络——site.test.ts 同一路数）。
//
// 承重的几件事：
//   - 配置示例必须是**合法 JSON**且形状就是 DSH/Claude 认的那份（type/url/headers），
//     抄错一个键，客户端就连不上；
//   - 令牌原文只在签发响应里出现一次：normalizeCreatedToken 缺原文给 null，
//     页面不许摆一个空令牌面板假装签发成功；
//   - 错误信封 {"error":人话} 原样透出（api.ts 的纪律），前端不翻译。
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.ts";
import {
  TOKEN_NAME_MAX,
  agentConnectionKit,
  loadMcpTokens,
  mcpConfigJson,
  mcpUrl,
  normalizeCreatedToken,
  normalizeTokens,
  tokenCreatedLabel,
  tokenLastUsedLabel,
  tokenStatus,
  validTokenName,
} from "./mcp.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 一个够 apiGet 用的假响应（不依赖 node 一定有 Response）。 */
function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status: ok ? 200 : status, json: async () => body };
}

function stubFetch(impl: () => Promise<unknown>) {
  const mock = vi.fn(async (_path: string, _init?: unknown) => impl());
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("normalizeTokens：剔掉坏行，缺字段给兜底", () => {
  it("完整行原样；时间戳空串归一成 null", () => {
    const got = normalizeTokens({
      tokens: [
        {
          id: 3,
          user_id: 7,
          user_name: "张三",
          name: "家里 DSH",
          created_at: "2026-12-26T08:00:00+00:00",
          last_used_at: "",
          revoked_at: null,
        },
      ],
    });
    expect(got).toHaveLength(1);
    expect(got[0]).toEqual({
      id: 3,
      user_id: 7,
      user_name: "张三",
      name: "家里 DSH",
      created_at: "2026-12-26T08:00:00+00:00",
      last_used_at: null,
      revoked_at: null,
    });
  });

  it("没有 id 的行丢掉；缺名字/归属给兜底，不显示 undefined", () => {
    const got = normalizeTokens({
      tokens: [{ id: 1 }, {}, { id: 0, name: "坏行" }, { id: 2, name: "", user_name: "" }],
    });
    expect(got.map((t) => t.id)).toEqual([1, 2]);
    expect(got[0]!.name).toBe("MCP 客户端");
    expect(got[0]!.user_name).toBe("（没有名字）");
    expect(got[1]!.name).toBe("MCP 客户端");
  });

  it("非对象/没有 tokens 数组 → 空表", () => {
    expect(normalizeTokens(null)).toEqual([]);
    expect(normalizeTokens({})).toEqual([]);
    expect(normalizeTokens({ tokens: "不是数组" })).toEqual([]);
  });
});

describe("normalizeCreatedToken：原文缺了就是坏响应", () => {
  it("完整响应原样透出（token 只此一次）", () => {
    const got = normalizeCreatedToken({
      id: 5,
      name: "家里 DSH",
      token: "pmw_abc",
      created_at: "2026-12-26T08:00:00+00:00",
    });
    expect(got).toEqual({
      id: 5,
      name: "家里 DSH",
      token: "pmw_abc",
      created_at: "2026-12-26T08:00:00+00:00",
    });
  });

  it("缺原文/缺 id → null（不摆空面板假装成功）", () => {
    expect(normalizeCreatedToken({ id: 5, name: "x" })).toBeNull();
    expect(normalizeCreatedToken({ token: "pmw_abc" })).toBeNull();
    expect(normalizeCreatedToken(null)).toBeNull();
  });
});

describe("mcpUrl：站点 origin + /mcp", () => {
  it("拼地址，origin 末尾斜杠去掉", () => {
    expect(mcpUrl("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000/mcp");
    expect(mcpUrl("https://site.test/")).toBe("https://site.test/mcp");
    expect(mcpUrl("")).toBe("/mcp");
  });
});

describe("mcpConfigJson：DSH/Claude 通用配置示例", () => {
  it("是合法 JSON，形状就是 streamable-http + Bearer 那份", () => {
    const url = "https://site.test/mcp";
    const parsed = JSON.parse(mcpConfigJson(url)) as {
      mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>;
    };
    const server = parsed.mcpServers["wiki"];
    expect(server).toBeDefined();
    expect(server!.type).toBe("streamable-http");
    expect(server!.url).toBe(url);
    expect(server!.headers.Authorization).toBe("Bearer <令牌>");
  });

  it("配置键跟 serverName 走（app.toml [mcp] server_name），不写死品牌", () => {
    const url = "https://site.test/mcp";
    const parsed = JSON.parse(mcpConfigJson(url, "pmwiki")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(parsed.mcpServers["pmwiki"]).toBeDefined();
    expect(parsed.mcpServers["wiki"]).toBeUndefined();
  });
});

describe("人话与判据", () => {
  it("tokenStatus：吊销时间戳非空就是已吊销", () => {
    expect(tokenStatus({ revoked_at: null })).toEqual({ label: "有效", revoked: false });
    expect(tokenStatus({ revoked_at: "2026-12-26T09:00:00+00:00" })).toEqual({
      label: "已吊销",
      revoked: true,
    });
  });

  it("最近使用：null/坏时间 → 还没用过；创建时间坏值 → 未知", () => {
    expect(tokenLastUsedLabel({ last_used_at: null })).toBe("还没用过");
    expect(tokenLastUsedLabel({ last_used_at: "不是时间" })).toBe("还没用过");
    expect(tokenLastUsedLabel({ last_used_at: "2026-12-26T08:00:00+00:00" })).not.toBe("还没用过");
    expect(tokenCreatedLabel({ created_at: "" })).toBe("未知");
    expect(tokenCreatedLabel({ created_at: "2026-12-26T08:00:00+00:00" })).not.toBe("未知");
  });

  it("validTokenName：去空白后非空且 ≤60（与后端 NAME_MAX 同值）", () => {
    expect(TOKEN_NAME_MAX).toBe(60);
    expect(validTokenName("家里 DSH")).toBe(true);
    expect(validTokenName("  ")).toBe(false);
    expect(validTokenName("")).toBe(false);
    expect(validTokenName("a".repeat(TOKEN_NAME_MAX))).toBe(true);
    expect(validTokenName("a".repeat(TOKEN_NAME_MAX + 1))).toBe(false);
  });
});

describe("loadMcpTokens：GET /api/tokens + 归一化（stub fetch）", () => {
  it("成功：打的是 /api/tokens，坏行被剔掉", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse({ tokens: [{ id: 1, name: "x" }, { name: "没有 id" }] }),
    );
    const got = await loadMcpTokens();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/tokens");
    expect(got.map((t) => t.id)).toEqual([1]);
  });

  it("scope=own：query 带上（个人设置页管理员也只看自己的）", async () => {
    const fetchMock = stubFetch(async () => jsonResponse({ tokens: [] }));
    await loadMcpTokens("own");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/tokens?scope=own");
  });

  it("非 2xx：后端 {\"error\":人话} 原样抛 ApiError，不翻译", async () => {
    stubFetch(async () => jsonResponse({ error: "只能管理自己的令牌" }, false, 403));
    await expect(loadMcpTokens()).rejects.toMatchObject({
      name: "ApiError",
      message: "只能管理自己的令牌",
      status: 403,
    });
  });

  it("网络层抛错 → ApiError「连不上服务器」（api.ts 的兜底）", async () => {
    stubFetch(async () => {
      throw new Error("断网");
    });
    const e = await loadMcpTokens().catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe("连不上服务器");
  });
});

describe("一键接入指令（通用自述式，粘给任何智能体）", () => {
  const url = "https://pm.example.com/mcp";
  const token = "pmw_TESTTOKEN_0123456789";
  const kit = agentConnectionKit(url, token);

  it("含连接参数：类型/地址/令牌原文逐字在内，不留占位符", () => {
    expect(kit).toContain("HTTP Streamable");
    expect(kit).toContain(url);
    expect(kit).toContain(`Bearer ${token}`);
    expect(kit).not.toContain("<令牌>");
  });

  it("通用自述：介绍服务 + 参考配置，不逐客户端举例", () => {
    expect(kit).toContain("关于本服务");
    expect(kit).toContain("LLM-wiki");
    expect(kit).toContain("识别你客户端的准确配置位置");
    expect(kit).toContain('"mcpServers"');
    expect(kit).toContain('"streamable-http"');
    // 逐客户端举例退场：指令聚焦介绍自己，配置由各智能体自行完成
    expect(kit).not.toContain("claude mcp add");
    expect(kit).not.toContain("cordis.patch.yml");
    expect(kit).not.toContain("npx mcp-remote");
    expect(kit).not.toContain("~/.cursor");
  });

  it("使用规矩在内：guide 开场、wiki_task 委托、task_status 轮询、不自己写页", () => {
    expect(kit).toContain("guide");
    expect(kit).toContain("wiki_task");
    expect(kit).toContain("task_status");
    expect(kit).toContain("ingest_document");
    expect(kit).toContain("不要尝试自己写页");
    expect(kit).toContain("唯一事实源");
  });

  it("项目级引导与按需加载步骤在内（通用表述，不逐客户端举例）", () => {
    expect(kit).toContain("配置范围（推荐项目级）");
    expect(kit).toContain("toolLoading: on-demand");
    expect(kit).toContain("mcp__wiki__load_tools");
    expect(kit).not.toContain("cordis.patch.yml");
  });

  it("服务名跟 serverName 走：标题/配置键/工具前缀示例都换（fork 改配置即还原品牌）", () => {
    const branded = agentConnectionKit(url, token, "pmwiki");
    expect(branded).toContain("# pmwiki 知识库服务 · 本地 Agent 接入指南");
    expect(branded).toContain('"pmwiki"');
    expect(branded).toContain("mcp__pmwiki__guide");
    expect(branded).toContain("mcp__pmwiki__load_tools");
    expect(branded).not.toContain("mcp__wiki__");
  });

  it("上传配方：地址由 MCP 地址推出 /api/uploads，令牌逐字在内", () => {
    expect(kit).toContain("https://pm.example.com/api/uploads");
    expect(kit).toContain('-F "file=@/路径/文件.pdf"');
  });

  it("占位符版（常驻预览）：Bearer <令牌> 逐处占位，不含真令牌形状", () => {
    const preview = agentConnectionKit(url, "<令牌>");
    expect(preview).toContain("Bearer <令牌>");
    expect(preview).toContain('"Authorization": "Bearer <令牌>"');
    expect(preview).not.toContain(token);
  });
});
