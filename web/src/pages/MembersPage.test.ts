// 管理与设置页的 Token 额度/模块权限钉子（2026-12-28），与 wiki-ui.test.ts 同一路数：
// 没有 jsdom，?raw 钉形状；纯函数（formatTokens/quotaLabel/toggleDenied/quotaFromInput）
// 在 members.test.ts 真跑。这里钉的是"接线"：新端点路径、乐观更新+回滚、管理员/停用
// 行的措辞，以及"插件列表为空时模块列整列 —"这个择一决定。
import { describe, expect, it } from "vitest";

import MEMBERS_PAGE from "./MembersPage.tsx?raw";
import MEMBERS from "../members.ts?raw";

describe("Token 额度列与调整弹窗", () => {
  it("新列头；quotaLabel 显示已用/额度；管理员「无限」、停用「—」", () => {
    expect(MEMBERS_PAGE).toContain('<th scope="col">Token 额度</th>');
    expect(MEMBERS_PAGE).toContain("{quotaLabel(user)}");
    expect(MEMBERS_PAGE).toContain('<span className="muted">无限</span>');
    // 自定义 Key 徽标（2026-12-29）：配置过的人额度文案后跟一颗
    expect(MEMBERS_PAGE).toContain("{user.custom_llm_key && (");
    expect(MEMBERS_PAGE).toContain('<span className="quota-key-badge">自定义 Key</span>');
  });

  it("调整弹窗：百万单位输入，提交 Math.round(x*1e6)（quotaFromInput）；勾选无限提交 null", () => {
    expect(MEMBERS_PAGE).toContain("quotaUnlimited ? null : quotaFromInput(quotaValue)");
    expect(MEMBERS).toContain("Math.round(n * 1_000_000)");
    expect(MEMBERS_PAGE).toContain("无限额度");
    expect(MEMBERS_PAGE).toContain("disabled={quotaUnlimited}");
    expect(MEMBERS_PAGE).toContain('htmlFor="quota-input"');
    expect(MEMBERS_PAGE).toContain('type="number"');
    // null 有两种来源：勾选无限（合法，放行）与输入不合法（拦）。只拦后者——
    // 写成 `if (quota === null)` 会把「无限额度」也拦死，永远提交不出去。
    expect(MEMBERS_PAGE).toContain("if (!quotaUnlimited && quota === null)");
  });

  it("PATCH /api/members/{id}/quota，body {token_quota}；成功后刷新列表", () => {
    expect(MEMBERS_PAGE).toContain("`/api/members/${modal.member.id}/quota`");
    expect(MEMBERS_PAGE).toContain("{ token_quota: quota }");
    expect(MEMBERS_PAGE).toContain('await reloadAfter("Token 额度已调整。");');
  });

  it("用量清零：确认弹窗（说明重新累计）→ POST usage/reset，成功后刷新列表", () => {
    expect(MEMBERS_PAGE).toContain("`/api/members/${modal.member.id}/usage/reset`");
    expect(MEMBERS_PAGE).toContain("用量清零");
    expect(MEMBERS_PAGE).toContain("清零后已用 token 从 0 重新累计");
    expect(MEMBERS_PAGE).toContain('await reloadAfter("用量已清零，重新累计。");');
  });
});

