// 成员页纯函数：邀请链接拼接、角色/状态人话、停用按钮判据、姓名校验、
// 站点设置与权限字段归一化（2026-10-30 管理页改造）、统一生命周期表的行规则
// （2026-12-27 三 Tab 改造）。
import { describe, expect, it } from "vitest";
import {
  MEMBER_NAME_MAX,
  buildPeopleRows,
  canRemove,
  formatTokens,
  invitePurposeLabel,
  inviteState,
  inviteUrl,
  joinedLabel,
  memberStatus,
  normalizeMembers,
  normalizeSiteSettings,
  openedLabel,
  permissionSummary,
  quotaFromInput,
  quotaFraction,
  quotaLabel,
  quotaTipText,
  roleLabel,
  toggleDenied,
  validMemberName,
} from "./members.ts";
import type { Invite, Member } from "./members.ts";

describe("normalizeMembers：剔掉坏行，权限/用途字段归一", () => {
  it("剔掉坏行；缺字段给兜底；can_build_wiki 缺省 true", () => {
    const got = normalizeMembers({
      users: [
        { id: 1, name: "张三", phone: "138", role: "member", created_at: "2026-10-01" },
        { id: 2, name: "李四", role: "member", can_build_wiki: 0 },
        { id: 3, name: "王五", role: "member", can_build_wiki: 1 },
        {},
      ],
      invites: [
        { id: 2, name: "李婷", token: "t", used_count: 1, purpose: "register" },
        { id: 3, name: "赵六", token: "u", purpose: "reset", user_id: 9 },
        { token: "" },
      ],
    });
    expect(got.users).toHaveLength(3);
    expect(got.users[0].deactivated_at).toBeNull();
    expect(got.users[0].can_build_wiki).toBe(true);
    expect(got.users[1].can_build_wiki).toBe(false);
    expect(got.users[2].can_build_wiki).toBe(true);
    // 额度/模块新列（2026-12-28）：旧数据缺列 → null / 0 / []
    expect(got.users[0].token_quota).toBeNull();
    expect(got.users[0].tokens_used).toBe(0);
    expect(got.users[0].denied_plugins).toEqual([]);
    // 自定义 Key（2026-12-29）：旧数据缺列 → false（不能凭空说人不受额度限制）
    expect(got.users[0].custom_llm_key).toBe(false);
    expect(got.invites).toHaveLength(2);
    expect(got.invites[0].used_count).toBe(1);
    expect(got.invites[0].purpose).toBe("register");
    expect(got.invites[0].user_id).toBeNull();
    expect(got.invites[1].purpose).toBe("reset");
    expect(got.invites[1].user_id).toBe(9);
  });

  it("非数组/空 → 空表", () => {
    expect(normalizeMembers(null)).toEqual({ users: [], invites: [] });
    expect(normalizeMembers({})).toEqual({ users: [], invites: [] });
  });

  it("额度/模块新列：合法值原样；写坏的值走兜底（null/0/[]）", () => {
    const got = normalizeMembers({
      users: [
        {
          id: 1, name: "张三", role: "member",
          token_quota: 100_000_000, tokens_used: 1_500_000, denied_plugins: ["book"],
          custom_llm_key: true,
        },
        { id: 2, name: "李四", role: "admin", token_quota: null, tokens_used: 42 },
        { id: 3, name: "王五", role: "member", token_quota: "x", tokens_used: null, denied_plugins: "book" },
      ],
    });
    expect(got.users[0].token_quota).toBe(100_000_000);
    expect(got.users[0].tokens_used).toBe(1_500_000);
    expect(got.users[0].denied_plugins).toEqual(["book"]);
    expect(got.users[0].custom_llm_key).toBe(true);
    expect(got.users[1].token_quota).toBeNull();
    expect(got.users[1].tokens_used).toBe(42);
    expect(got.users[1].denied_plugins).toEqual([]);
    expect(got.users[1].custom_llm_key).toBe(false);
    expect(got.users[2].token_quota).toBeNull();
    expect(got.users[2].tokens_used).toBe(0);
    expect(got.users[2].denied_plugins).toEqual([]);
    expect(got.users[2].custom_llm_key).toBe(false);
  });
});

