// App.tsx 插件路由按身份过滤的源码钉子（2026-12-28 按用户模块权限），与
// wiki-ui.test.ts 同一路数：没有 jsdom，?raw 钉"跑不起来但承重"的形状。
//
// 为什么承重：按用户的插件名单走**身份 payload**（登录是 SPA navigate，不整页刷新；
// site.ts 是一次性缓存，拿不到按用户收回后的名单）。过滤掉了，被收回者的深链才会
// 落 catch-all 回 /；漏了过滤，收回就只是藏了导航，深链照样进得去。
import { describe, expect, it } from "vitest";

import APP from "./App.tsx?raw";
import LOGIN from "./pages/Login.tsx?raw";
import REGISTER from "./pages/Register.tsx?raw";

describe("插件路由按身份挂载（me.plugins）", () => {
  it("useIdentity 拿 me；plugins == null → 全挂（未登录/旧数据），否则只挂允许 id", () => {
    expect(APP).toContain("const me = useIdentity();");
    expect(APP).toContain("const allowedPlugins = me?.plugins ?? null;");
    expect(APP).toContain(
      ".filter((plugin) => allowedPlugins === null || allowedPlugins.includes(plugin.id))",
    );
    expect(APP).toContain(".flatMap((plugin) => renderPluginRoutes(pluginRoutes(plugin.id)));");
  });

  it("被收回者深链落 catch-all 回 /（配置仍等 settled，不提前踢）", () => {
    expect(APP).toContain("useSiteConfigSettled");
    expect(APP).toContain('<Navigate to="/" replace />');
  });

  it("不写死任何插件 id；站点配置仍整页加载拉一次（site.ts 不动）", () => {
    expect(APP).not.toContain('plugin.id === "book"');
    expect(APP).toContain("void loadSiteConfig();");
  });
});

describe("登录/注册写身份带额度/模块新字段（兜底同 normalizeIdentity）", () => {
  for (const [name, src] of [["Login", LOGIN], ["Register", REGISTER]] as const) {
    it(`${name}：plugins/token_quota/tokens_used 都有缺键兜底`, () => {
      expect(src).toContain("plugins: Array.isArray(me.plugins) ? me.plugins : null");
      expect(src).toContain('token_quota: typeof me.token_quota === "number" ? me.token_quota : null');
      expect(src).toContain('tokens_used: typeof me.tokens_used === "number" ? me.tokens_used : 0');
      expect(src).toContain('phone: typeof me.phone === "string" ? me.phone : ""');
      expect(src).toContain("can_use_mcp: me.can_use_mcp !== false");
      // 老钉子不动：can_build_wiki 的兜底写法仍在
      expect(src).toContain("can_build_wiki: me.can_build_wiki !== false");
      // 自定义模型 Key（2026-12-29）：缺键/非 true 一律 false
      expect(src).toContain("custom_llm_key: me.custom_llm_key === true");
    });
  }
});