describe("模块列：按用户收回/恢复插件", () => {
  it("管理员代改名已移除（2026-12-29）：改名是用户自助（AppShell → /api/me/rename）", () => {
    expect(MEMBERS_PAGE).not.toContain("openRename");
    expect(MEMBERS_PAGE).not.toContain("}/rename");
    expect(MEMBERS_PAGE).not.toContain('kind: "rename"');
    expect(MEMBERS_PAGE).not.toContain("renameValue");
  });

  it("checkbox 名单来自 useSiteConfig().plugins；checked = 不在 denied_plugins 里", () => {
    expect(MEMBERS_PAGE).toContain('import { useSiteConfig } from "../site.ts";');
    expect(MEMBERS_PAGE).toContain("const { plugins: sitePlugins } = useSiteConfig();");
    expect(MEMBERS_PAGE).toContain('<th scope="col">权限与模块</th>');
    expect(MEMBERS_PAGE).toContain("checked={!live.denied_plugins.includes(plugin.id)}");
  });

  it("切换 = 乐观更新 + PATCH 整组 denied 列表；失败回滚 + 横幅（togglePermission 同范式）", () => {
    expect(MEMBERS_PAGE).toContain("toggleDenied(member.denied_plugins, pluginId)");
    expect(MEMBERS_PAGE).toContain("`/api/members/${member.id}/plugins`");
    expect(MEMBERS_PAGE).toContain("{ denied_plugins: next }");
    expect(MEMBERS_PAGE).toContain("withDeniedPlugins(prev, member.id, next)");
    expect(MEMBERS_PAGE).toContain("withDeniedPlugins(prev, member.id, member.denied_plugins)");
    expect(MEMBERS_PAGE).toContain('errText(e, "模块权限没改成")');
    // 单飞闸：一颗 checkbox 一趟，避免连点打成两趟
    expect(MEMBERS_PAGE).toContain("if (pluginBusy !== null) return;");
    expect(MEMBERS_PAGE).toContain("disabled={pluginBusy === live.id}");
  });

  it("权限列 = 一行摘要 + 编辑（2026-12-29）：清单进弹窗，插件多了不撑表格", () => {
    expect(MEMBERS_PAGE).toContain("permissionSummary(user, sitePlugins)");
    expect(MEMBERS_PAGE).toContain('className="perm-summary"');
    expect(MEMBERS_PAGE).toContain("onClick={() => openPermissions(user)}");
    // 旧的内联平铺与更早的两列都不回来
    expect(MEMBERS_PAGE).not.toContain("perm-group");
    expect(MEMBERS_PAGE).not.toContain('<th scope="col">建设权限</th>');
    expect(MEMBERS_PAGE).not.toContain('<th scope="col">模块</th>');
    expect(MEMBERS_PAGE).not.toContain("全部模块");
    // 管理员行「全部权限」、停用行「—」
    expect(MEMBERS_PAGE).toContain('<span className="muted">全部权限</span>');
  });

  it("编辑弹窗：竖排可滚动清单（wiki/MCP/各插件），开关即改即生效，读 live 行", () => {
    expect(MEMBERS_PAGE).toContain('{ kind: "permissions"; member: Member }');
    expect(MEMBERS_PAGE).toContain('className="perm-list"');
    expect(MEMBERS_PAGE).toContain("checked={live.can_build_wiki}");
    expect(MEMBERS_PAGE).toContain("checked={live.can_use_mcp}");
    expect(MEMBERS_PAGE).toContain('toggleFlag(live, "can_build_wiki")');
    expect(MEMBERS_PAGE).toContain('toggleFlag(live, "can_use_mcp")');
    expect(MEMBERS_PAGE).toContain("togglePlugin(live, plugin.id)");
    // 弹窗读数据里的 live 行（乐观更新跟手），不是打开时的快照
    expect(MEMBERS_PAGE).toContain("data?.users.find((u) => u.id === modal.member.id) ?? modal.member");
    expect(MEMBERS_PAGE).toContain('confirmLabel="完成"');
  });

  it("能力开关 PATCH 只交改的那一个键；乐观更新 + 回滚（withFlag）", () => {
    expect(MEMBERS_PAGE).toContain("async function toggleFlag(member: Member, key:");
    expect(MEMBERS_PAGE).toContain("[key]: next");
    expect(MEMBERS_PAGE).toContain("withFlag(prev, member.id, key, next)");
    expect(MEMBERS_PAGE).toContain("withFlag(prev, member.id, key, member[key])");
  });
});
