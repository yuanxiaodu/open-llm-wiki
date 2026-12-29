// MCP 接入（`/api/tokens*`）的形状与纯函数：令牌列表归一化、MCP 地址 / 客户端配置
// 示例拼接、状态与时间人话、名称校验。
//
// 后端契约（app/routers/api/tokens.py + services/api_tokens.py，B 方案）：
//   GET    /api/tokens        → {tokens:[{id,user_id,user_name,name,created_at,last_used_at,revoked_at}]}
//                               管理员看全部，成员只看自己的；不含原文/哈希。
//   POST   /api/tokens        {name,user_id?} → {id,name,token,created_at}
//                               token 原文只出现这一次（库里只存 sha256）；
//                               成员只能给自己签，管理员可传 user_id 给他人签。
//   DELETE /api/tokens/{id}   → {ok:true,id}（自己的或管理员）。
//
// 与 members.ts 同一条纪律：这里只放"归一化 + 人话 + 拼接"，写操作留给页面。
// 读路径 loadMcpTokens 是 apiGet + 归一化的薄壳（site.ts 的 loadSiteConfig 同一路数），
// 页面与测试共用这一份，不各抄一遍。

import { apiGet } from "./api.ts";
import { DEFAULT_MCP_SERVER_NAME } from "./site.ts";
import { formatStamp } from "./wiki.ts";

/** GET /api/tokens 的一项（api_tokens 表行 + JOIN users 的归属者名字）。 */
export interface ApiToken {
  id: number;
  user_id: number;
  user_name: string;
  name: string;
  created_at: string;
  /** 最近一次经 MCP 用上这张令牌的时间；null = 还没用过。 */
  last_used_at: string | null;
  /** 非 null = 已吊销（软删，审计留痕）。 */
  revoked_at: string | null;
}

/** POST /api/tokens 的响应：token 原文只在这一次响应里出现。 */
export interface CreatedToken {
  id: number;
  name: string;
  token: string;
  created_at: string;
}

/** 名称上限：与后端 services/api_tokens.py 的 NAME_MAX 同值。 */
export const TOKEN_NAME_MAX = 60;

function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 令牌列表归一化：剔掉没有 id 的坏行，缺字段给兜底（与 normalizeMembers 同口径）。 */
export function normalizeTokens(raw: unknown): ApiToken[] {
  const r = obj(raw);
  const list = Array.isArray(r.tokens) ? (r.tokens as unknown[]) : [];
  const out: ApiToken[] = [];
  for (const item of list) {
    const t = obj(item);
    const id = num(t.id);
    if (id <= 0) continue;
    out.push({
      id,
      user_id: num(t.user_id),
      user_name: str(t.user_name) || "（没有名字）",
      name: str(t.name) || "MCP 客户端",
      created_at: str(t.created_at),
      last_used_at: strOrNull(t.last_used_at),
      revoked_at: strOrNull(t.revoked_at),
    });
  }
  return out;
}

/** 签发响应归一化：没有 id 或原文就视为坏响应（null），页面不摆一个空令牌面板。 */
export function normalizeCreatedToken(raw: unknown): CreatedToken | null {
  const r = obj(raw);
  const id = num(r.id);
  const token = str(r.token);
  if (id <= 0 || token === "") return null;
  return {
    id,
    name: str(r.name) || "MCP 客户端",
    token,
    created_at: str(r.created_at),
  };
}

/** 拉一次令牌列表（管理员拿到全部，成员拿到自己的——过滤在后端，前端不猜）。 */
export async function loadMcpTokens(scope?: "own"): Promise<ApiToken[]> {
  // scope=own：管理员也只看自己的（个人设置页）；默认管理员全量、成员自己。
  const query = scope === "own" ? "?scope=own" : "";
  return normalizeTokens(await apiGet<unknown>(`/api/tokens${query}`));
}

/** MCP 接入地址 = 站点 origin + /mcp（origin 末尾的 / 去掉，避免双斜杠）。 */
export function mcpUrl(origin: string): string {
  const base = (origin ?? "").trim().replace(/\/+$/, "");
  return `${base}/mcp`;
}

/**
 * DSH / Claude 通用的客户端配置示例（streamable HTTP + Bearer）。
 * `<令牌>` 是占位符：原文只在签发时出现一次，配置里要人自己替换。
 * serverName 来自站点配置（app.toml [mcp] server_name），不写死品牌。
 */
export function mcpConfigJson(url: string, serverName: string = DEFAULT_MCP_SERVER_NAME): string {
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: {
          type: "streamable-http",
          url,
          headers: { Authorization: "Bearer <令牌>" },
        },
      },
    },
    null,
    2,
  );
}

/**
 * 一键接入指令：通用自述式——介绍服务本身 + 连接参数 + 使用规矩，由智能体按自己
 * 客户端的 MCP 配置方式自行接入（不逐客户端举例）。粘进任何智能体即可。
 * 与令牌原文同纪律：只在签发时出现这一次。
 * serverName 来自站点配置：配置键、标题与工具前缀示例都跟着它走。
 */
