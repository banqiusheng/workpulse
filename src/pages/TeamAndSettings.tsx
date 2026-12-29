import React, { useEffect, useState } from "react";
import {
  BellRing,
  Building2,
  Check,
  Copy,
  Cpu,
  Edit3,
  KeyRound,
  Layers,
  Plus,
  Send,
  Zap,
} from "lucide-react";
import { apiFetch, clearAllSwrCache } from "../api";
import { AvatarBadge } from "../components/VisualPrimitives";
import type {
  AllIntegrationsPublic,
  LlmSettingsPublic,
  UserPublic,
  WebhookSettings,
} from "../../shared/types";

// ============================================================================
// 1. 团队成员、职责与三方平台身份/会议别名映射页
// ============================================================================

interface MemberWithCount extends UserPublic {
  activeProjectCount?: number;
}

export function TeamMembersPage({ embedded = false }: { embedded?: boolean }) {
  const [users, setUsers] = useState<MemberWithCount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [initialPassword, setInitialPassword] = useState("");
  const [systemRole, setSystemRole] = useState<"admin" | "member">("member");
  const [jobTitle, setJobTitle] = useState("");
  const [generalResp, setGeneralResp] = useState("");
  const [phone, setPhone] = useState("");
  const [meetingAliases, setMeetingAliases] = useState("");
  const [feishuOpenId, setFeishuOpenId] = useState("");
  const [wecomUserId, setWecomUserId] = useState("");
  const [dingtalkUserId, setDingtalkUserId] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const [createdCredential, setCreatedCredential] = useState<{
    name: string;
    username: string;
    password: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const [resetTarget, setResetTarget] = useState<MemberWithCount | null>(null);
  const [resetPwd, setResetPwd] = useState("");

  async function loadUsers() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ users: MemberWithCount[] }>("/api/users");
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载人员列表失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadUsers();
  }, []);

  function openCreate() {
    setModalMode("create");
    setEditingId(null);
    setUsername("");
    setName("");
    setInitialPassword("123456");
    setSystemRole("member");
    setJobTitle("");
    setGeneralResp("");
    setPhone("");
    setMeetingAliases("");
    setFeishuOpenId("");
    setWecomUserId("");
    setDingtalkUserId("");
    setIsActive(true);
  }

  function openEdit(u: MemberWithCount) {
    setModalMode("edit");
    setEditingId(u.id);
    setUsername(u.username);
    setName(u.name);
    setSystemRole(u.systemRole);
    setJobTitle(u.jobTitle);
    setGeneralResp(u.generalResponsibilities);
    setPhone(u.phone ?? "");
    setMeetingAliases(u.meetingAliases ?? "");
    setFeishuOpenId(u.feishuOpenId ?? "");
    setWecomUserId(u.wecomUserId ?? "");
    setDingtalkUserId(u.dingtalkUserId ?? "");
    setIsActive(u.isActive);
  }

  async function handleSaveMember(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (modalMode === "create") {
        await apiFetch("/api/users", {
          method: "POST",
          body: JSON.stringify({
            username,
            name,
            initialPassword,
            systemRole,
            jobTitle,
            generalResponsibilities: generalResp,
            phone,
            meetingAliases,
            feishuOpenId,
            wecomUserId,
            dingtalkUserId,
          }),
        });
        setCreatedCredential({ name, username: username.toLowerCase(), password: initialPassword });
        setCopied(false);
        setModalMode(null);
        clearAllSwrCache();
        await loadUsers();
      } else if (modalMode === "edit" && editingId) {
        await apiFetch(`/api/users/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify({
            name,
            systemRole,
            jobTitle,
            generalResponsibilities: generalResp,
            phone,
            meetingAliases,
            feishuOpenId,
            wecomUserId,
            dingtalkUserId,
            isActive,
          }),
        });
        setToast(`已更新 ${name} 的职责与平台身份映射信息`);
        setModalMode(null);
        clearAllSwrCache();
        await loadUsers();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/users/${resetTarget.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ newPassword: resetPwd }),
      });
      setCreatedCredential({
        name: resetTarget.name,
        username: resetTarget.username,
        password: resetPwd,
      });
      setResetTarget(null);
      setToast(`已重置 ${resetTarget.name} 的登录口令`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重置口令失败");
    } finally {
      setSaving(false);
    }
  }

  async function copyInviteText() {
    if (!createdCredential) return;
    const text = `【团队工作梳理与甘特协同台】\n访问地址：${window.location.origin}\n快捷填报：${window.location.origin}/checkin\n姓名：${createdCredential.name}\n登录账号：${createdCredential.username}\n初始密码：${createdCredential.password}`;
    await navigator.clipboard.writeText(text);
    setCopied(true);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {embedded ? (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13.5, color: "var(--ink-muted)" }}>
            共 {users.length} 名成员 · 维护常态职责、会议语音别名与飞书/企微/钉钉账号绑定
          </span>
          <button type="button" className="btn-primary" onClick={openCreate}>
            <Plus size={15} />
            <span>添加成员</span>
          </button>
        </div>
      ) : (
        <header className="page-header">
          <h1 className="page-title">人员与职责</h1>
          <button type="button" className="btn-primary" onClick={openCreate}>
            <Plus size={15} />
            <span>添加成员</span>
          </button>
        </header>
      )}

      {error && <div className="banner-error">{error}</div>}
      {toast && <div className="banner-ok">{toast}</div>}

      {createdCredential && (
        <section className="warm-well" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={{ fontSize: 14 }}>
            <strong>{createdCredential.name}</strong> 的登录账号已就绪：账号{" "}
            <code className="num">{createdCredential.username}</code>，密码{" "}
            <code className="num">{createdCredential.password}</code>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn-primary" onClick={() => void copyInviteText()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{copied ? "已复制通知" : "一键复制登录通知"}</span>
            </button>
            <button type="button" className="btn-secondary" onClick={() => setCreatedCredential(null)}>
              收起
            </button>
          </div>
        </section>
      )}

      <section className="report-list-shell">
        {loading ? (
          <div style={{ padding: 20, color: "var(--ink-muted)" }}>正在加载成员名册...</div>
        ) : (
          <div>
            {users.map((u) => (
              <div
                key={u.id}
                className="report-accordion-item"
                style={{
                  padding: "14px 20px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 16,
                  flexWrap: "wrap",
                  opacity: u.isActive ? 1 : 0.55,
                }}
              >
                <div style={{ display: "flex", gap: 12, alignItems: "center", flex: "1 1 420px", minWidth: 0 }}>
                  <AvatarBadge name={u.name} size={36} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginBottom: 3 }}>
                      <strong style={{ fontSize: 15 }}>{u.name}</strong>
                      <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                        {u.jobTitle || "成员"} · <span className="num">{u.username}</span>
                      </span>
                      {u.systemRole === "admin" && (
                        <span className="badge badge-charcoal">管理员</span>
                      )}
                      {u.meetingAliases && (
                        <span className="badge badge-warn">别名：{u.meetingAliases}</span>
                      )}
                      {u.feishuOpenId && <span className="badge badge-ok">飞书</span>}
                      {u.wecomUserId && <span className="badge badge-ok">企微</span>}
                      {u.dingtalkUserId && <span className="badge badge-ok">钉钉</span>}
                      {!u.isActive && <span className="badge badge-risk">已停用</span>}
                    </div>
                    <div
                      style={{
                        fontSize: 13,
                        color: "var(--ink-secondary)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      职责：{u.generalResponsibilities || "暂未填写"}
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn-secondary" onClick={() => openEdit(u)}>
                    <Edit3 size={13} />
                    <span>编辑</span>
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => {
                      setResetTarget(u);
                      setResetPwd("");
                    }}
                  >
                    <KeyRound size={13} />
                    <span>重置密码</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {modalMode && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="成员职责与平台映射">
          <div className="modal-card" style={{ maxWidth: 600 }}>
            <h2 style={{ margin: "0 0 16px", fontSize: 20, fontWeight: 800 }}>
              {modalMode === "create" ? "添加新成员与职责映射" : `编辑成员：${name}`}
            </h2>
            <form onSubmit={handleSaveMember} style={{ display: "flex", flexDirection: "column", gap: 13 }}>
              <div className="two-col-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="um-name">真实姓名</label>
                  <input
                    id="um-name"
                    className="input-control"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="um-user">登录账号（推荐手机号）</label>
                  <input
                    id="um-user"
                    className="input-control"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={modalMode === "edit"}
                    required
                  />
                </div>
              </div>

              <div className="two-col-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="um-job">岗位头衔</label>
                  <input
                    id="um-job"
                    className="input-control"
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    required
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="um-role">系统角色</label>
                  <select
                    id="um-role"
                    className="select-control"
                    value={systemRole}
                    onChange={(e) => setSystemRole(e.target.value as "admin" | "member")}
                  >
                    <option value="member">普通成员</option>
                    <option value="admin">系统管理员</option>
                  </select>
                </div>
              </div>

              {modalMode === "create" && (
                <div className="field-group">
                  <label className="field-label" htmlFor="um-pwd">初始登录密码</label>
                  <input
                    id="um-pwd"
                    className="input-control"
                    value={initialPassword}
                    onChange={(e) => setInitialPassword(e.target.value)}
                    minLength={6}
                    required
                  />
                </div>
              )}

              <div className="field-group">
                <label className="field-label" htmlFor="um-resp">公司级常态职责描述</label>
                <textarea
                  id="um-resp"
                  className="textarea-control"
                  style={{ minHeight: 84 }}
                  value={generalResp}
                  onChange={(e) => setGeneralResp(e.target.value)}
                  required
                />
              </div>

              <div className="sand-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <strong style={{ fontSize: 13.5 }}>
                  会议语音识别别名 & 办公平台绑定（选填 · OAuth 免登时可按手机号/姓名自动补绑）
                </strong>
                <div className="two-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="um-phone">手机号（用于飞书/钉钉免登自动匹配）</label>
                    <input
                      id="um-phone"
                      className="input-control num"
                      placeholder="138..."
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="um-alias">会议常被叫的昵称/简称（逗号分隔）</label>
                    <input
                      id="um-alias"
                      className="input-control"
                      placeholder="例如：圆圆,小郑,郑助"
                      value={meetingAliases}
                      onChange={(e) => setMeetingAliases(e.target.value)}
                    />
                  </div>
                </div>

                <div className="three-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="um-fs">飞书 OpenID</label>
                    <input
                      id="um-fs"
                      className="input-control"
                      placeholder="ou_..."
                      value={feishuOpenId}
                      onChange={(e) => setFeishuOpenId(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="um-wc">企业微信 UserID</label>
                    <input
                      id="um-wc"
                      className="input-control"
                      placeholder="ZhangSan"
                      value={wecomUserId}
                      onChange={(e) => setWecomUserId(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="um-dt">钉钉 UserID</label>
                    <input
                      id="um-dt"
                      className="input-control"
                      placeholder="staffId"
                      value={dingtalkUserId}
                      onChange={(e) => setDingtalkUserId(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {modalMode === "edit" && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>账号启用中</span>
                </label>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button type="button" className="btn-secondary" onClick={() => setModalMode(null)}>
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  {saving ? "保存中..." : "保存成员信息"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="重置登录口令">
          <div className="modal-card" style={{ maxWidth: 420 }}>
            <h3 style={{ margin: "0 0 12px", fontSize: 18, fontWeight: 800 }}>
              重置 {resetTarget.name} 的登录密码
            </h3>
            <form onSubmit={handleResetPassword} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="field-group">
                <label className="field-label" htmlFor="rp-input">新初始密码（至少 6 位）</label>
                <input
                  id="rp-input"
                  className="input-control"
                  value={resetPwd}
                  onChange={(e) => setResetPwd(e.target.value)}
                  minLength={6}
                  required
                />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button type="button" className="btn-secondary" onClick={() => setResetTarget(null)}>
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  确认重置
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 2. 系统设置页（AI 网关 + 飞书/企微/钉钉/腾讯会议全可配置接入中心 + 开源品牌配置）
// ============================================================================

const MODEL_PRESETS = [
  {
    label: "Google Gemini 官方",
    provider: "gemini" as const,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    fastModel: "gemini-2.5-flash",
    reasoningModel: "gemini-2.5-flash",
  },
  {
    label: "DeepSeek 官方 API",
    provider: "openai_compatible" as const,
    baseUrl: "https://api.deepseek.com/v1",
    fastModel: "deepseek-chat",
    reasoningModel: "deepseek-chat",
  },
  {
    label: "阿里云百炼（通义千问）",
    provider: "openai_compatible" as const,
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    fastModel: "qwen-plus",
    reasoningModel: "qwen-max",
  },
  {
    label: "OpenAI 官方 / 兼容网关",
    provider: "openai_compatible" as const,
    baseUrl: "https://api.openai.com/v1",
    fastModel: "gpt-4o-mini",
    reasoningModel: "gpt-4o",
  },
];

export function SettingsPage() {
  const [sectionTab, setSectionTab] = useState<"integrations" | "llm" | "brand_cron">(
    "integrations"
  );
  const [imTab, setImTab] = useState<"feishu" | "wecom" | "dingtalk">("feishu");

  const [llmInfo, setLlmInfo] = useState<LlmSettingsPublic | null>(null);
  const [provider, setProvider] = useState<"gemini" | "openai_compatible">("gemini");
  const [baseUrl, setBaseUrl] = useState("https://generativelanguage.googleapis.com/v1beta");
  const [fastModel, setFastModel] = useState("gemini-2.5-flash");
  const [reasoningModel, setReasoningModel] = useState("gemini-2.5-flash");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingLlm, setSavingLlm] = useState(false);
  const [testingLlm, setTestingLlm] = useState(false);

  const [webhook, setWebhook] = useState<WebhookSettings>({
    enabled: false,
    platform: "wecom",
    webhookUrl: "",
    remindMissingAt18: true,
    pushDigestAt2130: true,
  });

  // 三大平台与品牌配置状态
  const [intgPublic, setIntgPublic] = useState<AllIntegrationsPublic | null>(null);
  const [brandName, setBrandName] = useState("脉搏工坊");
  const [brandSubtitle, setBrandSubtitle] = useState("项目甘特 · 每日梳理 · 成长画像");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");

  const [fsEnabled, setFsEnabled] = useState(false);
  const [fsAppId, setFsAppId] = useState("");
  const [fsAppSecret, setFsAppSecret] = useState("");
  const [fsVerifyToken, setFsVerifyToken] = useState("");
  const [fsBotWebhook, setFsBotWebhook] = useState("");
  const [fsCardCheckin, setFsCardCheckin] = useState(true);
  const [fsMeetingSync, setFsMeetingSync] = useState(true);

  const [wcEnabled, setWcEnabled] = useState(false);
  const [wcCorpId, setWcCorpId] = useState("");
  const [wcAgentId, setWcAgentId] = useState("");
  const [wcCorpSecret, setWcCorpSecret] = useState("");
  const [wcBotWebhook, setWcBotWebhook] = useState("");
  const [wcChatCheckin, setWcChatCheckin] = useState(true);
  const [wcTencentMtg, setWcTencentMtg] = useState(true);

  const [dtEnabled, setDtEnabled] = useState(false);
  const [dtAppKey, setDtAppKey] = useState("");
  const [dtAppSecret, setDtAppSecret] = useState("");
  const [dtRobotCode, setDtRobotCode] = useState("");
  const [dtBotWebhook, setDtBotWebhook] = useState("");
  const [dtSignSecret, setDtSignSecret] = useState("");

  const [savingIntg, setSavingIntg] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [savingWh, setSavingWh] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function loadSettings() {
    try {
      const res = await apiFetch<{
        llm: LlmSettingsPublic;
        webhook: WebhookSettings;
        integrations?: AllIntegrationsPublic;
      }>("/api/settings");
      setLlmInfo(res.llm);
      setProvider(res.llm.provider);
      setBaseUrl(res.llm.baseUrl);
      setFastModel(res.llm.fastModel);
      setReasoningModel(res.llm.reasoningModel);
      setWebhook(res.webhook);

      if (res.integrations) {
        const ig = res.integrations;
        setIntgPublic(ig);
        setBrandName(ig.brand.brandName);
        setBrandSubtitle(ig.brand.brandSubtitle);
        setPublicBaseUrl(ig.brand.publicBaseUrl);

        setFsEnabled(ig.feishu.enabled);
        setFsAppId(ig.feishu.appId);
        setFsBotWebhook(ig.feishu.botWebhookUrl);
        setFsCardCheckin(ig.feishu.enableInteractiveCardCheckin);
        setFsMeetingSync(ig.feishu.enableMeetingAutoSync);

        setWcEnabled(ig.wecom.enabled);
        setWcCorpId(ig.wecom.corpId);
        setWcAgentId(ig.wecom.agentId);
        setWcBotWebhook(ig.wecom.botWebhookUrl);
        setWcChatCheckin(ig.wecom.enableChatCheckin);
        setWcTencentMtg(ig.wecom.enableTencentMeetingWebhook);

        setDtEnabled(ig.dingtalk.enabled);
        setDtAppKey(ig.dingtalk.appKey);
        setDtRobotCode(ig.dingtalk.robotCode);
        setDtBotWebhook(ig.dingtalk.botWebhookUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取系统配置失败");
    }
  }

  useEffect(() => {
    void loadSettings();
  }, []);

  async function handleSaveIntegrations(e: React.FormEvent) {
    e.preventDefault();
    setSavingIntg(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiFetch<{ integrations: AllIntegrationsPublic }>(
        "/api/settings/integrations",
        {
          method: "PUT",
          body: JSON.stringify({
            brand: { brandName, brandSubtitle, publicBaseUrl },
            feishu: {
              enabled: fsEnabled,
              appId: fsAppId,
              appSecret: fsAppSecret,
              verificationToken: fsVerifyToken,
              botWebhookUrl: fsBotWebhook,
              enableInteractiveCardCheckin: fsCardCheckin,
              enableMeetingAutoSync: fsMeetingSync,
            },
            wecom: {
              enabled: wcEnabled,
              corpId: wcCorpId,
              agentId: wcAgentId,
              corpSecret: wcCorpSecret,
              botWebhookUrl: wcBotWebhook,
              enableChatCheckin: wcChatCheckin,
              enableTencentMeetingWebhook: wcTencentMtg,
            },
            dingtalk: {
              enabled: dtEnabled,
              appKey: dtAppKey,
              appSecret: dtAppSecret,
              robotCode: dtRobotCode,
              botWebhookUrl: dtBotWebhook,
              webhookSignSecret: dtSignSecret,
            },
          }),
        }
      );
      setIntgPublic(res.integrations);
      setFsAppSecret("");
      setFsVerifyToken("");
      setWcCorpSecret("");
      setDtAppSecret("");
      setDtSignSecret("");
      clearAllSwrCache();
      setToast("飞书 / 企微 / 钉钉及品牌接入配置已保存生效");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存三方配置失败");
    } finally {
      setSavingIntg(false);
    }
  }

  async function handleBroadcastTest() {
    setBroadcasting(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiFetch<{ pushedPlatforms: string[] }>(
        "/api/settings/integrations/broadcast-checkin",
        { method: "POST" }
      );
      setToast(`已成功向【${res.pushedPlatforms.join("、")}】推送交互式日报填报卡片！`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "测试推送未通过");
    } finally {
      setBroadcasting(false);
    }
  }

  async function handleTestLlm() {
    setTestingLlm(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number; message: string }>(
        "/api/settings/llm/test",
        {
          method: "POST",
          body: JSON.stringify({
            provider,
            baseUrl,
            fastModel,
            reasoningModel,
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          }),
        }
      );
      setToast(`模型连通成功（耗时 ${res.latencyMs} ms）：${res.message}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "模型连通性自检未通过");
    } finally {
      setTestingLlm(false);
    }
  }

  async function handleSaveLlm(e: React.FormEvent) {
    e.preventDefault();
    setSavingLlm(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiFetch<{ llm: LlmSettingsPublic }>("/api/settings/llm", {
        method: "PUT",
        body: JSON.stringify({
          provider,
          baseUrl,
          fastModel,
          reasoningModel,
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        }),
      });
      setLlmInfo(res.llm);
      setApiKeyInput("");
      setToast("AI 模型配置已保存生效");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存模型配置失败");
    } finally {
      setSavingLlm(false);
    }
  }

  async function handleSaveWebhook(e: React.FormEvent) {
    e.preventDefault();
    setSavingWh(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch("/api/settings/webhook", {
        method: "PUT",
        body: JSON.stringify(webhook),
      });
      setToast("每日简报定时推送配置已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存通知配置失败");
    } finally {
      setSavingWh(false);
    }
  }

  const activeOrigin = (publicBaseUrl || window.location.origin).replace(/\/+$/, "");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <header className="hero-header-card">
        <div>
          <h1 className="page-title">系统与全平台接入配置</h1>
          <p className="page-subtitle">
            可视化配置飞书、企业微信、钉钉表单与会议回调、多模型 AI 引擎及开源品牌信息
          </p>
        </div>

        <div className="seg-bar">
          <button
            type="button"
            className={`seg-btn ${sectionTab === "integrations" ? "active" : ""}`}
            onClick={() => setSectionTab("integrations")}
          >
            <Layers size={15} />
            <span>飞书 / 企微 / 钉钉接入</span>
          </button>
          <button
            type="button"
            className={`seg-btn ${sectionTab === "llm" ? "active" : ""}`}
            onClick={() => setSectionTab("llm")}
          >
            <Cpu size={15} />
            <span>AI 模型网关</span>
          </button>
          <button
            type="button"
            className={`seg-btn ${sectionTab === "brand_cron" ? "active" : ""}`}
            onClick={() => setSectionTab("brand_cron")}
          >
            <Building2 size={15} />
            <span>空间品牌与定时简报</span>
          </button>
        </div>
      </header>

      {error && <div className="banner-error">{error}</div>}
      {toast && <div className="banner-ok">{toast}</div>}

      {sectionTab === "integrations" && (
        <section className="bento-card">
          <div className="section-head">
            <div className="seg-bar">
              <button
                type="button"
                className={`seg-btn ${imTab === "feishu" ? "active" : ""}`}
                onClick={() => setImTab("feishu")}
              >
                <span>飞书（原生表单卡片 + 妙记会议）</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${imTab === "wecom" ? "active" : ""}`}
                onClick={() => setImTab("wecom")}
              >
                <span>企业微信 + 腾讯会议</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${imTab === "dingtalk" ? "active" : ""}`}
                onClick={() => setImTab("dingtalk")}
              >
                <span>钉钉（互动卡片 + 闪记会议）</span>
              </button>
            </div>

            <button
              type="button"
              className="btn-secondary"
              disabled={broadcasting}
              onClick={() => void handleBroadcastTest()}
            >
              <Send size={14} />
              <span>{broadcasting ? "推送中..." : "向已启用平台推送填报卡片测试"}</span>
            </button>
          </div>

          <form onSubmit={handleSaveIntegrations} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {imTab === "feishu" && (
              <>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800 }}>
                  <input
                    type="checkbox"
                    checked={fsEnabled}
                    onChange={(e) => setFsEnabled(e.target.checked)}
                  />
                  <span>启用飞书接入（支持聊天框内嵌表单直接写日报、飞书免登与飞书妙记会议自动拆单）</span>
                </label>

                <div className="two-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="fs-appid">飞书自建应用 App ID（用于免登与卡片回调）</label>
                    <input
                      id="fs-appid"
                      className="input-control"
                      placeholder="cli_..."
                      value={fsAppId}
                      onChange={(e) => setFsAppId(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="fs-sec">
                      飞书 App Secret {intgPublic?.feishu.hasAppSecret ? "（已保存，留空保持不变）" : ""}
                    </label>
                    <input
                      id="fs-sec"
                      type="password"
                      className="input-control"
                      placeholder={intgPublic?.feishu.hasAppSecret ? "••••••••" : "填入飞书应用 App Secret"}
                      value={fsAppSecret}
                      onChange={(e) => setFsAppSecret(e.target.value)}
                    />
                  </div>
                </div>

                <div className="two-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="fs-wh">飞书群机器人 Webhook 地址（推送内嵌填报表单卡）</label>
                    <input
                      id="fs-wh"
                      className="input-control"
                      placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                      value={fsBotWebhook}
                      onChange={(e) => setFsBotWebhook(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="fs-vt">Verification Token（选填）</label>
                    <input
                      id="fs-vt"
                      type="password"
                      className="input-control"
                      placeholder={intgPublic?.feishu.verificationTokenMasked || "事件订阅校验 Token"}
                      value={fsVerifyToken}
                      onChange={(e) => setFsVerifyToken(e.target.value)}
                    />
                  </div>
                </div>

                <div className="sand-well" style={{ fontSize: 13 }}>
                  <strong>飞书开放平台回调地址（复制粘贴至飞书应用后台）：</strong>
                  <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div>1. 交互卡片表单回调地址：<code>{activeOrigin}/api/integrations/feishu/card-action</code></div>
                    <div>2. 事件与飞书妙记会议订阅地址：<code>{activeOrigin}/api/integrations/feishu/events</code></div>
                    <div>3. 工作台网页免登主页地址：<code>{activeOrigin}/api/integrations/feishu/oauth</code></div>
                  </div>
                </div>
              </>
            )}

            {imTab === "wecom" && (
              <>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800 }}>
                  <input
                    type="checkbox"
                    checked={wcEnabled}
                    onChange={(e) => setWcEnabled(e.target.checked)}
                  />
                  <span>启用企业微信与腾讯会议接入（支持企微 OAuth 静默免登、应用对话直接写日报、腾讯会议 Webhook）</span>
                </label>

                <div className="three-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="wc-corp">企业 ID (CorpID)</label>
                    <input
                      id="wc-corp"
                      className="input-control"
                      placeholder="ww..."
                      value={wcCorpId}
                      onChange={(e) => setWcCorpId(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="wc-agent">自建应用 AgentId</label>
                    <input
                      id="wc-agent"
                      className="input-control num"
                      placeholder="1000002"
                      value={wcAgentId}
                      onChange={(e) => setWcAgentId(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="wc-sec">
                      应用 Secret {intgPublic?.wecom.hasCorpSecret ? "（已保存）" : ""}
                    </label>
                    <input
                      id="wc-sec"
                      type="password"
                      className="input-control"
                      placeholder={intgPublic?.wecom.hasCorpSecret ? "••••••••" : "填入企微应用 Secret"}
                      value={wcCorpSecret}
                      onChange={(e) => setWcCorpSecret(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="wc-wh">企业微信群机器人 Webhook 地址</label>
                  <input
                    id="wc-wh"
                    className="input-control"
                    placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                    value={wcBotWebhook}
                    onChange={(e) => setWcBotWebhook(e.target.value)}
                  />
                </div>

                <div className="sand-well" style={{ fontSize: 13 }}>
                  <strong>企业微信 & 腾讯会议配置地址：</strong>
                  <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div>1. 企业微信工作台免登主页：<code>{activeOrigin}/api/integrations/wecom/oauth</code></div>
                    <div>2. 企业微信接收消息回调（发文字/语音即写日报）：<code>{activeOrigin}/api/integrations/wecom/callback</code></div>
                    <div>3. 腾讯会议企业版录制完成 Webhook：<code>{activeOrigin}/api/integrations/tencent-meeting/webhook</code></div>
                  </div>
                </div>
              </>
            )}

            {imTab === "dingtalk" && (
              <>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800 }}>
                  <input
                    type="checkbox"
                    checked={dtEnabled}
                    onChange={(e) => setDtEnabled(e.target.checked)}
                  />
                  <span>启用钉钉接入（支持加签群机器人卡片、@机器人对话写日报与钉钉闪记会议归并）</span>
                </label>

                <div className="three-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="dt-key">钉钉应用 AppKey / ClientID</label>
                    <input
                      id="dt-key"
                      className="input-control"
                      placeholder="ding..."
                      value={dtAppKey}
                      onChange={(e) => setDtAppKey(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="dt-sec">
                      AppSecret {intgPublic?.dingtalk.hasAppSecret ? "（已保存）" : ""}
                    </label>
                    <input
                      id="dt-sec"
                      type="password"
                      className="input-control"
                      placeholder={intgPublic?.dingtalk.hasAppSecret ? "••••••••" : "填入钉钉 AppSecret"}
                      value={dtAppSecret}
                      onChange={(e) => setDtAppSecret(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="dt-rc">RobotCode（选填）</label>
                    <input
                      id="dt-rc"
                      className="input-control"
                      value={dtRobotCode}
                      onChange={(e) => setDtRobotCode(e.target.value)}
                    />
                  </div>
                </div>

                <div className="two-col-grid">
                  <div className="field-group">
                    <label className="field-label" htmlFor="dt-wh">钉钉群机器人 Webhook 地址</label>
                    <input
                      id="dt-wh"
                      className="input-control"
                      placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                      value={dtBotWebhook}
                      onChange={(e) => setDtBotWebhook(e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="dt-sign">
                      群机器人加签密钥 SEC... {intgPublic?.dingtalk.hasWebhookSignSecret ? "（已保存）" : "（支持自动 HMAC 签名）"}
                    </label>
                    <input
                      id="dt-sign"
                      type="password"
                      className="input-control"
                      placeholder="SEC..."
                      value={dtSignSecret}
                      onChange={(e) => setDtSignSecret(e.target.value)}
                    />
                  </div>
                </div>

                <div className="sand-well" style={{ fontSize: 13 }}>
                  <strong>钉钉开放平台回调地址：</strong>
                  <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div>1. 钉钉机器人消息 / 卡片 Outgoing 回调：<code>{activeOrigin}/api/integrations/dingtalk/callback</code></div>
                    <div>2. 钉钉闪记 / 智能会议纪要推送地址：<code>{activeOrigin}/api/integrations/dingtalk/meeting</code></div>
                  </div>
                </div>
              </>
            )}

            <div>
              <button type="submit" className="btn-primary" disabled={savingIntg}>
                <span>{savingIntg ? "正在保存..." : "保存平台接入配置"}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {sectionTab === "llm" && (
        <section className="bento-card">
          <div className="section-head">
            <h2 className="section-title">
              <Cpu size={19} />
              <span>AI 大模型接入网关</span>
            </h2>
            {llmInfo?.hasApiKey ? (
              <span className="badge badge-ok num">密钥已就绪 ({llmInfo.apiKeyMasked})</span>
            ) : (
              <span className="badge badge-warn">待配置 API Key</span>
            )}
          </div>

          <div style={{ marginBottom: 14 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-secondary)", marginRight: 8 }}>
              一键填入服务商预设：
            </span>
            <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
              {MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="btn-secondary"
                  style={{ minHeight: 34, fontSize: 12.5 }}
                  onClick={() => {
                    setProvider(preset.provider);
                    setBaseUrl(preset.baseUrl);
                    setFastModel(preset.fastModel);
                    setReasoningModel(preset.reasoningModel);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleSaveLlm} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="two-col-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="st-prov">接口协议类型</label>
                <select
                  id="st-prov"
                  className="select-control"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as "gemini" | "openai_compatible")}
                >
                  <option value="gemini">Google Gemini 原生协议</option>
                  <option value="openai_compatible">OpenAI 兼容协议（DeepSeek / 千问 / GPT / 中转）</option>
                </select>
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="st-url">接口 Base URL</label>
                <input
                  id="st-url"
                  className="input-control"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="two-col-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="st-fast">快速响应模型</label>
                <input
                  id="st-fast"
                  className="input-control"
                  value={fastModel}
                  onChange={(e) => setFastModel(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="st-reason">主力推理模型</label>
                <input
                  id="st-reason"
                  className="input-control"
                  value={reasoningModel}
                  onChange={(e) => setReasoningModel(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="st-key">
                API Key {llmInfo?.hasApiKey ? `（已存有密钥 ${llmInfo.apiKeyMasked}，留空保持不变）` : ""}
              </label>
              <input
                id="st-key"
                type="password"
                className="input-control"
                placeholder="输入新 API Key"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button type="submit" className="btn-primary" disabled={savingLlm}>
                <span>{savingLlm ? "正在保存..." : "保存模型配置"}</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={testingLlm}
                onClick={() => void handleTestLlm()}
              >
                <Zap size={15} />
                <span>{testingLlm ? "正在自检..." : "测试模型连通性"}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {sectionTab === "brand_cron" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <section className="bento-card">
            <h2 className="section-title" style={{ marginBottom: 14 }}>
              <Building2 size={18} />
              <span>工作空间品牌与公网域名（开源多团队部署自定义）</span>
            </h2>
            <form onSubmit={handleSaveIntegrations} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="three-col-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="br-name">系统展示名称</label>
                  <input
                    id="br-name"
                    className="input-control"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    required
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="br-sub">侧栏副标题</label>
                  <input
                    id="br-sub"
                    className="input-control"
                    value={brandSubtitle}
                    onChange={(e) => setBrandSubtitle(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="br-url">公网基础 URL（用于定时卡片生成链接）</label>
                  <input
                    id="br-url"
                    className="input-control"
                    placeholder={window.location.origin}
                    value={publicBaseUrl}
                    onChange={(e) => setPublicBaseUrl(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button type="submit" className="btn-primary" disabled={savingIntg}>
                  保存品牌与域名配置
                </button>
              </div>
            </form>
          </section>

          <section className="bento-card">
            <h2 className="section-title" style={{ marginBottom: 14 }}>
              <BellRing size={18} />
              <span>工作日定时催交与 21:30 项目进展简报</span>
            </h2>
            <form onSubmit={handleSaveWebhook} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={webhook.enabled}
                  onChange={(e) => setWebhook({ ...webhook, enabled: e.target.checked })}
                />
                <span>启用每日简报推送通道</span>
              </label>

              <div className="two-col-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="wh-plat">简报接收群类型</label>
                  <select
                    id="wh-plat"
                    className="select-control"
                    value={webhook.platform}
                    onChange={(e) =>
                      setWebhook({
                        ...webhook,
                        platform: e.target.value as WebhookSettings["platform"],
                      })
                    }
                  >
                    <option value="wecom">企业微信群机器人</option>
                    <option value="feishu">飞书自定义机器人</option>
                    <option value="dingtalk">钉钉自定义机器人</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="wh-url">简报群 Webhook 地址</label>
                  <input
                    id="wh-url"
                    className="input-control"
                    value={webhook.webhookUrl}
                    onChange={(e) => setWebhook({ ...webhook, webhookUrl: e.target.value })}
                  />
                </div>
              </div>

              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={webhook.remindMissingAt18}
                  onChange={(e) => setWebhook({ ...webhook, remindMissingAt18: e.target.checked })}
                />
                <span>工作日 18:00 自动催交提醒</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={webhook.pushDigestAt2130}
                  onChange={(e) => setWebhook({ ...webhook, pushDigestAt2130: e.target.checked })}
                />
                <span>工作日 21:30 自动推送 AI 各项目健康度简报</span>
              </label>

              <div>
                <button type="submit" className="btn-primary" disabled={savingWh}>
                  保存定时简报配置
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
