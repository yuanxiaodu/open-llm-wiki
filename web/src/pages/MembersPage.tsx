import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { ApiError, apiGet, apiPatch, apiPost, apiPostForm, errText } from "../api.ts";
import { useIdentity } from "../useIdentity.ts";
import { useSiteConfig } from "../site.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { Modal } from "../components/Modal.tsx";
import { Tabs } from "../components/Tabs.tsx";
import type { TabItem } from "../components/Tabs.tsx";
import { McpPanel } from "./McpPanel.tsx";
import {
  MEMBER_NAME_MAX,
  buildPeopleRows,
  canRemove,
  formatTokens,
  inviteUrl,
  normalizeMembers,
  normalizeSiteSettings,
  quotaFromInput,
  quotaLabel,
  toggleDenied,
  validMemberName,
} from "../members.ts";
import type { ChatVisibility, Invite, Member, MembersData, SiteSettings } from "../members.ts";

// 管理与设置页（`/members`，管理员）：三个 Tab——人员 / MCP 接入 / 站点设置。
//
// 2026-12-27 信息架构裁定：原来四块堆叠（站点设置 / 成员表 / 邀请表 / MCP 接入）
// 收成三个 Tab：
//   - **人员**（默认）：统一生命周期表（buildPeopleRows），成员与邀请合并——
//     每个成员一行（含管理员：权限列「全部权限」、不摆停用），未作废未使用的注册
//     邀请成「已邀请」行（操作=作废），reset 邀请不成行、在对应成员行摆
//     「重置链接待用」徽标；已使用/已作废的邀请不进表（历史归管理员日志）。
//     顶部「添加成员」表单照旧：姓名 → POST invites → 一次性链接面板。
//   - **MCP 接入**：渲染 McpPanel；tabpanel 容器保留 id="mcp" 锚点，
//     旧 /mcp 重定向到 /members#mcp，落地由 hash 深链激活本 Tab（锚点滚动做法退场）。
//   - **站点设置**：对话可见范围（all / own），改完立刻生效。
//
// 权限口径：**不只看 sessionStorage.role**——角色只决定菜单显不显示入口；进页面一律
// 真打 `GET /api/members` 与 `GET /api/admin/settings`，任一回 403 就渲染"只有管理员
// 能看这一块"。这样改了 sessionStorage 也进不来数据（与 LogPage 同一套判据）。
//
// 所有写操作都是弹窗确认或开关即时提交 + 人话横幅；邀请/重置链接只显示一次，
// 复制走 clipboard.ts（HTTP 非安全上下文回退 execCommand）。
//
// 改名与新建邀请用 **FormData**（后端收 Form(...)）；权限与站点设置是 JSON PATCH。
//
// 2026-12-28 人员表新增两列：**Token 额度**（已用/额度 + 「调整」弹窗，以百万 token
// 为单位；「用量清零」在操作列，确认弹窗后 POST usage/reset）与**模块**（站点启用的
// 每个插件一颗 checkbox，整组 denied 列表 PATCH）。管理员行额度恒「无限」、模块
// 「全部模块」不可改；停用行两列都是「—」；站点没启用插件时模块列整列「—」。

type ModalState =
  | { kind: "rename"; member: Member }
  | { kind: "remove"; member: Member }
  | { kind: "reset"; member: Member }
  | { kind: "quota"; member: Member }
  | { kind: "usage"; member: Member }
  | { kind: "revoke"; invite: Invite };

interface TokenPanel {
  title: string;
  link: string;
}

type AdminTab = "people" | "mcp" | "settings";

/** MCP 面板的 tabpanel 容器保留 id="mcp"：/members#mcp 深链落点。 */
const ADMIN_TABS: TabItem[] = [
  { key: "people", label: "人员" },
  { key: "mcp", label: "MCP 接入", panelId: "mcp" },
  { key: "settings", label: "站点设置" },
];

