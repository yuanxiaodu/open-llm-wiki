import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { refreshIdentity } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { useFocusTrap } from "../focus.ts";
import { quotaTipText } from "../members.ts";
import { QuotaRing } from "./QuotaRing.tsx";

// 全站外壳底部的账户菜单（2026-12-29，Codex 式）：
//
//   [头像+用户名·角色]  [额度圆环]
//    点用户名弹出菜单：个人资料 / 修改密码 / Token 额度 / MCP 接入 / 退出登录
//    菜单各项**导航到个人设置页 /settings 的对应节**（左菜单+右页面），不再弹窗；
//    退出登录是唯一就地动作。用户名右侧的额度圆环（QuotaRing，实时用量比例）
//    悬浮显示剩余/已用，点击也导航到 /settings#quota。
//
// 菜单的键盘纪律用 focus.ts 的 useFocusTrap（Esc 关、Tab 围栏、打开收焦点），
// 点外面关与 SessionList 的 ⋯ 菜单同一条 effect 口径。

const ITEMS: { label: string; to: string }[] = [
  { label: "个人资料", to: "/settings#profile" },
  { label: "修改密码", to: "/settings#password" },
  { label: "Token 额度", to: "/settings#quota" },
  { label: "MCP 接入", to: "/settings#mcp" },
];

export function AccountMenu({ onLogout }: { onLogout: () => void }) {
  const me = useIdentity();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const nameBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    nameBtnRef.current?.focus();
  }, []);

  useFocusTrap(menuRef, menuOpen, { onClose: closeMenu });

  // 点菜单外面关掉（SessionList 同口径）；Esc 由 useFocusTrap 管。
  useEffect(() => {
    if (!menuOpen) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  // 身份兜底刷新：每轮对话收尾 Chat 会即时刷，这里兜的是**后台消耗**（摄入/MCP 委托
  // 也在烧 token，人却没在发消息）。挂载先刷一次，之后 60s 一轮，窗口重新聚焦再刷
  // （从别的标签页回来要看到最新数）。refreshIdentity 自己不依赖 me（内部与 store
  // 快照比对、变了才写），me 为 null 时调它也安全。
  useEffect(() => {
    void refreshIdentity();
    const timer = setInterval(() => void refreshIdentity(), 60_000);
    const onFocus = () => void refreshIdentity();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  if (me === null) return null;
  const admin = me.role === "admin";
  const tip = quotaTipText(me);

  function go(to: string) {
    setMenuOpen(false);
    navigate(to);
  }

  return (
    <div className="menu-wrap account-wrap" ref={wrapRef}>
      <button
        type="button"
        className="account-name"
        ref={nameBtnRef}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={me.name}
        onClick={() => setMenuOpen((v) => !v)}
      >
        <span className="account-avatar" aria-hidden="true">
          {me.name.slice(0, 1)}
        </span>
        <span className="shell-me">
          {me.name} · {admin ? "管理员" : "成员"}
        </span>
      </button>
      <button
        type="button"
        className="account-quota"
        aria-label={tip}
        onClick={() => go("/settings#quota")}
      >
        <QuotaRing used={me.tokens_used} quota={me.token_quota} customKey={me.custom_llm_key} size={16} />
        <span className="quota-tip" role="tooltip">{tip}</span>
      </button>

      {menuOpen && (
        <div className="menu account-menu" role="menu" ref={menuRef}>
          {ITEMS.map((item) => (
            <button
              key={item.to}
              type="button"
              role="menuitem"
              onClick={() => go(item.to)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onLogout();
            }}
          >
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}
