import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, apiDelete, apiGet, apiPost, errText } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { Modal } from "../components/Modal.tsx";
import { normalizeMembers } from "../members.ts";
import type { Member } from "../members.ts";
import { useSiteConfig } from "../site.ts";
import {
  TOKEN_NAME_MAX,
  agentConnectionKit,
  loadMcpTokens,
  mcpUrl,
  normalizeCreatedToken,
  tokenCreatedLabel,
  tokenLastUsedLabel,
  tokenStatus,
  validTokenName,
} from "../mcp.ts";
import type { ApiToken } from "../mcp.ts";

// MCP 接入面板（管理页 /members 的「MCP 接入」Tab，锚点 /members#mcp，管理员专属）：
// 接入指令面板（常驻指令预览 + 可发送给；签发后一键复制填原文）+ 令牌管理。
//
// B 方案（2026-12-26）：wiki 只留在服务器，外部客户端（DSH / Claude / Cursor 等）经
// streamable HTTP + Bearer 令牌连 /mcp；MCP 里的身份与权限就是令牌归属者在网页上的
// 那套（后端 access 一处判据）。
//
// 2026-12-26 信息架构裁定：基础四模块只有 对话/wiki/日志/管理，MCP 接入收进管理模块。
// 本面板嵌在 MembersPage 里，由管理员签发/管理令牌（可给自己或他人签）；旧 /mcp
// 路由重定向到 /members#mcp。管理员闸在页面层（MembersPage 真打接口按 403 拦），
// 面板不再自带整页外壳与 h1。
//
// 2026-12-27 接入指令（参照百炼一键接入形态）：常驻指令预览（占位符）+ 主按钮
// 「一键复制指令」+「可发送给」常见智能体芯片；次按钮「仅复制令牌」。指令是通用
// 自述式（介绍服务 + 连接参数 + 使用规矩），由各智能体自行按自己的方式配置；
// 手动配置区退场（地址/配置都在指令里，常驻展示只是噪音）。
//
// 令牌操作的 403/404 仍由后端给（信封里就是人话，errText 原样摆横幅）。成员列表走
// 现成的 /api/members（管理员专属）；那一趟挂了不拖黑令牌表，退回 user_id 数字输入。
//
// 令牌原文只在签发响应里出现一次（库里只存哈希）：一次性面板 + 复制（clipboard.ts
// 的 HTTP 回退），与邀请链接同一条纪律。吊销走 Modal 二次确认。

interface NewTokenPanel {
  name: string;
  token: string;
}