export function agentConnectionKit(
  url: string,
  token: string,
  serverName: string = DEFAULT_MCP_SERVER_NAME,
): string {
  const uploadUrl = url.replace(/\/mcp$/, "/api/uploads");
  const auth = `Bearer ${token}`;
  const config = JSON.stringify(
    {
      mcpServers: {
        [serverName]: { type: "streamable-http", url, headers: { Authorization: auth } },
      },
    },
    null, 2,
  );
  return [
    `# ${serverName} 知识库服务 · 本地 Agent 接入指南`,
    "",
    "请按照以下步骤把本 MCP 服务配置给本地 Agent 使用，并遵守其中的使用规矩。",
    "（本指令含令牌原文，只显示这一次，请妥善保存。）",
    "",
    "## 关于本服务",
    "这是一座服务器端 LLM-wiki 知识库（Karpathy LLM Wiki 约定：SCHEMA.md / index.md /",
    "log.md + 类型目录 + wikilink + 页级 sources），由服务端智能体统一维护。",
    "服务器是唯一事实源；不要读写任何本地 wiki 镜像。你的角色：理解用户意图、",
    "读取核对、发起摄入与委托、汇报结果——知识编译由服务端完成，你不直接写页。",
    "",
    "## 连接参数",
    "- 类型：HTTP Streamable（MCP streamable HTTP）",
    `- 地址：${url}`,
    `- 请求头：Authorization: ${auth}`,
    "",
    "把本 MCP 服务器写入你所在客户端的本地配置（请识别你客户端的准确配置位置与格式，",
    "下面是常见的 mcpServers 格式，供参考）：",
    "```json",
    config,
    "```",
    `配置后重启/重连。工具名带你的客户端 MCP 前缀（如 mcp__${serverName}__guide）；`,
    "下文用裸名指代。只有 shell 的 agent 可直接用 JSON-RPC 调 tools/list 验证连通。",
    "",
    "## 配置范围（推荐项目级）",
    "推荐只在需要本服务的项目里启用：客户端支持按需加载时配成按需（工具默认不进",
    "工具列表，由项目指令引导加载，如 DSH 的 toolLoading: on-demand）；支持项目级",
    "配置时写项目级；只有全局配置时才全局，并仅在相关项目语境使用。",
    "",
    "## 使用规矩",
    "- 工具若不在你的工具列表（按需加载模式），先加载本服务工具（如",
    `  mcp__${serverName}__load_tools）。任务开场先调 guide，拿领域约定与库现状。`,
    "- 查：search 定位 → read 读全文；回答引用页面 path。",
    "- 任何写入（摄入/建页/改页/合并/治理/沉淀查询结果）一律用 wiki_task(instruction)",
    "  委托服务端 agent 执行；续话传 task_id。客户端没有写页工具，不要尝试自己写页。",
    "- 网页链接 → ingest_url(url)（服务端自动起编译任务）；深度研究批量摄入来源时传",
    "  compile=false 只归档，最后用一次 wiki_task 统一编译。",
    "- 综述报告存 .md 上传，性质是二手线索；一手来源要单独摄入，编译以一手 raw 为据。",
    "- 本地文件（PDF/Office/文本）先上传拿 upload_id：",
    "```bash",
    `curl -H "Authorization: ${auth}" -F "file=@/路径/文件.pdf" ${uploadUrl}`,
    "```",
    "  长文档 → ingest_document(upload_id)；短材料 → wiki_task(\"把 upload/N 摄入知识库：读 raw、查重、建/改页、lint\")。",
    "- 任务是分钟级：每隔 20–30 秒用 task_status(task_id) 查一次（running/done/failed），",
    "  不要密集轮询；长文档用 read(\"jobs/N\") 看质量报告、read(\"jobs/N/candidates\") 看待审候选。",
    "- 权限随令牌所属账号：摄入/写类委托被拒时如实说明，不要反复重试。",
    "",
  ].join("\n");
}

/** 令牌状态：吊销时间戳非空就是「已吊销」（与 memberStatus 同一条判据）。 */
export function tokenStatus(token: Pick<ApiToken, "revoked_at">): {
  label: string;
  revoked: boolean;
} {
  return token.revoked_at !== null
    ? { label: "已吊销", revoked: true }
    : { label: "有效", revoked: false };
}

/** 创建时间人话（坏时间由 formatStamp 给空串，这里兜底「未知」）。 */
export function tokenCreatedLabel(token: Pick<ApiToken, "created_at">): string {
  const stamp = formatStamp(token.created_at);
  return stamp === "" ? "未知" : stamp;
}

/** 最近使用人话：没用过就说「还没用过」，不摆一个空串。 */
export function tokenLastUsedLabel(token: Pick<ApiToken, "last_used_at">): string {
  const stamp = formatStamp(token.last_used_at);
  return stamp === "" ? "还没用过" : stamp;
}

/** 名称输入是否可提交（去空白后非空且不超长；后端空名会兜底，前端卡得更明白）。 */
export function validTokenName(name: string): boolean {
  const clean = (name ?? "").trim();
  return clean !== "" && clean.length <= TOKEN_NAME_MAX;
}
