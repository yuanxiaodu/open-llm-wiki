// 账户菜单（2026-12-29，Codex 式）的源码钉子：用户名弹出菜单，各项**导航到个人
// 设置页 /settings 的对应节**（不再弹窗）；退出登录是唯一就地动作；用户名右侧
// 额度圆环（QuotaRing）导航到 #quota，悬浮提示剩余/已用。设置页本身的钉子在
// SettingsPage.test.ts。
import { describe, expect, it } from "vitest";

import ACCOUNT_MENU from "./AccountMenu.tsx?raw";
import CSS from "../vault.css?raw";

describe("AccountMenu：用户名菜单导航到设置页", () => {
  it("用户名是菜单触发钮（aria-haspopup），右侧独立额度圆环钮", () => {
    expect(ACCOUNT_MENU).toContain('className="account-name"');
    expect(ACCOUNT_MENU).toContain('aria-haspopup="menu"');
    expect(ACCOUNT_MENU).toContain('aria-expanded={menuOpen}');
    expect(ACCOUNT_MENU).toContain('className="account-quota"');
    expect(ACCOUNT_MENU).toContain('className="account-avatar"');
    // 额度钮换成实时圆环 + 悬浮提示：aria-label 与 tooltip 同一句人话（quotaTipText）
    expect(ACCOUNT_MENU).toContain('import { QuotaRing } from "./QuotaRing.tsx";');
    expect(ACCOUNT_MENU).toContain(
      "<QuotaRing used={me.tokens_used} quota={me.token_quota} customKey={me.custom_llm_key} size={16} />",
    );
    expect(ACCOUNT_MENU).toContain("const tip = quotaTipText(me);");
    expect(ACCOUNT_MENU).toContain("aria-label={tip}");
    expect(ACCOUNT_MENU).toContain('<span className="quota-tip" role="tooltip">{tip}</span>');
    // 旧仪表盘图标与 title 不回来
    expect(ACCOUNT_MENU).not.toContain('title="查看 Token 额度"');
    expect(ACCOUNT_MENU).not.toContain('aria-label="查看 Token 额度"');
  });

  it("菜单各项导航 /settings#…（个人资料/修改密码/Token 额度/MCP 接入），退出就地", () => {
    expect(ACCOUNT_MENU).toContain('role="menu"');
    for (const to of ["/settings#profile", "/settings#password", "/settings#quota", "/settings#mcp"]) {
      expect(ACCOUNT_MENU).toContain(`to: "${to}"`);
    }
    expect(ACCOUNT_MENU).toContain("navigate(to)");
    expect(ACCOUNT_MENU).toContain("退出登录");
    expect(ACCOUNT_MENU).toContain("onLogout();");
    // 额度表也导航，不弹窗
    expect(ACCOUNT_MENU).toContain('go("/settings#quota")');
  });

  it("身份兜底刷新：挂载即刷 + 60s 轮询 + 窗口聚焦，卸载清理（兜后台消耗）", () => {
    expect(ACCOUNT_MENU).toContain('import { refreshIdentity } from "../api.ts";');
    expect(ACCOUNT_MENU).toContain("void refreshIdentity();");
    expect(ACCOUNT_MENU).toContain("setInterval(() => void refreshIdentity(), 60_000)");
    expect(ACCOUNT_MENU).toContain('window.addEventListener("focus", onFocus)');
    expect(ACCOUNT_MENU).toContain("clearInterval(timer)");
    expect(ACCOUNT_MENU).toContain('window.removeEventListener("focus", onFocus)');
  });

  it("菜单里不再有弹窗/表单（2026-12-29 改设置页）", () => {
    expect(ACCOUNT_MENU).not.toContain("<Modal");
    expect(ACCOUNT_MENU).not.toContain("/api/me/rename");
    expect(ACCOUNT_MENU).not.toContain("/api/me/password");
    expect(ACCOUNT_MENU).not.toContain("type=\"password\"");
  });

  it("菜单键盘/点击纪律：useFocusTrap + 点外面关（SessionList 同口径）", () => {
    expect(ACCOUNT_MENU).toContain("useFocusTrap(menuRef, menuOpen, { onClose: closeMenu })");
    expect(ACCOUNT_MENU).toContain('document.addEventListener("mousedown", onDown)');
    expect(ACCOUNT_MENU).toContain("nameBtnRef.current?.focus()");
  });

  it("样式：菜单向上弹（底部位置），头像/额度表都在", () => {
    expect(CSS).toContain(".account-menu");
    expect(CSS).toContain("bottom: calc(100% + 6px)");
    expect(CSS).toContain(".account-avatar");
    // 旧独立按钮的样式不回来
    expect(CSS).not.toContain(".shell-rename");
    expect(CSS).not.toContain(".shell-logout");
  });

  it("样式：额度提示条在按钮上方，hover/键盘聚焦显示；旧 quota-bar 不回来", () => {
    expect(CSS).toContain(".quota-tip");
    expect(CSS).toContain("bottom: calc(100% + 8px)");
    expect(CSS).toContain(".account-quota:hover .quota-tip");
    expect(CSS).toContain(".account-quota:focus-visible .quota-tip");
    expect(CSS).toContain("pointer-events: none");
    expect(CSS).not.toContain(".quota-bar");
  });
});