function originOf(): string {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

export function McpPanel() {
  const me = useIdentity();
  const meId = me?.id ?? null;
  const isAdmin = me?.role === "admin";
  // MCP 服务名来自站点配置（app.toml [mcp] server_name）：套件标题/配置键/前缀跟着它。
  const serverName = useSiteConfig().mcp_server_name;

  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ level: "ok" | "err"; text: string } | null>(null);

  /** 管理员的"给他人签"下拉数据；null = 没取到（退回数字输入，不挡面板）。 */
  const [users, setUsers] = useState<Member[] | null>(null);
  /** 下拉选中的用户 id（字符串）；"" = 给自己。 */
  const [userPick, setUserPick] = useState("");
  /** 成员列表不可用时的兜底：直接填 user_id 数字。 */
  const [userIdInput, setUserIdInput] = useState("");

  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [panel, setPanel] = useState<NewTokenPanel | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<ApiToken | null>(null);
  const [modalError, setModalError] = useState("");
  const [busy, setBusy] = useState(false);

  const seq = useRef(0);
  /** 打开弹窗的那颗按钮：关掉/成功后焦点还给谁（与 MembersPage 同一条纪律）。 */
  const returnFocus = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    const my = (seq.current += 1);
    setLoading(true);
    setError("");
    try {
      const list = await loadMcpTokens();
      if (seq.current !== my) return;
      setTokens(list);
    } catch (e) {
      if (seq.current !== my) return;
      if (e instanceof ApiError && e.status === 401) return; // apiGet 已整页跳登录
      setError(errText(e, "令牌列表没取到"));
      setTokens(null);
    } finally {
      if (seq.current === my) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

  // 管理员才打 /api/members（非管理员打它只会挨 403，不摆点了必挨骂的请求）。
  // 只还在职的进下拉：给停用的人签令牌，后端也是 404。
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    apiGet<unknown>("/api/members")
      .then((raw) => {
        if (!alive) return;
        setUsers(normalizeMembers(raw).users.filter((u) => u.deactivated_at === null));
      })
      .catch(() => {
        if (alive) setUsers(null);
      });
    return () => {
      alive = false;
    };
  }, [isAdmin]);

  const url = mcpUrl(originOf());

  function rememberFocus() {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  function restoreFocus() {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target !== null && target.isConnected) target.focus();
  }

  function openRevoke(token: ApiToken) {
    rememberFocus();
    setModalError("");
    setRevokeTarget(token);
  }

  function closeRevoke() {
    if (busy) return;
    setRevokeTarget(null);
    setModalError("");
    restoreFocus();
  }

  async function confirmRevoke() {
    if (revokeTarget === null) return;
    setBusy(true);
    setModalError("");
    try {
      await apiDelete<{ ok: boolean }>(`/api/tokens/${revokeTarget.id}`);
      setRevokeTarget(null);
      restoreFocus();
      setNotice({ level: "ok", text: "令牌已吊销。" });
      await load();
    } catch (e) {
      setModalError(errText(e, "吊销没成功"));
    } finally {
      setBusy(false);
    }
  }

  /** 管理员"给谁签"：下拉选中的 id；列表不可用时读数字输入。空/坏值 = 给自己。 */
  function targetUserId(): number | null {
    if (!isAdmin) return null;
    const raw = users !== null ? userPick : userIdInput.trim();
    if (raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  async function createToken(e: FormEvent) {
    e.preventDefault();
    const label = name.trim();
    if (!validTokenName(label) || creating) return;
    setCreating(true);
    setNotice(null);
    try {
      const target = targetUserId();
      const body: { name: string; user_id?: number } = { name: label };
      // 给自己签不传 user_id；给他人签才传（后端校验管理员身份，403 的人话直接摆横幅）。
      if (target !== null && target !== meId) body.user_id = target;
      const got = normalizeCreatedToken(await apiPost<unknown>("/api/tokens", body));
      if (got === null) throw new Error("签发响应里没有令牌原文");
      setName("");
      setPanel({ name: got.name, token: got.token });
      setNotice({ level: "ok", text: "令牌已签发，原文只显示这一次。" });
      await load();
    } catch (err) {
      setNotice({ level: "err", text: errText(err, "令牌没签成") });
    } finally {
      setCreating(false);
    }
  }

  if (loading && tokens === null) {
    return (
      <p className="vault-state" role="status">
        MCP 接入加载中…
      </p>
    );
  }

  if (error !== "" || tokens === null) {
    return (
      <div className="vault-error">
        <div className="banner err" role="alert">
          {error || "令牌列表没取到"}
        </div>
        <div className="acts">
          <button type="button" className="btn" onClick={() => void load()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mcp-panel">
      {notice !== null && (
        <div className={`banner ${notice.level === "ok" ? "info" : "err"}`} role="status">
          {notice.text}
        </div>
      )}

      {panel !== null && (
        <section className="token-panel mcp-connect" aria-label="一次性令牌">
          <div className="token-head">
            <strong>「{panel.name}」的令牌</strong>
            <button
              type="button"
              className="links"
              aria-label="收起这条令牌"
              onClick={() => setPanel(null)}
            >
              ×
            </button>
          </div>
          <div className="banner info" role="note">
            指令含令牌原文，只显示这一次；关掉或刷新就找不回来，请现在复制保存。
          </div>
          <div className="mcp-connect-head">
            <span>复制指令发给你的本地 Agent，它会自行完成接入</span>
            <CopyButton
              text={agentConnectionKit(url, panel.token, serverName)}
              label="一键复制指令"
              className="btn pri"
            />
          </div>
          <p className="token-link">
            <code>{panel.token}</code>
            <CopyButton text={panel.token} label="仅复制令牌" className="btn mini" />
          </p>
        </section>
      )}

      <section aria-label="指令预览">
        <p className="send-to">
          <span className="setting-note">可发送给</span>
          {["DSH", "Claude Code", "Cursor", "Codex", "Qoder"].map((n) => (
            <span key={n} className="pill mini">{n}</span>
          ))}
          <span className="setting-note">等任何支持 MCP 的智能体</span>
        </p>
        <h4 className="mcp-preview-title">指令预览</h4>
        <pre className="mcp-config mcp-kit-preview">
          <code>{agentConnectionKit(url, "<令牌>", serverName)}</code>
        </pre>
      </section>

      <section aria-labelledby="mcp-tokens-title">
        <h3 id="mcp-tokens-title">
          令牌<span className="count">{tokens.length} 张</span>
        </h3>
        <form className="inline-form" onSubmit={(e) => void createToken(e)}>
          <label className="sr" htmlFor="token-name">
            令牌名称
          </label>
          <input
            id="token-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="令牌名称（如：家里 DSH）"
            maxLength={TOKEN_NAME_MAX}
          />
          {isAdmin &&
            (users !== null ? (
              <>
                <label className="sr" htmlFor="token-user">
                  归属用户
                </label>
                <select
                  id="token-user"
                  className="input"
                  value={userPick}
                  onChange={(e) => setUserPick(e.target.value)}
                >
                  <option value="">我自己{me ? `（${me.name}）` : ""}</option>
                  {users.map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="sr" htmlFor="token-user-id">
                  归属用户 id
                </label>
                <input
                  id="token-user-id"
                  className="input"
                  value={userIdInput}
                  onChange={(e) => setUserIdInput(e.target.value)}
                  placeholder="归属用户 id（留空 = 自己）"
                  inputMode="numeric"
                />
              </>
            ))}
          <button
            type="submit"
            className="btn pri"
            disabled={creating || !validTokenName(name)}
          >
            {creating ? "签发中…" : "签发令牌"}
          </button>
        </form>
        {tokens.length === 0 ? (
          <p className="muted member-empty">
            还没有令牌。签一张，把原文填进客户端配置的 Authorization 头。
          </p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col">归属</th>
                  <th scope="col">创建时间</th>
                  <th scope="col">最近使用</th>
                  <th scope="col">状态</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => {
                  const status = tokenStatus(t);
                  return (
                    <tr className={status.revoked ? "token-row revoked" : "token-row"} key={t.id}>
                      <td className="token-name">{t.name}</td>
                      <td>
                        {t.user_name}
                        {t.user_id === meId && <span className="muted">（我）</span>}
                      </td>
                      <td>{tokenCreatedLabel(t)}</td>
                      <td>{tokenLastUsedLabel(t)}</td>
                      <td>{status.label}</td>
                      <td>
                        {status.revoked ? (
                          <span className="muted">已吊销</span>
                        ) : (
                          <button
                            type="button"
                            className="btn mini danger"
                            onClick={() => openRevoke(t)}
                          >
                            吊销
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {revokeTarget !== null && (
        <Modal
          title={`吊销「${revokeTarget.name}」？`}
          confirmLabel="吊销"
          danger
          busy={busy}
          error={modalError}
          onConfirm={() => void confirmRevoke()}
          onClose={closeRevoke}
        >
          <p className="consequence">
            吊销后这张令牌立刻失效，正在用它连接的客户端会被拒绝；需要的话可以再签一张新的。
          </p>
        </Modal>
      )}
    </div>
  );
}
