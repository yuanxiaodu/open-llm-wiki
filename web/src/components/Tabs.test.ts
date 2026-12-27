// 小 Tab 的真渲染断言（react-dom/server，site.test.ts / SessionList.test.ts 同一路数，
// 不引 jsdom）：aria 结构、roving tabindex、panelId 覆盖、方向键循环的纯函数。
// 键盘事件没法在没有 DOM 的环境里真按，接线那一段用源码钉子钉住。
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Tabs, siblingTabKey } from "./Tabs.tsx";
import type { TabItem } from "./Tabs.tsx";
import TABS from "./Tabs.tsx?raw";

const items: TabItem[] = [
  { key: "people", label: "人员" },
  { key: "mcp", label: "MCP 接入", panelId: "mcp" },
  { key: "settings", label: "站点设置" },
];

function render(activeKey: string): string {
  return renderToStaticMarkup(
    createElement(
      Tabs,
      { items, activeKey, onChange: () => {}, idBase: "admin", ariaLabel: "管理与设置" },
      "面板内容",
    ),
  );
}

describe("siblingTabKey：左右方向键循环", () => {
  it("右 +1、左 -1，两端回绕", () => {
    expect(siblingTabKey(items, "people", 1)).toBe("mcp");
    expect(siblingTabKey(items, "mcp", 1)).toBe("settings");
    expect(siblingTabKey(items, "settings", 1)).toBe("people");
    expect(siblingTabKey(items, "people", -1)).toBe("settings");
    expect(siblingTabKey(items, "mcp", -1)).toBe("people");
  });

  it("activeKey 不在表里 → 从第一块起算；空表原样返回", () => {
    expect(siblingTabKey(items, "nope", 1)).toBe("mcp");
    expect(siblingTabKey(items, "nope", -1)).toBe("settings");
    expect(siblingTabKey([], "x", 1)).toBe("x");
  });
});

describe("渲染：tablist / tab / tabpanel 的 aria 结构", () => {
  it("三颗 tab：激活 aria-selected=true，其余 false；roving tabindex", () => {
    const html = render("people");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="管理与设置"');
    expect((html.match(/role="tab"/g) ?? []).length).toBe(3);
    expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
    expect((html.match(/aria-selected="false"/g) ?? []).length).toBe(2);
    expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1);
    expect((html.match(/tabindex="-1"/g) ?? []).length).toBe(2);
    expect(html).toContain(">人员</button>");
    expect(html).toContain(">MCP 接入</button>");
    expect(html).toContain(">站点设置</button>");
  });

  it("tabpanel 带 id + aria-labelledby 指向激活 tab；children 进面板", () => {
    const html = render("people");
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('id="admin-panel-people"');
    expect(html).toContain('aria-labelledby="admin-tab-people"');
    expect(html).toContain("面板内容");
    // 只渲染激活那块：别的 panel id 不出现
    expect(html).not.toContain('id="admin-panel-settings"');
  });

  it("panelId 覆盖：MCP 面板保留 id=mcp（/members#mcp 深链锚点）", () => {
    const html = render("mcp");
    expect(html).toContain('id="mcp"');
    expect(html).toContain('aria-labelledby="admin-tab-mcp"');
    expect(html).not.toContain('id="admin-panel-mcp"');
  });

  it("tab 的 id/aria-controls 与面板配对", () => {
    const html = render("people");
    expect(html).toContain('id="admin-tab-people"');
    expect(html).toContain('aria-controls="admin-panel-people"');
    expect(html).toContain('aria-controls="mcp"');
    expect(html).toContain('aria-controls="admin-panel-settings"');
  });

  it("activeKey 不在表里 → 回落第一块；空表不渲染", () => {
    expect(render("nope")).toContain('id="admin-panel-people"');
    expect(
      renderToStaticMarkup(
        createElement(Tabs, { items: [], activeKey: "x", onChange: () => {} }),
      ),
    ).toBe("");
  });
});

describe("键盘接线（源码钉子：没有 jsdom，按不了真键）", () => {
  it("ArrowLeft/ArrowRight/Home/End 都走 onChange 并把焦点带过去", () => {
    expect(TABS).toContain('e.key === "ArrowRight"');
    expect(TABS).toContain('e.key === "ArrowLeft"');
    expect(TABS).toContain('e.key === "Home"');
    expect(TABS).toContain('e.key === "End"');
    expect(TABS).toContain("siblingTabKey(items, activeKey, 1)");
    expect(TABS).toContain("siblingTabKey(items, activeKey, -1)");
    expect(TABS).toContain("if (nextKey !== activeKey) onChange(nextKey);");
    expect(TABS).toContain("tabRefs.current.get(nextKey)?.focus()");
    expect(TABS).toContain("e.preventDefault()");
  });
});