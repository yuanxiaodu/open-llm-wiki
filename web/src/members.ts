// 成员管理（`/api/members*`）与站点设置（`/api/admin/settings`）的形状与纯函数：
// 成员表、邀请链接、站点开关、停用/改名/权限规则。
//
// 后端返回的是 users/invites 表行（去掉 password_hash）。这里只做"归一化 + 人话 +
// 链接拼接 + 按钮显隐判据"，写操作留给页面（FormData/JSON 的差别在页面那头更清楚）。

import { formatStamp } from "./wiki.ts";

export interface Member {
  id: number;
  name: string;
  phone: string;
  role: string;
  created_at: string;
  last_login_at: string | null;
  /** 非 null = 已停用（后端删人其实是打这个时间戳）。 */
  deactivated_at: string | null;
  /**
   * 能不能建设 wiki（摄入材料 + 建/改/删页）。管理员恒 true（后端已折算）；
   * 旧数据没有这一列时按 true 兜底——迁移前所有成员本来都能建设。
   */
  can_build_wiki: boolean;
  /** MCP 接入权限（2026-12-29）；旧数据缺列按 true 兜底（与建设权限同口径）。 */
  can_use_mcp: boolean;
  /** Token 额度；null=无限（管理员恒 null）。旧数据缺列按 null 兜底。 */
  token_quota: number | null;
  /** 终身累计已用 token；旧数据缺列按 0 兜底。 */
  tokens_used: number;
  /** 配置了自定义模型 Key（2026-12-29）；true 时后端把 token_quota 折算为 null。旧数据缺列按 false。 */
  custom_llm_key: boolean;
  /** 被收回的插件 id（整组替换语义）；空数组=全部可见。旧数据缺列按 [] 兜底。 */
  denied_plugins: string[];
}

export interface Invite {
  id: number;
  name: string;
  token: string;
  /** register（开新号）| reset（给已有账号换密码）。两种都是一次性。 */
  purpose: string;
  /** reset 链接绑定的账号；register 链接为 null。 */
  user_id: number | null;
  used_count: number;
  first_opened_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface MembersData {
  users: Member[];
  invites: Invite[];
}

/** 站点设置：对话可见范围。all = 全员可见（默认），own = 成员只看自己的。 */
export type ChatVisibility = "all" | "own";

export interface SiteSettings {
  chat_visibility: ChatVisibility;
}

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

/**
 * 布尔列归一化：后端给 0/1（SQLite）或 true/false（已经归一过的 JSON）。
 * 缺列/认不出时走 `fallback`——建设权限缺省 true（迁移前人人能建设），
 * 其它判据请显式传 false（"已作废"这类判断不能拿缺省当 true）。
 */
function bool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === "1") return true;
  if (v === 0 || v === "0") return false;
  return fallback;
}

/** 可空数值列：只认有限数字，其余（缺列/null/写坏）一律 null（额度缺省=无限）。 */
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** 字符串数组列：缺列/不是数组 → []；数组里的非字符串成员丢掉。 */
function strList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((item): item is string => typeof item === "string");
}

export function normalizeMembers(raw: unknown): MembersData {
  const r = obj(raw);
  const usersRaw = Array.isArray(r.users) ? (r.users as unknown[]) : [];
  const invitesRaw = Array.isArray(r.invites) ? (r.invites as unknown[]) : [];
  const users: Member[] = [];
  for (const item of usersRaw) {
    const u = obj(item);
    const id = num(u.id);
    if (id <= 0) continue;
    users.push({
      id,
      name: str(u.name) || "（没有名字）",
      phone: str(u.phone),
      role: str(u.role) || "member",
      created_at: str(u.created_at),
      last_login_at: strOrNull(u.last_login_at),
      deactivated_at: strOrNull(u.deactivated_at),
      can_build_wiki: bool(u.can_build_wiki, true),
      can_use_mcp: bool(u.can_use_mcp, true),
      token_quota: numOrNull(u.token_quota),
      tokens_used: num(u.tokens_used),
      custom_llm_key: u.custom_llm_key === true,
      denied_plugins: strList(u.denied_plugins),
    });
  }
  const invites: Invite[] = [];
  for (const item of invitesRaw) {
    const inv = obj(item);
    const id = num(inv.id);
    const token = str(inv.token);
    if (id <= 0 || token === "") continue;
    const userId = num(inv.user_id);
    invites.push({
      id,
      name: str(inv.name),
      token,
      purpose: str(inv.purpose),
      user_id: userId > 0 ? userId : null,
      used_count: num(inv.used_count),
      first_opened_at: strOrNull(inv.first_opened_at),
      revoked_at: strOrNull(inv.revoked_at),
      created_at: str(inv.created_at),
    });
  }
  return { users, invites };
}

/**
 * `GET /api/admin/settings` 归一化。只认 all / own，其余（缺字段、旧后端、写坏的值）
 * 一律回退 all——把站点误锁成"每个人只能看自己"比维持旧行为更糟（与后端
 * services/site_settings.py 的读侧口径一致）。
 */
