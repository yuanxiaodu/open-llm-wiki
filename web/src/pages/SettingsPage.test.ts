// 个人设置页（2026-12-29，Codex 式）的源码钉子：左设置菜单 + 右具体页面、
// 顶部返回应用、hash 深链激活四节、各节端点接线。与 AppShell.test.ts 同一路数：
// 没有 jsdom，?raw 钉形状；纯函数在 members.test.ts 真跑。
import { describe, expect, it } from "vitest";

import SETTINGS from "./SettingsPage.tsx?raw";
import APP from "../App.tsx?raw";
import CSS from "../vault.css?raw";

describe("设置页：独立布局 + 左菜单右页面", () => {
  it("路由 /settings 在登录守卫内、不包 AppShell；旧 /mcp 重定向到 #mcp", () => {
    expect(APP).toContain('<Route path="settings" element={<SettingsPage />} />');
    expect(APP).toContain('import { SettingsPage } from "./pages/SettingsPage.tsx";');
    expect(APP).toContain('<Navigate to="/settings#mcp" replace />');
  });

  it("左设置菜单四节 + 返回应用；hash 激活（默认 profile）", () => {
    expect(SETTINGS).toContain('className="settings-layout"');
    expect(SETTINGS).toContain('aria-label="设置菜单"');
    expect(SETTINGS).toContain("← 返回应用");
    for (const key of ["profile", "password", "quota", "mcp"]) {
      expect(SETTINGS).toContain(`key: "${key}"`);
      expect(SETTINGS).toContain("to={`/settings#${s.key}`}");
    }
    expect(SETTINGS).toContain('aria-current={section === s.key ? "page" : undefined}');
    expect(SETTINGS).toContain('return found === undefined ? "profile" : found.key;');
  });

  it("个人资料：/api/me/rename + setIdentity；手机号只读", () => {
    expect(SETTINGS).toContain('"/api/me/rename"');
    expect(SETTINGS).toContain("setIdentity({ ...me, name })");
    expect(SETTINGS).toContain("validMemberName(nameValue)");
    expect(SETTINGS).toContain("readOnly disabled");
  });

  it("密码：/api/me/password 三输入；新密码至少 6 位 + 确认一致才可提交", () => {
    expect(SETTINGS).toContain('"/api/me/password"');
    expect(SETTINGS).toContain("current_password: curPw");
    expect(SETTINGS).toContain("new_password: newPw");
    expect(SETTINGS).toContain("newPw.length < 6 || newPw !== confirmPw");
  });

  it("额度：挂载现拉 /api/me；剩余 + 进度条；无限显示不受限", () => {
    expect(SETTINGS).toContain('apiGet<Identity>("/api/me")');
    expect(SETTINGS).toContain("剩余 {formatTokens(remaining ?? 0)}");
    expect(SETTINGS).toContain('className="quota-bar"');
    expect(SETTINGS).toContain("无限额度，不受限制。");
  });

  it("MCP 节：McpPanel mode=own（自助签发/吊销自己的）", () => {
    expect(SETTINGS).toContain('<McpPanel mode="own" />');
  });

  it("样式：两栏布局 + 移动端横滚菜单", () => {
    expect(CSS).toContain(".settings-layout");
    expect(CSS).toContain("grid-template-columns: 232px minmax(0, 1fr)");
    expect(CSS).toContain(".settings-items a[aria-current=\"page\"]");
    expect(CSS).toMatch(/@media \(max-width: 720px\) \{[\s\S]{0,400}\.settings-items \{\s*flex-direction: row;/);
  });
});
