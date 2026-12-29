import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { apiGet, apiPost, errText, setIdentity } from "../api.ts";
import type { Identity } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { formatTokens, validMemberName } from "../members.ts";
import { McpPanel } from "./McpPanel.tsx";

// 个人设置页（2026-12-29，Codex 式）：左设置菜单 + 右具体页面，顶部「返回应用」。
// 账户菜单（AppShell 底部用户名）的各项导航到这里，**不再弹窗**：
//   #profile 个人资料（改姓名 / 手机号只读）
//   #password 密码（自助改密）
//   #quota   Token 额度（剩余/已用/上限；管理员=无限）
//   #mcp     MCP 接入（自助签发/吊销自己的令牌；McpPanel mode="own"）
//
// 独立布局（不包 AppShell，与 Login/Register 同档）：设置菜单不是应用导航，
// 移动端收成横向滚动条。hash 深链激活节（MembersPage 同范式）。
// 身份是 /api/me 快照；额度节挂载时现拉一次拿最新数。

type Section = "profile" | "password" | "quota" | "mcp";

const SECTIONS: { key: Section; label: string; title: string; sub: string }[] = [
  { key: "profile", label: "个人资料", title: "个人资料", sub: "查看和编辑你的账户信息" },
  { key: "password", label: "密码", title: "密码", sub: "修改登录密码" },
  { key: "quota", label: "Token 额度", title: "Token 额度", sub: "查看你的用量与剩余" },
  { key: "mcp", label: "MCP 接入", title: "MCP 接入", sub: "签发和管理你自己的接入令牌" },
];

function sectionFromHash(hash: string): Section {
  const key = hash.replace("#", "");
  const found = SECTIONS.find((s) => s.key === key);
  return found === undefined ? "profile" : found.key;
}

