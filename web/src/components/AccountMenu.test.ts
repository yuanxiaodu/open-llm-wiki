// 账户菜单（2026-12-29，Codex 式）的源码钉子：用户名弹出菜单（个人资料/修改密码/
// 退出登录）、用户名右侧额度表、三个弹窗的端点与接线。与 AppShell.test.ts 同一路数：
// 没有 jsdom，?raw 钉形状；纯函数（formatTokens/validMemberName）在 members.test.ts 真跑。
import { describe, expect, it } from "vitest";

import ACCOUNT_MENU from "./AccountMenu.tsx?raw";
import CSS from "../vault.css?raw";

describe("AccountMenu：用户名菜单 + 额度入口", () => {
  it("用户名是菜单触发钮（aria-haspopup），右侧独立额度表钮", () => {
    expect(ACCOUNT_MENU).toContain('className="account-name"');
    expect(ACCOUNT_MENU).toContain('aria-haspopup="menu"');
    expect(ACCOUNT_MENU).toContain('aria-expanded={menuOpen}');
    expect(ACCOUNT_MENU).toContain('className="account-quota"');
    expect(ACCOUNT_MENU).toContain('aria-label="查看 Token 额度"');
    expect(ACCOUNT_MENU).toContain('className="account-avatar"');
  });

  it("菜单三项：个人资料 / 修改密码 / 退出登录（退出走 onLogout）", () => {
    expect(ACCOUNT_MENU).toContain('role="menu"');
    expect(ACCOUNT_MENU).toContain("个人资料");
    expect(ACCOUNT_MENU).toContain("修改密码");
    expect(ACCOUNT_MENU).toContain("退出登录");
    expect(ACCOUNT_MENU).toContain("onLogout();");
  });

  it("菜单键盘/点击纪律：useFocusTrap + 点外面关（SessionList 同口径）", () => {
    expect(ACCOUNT_MENU).toContain("useFocusTrap(menuRef, menuOpen, { onClose: closeMenu })");
    expect(ACCOUNT_MENU).toContain('document.addEventListener("mousedown", onDown)');
    expect(ACCOUNT_MENU).toContain("nameBtnRef.current?.focus()");
  });

  it("个人资料：改名走 /api/me/rename，成功 setIdentity；手机号只读", () => {
    expect(ACCOUNT_MENU).toContain('"/api/me/rename"');
    expect(ACCOUNT_MENU).toContain("setIdentity({ ...me, name })");
    expect(ACCOUNT_MENU).toContain("validMemberName(nameValue)");
    expect(ACCOUNT_MENU).toContain('title="个人资料"');
    expect(ACCOUNT_MENU).toContain("readOnly disabled");
    expect(ACCOUNT_MENU).toContain("me.phone");
  });

  it("修改密码：/api/me/password，当前密码 + 新密码 + 确认；新密码至少 6 位", () => {
    expect(ACCOUNT_MENU).toContain('"/api/me/password"');
    expect(ACCOUNT_MENU).toContain("current_password: curPw");
    expect(ACCOUNT_MENU).toContain("new_password: newPw");
    expect(ACCOUNT_MENU).toContain("newPw.length < 6 || newPw !== confirmPw");
    expect(ACCOUNT_MENU).toContain('type="password"');
  });

  it("额度弹窗：打开现拉 /api/me；有限额度显示剩余 + 进度条，无限显示不受限", () => {
    expect(ACCOUNT_MENU).toContain('apiGet<Identity>("/api/me")');
    expect(ACCOUNT_MENU).toContain('title="Token 额度"');
    expect(ACCOUNT_MENU).toContain("剩余 {formatTokens(remaining ?? 0)}");
    expect(ACCOUNT_MENU).toContain('className="quota-bar"');
    expect(ACCOUNT_MENU).toContain("无限额度，不受限制。");
  });

  it("样式：菜单向上弹（底部位置），头像/额度表/进度条都在", () => {
    expect(CSS).toContain(".account-menu");
    expect(CSS).toContain("bottom: calc(100% + 6px)");
    expect(CSS).toContain(".account-avatar");
    expect(CSS).toContain(".quota-bar");
    // 旧独立按钮的样式不回来
    expect(CSS).not.toContain(".shell-rename");
    expect(CSS).not.toContain(".shell-logout");
  });
});