describe("normalizeSiteSettings：只认 all / own，其余回退 all", () => {
  it("认两个合法值", () => {
    expect(normalizeSiteSettings({ chat_visibility: "all" })).toEqual({ chat_visibility: "all" });
    expect(normalizeSiteSettings({ chat_visibility: "own" })).toEqual({ chat_visibility: "own" });
  });

  it("缺字段/写坏/大小写 → all（误锁成 own 比维持旧行为更糟）", () => {
    expect(normalizeSiteSettings({})).toEqual({ chat_visibility: "all" });
    expect(normalizeSiteSettings({ chat_visibility: "nope" })).toEqual({ chat_visibility: "all" });
    expect(normalizeSiteSettings(null)).toEqual({ chat_visibility: "all" });
    expect(normalizeSiteSettings({ chat_visibility: " OWN " })).toEqual({ chat_visibility: "own" });
  });
});

describe("inviteUrl：origin + /i/token（HTTP 也成立）", () => {
  it("拼 link，origin 末尾斜杠去掉", () => {
    expect(inviteUrl("http://127.0.0.1:8000", "abc")).toBe("http://127.0.0.1:8000/i/abc");
    expect(inviteUrl("https://site.test/", "abc")).toBe("https://site.test/i/abc");
    expect(inviteUrl("", "abc")).toBe("/i/abc");
  });
});

describe("人话与判据", () => {
  it("roleLabel / memberStatus", () => {
    expect(roleLabel("admin")).toBe("管理员");
    expect(roleLabel("member")).toBe("成员");
    expect(roleLabel("x")).toBe("x");
    expect(memberStatus({ deactivated_at: null })).toEqual({ label: "正常", off: false });
    expect(memberStatus({ deactivated_at: "2026-10-23" })).toEqual({ label: "已停用", off: true });
  });

  it("canRemove：只对别的、还在用的、非管理员成员", () => {
    const member = { id: 2, role: "member", deactivated_at: null };
    expect(canRemove(member, 1)).toBe(true);
    expect(canRemove(member, 2)).toBe(false); // 自己
    expect(canRemove({ ...member, role: "admin" }, 1)).toBe(false);
    expect(canRemove({ ...member, deactivated_at: "x" }, 1)).toBe(false);
  });

  it("邀请用途：register → 注册；reset → 重置口令；认不出原样", () => {
    expect(invitePurposeLabel("register")).toBe("注册");
    expect(invitePurposeLabel("reset")).toBe("重置口令");
    expect(invitePurposeLabel("gift")).toBe("gift");
    expect(invitePurposeLabel("")).toBe("邀请");
    expect(invitePurposeLabel(null)).toBe("邀请");
  });

  it("邀请状态：已作废 > 已使用（一次性）> 还没用", () => {
    expect(inviteState({ used_count: 0, revoked_at: null })).toBe("还没用");
    expect(inviteState({ used_count: 1, revoked_at: null })).toBe("已使用（一次性）");
    expect(inviteState({ used_count: 0, revoked_at: "x" })).toBe("已作废");
    // 已作废优先：用过的又作废了，显示"已作废"（这条链接现在确实不能用）
    expect(inviteState({ used_count: 1, revoked_at: "x" })).toBe("已作废");
    expect(openedLabel({ first_opened_at: null })).toBe("还没点开");
    expect(openedLabel({ first_opened_at: "2026-10-23T03:00:00+00:00" })).not.toBe("还没点开");
  });

  it("joinedLabel 坏时间兜底；validMemberName 去空白且卡 60 字", () => {
    expect(joinedLabel({ created_at: "" })).toBe("未知");
    expect(joinedLabel({ created_at: "2026-10-01T00:00:00+00:00" })).not.toBe("未知");
    expect(validMemberName(" 张三 ")).toBe(true);
    expect(validMemberName("   ")).toBe(false);
    expect(validMemberName("a".repeat(MEMBER_NAME_MAX + 1))).toBe(false);
  });
});

