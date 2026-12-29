import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  GitMerge,
  Mic,
  RefreshCw,
  Sparkles,
  UserCheck,
  Webhook,
  X,
} from "lucide-react";
import { apiFetch, clearAllSwrCache } from "../api";
import type {
  MeetingActionItemView,
  MeetingPlatform,
  MeetingRecordView,
  UserPublic,
} from "../../shared/types";

interface MeetingsHubPageProps {
  currentUser: UserPublic;
  onNavigate?: (tab: string, projectId?: string) => void;
}

const PLATFORM_LABELS: Record<MeetingPlatform, string> = {
  feishu: "飞书妙记 / 飞书会议",
  dingtalk: "钉钉闪记 / 钉钉会议",
  wechat_tencent: "微信 / 腾讯会议",
  manual: "通用会议纪要",
};

export function MeetingsHubPage({ currentUser, onNavigate }: MeetingsHubPageProps) {
  const [meetings, setMeetings] = useState<MeetingRecordView[]>([]);
  const [pendingActions, setPendingActions] = useState<MeetingActionItemView[]>([]);
  const [projectOptions, setProjectOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [userOptions, setUserOptions] = useState<Array<{ id: string; name: string; job_title: string }>>([]);
  const [ingestToken, setIngestToken] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [showWebhookDoc, setShowWebhookDoc] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 待拍板三要素本地编辑草稿表
  const [draftEdits, setDraftEdits] = useState<
    Record<
      string,
      {
        projectId: string;
        ownerUserId: string;
        dueDate: string;
        priority: "P0" | "P1" | "P2";
        title: string;
      }
    >
  >({});

  const [platform, setPlatform] = useState<MeetingPlatform>("wechat_tencent");
  const [title, setTitle] = useState("");
  const [meetingDate, setMeetingDate] = useState(new Date().toISOString().slice(0, 10));
  const [externalUrl, setExternalUrl] = useState("");
  const [rawTranscript, setRawTranscript] = useState("");

  async function loadMeetings() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        meetings: MeetingRecordView[];
        pendingActions: MeetingActionItemView[];
        projectOptions: Array<{ id: string; name: string }>;
        userOptions: Array<{ id: string; name: string; job_title: string }>;
        ingestToken?: string;
      }>("/api/meetings");

      setMeetings(res.meetings);
      setPendingActions(res.pendingActions ?? []);
      setProjectOptions(res.projectOptions ?? []);
      setUserOptions(res.userOptions ?? []);
      if (res.ingestToken) setIngestToken(res.ingestToken);

      const nextDrafts: typeof draftEdits = {};
      for (const act of res.pendingActions ?? []) {
        nextDrafts[act.id] = {
          projectId: act.projectId || res.projectOptions?.[0]?.id || "",
          ownerUserId: act.ownerUserId || "",
          dueDate: act.dueDate || new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
          priority: act.priority || "P1",
          title: act.title,
        };
      }
      setDraftEdits(nextDrafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载会议记录失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadMeetings();
  }, []);

  async function handleIngestSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiFetch<{
        syncedProjectCount: number;
        extractedActionCount?: number;
      }>("/api/meetings/ingest", {
        method: "POST",
        body: JSON.stringify({
          platform,
          title,
          meetingDate,
          externalUrl: externalUrl.trim() || null,
          rawTranscript,
        }),
      });
      setTitle("");
      setExternalUrl("");
      setRawTranscript("");
      clearAllSwrCache();
      setToast(
        `会议识别完成！已同步 ${res.syncedProjectCount} 个项目动态，并提取出 ${res.extractedActionCount ?? 0} 项待拍板落实到人的行动项，请在下方核验指派上甘特图。`
      );
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "会议识别归并失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePromoteToGantt(actionId: string) {
    const edit = draftEdits[actionId];
    if (!edit || !edit.projectId || !edit.ownerUserId || !edit.dueDate) {
      setError("落实到甘特看板前必须明确指定【归属项目、唯一责任人、截止日期】三要素");
      return;
    }
    setPromotingId(actionId);
    setError(null);
    try {
      await apiFetch(`/api/meetings/actions/${actionId}/promote`, {
        method: "POST",
        body: JSON.stringify(edit),
      });
      clearAllSwrCache();
      setToast(`已将该会议决议正式立项至「人物甘特看板」，并开启日报截止前自动盯防提醒！`);
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "派单立项失败");
    } finally {
      setPromotingId(null);
    }
  }

  async function handleDismissAction(actionId: string) {
    try {
      await apiFetch(`/api/meetings/actions/${actionId}/dismiss`, { method: "PATCH" });
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function handleRotateToken() {
    try {
      const res = await apiFetch<{ ingestToken: string }>("/api/meetings/rotate-token", {
        method: "POST",
      });
      setIngestToken(res.ingestToken);
      setToast("已更新外部会议系统接入密钥");
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新密钥失败");
    }
  }

  const webhookEndpoint = `${window.location.origin}/api/integrations/meetings/ingest`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <header className="page-header">
        <h1 className="page-title">会议转待办</h1>

        {currentUser.systemRole === "admin" && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setShowWebhookDoc((v) => !v)}
          >
            <Webhook size={15} />
            <span>{showWebhookDoc ? "收起自动接入配置" : "自动推送配置"}</span>
          </button>
        )}
      </header>

      {error && <div className="banner-error">{error}</div>}
      {toast && <div className="banner-ok">{toast}</div>}

      {/* 核心闭环舱：待拍板落实至人物甘特看板的会议行动项 */}
      {pendingActions.length > 0 && (
        <section className="bento-card" style={{ border: "1.5px solid #f2b25c" }}>
          <div className="section-head">
            <h2 className="section-title">
              <UserCheck size={19} color="var(--terra)" />
              <span className="num">待落实到人的会议行动项 ({pendingActions.length} 项待上墙)</span>
            </h2>
            <span className="badge badge-warn">核验三要素后一键生成甘特进度条</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {pendingActions.map((act) => {
              const d = draftEdits[act.id] ?? {
                projectId: act.projectId ?? "",
                ownerUserId: act.ownerUserId ?? "",
                dueDate: act.dueDate ?? "",
                priority: act.priority,
                title: act.title,
              };

              return (
                <div key={act.id} className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="badge badge-charcoal">源自《{act.meetingTitle}》</span>
                      <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                        会上提及责任人：<strong>{act.ownerRawName || "未指明"}</strong>
                      </span>
                    </div>
                    {currentUser.systemRole === "admin" && (
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ minHeight: 28, padding: "0 8px" }}
                        onClick={() => void handleDismissAction(act.id)}
                      >
                        <X size={14} />
                        <span>无需立项</span>
                      </button>
                    )}
                  </div>

                  {act.originalQuote && (
                    <div style={{ fontSize: 13, color: "var(--ink-secondary)", background: "rgba(255,255,255,0.65)", padding: "7px 11px", borderRadius: 9 }}>
                      拍板原话：“{act.originalQuote}”
                    </div>
                  )}

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1.6fr 1fr 1fr 90px 145px auto",
                      gap: 8,
                      alignItems: "center",
                    }}
                  >
                    <input
                      className="input-control"
                      value={d.title}
                      aria-label="交付事项名称"
                      onChange={(e) =>
                        setDraftEdits({
                          ...draftEdits,
                          [act.id]: { ...d, title: e.target.value },
                        })
                      }
                    />

                    <select
                      className="select-control"
                      aria-label="归属项目"
                      value={d.projectId}
                      onChange={(e) =>
                        setDraftEdits({
                          ...draftEdits,
                          [act.id]: { ...d, projectId: e.target.value },
                        })
                      }
                    >
                      <option value="">选择归属项目...</option>
                      {projectOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>

                    <select
                      className="select-control"
                      aria-label="唯一责任人"
                      value={d.ownerUserId}
                      onChange={(e) =>
                        setDraftEdits({
                          ...draftEdits,
                          [act.id]: { ...d, ownerUserId: e.target.value },
                        })
                      }
                    >
                      <option value="">指定唯一责任人...</option>
                      {userOptions.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.job_title || "成员"})
                        </option>
                      ))}
                    </select>

                    <select
                      className="select-control"
                      aria-label="优先级"
                      value={d.priority}
                      onChange={(e) =>
                        setDraftEdits({
                          ...draftEdits,
                          [act.id]: {
                            ...d,
                            priority: e.target.value as "P0" | "P1" | "P2",
                          },
                        })
                      }
                    >
                      <option value="P0">P0</option>
                      <option value="P1">P1</option>
                      <option value="P2">P2</option>
                    </select>

                    <input
                      type="date"
                      aria-label="截止日期"
                      className="input-control num"
                      value={d.dueDate}
                      onChange={(e) =>
                        setDraftEdits({
                          ...draftEdits,
                          [act.id]: { ...d, dueDate: e.target.value },
                        })
                      }
                    />

                    <button
                      type="button"
                      className="btn-primary"
                      style={{ minHeight: 38, padding: "0 14px", whiteSpace: "nowrap" }}
                      disabled={promotingId === act.id}
                      onClick={() => void handlePromoteToGantt(act.id)}
                    >
                      <CheckCircle2 size={15} />
                      <span>{promotingId === act.id ? "立项中..." : "派单上甘特图"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showWebhookDoc && currentUser.systemRole === "admin" && (
        <section className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <strong>钉钉 / 飞书 / 腾讯会议通用 Webhook 自动同步接口</strong>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                style={{ minHeight: 34 }}
                onClick={async () => {
                  await navigator.clipboard.writeText(ingestToken);
                  setCopiedToken(true);
                  setTimeout(() => setCopiedToken(false), 2000);
                }}
              >
                {copiedToken ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedToken ? "已复制密钥" : "复制 X-Meeting-Token"}</span>
              </button>
              <button
                type="button"
                className="btn-ghost"
                style={{ minHeight: 34 }}
                onClick={() => void handleRotateToken()}
              >
                <RefreshCw size={14} />
                <span>轮换密钥</span>
              </button>
            </div>
          </div>

          <pre
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 10,
              background: "#16120e",
              color: "#f8efe2",
              fontSize: 12,
              overflowX: "auto",
            }}
          >{`POST ${webhookEndpoint}
Headers:
  Content-Type: application/json
  X-Meeting-Token: ${ingestToken}

# 亦可在「系统配置 -> 三方平台接入」中直接配置飞书事件订阅、钉钉闪记与腾讯会议企业版 Webhook`}</pre>
        </section>
      )}

      {/* 粘贴 / 导入会议逐字稿与纪要舱 */}
      <section className="bento-card">
        <div className="section-head">
          <h2 className="section-title">
            <Mic size={18} color="var(--terra)" />
            <span>导入会议纪要或逐字稿自动拆单归并</span>
          </h2>
        </div>

        <form onSubmit={handleIngestSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(["wechat_tencent", "feishu", "dingtalk", "manual"] as MeetingPlatform[]).map((p) => (
              <button
                key={p}
                type="button"
                className={platform === p ? "badge badge-charcoal" : "badge badge-neutral"}
                style={{ padding: "7px 14px", cursor: "pointer", border: "none", fontSize: 13 }}
                onClick={() => setPlatform(p)}
              >
                {PLATFORM_LABELS[p]}
              </button>
            ))}
          </div>

          <div className="three-col-grid">
            <div className="field-group">
              <label className="field-label" htmlFor="mtg-title">会议主题</label>
              <input
                id="mtg-title"
                className="input-control"
                placeholder="例如：教师档案系统客户意见评审会"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="mtg-date">会议日期</label>
              <input
                id="mtg-date"
                type="date"
                className="input-control num"
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                required
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="mtg-url">原会议纪要/录制链接（选填，用于甘特溯源）</label>
              <input
                id="mtg-url"
                className="input-control"
                placeholder="https://..."
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="mtg-body">
              会议逐字稿、智能纪要或讨论记录
            </label>
            <textarea
              id="mtg-body"
              className="textarea-control"
              style={{ minHeight: 136 }}
              placeholder="粘贴腾讯会议转写、飞书妙记或钉钉闪记正文，AI 将结合成员姓名与语音别名自动识别责任人、拆出待办并同步项目进展..."
              value={rawTranscript}
              onChange={(e) => setRawTranscript(e.target.value)}
              required
            />
          </div>

          <div>
            <button type="submit" className="btn-primary" disabled={submitting || !rawTranscript.trim()}>
              <Sparkles size={16} />
              <span>
                {submitting ? "AI 正在解析会议决议与责任人..." : "识别会议内容并拆解待办至人"}
              </span>
            </button>
          </div>
        </form>
      </section>

      {/* 已归并会议历史（默认仅展开最新 1 场，其余单行折叠不占屏） */}
      <section className="report-list-shell">
        <div className="report-list-toolbar">
          <h2 className="section-title">
            <GitMerge size={17} />
            <span>历史会议记录</span>
          </h2>
          <span className="badge badge-neutral num">共 {meetings.length} 场</span>
        </div>

        {loading ? (
          <div style={{ padding: 20, color: "var(--ink-muted)" }}>正在读取会议记录...</div>
        ) : meetings.length === 0 ? (
          <div style={{ padding: 24, color: "var(--ink-muted)", fontSize: 13.5 }}>
            暂无已导入的会议记录。
          </div>
        ) : (
          <div>
            {meetings.map((m, idx) => (
              <details
                key={m.id}
                open={idx === 0}
                className="report-accordion-item"
                style={{ padding: "12px 20px" }}
              >
                <summary
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    listStyle: "none",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="badge badge-neutral">{PLATFORM_LABELS[m.platform]}</span>
                    <strong style={{ fontSize: 14.5 }}>{m.title}</strong>
                    {m.actionItems && m.actionItems.length > 0 && (
                      <span className="badge badge-ok num">{m.actionItems.length} 项待办</span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {m.externalUrl && (
                      <a
                        href={m.externalUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ fontSize: 12.5, color: "var(--terra)", textDecoration: "none" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        原纪要 ↗
                      </a>
                    )}
                    <span className="num" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      {m.meetingDate}
                    </span>
                  </div>
                </summary>

                <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--hairline)", display: "flex", flexDirection: "column", gap: 8 }}>
                  {m.aiSummary && (
                    <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-secondary)" }}>
                      {m.aiSummary.executiveOverview}
                    </p>
                  )}

                  {m.actionItems && m.actionItems.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {m.actionItems.map((act) => (
                        <div
                          key={act.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 10,
                            flexWrap: "wrap",
                            fontSize: 13,
                            padding: "6px 0",
                          }}
                        >
                          <div>
                            <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                              {act.priority}
                            </span>
                            <strong>{act.title}</strong>
                            <span style={{ color: "var(--ink-muted)", marginLeft: 8 }}>
                              @{act.ownerUserName || act.ownerRawName}
                              {act.dueDate ? ` · 截止 ${act.dueDate}` : ""}
                            </span>
                          </div>

                          {act.status === "promoted_to_gantt" ? (
                            <button
                              type="button"
                              className="badge badge-ok"
                              style={{ border: "none", cursor: "pointer" }}
                              onClick={() => onNavigate?.("projects", act.projectId ?? undefined)}
                            >
                              <span>已上甘特图</span>
                              <ArrowRight size={11} />
                            </button>
                          ) : act.status === "dismissed" ? (
                            <span className="badge badge-neutral">已忽略</span>
                          ) : (
                            <span className="badge badge-warn">待派单</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
