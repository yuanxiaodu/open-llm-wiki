import { useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

// 受控小 Tab（2026-12-27 管理页三 Tab 改造）：tablist + tab + tabpanel，
// 样式跟随 theme.css 的 .btn/.pill.on 调子（.tabs/.tab），不引新依赖。
//
// ARIA 走 APG 的 roving tabindex：激活 tab tabindex=0、其余 -1，左右方向键在
// tab 之间循环切换并把焦点带过去（Home/End 跳到首尾）。面板内容只渲染激活那块
// （children 由调用方按 activeKey 给）：MCP 面板的取数切到那一页才发生。
//
// 每块面板容器 id 默认 `${idBase}-panel-${key}`，aria-labelledby 指向对应 tab；
// item 可单独指定 panelId——管理页的 MCP 面板要保留 id="mcp" 锚点
// （/members#mcp 深链落点）。

export interface TabItem {
  key: string;
  label: string;
  /** 面板容器 id；缺省 `${idBase}-panel-${key}`。 */
  panelId?: string;
}

export interface TabsProps {
  items: TabItem[];
  activeKey: string;
  onChange: (key: string) => void;
  /** id 前缀：tab id = `${idBase}-tab-${key}`。 */
  idBase?: string;
  ariaLabel?: string;
  /** 激活面板的内容（调用方按 activeKey 条件渲染）。 */
  children?: ReactNode;
}

/** 左右方向键的目标 key：在 items 里按 step 循环；activeKey 不在表里时从第一块起算。 */
export function siblingTabKey(items: TabItem[], activeKey: string, step: number): string {
  if (items.length === 0) return activeKey;
  const at = items.findIndex((item) => item.key === activeKey);
  const from = at < 0 ? 0 : at;
  const next = (((from + step) % items.length) + items.length) % items.length;
  return items[next].key;
}

export function Tabs({
  items,
  activeKey,
  onChange,
  idBase = "tabs",
  ariaLabel,
  children,
}: TabsProps) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const active = items.find((item) => item.key === activeKey) ?? items[0];

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (items.length === 0) return;
    let nextKey: string;
    if (e.key === "ArrowRight") nextKey = siblingTabKey(items, activeKey, 1);
    else if (e.key === "ArrowLeft") nextKey = siblingTabKey(items, activeKey, -1);
    else if (e.key === "Home") nextKey = items[0].key;
    else if (e.key === "End") nextKey = items[items.length - 1].key;
    else return;
    e.preventDefault();
    if (nextKey !== activeKey) onChange(nextKey);
    tabRefs.current.get(nextKey)?.focus();
  }

  if (active === undefined) return null;
  const panelId = active.panelId ?? `${idBase}-panel-${active.key}`;

  return (
    <>
      <div className="tabs" role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
        {items.map((item) => {
          const selected = item.key === active.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`${idBase}-tab-${item.key}`}
              className="tab"
              aria-selected={selected}
              aria-controls={item.panelId ?? `${idBase}-panel-${item.key}`}
              tabIndex={selected ? 0 : -1}
              ref={(el) => {
                if (el === null) tabRefs.current.delete(item.key);
                else tabRefs.current.set(item.key, el);
              }}
              onClick={() => onChange(item.key)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={panelId} className="tab-panel" aria-labelledby={`${idBase}-tab-${active.key}`}>
        {children}
      </div>
    </>
  );
}