export function normalizeSiteSettings(raw: unknown): SiteSettings {
  const value = str(obj(raw).chat_visibility).trim().toLowerCase();
  return { chat_visibility: value === "own" ? "own" : "all" };
}

/** 邀请/重置链接：origin + "/i/" + token（origin 末尾的 / 去掉，避免双斜杠）。 */
export function inviteUrl(origin: string, token: string): string {
  const base = (origin ?? "").trim().replace(/\/+$/, "");
  const t = (token ?? "").trim();
  return `${base}/i/${t}`;
}

/** 角色人话：admin→管理员，member→成员；认不出的原样。 */
export function roleLabel(role: string | null | undefined): string {
  const r = (role ?? "").trim();
  if (r === "admin") return "管理员";
  if (r === "member") return "成员";
  return r === "" ? "成员" : r;
}

/** 成员状态：停用时间戳非空就是「已停用」。 */
export function memberStatus(member: Pick<Member, "deactivated_at">): {
  label: string;
  off: boolean;
} {
  return member.deactivated_at !== null
    ? { label: "已停用", off: true }
    : { label: "正常", off: false };
}

/**
 * 能不能显示「停用」按钮：只对**别的、还在用的、非管理员**成员显示。
 * 判据与后端 auth.deactivate 一致（管理员与自己都不能停），界面不摆点了必挨骂的按钮。
 */
export function canRemove(
  member: Pick<Member, "id" | "role" | "deactivated_at">,
  meId: number | null,
): boolean {
  if (member.role !== "member") return false;
  if (member.deactivated_at !== null) return false;
  if (meId !== null && member.id === meId) return false;
  return true;
}

/**
 * 邀请用途人话：register → 注册（开新号）；reset → 重置口令（给已有账号换密码）。
 * 认不出的原样显示，不硬翻成"其他"把信息丢掉（与 activity.ts 的 actionLabel 同一条纪律）。
 */
export function invitePurposeLabel(purpose: string | null | undefined): string {
  const p = (purpose ?? "").trim();
  if (p === "") return "邀请";
  if (p === "register") return "注册";
  if (p === "reset") return "重置口令";
  return p;
}

/**
 * 邀请状态人话：已作废 > 已使用（一次性）> 还没用。
 *
 * 2026-10-30 起注册与重置合并成一张表，两种链接都是**一次性**的，所以不再显示
 * "已用 N 次"——N 只可能是 1，那个数字只是把"已经用掉了"说得更绕。
 */
export function inviteState(invite: Pick<Invite, "used_count" | "revoked_at">): string {
  if (invite.revoked_at !== null) return "已作废";
  if (invite.used_count > 0) return "已使用（一次性）";
  return "还没用";
}

/** 邀请列表里"首次点开"那格：没有就「还没点开」。 */
export function openedLabel(invite: Pick<Invite, "first_opened_at">): string {
  const stamp = formatStamp(invite.first_opened_at);
  return stamp === "" ? "还没点开" : stamp;
}

/** 成员加入时间人话（坏时间由 formatStamp 给空串，这里兜底「未知」）。 */
export function joinedLabel(member: Pick<Member, "created_at">): string {
  const stamp = formatStamp(member.created_at);
  return stamp === "" ? "未知" : stamp;
}

/** 改名上限：后端路由不吃长度参数，但姓名栏是人看的，前端卡 60 字与客户端一致。 */
export const MEMBER_NAME_MAX = 60;

/** 姓名输入是否可提交（去空白后非空且不超长）。 */
export function validMemberName(name: string): boolean {
  const clean = (name ?? "").trim();
  return clean !== "" && clean.length <= MEMBER_NAME_MAX;
}

// ---------- Token 额度与模块权限（2026-12-28） ----------

