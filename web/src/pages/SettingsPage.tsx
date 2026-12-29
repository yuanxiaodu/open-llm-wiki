import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { apiDelete, apiGet, apiPost, apiPut, errText, refreshIdentity, setIdentity } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { formatTokens, validMemberName } from "../members.ts";
import { Modal } from "../components/Modal.tsx";
import { QuotaRing } from "../components/QuotaRing.tsx";
import { McpPanel } from "./McpPanel.tsx";

// 个人设置页（2026-12-29，Codex 式）：左设置菜单 + 右具体页面，顶部「返回应用」。
// 账户菜单（AppShell 底部用户名）的各项导航到这里，**不再弹窗**：
//   #profile 个人资料（改姓名 / 手机号只读）
//   #password 密码（自助改密）
//   #quota   Token 额度（圆环 + 剩余/已用/上限；管理员=无限）+ 自定义模型 Key 管理
//   #mcp     MCP 接入（自助签发/吊销自己的令牌；McpPanel mode="own"）
//
// 独立布局（不包 AppShell，与 Login/Register 同档）：设置菜单不是应用导航，
// 移动端收成横向滚动条。hash 深链激活节（MembersPage 同范式）。
// 身份是 /api/me 快照；额度节挂载时 refreshIdentity 拿最新数，并预填自定义 Key 表单。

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