export function SettingsPage() {
  const me = useIdentity();
  const { hash } = useLocation();
  const section = sectionFromHash(hash);
  const meta = SECTIONS.find((s) => s.key === section)!;

  // 个人资料
  const [nameValue, setNameValue] = useState(me?.name ?? "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ level: "ok" | "err"; text: string } | null>(null);
  // 密码
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ level: "ok" | "err"; text: string } | null>(null);

  // 换节时把表单状态摆好（姓名跟身份；密码清空；消息清掉）
  useEffect(() => {
    setNameValue(me?.name ?? "");
    setProfileMsg(null);
    setCurPw("");
    setNewPw("");
    setConfirmPw("");
    setPwMsg(null);
    if (section === "quota") {
      // 额度要此刻的数：现拉一次 /api/me 刷新身份快照。
      void apiGet<Identity>("/api/me")
        .then((fresh) => setIdentity(fresh))
        .catch(() => {});
    }
    // me 只取初值用（姓名），不进依赖：身份刷新不该重置正在编辑的表单
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const saveProfile = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (me === null || profileBusy || !validMemberName(nameValue)) return;
    const name = nameValue.trim();
    setProfileBusy(true);
    setProfileMsg(null);
    try {
      await apiPost<{ ok: boolean; name: string }>("/api/me/rename", { name });
      setIdentity({ ...me, name });
      setProfileMsg({ level: "ok", text: "姓名已改。" });
    } catch (err) {
      setProfileMsg({ level: "err", text: errText(err, "资料没保存成") });
    } finally {
      setProfileBusy(false);
    }
  }, [me, profileBusy, nameValue]);

  const savePassword = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (pwBusy || curPw === "" || newPw.length < 6 || newPw !== confirmPw) return;
    setPwBusy(true);
    setPwMsg(null);
    try {
      await apiPost<{ ok: boolean }>("/api/me/password", {
        current_password: curPw,
        new_password: newPw,
      });
      setCurPw("");
      setNewPw("");
      setConfirmPw("");
      setPwMsg({ level: "ok", text: "密码已改，下次登录用新密码。" });
    } catch (err) {
      setPwMsg({ level: "err", text: errText(err, "密码没改成") });
    } finally {
      setPwBusy(false);
    }
  }, [pwBusy, curPw, newPw, confirmPw]);

  if (me === null) return null;
  const quota = me.token_quota ?? null;
  const used = me.tokens_used ?? 0;
  const remaining = quota === null ? null : Math.max(0, quota - used);
  const pct = quota === null || quota <= 0 ? 0 : Math.min(100, Math.round((used / quota) * 100));

  return (
    <div className="settings-layout">
      <aside className="settings-nav" aria-label="设置菜单">
        <Link className="settings-back" to="/">
          ← 返回应用
        </Link>
        <p className="settings-group">账户</p>
        <nav className="settings-items">
          {SECTIONS.map((s) => (
            <Link
              key={s.key}
              to={`/settings#${s.key}`}
              aria-current={section === s.key ? "page" : undefined}
            >
              {s.label}
            </Link>
          ))}
        </nav>
      </aside>

      <main className="settings-main">
        <h1>{meta.title}</h1>
        <p className="settings-sub">{meta.sub}</p>

        {section === "profile" && (
          <form className="settings-form" onSubmit={(e) => void saveProfile(e)}>
            {profileMsg !== null && (
              <div className={`banner ${profileMsg.level === "ok" ? "info" : "err"}`} role="status">
                {profileMsg.text}
              </div>
            )}
            <label className="field" htmlFor="settings-name">
              姓名
            </label>
            <input
              id="settings-name"
              className="input"
              value={nameValue}
              onChange={(e) => setNameValue(e.target.value)}
              maxLength={60}
            />
            <p className="setting-note">与你的账户关联的名字，显示在会话、引注与成员列表里。</p>
            <label className="field" htmlFor="settings-phone">
              手机号（登录账号，暂不可改）
            </label>
            <input id="settings-phone" className="input" value={me.phone ?? ""} readOnly disabled />
            <div className="acts">
              <button
                type="submit"
                className="btn pri"
                disabled={profileBusy || !validMemberName(nameValue)}
              >
                {profileBusy ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        )}

        {section === "password" && (
          <form className="settings-form" onSubmit={(e) => void savePassword(e)}>
            {pwMsg !== null && (
              <div className={`banner ${pwMsg.level === "ok" ? "info" : "err"}`} role="status">
                {pwMsg.text}
              </div>
            )}
            <label className="field" htmlFor="settings-cur-pw">
              当前密码
            </label>
            <input
              id="settings-cur-pw"
              className="input"
              type="password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              autoComplete="current-password"
            />
            <label className="field" htmlFor="settings-new-pw">
              新密码（至少 6 位）
            </label>
            <input
              id="settings-new-pw"
              className="input"
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              autoComplete="new-password"
            />
            <label className="field" htmlFor="settings-confirm-pw">
              确认新密码
            </label>
            <input
              id="settings-confirm-pw"
              className="input"
              type="password"
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              autoComplete="new-password"
            />
            <p className="setting-note">忘记密码找管理员发重置链接。</p>
            <div className="acts">
              <button
                type="submit"
                className="btn pri"
                disabled={pwBusy || curPw === "" || newPw.length < 6 || newPw !== confirmPw}
              >
                {pwBusy ? "改密码中…" : "改密码"}
              </button>
            </div>
          </form>
        )}

        {section === "quota" && (
          <div className="settings-form">
            {quota === null ? (
              <p className="setting-note">无限额度，不受限制。</p>
            ) : (
              <>
                <p className="quota-big">剩余 {formatTokens(remaining ?? 0)}</p>
                <div className="quota-bar" role="img" aria-label={`已用 ${pct}%`}>
                  <span style={{ width: `${pct}%` }} />
                </div>
                <p className="setting-note">
                  已用 {formatTokens(used)} / 上限 {formatTokens(quota)}。
                  用尽后阅读保留，发消息与摄入材料找管理员提额。
                </p>
              </>
            )}
          </div>
        )}

        {section === "mcp" && <McpPanel mode="own" />}
      </main>
    </div>
  );
}