/** 保留一位小数；整数去掉多余的 .0（100 → "100"，不是 "100.0"）。 */
function oneDecimal(n: number): string {
  const s = n.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

/**
 * token 数的人话：≥1_000_000 → "x.xM"，≥1_000 → "x.xK"，否则原数；
 * 一位小数、整数去 .0（100_000_000 → "100M"）。非有限数兜底 0——别把 NaN 摆上屏幕。
 */
export function formatTokens(n: number): string {
  const value = Number.isFinite(n) ? n : 0;
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${oneDecimal(value / 1_000_000)}M`;
  if (abs >= 1_000) return `${oneDecimal(value / 1_000)}K`;
  return oneDecimal(value);
}

/**
 * 成员行「Token 额度」格：已用 X / Y；null 额度=无限。
 * 管理员行（恒「无限」）与停用行（「—」）的措辞由页面自己摆，这里只说额度本身。
 */
export function quotaLabel(member: Pick<Member, "token_quota" | "tokens_used">): string {
  const quota = member.token_quota === null ? "无限" : formatTokens(member.token_quota);
  return `已用 ${formatTokens(member.tokens_used)} / ${quota}`;
}

/**
 * 额度圆环的用量比例（0–1）：null/≤0 额度按满环 1——无限与自定义 Key 都画满环，
 * 配色由调用方定（满环不等于"用尽"）。超用 clamp 到 1，非有限 used 兜底 0，
 * 别把 NaN 画进 SVG。
 */
export function quotaFraction(used: number, quota: number | null): number {
  if (quota === null || quota <= 0) return 1;
  const u = Number.isFinite(used) ? Math.max(0, used) : 0;
  return Math.min(1, u / quota);
}

/**
 * 额度圆环悬浮提示的人话：自定义 Key > 无限 > 剩余/已用。
 * 剩余不为负（超用按 0 说）——「剩余 -5K」只会让人以为账算错了。
 */
export function quotaTipText(m: { tokens_used: number; token_quota: number | null; custom_llm_key?: boolean }): string {
  if (m.custom_llm_key) return "自定义 Key · 不受额度限制";
  if (m.token_quota === null) return "无限额度";
  const remaining = Math.max(0, m.token_quota - m.tokens_used);
  return `剩余 ${formatTokens(remaining)} · 已用 ${formatTokens(m.tokens_used)} / ${formatTokens(m.token_quota)}`;
}

/**
 * 模块开关：id 在 denied 列表里 → 移除（恢复可见）；不在 → 加入（收回）。
 * 返回新数组、不改入参——乐观更新与失败回滚各拿各的副本，互不污染。
 */
export function toggleDenied(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

/**
 * 权限与模块列的一行摘要（2026-12-29）：列里不再平铺 checkbox（插件多了会撑爆
 * 表格），只摆摘要 + 「编辑」；完整清单在弹窗里竖排。
 * 全开 → 「全部开通」；有收回 → 「已收回：…」按 能力开关→插件 顺序 joins。
 */
export function permissionSummary(
  member: Pick<Member, "can_build_wiki" | "can_use_mcp" | "denied_plugins">,
  plugins: readonly { id: string; name: string }[],
): string {
  const restricted: string[] = [];
  if (!member.can_build_wiki) restricted.push("wiki 建设");
  if (!member.can_use_mcp) restricted.push("MCP 接入");
  for (const plugin of plugins) {
    if (member.denied_plugins.includes(plugin.id)) restricted.push(plugin.name);
  }
  return restricted.length === 0 ? "全部开通" : `已收回：${restricted.join("、")}`;
}

/**
 * 额度弹窗输入（以百万 token 为单位）→ token 数：Math.round(x * 1e6)，支持小数。
 * 空/不是数/负数 → null（不可提交，后端也会 400 兜底）；「无限」由勾选决定，不走这里。
 */
export function quotaFromInput(value: string): number | null {
  const clean = (value ?? "").trim();
  if (clean === "") return null;
  const n = Number(clean);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1_000_000);
}

// ---------- 统一生命周期表（2026-12-27 管理页三 Tab 改造） ----------
//
// 成员与邀请合并成一张「人员」表，行规则：
//   - 每个成员一行（含管理员）：活跃/已停用；管理员权限列摆「全部权限」、不摆停用
//     （后端 deactivate 只认 role='member'），改名/重置入口保留；
//   - 未作废未使用的 register 邀请 → 「已邀请」行（姓名=邀请名），操作=作废；
//   - reset 邀请不单独成行：未作废未使用时在 user_id 对应成员行摆「重置链接待用」徽标；
//   - 已使用/已作废的邀请不进表（历史归管理员日志）。

export type PeopleRow =
  | {
      kind: "member";
      /** React key：m-{id}，与邀请行的 i-{id} 不会撞。 */
      key: string;
      name: string;
      member: Member;
      isAdmin: boolean;
      /** 已停用（deactivated_at 非空）。 */
      off: boolean;
      statusLabel: string;
      /** 有未作废未使用的重置链接：行内摆小徽标。 */
      resetPending: boolean;
    }
  | {
      kind: "invited";
      key: string;
      name: string;
      invite: Invite;
      statusLabel: string;
    };

/** 邀请还"活着"：未作废且未使用（两种链接都是一次性）。 */
function inviteLive(invite: Pick<Invite, "revoked_at" | "used_count">): boolean {
  return invite.revoked_at === null && invite.used_count === 0;
}

/**
 * 统一生命周期表的行：成员在前（保持后端顺序），待注册的邀请在后。
 * 纯函数，不碰 origin/链接——一次性链接只在生成那一下摆，表里不再常驻。
 */
export function buildPeopleRows(members: Member[], invites: Invite[]): PeopleRow[] {
  const rows: PeopleRow[] = [];
  for (const member of members) {
    const status = memberStatus(member);
    rows.push({
      kind: "member",
      key: `m-${member.id}`,
      name: member.name,
      member,
      isAdmin: member.role === "admin",
      off: status.off,
      // 统一表口径：活跃/已停用（memberStatus 的「正常」措辞留给别处用）。
      statusLabel: status.off ? status.label : "活跃",
      resetPending: invites.some(
        (inv) => inv.purpose === "reset" && inv.user_id === member.id && inviteLive(inv),
      ),
    });
  }
  for (const invite of invites) {
    if (invite.purpose !== "register" || !inviteLive(invite)) continue;
    rows.push({
      kind: "invited",
      key: `i-${invite.id}`,
      name: invite.name || "（没有名字）",
      invite,
      statusLabel: "已邀请",
    });
  }
  return rows;
}