/** GET/PUT /api/me/llm-key 的视图：后端**永不返回全量 Key**，只给掩码。 */
interface LlmKeyView {
  base_url: string;
  model: string;
  api_key_masked: string;
  updated_at: string;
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
  // 自定义模型 Key（#quota 节）：keyView 是掩码视图；apiKey 输入恒空起步，
  // 留空提交=沿用已保存的 Key（未配置过时必填，后端也会 400 兜底）。
  const [keyView, setKeyView] = useState<LlmKeyView | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<{ level: "ok" | "err"; text: string } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeError, setRemoveError] = useState("");

  // 换节时把表单状态摆好（姓名跟身份；密码清空；消息清掉）
  useEffect(() => {
    setNameValue(me?.name ?? "");
    setProfileMsg(null);
    setCurPw("");
    setNewPw("");
    setConfirmPw("");
    setPwMsg(null);
    setKeyMsg(null);
    setApiKey("");
    setRemoveOpen(false);
    setRemoveError("");
    if (section === "quota") {
      // 额度要此刻的数：refreshIdentity 与快照比对、变了才写回（不空转重渲染）。
      void refreshIdentity();
      // 自定义 Key 表单预填：后端只回掩码视图（未配置=null）；baseUrl/model 跟视图走。
      apiGet<LlmKeyView | null>("/api/me/llm-key")
        .then((view) => {
          setKeyView(view);
          setBaseUrl(view?.base_url ?? "");
          setModel(view?.model ?? "");
        })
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

  const saveLlmKey = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (keyBusy) return;
    const base = baseUrl.trim();
    const mdl = model.trim();
    const key = apiKey.trim();
    // 前端预检：base_url/model 必填；未配置时 apiKey 必填（已配置时留空=沿用已保存
    // 的 Key；未配置过还传空串后端会 400，这里先拦一道省一次往返）。
    if (base === "" || mdl === "" || (keyView === null && key === "")) return;
    setKeyBusy(true);
    setKeyMsg(null);
    try {
      const view = await apiPut<LlmKeyView>("/api/me/llm-key", {
        base_url: base,
        api_key: key,
        model: mdl,
      });
      setKeyView(view);
      setApiKey(""); // 全量 Key 不留前端：保存成功即清空输入
      // 配置后后端把 token_quota 折算为 null：刷新身份，圆环与额度节即时切到无限语义。
      void refreshIdentity();
      setKeyMsg({ level: "ok", text: "自定义模型 Key 已保存。" });
    } catch (err) {
      setKeyMsg({ level: "err", text: errText(err, "Key 没保存成") });
    } finally {
      setKeyBusy(false);
    }
  }, [keyBusy, baseUrl, model, apiKey, keyView]);

  const removeLlmKey = useCallback(async () => {
    if (keyBusy) return;
    setKeyBusy(true);
    setRemoveError("");
    try {
      await apiDelete<{ ok: boolean }>("/api/me/llm-key");
      setKeyView(null);
      setBaseUrl("");
      setApiKey("");
      setModel("");
      setRemoveOpen(false);
      // 移除后恢复本站额度约束（累计用量不清零）：刷新身份拿回折算后的 token_quota。
      void refreshIdentity();
      setKeyMsg({ level: "ok", text: "自定义 Key 已移除，恢复本站额度约束。" });
    } catch (err) {
      // 失败不关弹窗：后端人话摆在弹窗里（Modal 的 error），人还能再试或取消
      setRemoveError(errText(err, "Key 没移除成"));
    } finally {
      setKeyBusy(false);
    }
  }, [keyBusy]);

  if (me === null) return null;
  const quota = me.token_quota ?? null;
  const used = me.tokens_used ?? 0;
  const remaining = quota === null ? null : Math.max(0, quota - used);
  // 与 saveLlmKey 的预检同一条规则：base_url/model 非空，未配置时 apiKey 也非空。
  const llmKeyReady =
    baseUrl.trim() !== "" && model.trim() !== "" && (keyView !== null || apiKey.trim() !== "");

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
              <p className="setting-note">
                {me.custom_llm_key
                  ? "自定义 Key 生效中，不受本站额度限制。"
                  : "无限额度，不受限制。"}
              </p>
            ) : (
              <div className="quota-summary">
                <QuotaRing used={used} quota={quota} customKey={me.custom_llm_key} size={72} />
                <div>
                  <p className="quota-big">剩余 {formatTokens(remaining ?? 0)}</p>
                  <p className="setting-note">
                    已用 {formatTokens(used)} / 上限 {formatTokens(quota)}。
                    用尽后阅读保留，发消息与摄入材料找管理员提额。
                  </p>
                </div>
              </div>
            )}

            {/* 自定义模型 Key：有限/无限额度都显示。配置后后端把 token_quota 折算为
                null（无限语义），身份刷新后上面的展示自动切到无限分支。 */}
            {/* autoComplete=off + API Key 用 text 字段视觉掩码（见 input-secret）：
                Chrome 密码管理器会把「text + password」启发式配对成用户名/密码，拿本站
                凭据误填「模型/API Key」；password 字段上的 off 常被无视。去掉 password
                锚点（本节不与 #password 同渲染）才断得干净。 */}
            <form className="llm-key-form" autoComplete="off" onSubmit={(e) => void saveLlmKey(e)}>
              <h2>自定义模型 Key</h2>
              <p className="setting-note">
                添加后，你的对话与摄入将使用你自己的模型服务，不再消耗本站 Token 额度。
              </p>
              {keyMsg !== null && (
                <div className={`banner ${keyMsg.level === "ok" ? "info" : "err"}`} role="status">
                  {keyMsg.text}
                </div>
              )}
              <label className="field" htmlFor="settings-llm-base-url">
                Base URL (OpenAI)
              </label>
              <input
                id="settings-llm-base-url"
                className="input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                autoComplete="off"
                placeholder="https://api.example.com/v1"
              />
              <label className="field" htmlFor="settings-llm-model">
                模型
              </label>
              <input
                id="settings-llm-model"
                className="input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                autoComplete="off"
                placeholder="模型名（如 qwen-plus）"
              />
              <label className="field" htmlFor="settings-llm-key">
                API Key
              </label>
              <input
                id="settings-llm-key"
                className="input input-secret"
                type="text"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                autoComplete="off"
                placeholder={keyView === null ? "必填" : "留空则沿用已保存的 Key"}
              />
              {keyView !== null && (
                <p className="setting-note">
                  已配置：{keyView.api_key_masked}。API Key 留空则沿用已保存的 Key。
                </p>
              )}
              <div className="acts">
                <button type="submit" className="btn pri" disabled={keyBusy || !llmKeyReady}>
                  {keyBusy ? "保存中…" : "保存"}
                </button>
                {keyView !== null && (
                  <button
                    type="button"
                    className="btn danger"
                    disabled={keyBusy}
                    onClick={() => {
                      setRemoveError("");
                      setRemoveOpen(true);
                    }}
                  >
                    移除自定义 Key
                  </button>
                )}
              </div>
            </form>

            {removeOpen && (
              <Modal
                title="移除自定义模型 Key？"
                confirmLabel="移除"
                danger
                busy={keyBusy}
                error={removeError}
                onConfirm={() => void removeLlmKey()}
                onClose={() => setRemoveOpen(false)}
              >
                <p className="consequence">移除后恢复本站额度约束，累计用量不清零。</p>
              </Modal>
            )}
          </div>
        )}

        {section === "mcp" && <McpPanel mode="own" />}
      </main>
    </div>
  );
}
