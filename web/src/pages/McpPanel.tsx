import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, apiDelete, apiPost, errText } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { Modal } from "../components/Modal.tsx";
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

// MCP 接入面板，双模式（2026-12-29 信息架构改版）：
//
// - mode="own"：个人设置页 /settings#mcp 的「MCP 接入」节。**人人自助**：签发/吊销
//   自己的令牌 + 接入指令套件（常驻指令预览 + 一键复制 + 可发送给芯片）。管理员也
//   只在这里签自己的——代签退场。MCP 权限被收回时顶横幅、隐藏签发表单。
// - mode="admin"：管理页 /members#mcp 的「MCP 管理」tab。查看**所有人**的令牌
//   （签发/最近使用/吊销状态）并可吊销任意一张；**没有签发表单**（签发在个人设置）。
//
// B 方案（2026-12-26）：wiki 只留在服务器，外部客户端（DSH / Claude / Cursor 等）经
// streamable HTTP + Bearer 令牌连 /mcp；MCP 里的身份与权限就是令牌归属者在网页上的
// 那套（后端 access 一处判据，含 can_use_mcp 闸）。
//
// 令牌原文只在签发响应里出现一次（库里只存哈希）：一次性面板 + 复制（clipboard.ts
// 的 HTTP 回退），与邀请链接同一条纪律。吊销走 Modal 二次确认。403/404 的人话由
// 后端信封给，errText 原样摆横幅。

interface NewTokenPanel {
  name: string;
  token: string;
}

function originOf(): string {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

export function McpPanel({ mode }: { mode: "own" | "admin" }) {
  const me = useIdentity();
  const meId = me?.id ?? null;
  // MCP 服务名来自站点配置（app.toml [mcp] server_name）：套件标题/配置键/前缀跟着它。
  const serverName = useSiteConfig().mcp_server_name;
  const canMcp = me?.can_use_mcp !== false;

  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ level: "ok" | "err"; text: string } | null>(null);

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
      // own：管理员也只看自己的；admin：全量（成员打 admin 模式只会出现在管理页，
      // 页面层已有管理员闸）。
      const list = await loadMcpTokens(mode === "own" ? "own" : undefined);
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
  }, [mode]);

  useEffect(() => {
    void load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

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

  async function createToken(e: FormEvent) {
    e.preventDefault();
    const label = name.trim();
    if (!validTokenName(label) || creating) return;
    setCreating(true);
    setNotice(null);
    try {
      // 只给自己签（2026-12-29 起管理员同口径）：不传 user_id。
      const got = normalizeCreatedToken(await apiPost<unknown>("/api/tokens", { name: label }));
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

      {mode === "own" && !canMcp && (
        <div className="banner err" role="alert">
          MCP 接入已被管理员收回：既有令牌暂时失效，也不能新签；找管理员开通后恢复。
        </div>
      )}

      {mode === "own" && panel !== null && (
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

      {mode === "own" && (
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
      )}

      <section aria-labelledby="mcp-tokens-title">
        <h3 id="mcp-tokens-title">
          令牌<span className="count">{tokens.length} 张</span>
        </h3>
        {mode === "admin" && (
          <p className="setting-note">
            这里是所有人的令牌签发与使用情况，可吊销任意一张；签发在各自的
            「个人设置 → MCP 接入」（管理员也只签自己的）。
          </p>
        )}
        {mode === "own" && canMcp && (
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
            <button
              type="submit"
              className="btn pri"
              disabled={creating || !validTokenName(name)}
            >
              {creating ? "签发中…" : "签发令牌"}
            </button>
          </form>
        )}
        {tokens.length === 0 ? (
          <p className="muted member-empty">
            {mode === "own"
              ? "还没有令牌。签一张，把原文填进客户端配置的 Authorization 头。"
              : "还没有人签发过令牌。"}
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
