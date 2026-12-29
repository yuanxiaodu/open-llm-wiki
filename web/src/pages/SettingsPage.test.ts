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

  it("额度：挂载 refreshIdentity；大圆环 + 剩余大字并排；无限/自定义 Key 分叉文案", () => {
    expect(SETTINGS).toContain("void refreshIdentity();");
    expect(SETTINGS).not.toContain('apiGet<Identity>("/api/me")');
    expect(SETTINGS).toContain("剩余 {formatTokens(remaining ?? 0)}");
    expect(SETTINGS).toContain('className="quota-summary"');
    expect(SETTINGS).toContain(
      "<QuotaRing used={used} quota={quota} customKey={me.custom_llm_key} size={72} />",
    );
    expect(SETTINGS).toContain("无限额度，不受限制。");
    expect(SETTINGS).toContain("自定义 Key 生效中，不受本站额度限制。");
    // 旧进度条不回来
    expect(SETTINGS).not.toContain("quota-bar");
  });

  it("自定义模型 Key：GET 预填 / PUT 保存 / DELETE 移除（掩码视图，全量 Key 不留前端）", () => {
    expect(SETTINGS).toContain('apiGet<LlmKeyView | null>("/api/me/llm-key")');
    expect(SETTINGS).toContain('apiPut<LlmKeyView>("/api/me/llm-key"');
    expect(SETTINGS).toContain('apiDelete<{ ok: boolean }>("/api/me/llm-key")');
    // 三个输入与预填：apiKey 恒空起步，baseUrl/model 跟视图走
    expect(SETTINGS).toContain('id="settings-llm-base-url"');
    expect(SETTINGS).toContain('id="settings-llm-key"');
    expect(SETTINGS).toContain('id="settings-llm-model"');
    expect(SETTINGS).toContain('setBaseUrl(view?.base_url ?? "")');
    expect(SETTINGS).toContain('setModel(view?.model ?? "")');
    // 已配置：摆掩码 + 留空沿用提示；保存成功清空 apiKey 输入并刷新身份
    expect(SETTINGS).toContain("{keyView.api_key_masked}");
    expect(SETTINGS).toContain("API Key 留空则沿用已保存的 Key");
    expect(SETTINGS).toContain("setApiKey(\"\")");
    // 前端预检：base_url/model 非空，未配置时 apiKey 必填
    expect(SETTINGS).toContain('if (base === "" || mdl === "" || (keyView === null && key === "")) return;');
    expect(SETTINGS).toContain("添加后，你的对话与摄入将使用你自己的模型服务，不再消耗本站 Token 额度。");
    // 标签点名 OpenAI 兼容口径；思考级别归系统管，不给用户错误/做不到的指引
    expect(SETTINGS).toContain("Base URL (OpenAI)");
    expect(SETTINGS).not.toContain("端点需兼容 OpenAI");
    expect(SETTINGS).not.toContain("非思考模型");
    // API Key 用 text 字段 + 视觉掩码（input-secret），不用 password：断 Chrome
    // 把「模型/API Key」当用户名/密码误填本站凭据的启发式；表单与各输入 off。
    expect(SETTINGS).toContain('className="input input-secret"');
    expect(SETTINGS).toContain('<form className="llm-key-form" autoComplete="off"');
    expect(CSS).toContain(".input-secret");
    expect(CSS).toContain("-webkit-text-security: disc");
  });

  it("移除自定义 Key：Modal 危险确认（恢复额度约束、用量不清零），成功后清表单刷身份", () => {
    expect(SETTINGS).toContain('import { Modal } from "../components/Modal.tsx";');
    expect(SETTINGS).toContain('title="移除自定义模型 Key？"');
    expect(SETTINGS).toContain('confirmLabel="移除"');
    expect(SETTINGS).toContain("移除后恢复本站额度约束，累计用量不清零。");
    expect(SETTINGS).toContain("移除自定义 Key");
    expect(SETTINGS).toContain("setKeyView(null)");
  });

  it("MCP 节：McpPanel mode=own（自助签发/吊销自己的）", () => {
    expect(SETTINGS).toContain('<McpPanel mode="own" />');
  });

  it("样式：两栏布局 + 移动端横滚菜单", () => {
    expect(CSS).toContain(".settings-layout");
    expect(CSS).toContain("grid-template-columns: 232px minmax(0, 1fr)");
    expect(CSS).toContain(".settings-items a[aria-current=\"page\"]");
    expect(CSS).toMatch(/@media \(max-width: 720px\) \{[\s\S]{0,400}\.settings-items \{\s*flex-direction: row;/);
    // 额度摘要并排 + 自定义 Key 表单块
    expect(CSS).toContain(".quota-summary");
    expect(CSS).toContain(".llm-key-form");
  });
});
