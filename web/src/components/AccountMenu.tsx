import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost, errText, setIdentity } from "../api.ts";
import type { Identity } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { useFocusTrap } from "../focus.ts";
import { Modal } from "./Modal.tsx";
import { formatTokens, validMemberName } from "../members.ts";

// 全站外壳底部的账户菜单（2026-12-29，Codex 式）：
//
//   [头像+用户名·角色]  [额度表]
//    点用户名弹出菜单：个人资料 / 修改密码 / 退出登录
//    用户名右侧的额度表点开看剩余/已用/上限（管理员=无限）
//
// 取代旧的「改名」按钮与独立「退出」按钮：改名并进个人资料，退出并进菜单。
// 数据来自身份 payload（/api/me 快照）；打开额度弹窗时现拉一次 /api/me 拿最新数。
// 菜单的键盘纪律用 focus.ts 的 useFocusTrap（Esc 关、Tab 围栏、打开收焦点），
// 点外面关与 SessionList 的 ⋯ 菜单同一条 effect 口径。弹窗用全站通用 Modal。

type Dialog = "profile" | "password" | "quota";

export function AccountMenu({ onLogout }: { onLogout: () => void }) {
  const me = useIdentity();
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const nameBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [nameValue, setNameValue] = useState("");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
  const quota = me.token_quota ?? null;
  const used = me.tokens_used ?? 0;
  const remaining = quota === null ? null : Math.max(0, quota - used);
  const pct = quota === null || quota <= 0 ? 0 : Math.min(100, Math.round((used / quota) * 100));

  function openDialog(kind: Dialog) {
    setMenuOpen(false);
    setError("");
    if (kind === "profile") setNameValue(me!.name);
    if (kind === "password") {
      setCurPw("");
      setNewPw("");
      setConfirmPw("");
    }
    if (kind === "quota") {
      // 身份是整页加载时的快照；开弹窗现拉一次，数字才是此刻的。
      void apiGet<Identity>("/api/me")
        .then((fresh) => setIdentity(fresh))
        .catch(() => {});
    }
    setDialog(kind);
  }

  function closeDialog() {
    if (busy) return;
    setDialog(null);
    nameBtnRef.current?.focus();
  }

  async function saveProfile() {
    if (busy || me === null || !validMemberName(nameValue)) return;
    const name = nameValue.trim();
    setBusy(true);
    setError("");
    try {
      await apiPost<{ ok: boolean; name: string }>("/api/me/rename", { name });
      setIdentity({ ...me, name });
      setDialog(null);
      nameBtnRef.current?.focus();
    } catch (e) {
      setError(errText(e, "资料没保存成"));
    } finally {
      setBusy(false);
    }
  }

  async function savePassword() {
    if (busy || curPw === "" || newPw.length < 6 || newPw !== confirmPw) return;
    setBusy(true);
    setError("");
    try {
      await apiPost<{ ok: boolean }>("/api/me/password", {
        current_password: curPw,
        new_password: newPw,
      });
      setDialog(null);
      nameBtnRef.current?.focus();
    } catch (e) {
      setError(errText(e, "密码没改成"));
    } finally {
      setBusy(false);
    }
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
        onClick={() => openDialog("quota")}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 12a6 6 0 1 1 12 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M8 12 10.5 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      {menuOpen && (
        <div className="menu account-menu" role="menu" ref={menuRef}>
          <button type="button" role="menuitem" onClick={() => openDialog("profile")}>
            个人资料
          </button>
          <button type="button" role="menuitem" onClick={() => openDialog("password")}>
            修改密码
          </button>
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

      {dialog === "profile" && (
        <Modal
          title="个人资料"
          confirmLabel="保存"
          busy={busy}
          error={error}
          confirmDisabled={!validMemberName(nameValue)}
          onConfirm={() => void saveProfile()}
          onClose={closeDialog}
        >
          <label className="field" htmlFor="account-name">
            姓名
          </label>
          <input
            id="account-name"
            className="input"
            value={nameValue}
            onChange={(e) => setNameValue(e.target.value)}
            maxLength={60}
            autoFocus
          />
          <label className="field" htmlFor="account-phone">
            手机号（登录账号，暂不可改）
          </label>
          <input id="account-phone" className="input" value={me.phone ?? ""} readOnly disabled />
          <p className="modal-tip">姓名会显示在会话、引注与成员列表里。</p>
        </Modal>
      )}

      {dialog === "password" && (
        <Modal
          title="修改密码"
          confirmLabel="改密码"
          busy={busy}
          error={error}
          confirmDisabled={curPw === "" || newPw.length < 6 || newPw !== confirmPw}
          onConfirm={() => void savePassword()}
          onClose={closeDialog}
        >
          <label className="field" htmlFor="account-cur-pw">
            当前密码
          </label>
          <input
            id="account-cur-pw"
            className="input"
            type="password"
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
            autoComplete="current-password"
            autoFocus
          />
          <label className="field" htmlFor="account-new-pw">
            新密码（至少 6 位）
          </label>
          <input
            id="account-new-pw"
            className="input"
            type="password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            autoComplete="new-password"
          />
          <label className="field" htmlFor="account-confirm-pw">
            确认新密码
          </label>
          <input
            id="account-confirm-pw"
            className="input"
            type="password"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            autoComplete="new-password"
          />
          <p className="modal-tip">忘记密码找管理员发重置链接。</p>
        </Modal>
      )}

      {dialog === "quota" && (
        <Modal
          title="Token 额度"
          confirmLabel="知道了"
          onConfirm={closeDialog}
          onClose={closeDialog}
        >
          {quota === null ? (
            <p className="modal-tip">无限额度，不受限制。</p>
          ) : (
            <>
              <p className="quota-big">剩余 {formatTokens(remaining ?? 0)}</p>
              <div className="quota-bar" role="img" aria-label={`已用 ${pct}%`}>
                <span style={{ width: `${pct}%` }} />
              </div>
              <p className="modal-tip">
                已用 {formatTokens(used)} / 上限 {formatTokens(quota)}。
                用尽后阅读保留，发消息与摄入材料找管理员提额。
              </p>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