// ---------- 统一生命周期表（2026-12-27） ----------

function member(over: Partial<Member> = {}): Member {
  return {
    id: 2,
    name: "张三",
    phone: "",
    can_use_mcp: true,
    role: "member",
    created_at: "2026-10-01T00:00:00+00:00",
    last_login_at: null,
    deactivated_at: null,
    can_build_wiki: true,
    token_quota: null,
    tokens_used: 0,
    custom_llm_key: false,
    denied_plugins: [],
    ...over,
  };
}

function invite(over: Partial<Invite> = {}): Invite {
  return {
    id: 10,
    name: "李婷",
    token: "t",
    purpose: "register",
    user_id: null,
    used_count: 0,
    first_opened_at: null,
    revoked_at: null,
    created_at: "2026-12-01T00:00:00+00:00",
    ...over,
  };
}

describe("buildPeopleRows：成员与邀请合并成统一生命周期表", () => {
  it("活跃成员一行：状态=活跃，无重置徽标", () => {
    const rows = buildPeopleRows([member()], []);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.kind).toBe("member");
    if (row.kind !== "member") return;
    expect(row.name).toBe("张三");
    expect(row.statusLabel).toBe("活跃");
    expect(row.off).toBe(false);
    expect(row.isAdmin).toBe(false);
    expect(row.resetPending).toBe(false);
    expect(row.member.id).toBe(2);
  });

  it("已停用成员一行：状态=已停用（off=true）", () => {
    const rows = buildPeopleRows([member({ deactivated_at: "2026-12-01T00:00:00+00:00" })], []);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row.kind !== "member") throw new Error("应是成员行");
    expect(row.statusLabel).toBe("已停用");
    expect(row.off).toBe(true);
  });

  it("管理员也成行（自助改名/重置入口不丢），isAdmin=true", () => {
    const rows = buildPeopleRows([member({ id: 1, role: "admin", name: "管理员" })], []);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row.kind !== "member") throw new Error("应是成员行");
    expect(row.isAdmin).toBe(true);
    expect(row.statusLabel).toBe("活跃");
  });

  it("未作废未使用的 register 邀请 → 「已邀请」行（姓名=邀请名）", () => {
    const rows = buildPeopleRows([], [invite()]);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.kind).toBe("invited");
    if (row.kind !== "invited") return;
    expect(row.name).toBe("李婷");
    expect(row.statusLabel).toBe("已邀请");
    expect(row.invite.id).toBe(10);
    // 没有名字的邀请兜底
    const unnamed = buildPeopleRows([], [invite({ name: "" })]);
    expect(unnamed[0].name).toBe("（没有名字）");
  });

  it("已使用/已作废的邀请不进表（历史归管理员日志）", () => {
    expect(buildPeopleRows([], [invite({ used_count: 1 })])).toEqual([]);
    expect(buildPeopleRows([], [invite({ revoked_at: "2026-12-02T00:00:00+00:00" })])).toEqual([]);
    expect(
      buildPeopleRows([], [invite({ used_count: 1, revoked_at: "2026-12-02T00:00:00+00:00" })]),
    ).toEqual([]);
  });

  it("reset 邀请不单独成行：未作废未使用 → 对应成员行 resetPending=true，别人没有", () => {
    const rows = buildPeopleRows(
      [member({ id: 2 }), member({ id: 3, name: "王五" })],
      [invite({ purpose: "reset", user_id: 2 })],
    );
    expect(rows).toHaveLength(2); // 没有第三行
    const zhang = rows[0];
    const wang = rows[1];
    if (zhang.kind !== "member" || wang.kind !== "member") throw new Error("应都是成员行");
    expect(zhang.resetPending).toBe(true);
    expect(wang.resetPending).toBe(false);
  });

  it("已使用/已作废的 reset 邀请不亮徽标", () => {
    expect(
      buildPeopleRows([member()], [invite({ purpose: "reset", user_id: 2, used_count: 1 })])[0],
    ).toMatchObject({ resetPending: false });
    expect(
      buildPeopleRows(
        [member()],
        [invite({ purpose: "reset", user_id: 2, revoked_at: "2026-12-02T00:00:00+00:00" })],
      )[0],
    ).toMatchObject({ resetPending: false });
  });

  it("reset 邀请 user_id 为空/指向不存在的人：不成行也不亮徽标，不炸", () => {
    expect(buildPeopleRows([member()], [invite({ purpose: "reset", user_id: null })])).toHaveLength(1);
    const rows = buildPeopleRows([member()], [invite({ purpose: "reset", user_id: 99 })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ resetPending: false });
  });

  it("顺序：成员在前（保持原序），待注册邀请在后；key 不撞", () => {
    const rows = buildPeopleRows(
      [member({ id: 1, role: "admin" }), member({ id: 2 }), member({ id: 3, deactivated_at: "x" })],
      [invite({ id: 10 }), invite({ id: 11, name: "赵六" })],
    );
    expect(rows.map((r) => r.key)).toEqual(["m-1", "m-2", "m-3", "i-10", "i-11"]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows.map((r) => r.kind)).toEqual(["member", "member", "member", "invited", "invited"]);
  });

  it("空输入 → 空表", () => {
    expect(buildPeopleRows([], [])).toEqual([]);
  });
});

