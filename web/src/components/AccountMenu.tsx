import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useIdentity } from "../useIdentity.ts";
import { useFocusTrap } from "../focus.ts";

// 全站外壳底部的账户菜单（2026-12-29，Codex 式）：
//
//   [头像+用户名·角色]  [额度表]
//    点用户名弹出菜单：个人资料 / 修改密码 / Token 额度 / MCP 接入 / 退出登录
//    菜单各项**导航到个人设置页 /settings 的对应节**（左菜单+右页面），不再弹窗；
//    退出登录是唯一就地动作。用户名右侧的额度表也导航到 /settings#quota。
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

  if (me === null) return null;
  const admin = me.role === "admin";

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
        title="查看 Token 额度"
        aria-label="查看 Token 额度"
        onClick={() => go("/settings#quota")}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 12a6 6 0 1 1 12 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M8 12 10.5 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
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