function originOf(): string {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

/** 成员列表里把某个人的 can_build_wiki 改成 value（乐观更新与失败回滚共用）。 */
function withPermission(
  data: MembersData | null,
  id: number,
  value: boolean,
): MembersData | null {
  if (data === null) return null;
  return {
    ...data,
    users: data.users.map((member) =>
      member.id === id ? { ...member, can_build_wiki: value } : member,
    ),
  };
}

/** 成员列表里把某个人的 denied_plugins 换成 denied（乐观更新与失败回滚共用）。 */
function withDeniedPlugins(
  data: MembersData | null,
  id: number,
  denied: string[],
): MembersData | null {
  if (data === null) return null;
  return {
    ...data,
    users: data.users.map((member) =>
      member.id === id ? { ...member, denied_plugins: denied } : member,
    ),
  };
}

export function MembersPage() {
  const me = useIdentity();
  const meId = me?.id ?? null;
  const { hash } = useLocation();
  // 模块列的 checkbox 名单来自站点配置（启用的插件）；按用户收回的名单在成员行上。
  const { plugins: sitePlugins } = useSiteConfig();

  const [data, setData] = useState<MembersData | null>(null);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ level: "ok" | "err"; text: string } | null>(null);

  /** 当前 Tab：落 #mcp 深链直接激活 MCP 接入，其余默认人员。 */
  const [tab, setTab] = useState<AdminTab>(() => (hash === "#mcp" ? "mcp" : "people"));

  /** 站点设置：settings = 后端已保存的值；visibility = 单选里正在选的值。 */
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [visibility, setVisibility] = useState<ChatVisibility>("all");
  const [settingsError, setSettingsError] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  /** 正在提交权限开关的那个成员 id：一颗开关一趟，避免连点打成两趟。 */
  const [permissionBusy, setPermissionBusy] = useState<number | null>(null);

  /** 正在提交模块 checkbox 的那个成员 id：单飞闸，与 permissionBusy 同一条纪律。 */
  const [pluginBusy, setPluginBusy] = useState<number | null>(null);

  /** 额度弹窗：以百万 token 为单位的输入 + 「无限额度」勾选（勾选时禁用输入）。 */
  const [quotaValue, setQuotaValue] = useState("");
  const [quotaUnlimited, setQuotaUnlimited] = useState(false);

  const [inviteName, setInviteName] = useState("");
  const [creating, setCreating] = useState(false);
  const [tokenPanel, setTokenPanel] = useState<TokenPanel | null>(null);

  const [modal, setModal] = useState<ModalState | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [modalError, setModalError] = useState("");
  const [busy, setBusy] = useState(false);

  const seq = useRef(0);
  /** 打开弹窗的那颗按钮：关掉/成功后焦点还给谁（键盘用户不许被扔回 body）。 */
  const returnFocus = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    const my = (seq.current += 1);
    setLoading(true);
    setError("");
    setForbidden(false);
    setSettingsError("");
    try {
      const [membersRes, settingsRes] = await Promise.allSettled([
        apiGet<unknown>("/api/members"),
        apiGet<unknown>("/api/admin/settings"),
      ]);
      if (seq.current !== my) return;
      // 两个接口都是管理员专属：任一 403 就整页拦。401 由 apiGet 整页跳登录。
      for (const res of [membersRes, settingsRes]) {
        if (res.status !== "rejected" || !(res.reason instanceof ApiError)) continue;
        if (res.reason.status === 401) return;
        if (res.reason.status === 403) {
          setForbidden(true);
          setData(null);
          return;
        }
      }
      if (membersRes.status === "rejected") {
        setError(errText(membersRes.reason, "成员列表没取到"));
        return;
      }
      setData(normalizeMembers(membersRes.value));
      // 设置是附加的一块：它挂了不该把成员表一起拖黑，这一块自己说"没取到"并可重试。
      if (settingsRes.status === "fulfilled") {
        const saved = normalizeSiteSettings(settingsRes.value);
        setSettings(saved);
        setVisibility(saved.chat_visibility);
      } else {
        setSettings(null);
        setSettingsError(errText(settingsRes.reason, "站点设置没取到"));
      }
    } catch (e) {
      if (seq.current !== my) return;
      setError(errText(e, "成员列表没取到"));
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

  // /mcp 重定向到 /members#mcp：hash 深链激活 MCP Tab（旧的锚点滚动做法退场——
  // 内容收进 Tab 后滚动没有意义，直接把那一页摆出来）。
  useEffect(() => {
    if (hash === "#mcp") setTab("mcp");
  }, [hash]);

  function rememberFocus() {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  function restoreFocus() {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target !== null && target.isConnected) target.focus();
  }

  function openRename(member: Member) {
    rememberFocus();
    setModalError("");
    setRenameValue(member.name);
    setModal({ kind: "rename", member });
  }

  function openRemove(member: Member) {
    rememberFocus();
    setModalError("");
    setModal({ kind: "remove", member });
  }

  function openReset(member: Member) {
    rememberFocus();
    setModalError("");
    setModal({ kind: "reset", member });
  }

  function openRevoke(invite: Invite) {
    rememberFocus();
    setModalError("");
    setModal({ kind: "revoke", invite });
  }

  function openQuota(member: Member) {
    rememberFocus();
    setModalError("");
    setQuotaUnlimited(member.token_quota === null);
    setQuotaValue(member.token_quota === null ? "" : String(member.token_quota / 1_000_000));
    setModal({ kind: "quota", member });
  }

  function openUsage(member: Member) {
    rememberFocus();
    setModalError("");
    setModal({ kind: "usage", member });
  }

  function closeModal() {
    if (busy) return;
    setModal(null);
    setModalError("");
    restoreFocus();
  }

  async function reloadAfter(okText: string) {
    setNotice({ level: "ok", text: okText });
    await load();
  }

  async function confirmModal() {
    if (modal === null) return;
    setBusy(true);
    setModalError("");
    try {
      if (modal.kind === "rename") {
        const form = new FormData();
        form.set("name", renameValue.trim());
        await apiPostForm<{ ok: boolean }>(`/api/members/${modal.member.id}/rename`, form);
        setModal(null);
        restoreFocus();
        await reloadAfter("姓名已改。");
      } else if (modal.kind === "remove") {
        await apiPost<{ ok: boolean }>(`/api/members/${modal.member.id}/remove`);
        setModal(null);
        restoreFocus();
        await reloadAfter("成员已停用。");
      } else if (modal.kind === "reset") {
        const got = await apiPost<{ token: string }>(`/api/members/${modal.member.id}/reset-login`);
        setModal(null);
        restoreFocus();
        setTokenPanel({
          title: `${modal.member.name} 的重置链接`,
          link: inviteUrl(originOf(), got.token),
        });
        await reloadAfter("重置链接已生成，只显示这一次。");
      } else if (modal.kind === "quota") {
        // 勾选「无限额度」提交 null；否则把百万单位的输入折算成 token 整数。
        // null 有两种来源：勾选无限（合法）与输入不合法（要拦）——只拦后者。
        const quota = quotaUnlimited ? null : quotaFromInput(quotaValue);
        if (!quotaUnlimited && quota === null) {
          setModalError("额度要填 0 或正数（单位：百万 token）");
          return;
        }
        await apiPatch<{ ok: boolean; token_quota: number | null }>(
          `/api/members/${modal.member.id}/quota`,
          { token_quota: quota },
        );
        setModal(null);
        restoreFocus();
        await reloadAfter("Token 额度已调整。");
      } else if (modal.kind === "usage") {
        await apiPost<{ ok: boolean }>(`/api/members/${modal.member.id}/usage/reset`);
        setModal(null);
        restoreFocus();
        await reloadAfter("用量已清零，重新累计。");
      } else {
        await apiPost<{ ok: boolean }>(`/api/members/invites/${modal.invite.id}/revoke`);
        setModal(null);
        restoreFocus();
        await reloadAfter("邀请链接已作废。");
      }
    } catch (e) {
      setModalError(errText(e, "操作没成功"));
    } finally {
      setBusy(false);
    }
  }

  /** 站点设置保存：PATCH 回来以服务端归一化后的值为准（不拿本地选择当结果）。 */
  async function saveSettings() {
    if (savingSettings || settings === null || visibility === settings.chat_visibility) return;
    setSavingSettings(true);
    setNotice(null);
    try {
      const raw = await apiPatch<unknown>("/api/admin/settings", { chat_visibility: visibility });
      const saved = normalizeSiteSettings(raw);
      setSettings(saved);
      setVisibility(saved.chat_visibility);
      setSettingsError("");
      setNotice({ level: "ok", text: "站点设置已保存，下一次请求就生效。" });
    } catch (e) {
      // 保存失败就把单选退回"当前真的生效的那个值"，别让界面显示一个没写进去的选择。
      setVisibility(settings.chat_visibility);
      setNotice({ level: "err", text: errText(e, "设置没保存") });
    } finally {
      setSavingSettings(false);
    }
  }

  /**
   * 成员「可建设 wiki」开关。先乐观改（开关必须跟手），失败回滚并挂横幅——
   * 403/400 的人话由后端给（管理员那行压根没有开关，正常点不出来）。
   */
  async function togglePermission(member: Member) {
    if (permissionBusy !== null) return;
    const next = !member.can_build_wiki;
    setPermissionBusy(member.id);
    setNotice(null);
    setData((prev) => withPermission(prev, member.id, next));
    try {
      await apiPatch<{ ok: boolean }>(`/api/members/${member.id}/permissions`, {
        can_build_wiki: next,
      });
      setNotice({
        level: "ok",
        text: next
          ? `${member.name} 现在可以建设 wiki。`
          : `${member.name} 现在只能使用 wiki。`,
      });
    } catch (e) {
      setData((prev) => withPermission(prev, member.id, member.can_build_wiki));
      setNotice({ level: "err", text: errText(e, "权限没改成") });
    } finally {
      setPermissionBusy(null);
    }
  }

  /**
   * 成员模块 checkbox。先乐观改（checkbox 必须跟手），失败回滚并挂横幅——
   * 与 togglePermission 同一套范式。PATCH 交整组 denied 列表（后端整组替换）；
   * 管理员那行压根没有 checkbox，正常点不出来。
   */
  async function togglePlugin(member: Member, pluginId: string) {
    if (pluginBusy !== null) return;
    const next = toggleDenied(member.denied_plugins, pluginId);
    const label = sitePlugins.find((p) => p.id === pluginId)?.name ?? pluginId;
    setPluginBusy(member.id);
    setNotice(null);
    setData((prev) => withDeniedPlugins(prev, member.id, next));
    try {
      await apiPatch<{ ok: boolean; denied_plugins: string[] }>(
        `/api/members/${member.id}/plugins`,
        { denied_plugins: next },
      );
      setNotice({
        level: "ok",
        text: next.includes(pluginId)
          ? `已收回 ${member.name} 的「${label}」模块。`
          : `已恢复 ${member.name} 的「${label}」模块。`,
      });
    } catch (e) {
      setData((prev) => withDeniedPlugins(prev, member.id, member.denied_plugins));
      setNotice({ level: "err", text: errText(e, "模块权限没改成") });
    } finally {
      setPluginBusy(null);
    }
  }

  async function createInvite(e: FormEvent) {
    e.preventDefault();
    const name = inviteName.trim();
    if (name === "" || creating) return;
    setCreating(true);
    setNotice(null);
    try {
      const form = new FormData();
      form.set("name", name);
      const got = await apiPostForm<{ token: string }>("/api/members/invites", form);
      setInviteName("");
      setTokenPanel({ title: `给 ${name} 的注册邀请`, link: inviteUrl(originOf(), got.token) });
      await reloadAfter("注册邀请已生成，只显示这一次。");
    } catch (err) {
      setNotice({ level: "err", text: errText(err, "邀请没建成") });
    } finally {
      setCreating(false);
    }
  }

  if (loading && data === null && !forbidden) {
    return (
      <div className="paper-page">
        <div className="paper-page-inner">
          <p className="vault-state" role="status">
            管理与设置加载中…
          </p>
        </div>
      </div>
    );
  }

  if (forbidden) {
    return (
      <div className="paper-page">
        <div className="paper-page-inner">
          <div className="vault-empty">
            <h1>只有管理员能看这一块</h1>
            <p>成员、邀请与站点设置是管理员的事；你要是需要加人，找管理员发一条邀请链接。</p>
            <Link className="btn" to="/">
              回对话
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (error !== "" || data === null) {
    return (
      <div className="paper-page">
        <div className="paper-page-inner">
          <div className="vault-error">
            <div className="banner err" role="alert">
              {error || "成员列表没取到"}
            </div>
            <div className="acts">
              <button type="button" className="btn" onClick={() => void load()}>
                重试
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const peopleRows = buildPeopleRows(data.users, data.invites);

  return (
    <div className="paper-page">
      <div className="paper-page-inner">
        <header className="paper-head">
          <h1>管理与设置</h1>
          <p className="paper-sub">
            共 {data.users.length} 人。站点设置改完立刻生效；邀请链接只显示一次。
          </p>
        </header>

        {notice !== null && (
          <div className={`banner ${notice.level === "ok" ? "info" : "err"}`} role="status">
            {notice.text}
          </div>
        )}

        {tokenPanel !== null && (
          <section className="token-panel" aria-label="一次性链接">
            <div className="token-head">
              <strong>{tokenPanel.title}</strong>
              <button
                type="button"
                className="links"
                aria-label="收起这条链接"
                onClick={() => setTokenPanel(null)}
              >
                ×
              </button>
            </div>
            <p className="token-link">
              <code>{tokenPanel.link}</code>
              <CopyButton text={tokenPanel.link} />
            </p>
            <p className="token-hint">这条链接只显示这一次；刷新后找不回来，请现在就复制保存。</p>
          </section>
        )}

        <Tabs
          items={ADMIN_TABS}
          activeKey={tab}
          onChange={(key) => setTab(key as AdminTab)}
          idBase="admin"
          ariaLabel="管理与设置"
        >
          {tab === "people" && (
            <section className="paper-section" aria-labelledby="people-title">
              <h2 id="people-title">人员</h2>
              <form className="inline-form" onSubmit={(e) => void createInvite(e)}>
                <label className="sr" htmlFor="invite-name">
                  受邀人姓名
                </label>
                <input
                  id="invite-name"
                  className="input"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="受邀人姓名"
                  maxLength={MEMBER_NAME_MAX}
                />
                <button type="submit" className="btn pri" disabled={creating || inviteName.trim() === ""}>
                  {creating ? "添加中…" : "添加成员"}
                </button>
              </form>
              {peopleRows.length === 0 ? (
                <p className="muted member-empty">还没有成员，也没有待注册的邀请。</p>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">姓名</th>
                        <th scope="col">状态</th>
                        <th scope="col">建设权限</th>
                        <th scope="col">Token 额度</th>
                        <th scope="col">模块</th>
                        <th scope="col">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {peopleRows.map((row) => {
                        if (row.kind === "invited") {
                          return (
                            <tr className="invite-row" key={row.key}>
                              <td>
                                <span className="user-name">{row.name}</span>
                              </td>
                              <td>
                                <span className="pill mini">{row.statusLabel}</span>
                              </td>
                              <td>
                                <span className="muted">—</span>
                              </td>
                              <td>
                                <span className="muted">—</span>
                              </td>
                              <td>
                                <span className="muted">—</span>
                              </td>
                              <td className="row-actions">
                                <button
                                  type="button"
                                  className="btn mini danger"
                                  onClick={() => openRevoke(row.invite)}
                                >
                                  作废
                                </button>
                              </td>
                            </tr>
                          );
                        }
                        const user = row.member;
                        return (
                          <tr className={row.off ? "user-row off" : "user-row"} key={row.key}>
                            <td>
                              <span className="user-name">{user.name}</span>
                              {user.id === meId && <span className="muted">（我）</span>}
                              {row.resetPending && (
                                <span
                                  className="pill mini reset-tag"
                                  title="已生成重置口令链接，等本人使用；链接只显示一次，要重发就再点「重置口令」。"
                                >
                                  重置链接待用
                                </span>
                              )}
                            </td>
                            <td>{row.statusLabel}</td>
                            <td>
                              {row.isAdmin ? (
                                <span className="muted">全部权限</span>
                              ) : row.off ? (
                                <span className="muted">—</span>
                              ) : (
                                <label
                                  className="perm-toggle"
                                  title={
                                    user.can_build_wiki
                                      ? "关闭后只能查询、搜索、阅读；不能摄入材料或改/删已有页（查询结果仍可整理成查询/对照/摘要页）"
                                      : "打开后可以摄入材料、让智能体建/改/删 wiki 页"
                                  }
                                >
                                  <input
                                    type="checkbox"
                                    checked={user.can_build_wiki}
                                    disabled={permissionBusy === user.id}
                                    onChange={() => void togglePermission(user)}
                                  />
                                  可建设 wiki
                                </label>
                              )}
                            </td>
                            <td>
                              {row.isAdmin ? (
                                <span className="muted">无限</span>
                              ) : row.off ? (
                                <span className="muted">—</span>
                              ) : (
                                <span className="quota-cell">
                                  {quotaLabel(user)}
                                  <button
                                    type="button"
                                    className="btn mini"
                                    onClick={() => openQuota(user)}
                                  >
                                    调整
                                  </button>
                                </span>
                              )}
                            </td>
                            <td>
                              {sitePlugins.length === 0 ? (
                                <span className="muted">—</span>
                              ) : row.isAdmin ? (
                                <span className="muted">全部模块</span>
                              ) : row.off ? (
                                <span className="muted">—</span>
                              ) : (
                                <span className="plugin-toggles">
                                  {sitePlugins.map((plugin) => (
                                    <label
                                      className="perm-toggle"
                                      key={plugin.id}
                                      title={
                                        user.denied_plugins.includes(plugin.id)
                                          ? "打开后恢复这个模块的入口与页面"
                                          : "关闭后收回这个模块：导航与深链都不再可用"
                                      }
                                    >
                                      <input
                                        type="checkbox"
                                        checked={!user.denied_plugins.includes(plugin.id)}
                                        disabled={pluginBusy === user.id}
                                        onChange={() => void togglePlugin(user, plugin.id)}
                                      />
                                      {plugin.name}
                                    </label>
                                  ))}
                                </span>
                              )}
                            </td>
                            <td className="row-actions">
                              {row.off && !row.isAdmin ? (
                                <span className="muted">—</span>
                              ) : (
                                <>
                                  <button type="button" className="btn mini" onClick={() => openRename(user)}>
                                    改名
                                  </button>
                                  <button type="button" className="btn mini" onClick={() => openReset(user)}>
                                    重置口令
                                  </button>
                                  {!row.isAdmin && !row.off && (
                                    <button
                                      type="button"
                                      className="btn mini"
                                      onClick={() => openUsage(user)}
                                    >
                                      用量清零
                                    </button>
                                  )}
                                  {canRemove(user, meId) && (
                                    <button
                                      type="button"
                                      className="btn mini danger"
                                      onClick={() => openRemove(user)}
                                    >
                                      停用
                                    </button>
                                  )}
                                </>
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
          )}

          {tab === "mcp" && <McpPanel />}

          {tab === "settings" && (
            <section className="paper-section" aria-labelledby="settings-title">
              <h2 id="settings-title">站点设置</h2>
              {settings === null ? (
                <div className="vault-error">
                  <div className="banner err" role="alert">
                    {settingsError || "站点设置没取到"}
                  </div>
                  <div className="acts">
                    <button type="button" className="btn" onClick={() => void load()}>
                      重试
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <fieldset className="setting-group">
                    <legend className="setting-legend">对话可见范围</legend>
                    <label className="setting-option">
                      <input
                        type="radio"
                        name="chat_visibility"
                        value="all"
                        checked={visibility === "all"}
                        onChange={() => setVisibility("all")}
                      />
                      <span>
                        所有人可见
                        <span className="setting-hint">成员能看到并参与全站会话（默认）</span>
                      </span>
                    </label>
                    <label className="setting-option">
                      <input
                        type="radio"
                        name="chat_visibility"
                        value="own"
                        checked={visibility === "own"}
                        onChange={() => setVisibility("own")}
                      />
                      <span>
                        成员只看自己的
                        <span className="setting-hint">各自的会话只对本人可见；管理员仍看全部</span>
                      </span>
                    </label>
                  </fieldset>
                  <p className="setting-note">管理员始终能看到全部会话，不受这个开关影响。</p>
                  <div className="acts">
                    <button
                      type="button"
                      className="btn pri"
                      disabled={savingSettings || visibility === settings.chat_visibility}
                      onClick={() => void saveSettings()}
                    >
                      {savingSettings ? "保存中…" : "保存设置"}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
        </Tabs>
      </div>

      {modal !== null && modal.kind === "rename" && (
        <Modal
          title={`给「${modal.member.name}」改名`}
          confirmLabel="保存"
          busy={busy}
          error={modalError}
          confirmDisabled={!validMemberName(renameValue)}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <label className="field" htmlFor="rename-input">
            新姓名
          </label>
          <input
            id="rename-input"
            className="input"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            maxLength={MEMBER_NAME_MAX}
            autoFocus
          />
          <p className="modal-tip">姓名会显示在会话、引注与成员列表里。</p>
        </Modal>
      )}

      {modal !== null && modal.kind === "remove" && (
        <Modal
          title={`停用「${modal.member.name}」？`}
          confirmLabel="停用"
          danger
          busy={busy}
          error={modalError}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <p className="consequence">
            停用后他不能再登录；历史消息、引注与版本都会保留，不会删数据。
          </p>
        </Modal>
      )}

      {modal !== null && modal.kind === "reset" && (
        <Modal
          title={`给「${modal.member.name}」发重置链接？`}
          confirmLabel="生成链接"
          busy={busy}
          error={modalError}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <p className="consequence">
            会生成一条只能重设口令的邀请链接，发给他之后由他自己设置新密码。链接只显示一次。
          </p>
        </Modal>
      )}

      {modal !== null && modal.kind === "revoke" && (
        <Modal
          title="作废这条邀请链接？"
          confirmLabel="作废"
          danger
          busy={busy}
          error={modalError}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <p className="consequence">
            作废后这条链接立刻失效；已经用它注册或重置过的人不受影响。
          </p>
        </Modal>
      )}

      {modal !== null && modal.kind === "quota" && (
        <Modal
          title={`给「${modal.member.name}」调整 Token 额度`}
          confirmLabel="保存"
          busy={busy}
          error={modalError}
          confirmDisabled={!quotaUnlimited && quotaFromInput(quotaValue) === null}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <label className="field" htmlFor="quota-input">
            额度（百万 token）
          </label>
          <input
            id="quota-input"
            className="input"
            type="number"
            min="0"
            step="0.1"
            value={quotaValue}
            onChange={(e) => setQuotaValue(e.target.value)}
            disabled={quotaUnlimited}
            autoFocus
          />
          <label className="perm-toggle quota-unlimited">
            <input
              type="checkbox"
              checked={quotaUnlimited}
              onChange={(e) => setQuotaUnlimited(e.target.checked)}
            />
            无限额度
          </label>
          <p className="modal-tip">
            以百万（M）token 为单位，支持小数；勾选「无限额度」就不受限制。当前已用{" "}
            {formatTokens(modal.member.tokens_used)}。
          </p>
        </Modal>
      )}

      {modal !== null && modal.kind === "usage" && (
        <Modal
          title={`把「${modal.member.name}」的用量清零？`}
          confirmLabel="清零"
          busy={busy}
          error={modalError}
          onConfirm={() => void confirmModal()}
          onClose={closeModal}
        >
          <p className="consequence">
            清零后已用 token 从 0 重新累计；额度不变，历史消息与引注不受影响。
          </p>
        </Modal>
      )}
    </div>
  );
}