// ---------- Token 额度与模块权限（2026-12-28） ----------

describe("formatTokens：M/K 缩写，一位小数，整数去 .0", () => {
  it("边界：999 原数、1000 进 K、1.5M、100M", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1000)).toBe("1K");
    expect(formatTokens(1_500_000)).toBe("1.5M");
    expect(formatTokens(100_000_000)).toBe("100M");
  });

  it("其余形状：0、小数、K 档小数、非有限数兜底 0", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(12.5)).toBe("12.5");
    expect(formatTokens(1500)).toBe("1.5K");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    expect(formatTokens(NaN)).toBe("0");
    expect(formatTokens(Infinity)).toBe("0");
  });
});

describe("quotaLabel：已用 X / Y；null 额度=无限", () => {
  it("有限额度与无限额度各一句", () => {
    expect(quotaLabel({ token_quota: 100_000_000, tokens_used: 1_500_000 })).toBe("已用 1.5M / 100M");
    expect(quotaLabel({ token_quota: null, tokens_used: 0 })).toBe("已用 0 / 无限");
    expect(quotaLabel({ token_quota: 1000, tokens_used: 999 })).toBe("已用 999 / 1K");
  });
});

describe("quotaFraction：圆环用量比例（0–1），无限/坏值不画炸", () => {
  it("null 额度（无限/自定义 Key）→ 满环 1", () => {
    expect(quotaFraction(0, null)).toBe(1);
    expect(quotaFraction(999_999_999, null)).toBe(1);
  });

  it("quota ≤ 0 → 满环 1（0 额度不是除零）", () => {
    expect(quotaFraction(0, 0)).toBe(1);
    expect(quotaFraction(5, -1)).toBe(1);
  });

  it("正常比例；超用 clamp 到 1", () => {
    expect(quotaFraction(25, 100)).toBe(0.25);
    expect(quotaFraction(100, 100)).toBe(1);
    expect(quotaFraction(150, 100)).toBe(1);
  });

  it("非有限 used 兜底 0；负 used 按 0", () => {
    expect(quotaFraction(NaN, 100)).toBe(0);
    expect(quotaFraction(Infinity, 100)).toBe(0);
    expect(quotaFraction(-5, 100)).toBe(0);
  });
});

describe("quotaTipText：悬浮提示三态（自定义 Key > 无限 > 剩余/已用）", () => {
  it("自定义 Key：不受额度限制（优先于额度判据）", () => {
    expect(quotaTipText({ tokens_used: 10, token_quota: 100, custom_llm_key: true })).toBe(
      "自定义 Key · 不受额度限制",
    );
    expect(quotaTipText({ tokens_used: 0, token_quota: null, custom_llm_key: true })).toBe(
      "自定义 Key · 不受额度限制",
    );
  });

  it("无限额度（未配自定义 Key）", () => {
    expect(quotaTipText({ tokens_used: 42, token_quota: null })).toBe("无限额度");
    expect(quotaTipText({ tokens_used: 42, token_quota: null, custom_llm_key: false })).toBe("无限额度");
  });

  it("有限额度：剩余/已用/上限；剩余不为负（超用按 0 说）", () => {
    expect(quotaTipText({ tokens_used: 1_500_000, token_quota: 100_000_000 })).toBe(
      "剩余 98.5M · 已用 1.5M / 100M",
    );
    expect(quotaTipText({ tokens_used: 150, token_quota: 100 })).toBe("剩余 0 · 已用 150 / 100");
  });
});

describe("permissionSummary：权限列一行摘要（2026-12-29 摘要+编辑弹窗）", () => {
  it("全开=全部开通；有收回=按 能力→插件 顺序 joins", () => {
    const plugins = [{ id: "book", name: "书稿阅读器" }, { id: "next", name: "下一个" }];
    const base = { can_build_wiki: true, can_use_mcp: true, denied_plugins: [] as string[] };
    expect(permissionSummary(base, plugins)).toBe("全部开通");
    expect(permissionSummary({ ...base, can_use_mcp: false }, plugins)).toBe("已收回：MCP 接入");
    expect(permissionSummary({ ...base, denied_plugins: ["book"] }, plugins)).toBe("已收回：书稿阅读器");
    expect(permissionSummary(
      { can_build_wiki: false, can_use_mcp: false, denied_plugins: ["next", "book"] },
      plugins,
    )).toBe("已收回：wiki 建设、MCP 接入、书稿阅读器、下一个");
    // 插件名单为空（核心配置）时只看能力开关
    expect(permissionSummary({ ...base, can_build_wiki: false }, [])).toBe("已收回：wiki 建设");
  });
});

describe("toggleDenied：在列表里=恢复（移除），不在=收回（加入）；不改入参", () => {
  it("加入与移除都返回新数组", () => {
    const before = ["book"];
    expect(toggleDenied(before, "next")).toEqual(["book", "next"]);
    expect(toggleDenied(before, "book")).toEqual([]);
    expect(before).toEqual(["book"]); // 入参不被污染（乐观更新/回滚各拿各的副本）
    expect(toggleDenied([], "book")).toEqual(["book"]);
  });
});

describe("quotaFromInput：百万单位输入 → token 整数；坏输入不可提交", () => {
  it("整数/小数/去空白；提交时 Math.round(x*1e6)", () => {
    expect(quotaFromInput("100")).toBe(100_000_000);
    expect(quotaFromInput("1.5")).toBe(1_500_000);
    expect(quotaFromInput("0")).toBe(0);
    expect(quotaFromInput(" 2 ")).toBe(2_000_000);
    expect(quotaFromInput("1.2345678")).toBe(1_234_568);
  });

  it("空/不是数/负数 → null（后端也会 400 兜底）", () => {
    expect(quotaFromInput("")).toBeNull();
    expect(quotaFromInput("   ")).toBeNull();
    expect(quotaFromInput("abc")).toBeNull();
    expect(quotaFromInput("-1")).toBeNull();
  });
});
