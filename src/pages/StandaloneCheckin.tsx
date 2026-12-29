import React, { useEffect, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Compass,
  KeyRound,
  Send,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import { apiFetch } from "../api";
import { AvatarBadge } from "../components/VisualPrimitives";
import type { DailyReportView } from "../../shared/types";

interface CheckinContextPayload {
  authenticated: boolean;
  today: string;
  teamRoster?: Array<{ username: string; name: string; job_title: string }>;
  user?: { id: string; name: string; jobTitle: string };
  activeDeliverables?: Array<{
    id: string;
    projectName: string;
    title: string;
    priority: string;
    endDate: string | null;
    progress: number;
  }>;
  previousCoachAdvice?: {
    fromDate: string;
    nextSteps: string[];
    growthAdvice: string | null;
  } | null;
  todayReport?: DailyReportView | null;
}

export function StandaloneCheckin({ onExitToFullApp }: { onExitToFullApp: () => void }) {
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get("token");

  const [ctx, setCtx] = useState<CheckinContextPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 扫码后首次快速点名认证状态
  const [selectedUsername, setSelectedUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  // 日报输入
  const [rawContent, setRawContent] = useState("");
  const [clarifyQuestion, setClarifyQuestion] = useState<string | null>(null);
  const [clarifyAnswer, setClarifyAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function loadContext() {
    setLoading(true);
    setError(null);
    try {
      const qs = urlToken ? `?token=${encodeURIComponent(urlToken)}` : "";
      const res = await apiFetch<CheckinContextPayload>(`/api/checkin/context${qs}`);
      setCtx(res);
      if (res.todayReport) {
        setRawContent(res.todayReport.rawContent);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载填报页失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadContext();
  }, []);

  async function handleQuickLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUsername) {
      setError("请先点击选择您的姓名");
      return;
    }
    setLoggingIn(true);
    setError(null);
    try {
      await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: selectedUsername, password }),
      });
      setPassword("");
      await loadContext();
    } catch (err) {
      setError(err instanceof Error ? err.message : "口令验证未通过");
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rawContent.trim()) {
      setError("请随手记录今天做的工作内容");
      return;
    }
    setError(null);
    setToast(null);

    if (!clarifyQuestion) {
      setSubmitting(true);
      try {
        const pre = await apiFetch<{ needsClarification: boolean; question: string | null }>(
          "/api/checkin/precheck",
          {
            method: "POST",
            body: JSON.stringify({ token: urlToken, rawContent }),
          }
        );
        if (pre.needsClarification && pre.question) {
          setClarifyQuestion(pre.question);
          setSubmitting(false);
          return;
        }
      } catch {
        // 降级直接提交
      }
    }

    await finalSubmit(clarifyQuestion, clarifyAnswer);
  }

  async function finalSubmit(q: string | null, ans: string | null) {
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch("/api/checkin/submit", {
        method: "POST",
        body: JSON.stringify({
          token: urlToken,
          rawContent,
          clarificationQuestion: q,
          clarificationAnswer: ans?.trim() || null,
        }),
      });
      setClarifyQuestion(null);
      setToast("今日工作梳理已保存，AI 教练反馈已更新");
      await loadContext();
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="checkin-standalone-bg">
        <div className="checkin-container">
          <div className="bento-card">正在打开每日工作梳理卡片...</div>
        </div>
      </div>
    );
  }

  const fb = ctx?.todayReport?.employeeFeedback;

  return (
    <div className="checkin-standalone-bg">
      <div className="checkin-container">
        {/* 顶部轻量品牌栏 */}
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "4px 4px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="brand-mark" style={{ width: 34, height: 34, borderRadius: 10 }}>
              <Activity size={18} />
            </div>
            <div>
              <strong style={{ fontSize: 16, display: "block", lineHeight: 1.2 }}>
                脉搏工坊 · 每日工作梳理
              </strong>
              <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                {ctx?.today} · 扫码 / 群卡片快捷填报
              </span>
            </div>
          </div>

          <button type="button" className="btn-secondary" onClick={onExitToFullApp}>
            <span>完整看板</span>
            <ArrowUpRight size={15} />
          </button>
        </header>

        {error && <div className="banner-error">{error}</div>}
        {toast && <div className="banner-ok">{toast}</div>}

        {!ctx?.authenticated ? (
          /* 首次扫码极简点名绑定设备态 */
          <section className="bento-card">
            <h1 style={{ fontSize: 19, fontWeight: 800, margin: "0 0 6px" }}>
              点选您的姓名开始填报
            </h1>
            <p className="field-hint" style={{ marginBottom: 16 }}>
              首次在当前手机或浏览器打开需验证一次口令，之后 30 天扫码或点群消息直接免登填写。
            </p>

            <form onSubmit={handleQuickLogin} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(135px, 1fr))",
                  gap: 10,
                }}
              >
                {(ctx?.teamRoster ?? []).map((m) => {
                  const sel = selectedUsername === m.username;
                  return (
                    <button
                      key={m.username}
                      type="button"
                      onClick={() => setSelectedUsername(m.username)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 14,
                        border: sel
                          ? "2px solid var(--terra)"
                          : "1px solid var(--hairline)",
                        background: sel ? "var(--terra-soft)" : "var(--surface-subtle)",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <AvatarBadge name={m.name} size={34} />
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 14, display: "block" }}>{m.name}</strong>
                        <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          {m.job_title || "成员"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedUsername && (
                <div className="field-group">
                  <label className="field-label" htmlFor="chk-pwd">
                    输入登录口令
                  </label>
                  <input
                    id="chk-pwd"
                    type="password"
                    className="input-control"
                    placeholder="输入您的登录密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
              )}

              <button
                type="submit"
                className="btn-primary"
                disabled={!selectedUsername || loggingIn}
              >
                <KeyRound size={16} />
                <span>{loggingIn ? "正在绑定设备..." : "验证并进入我的填报卡"}</span>
              </button>
            </form>
          </section>
        ) : (
          /* 已识别身份：个人专属每日梳理与纠偏成长填报卡 */
          <>
            <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <AvatarBadge name={ctx.user?.name ?? ""} size={42} />
                  <div>
                    <strong style={{ fontSize: 17 }}>{ctx.user?.name}，辛苦了</strong>
                    <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                      {ctx.user?.jobTitle || "团队成员"} · 花 1 分钟梳理今日推进与收获
                    </div>
                  </div>
                </div>
                {ctx.todayReport && (
                  <span className="badge badge-ok num">今日已交 v{ctx.todayReport.version}</span>
                )}
              </div>

              {ctx.previousCoachAdvice && ctx.previousCoachAdvice.nextSteps.length > 0 && (
                <div className="warm-well" style={{ padding: "11px 14px", fontSize: 13.5 }}>
                  <strong>上次梳理建议今日优先关注：</strong>
                  <div style={{ marginTop: 4 }}>
                    {ctx.previousCoachAdvice.nextSteps.join("；")}
                  </div>
                </div>
              )}

              {(ctx.activeDeliverables ?? []).length > 0 && (
                <div className="sand-well" style={{ padding: "11px 14px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "var(--ink-secondary)", marginBottom: 8 }}>
                    <Target size={14} />
                    <span>您当前负责的重点交付事项：</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {(ctx.activeDeliverables ?? []).map((d) => (
                      <span key={d.id} className="badge badge-neutral num">
                        [{d.priority}] {d.projectName} · {d.title} ({d.progress}%)
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <textarea
                  className="textarea-control"
                  style={{ minHeight: 145 }}
                  placeholder="直接用大白话写下今天干了哪些事、推进到哪一步、有没有遇到卡壳或临时插单...&#10;AI 会自动帮您梳理结构、同步项目甘特图，并给出纠偏与下一步成长建议。"
                  value={rawContent}
                  onChange={(e) => setRawContent(e.target.value)}
                />

                {clarifyQuestion ? (
                  <div className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, color: "var(--warn-fg)" }}>
                      <Sparkles size={16} />
                      <span>补充一句让梳理更精准：</span>
                    </div>
                    <p style={{ margin: 0, fontSize: 13.5 }}>{clarifyQuestion}</p>
                    <input
                      className="input-control"
                      placeholder="选填一句背景说明..."
                      value={clarifyAnswer}
                      onChange={(e) => setClarifyAnswer(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={submitting}
                        onClick={() => void finalSubmit(clarifyQuestion, clarifyAnswer)}
                      >
                        <Send size={15} />
                        <span>{submitting ? "AI 正在梳理..." : "附带说明提交"}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={submitting}
                        onClick={() => void finalSubmit(clarifyQuestion, null)}
                      >
                        直接提交
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="submit"
                    className="btn-primary"
                    style={{ width: "100%" }}
                    disabled={submitting || !rawContent.trim()}
                  >
                    <Send size={16} />
                    <span>
                      {submitting
                        ? "AI 教练正在为您梳理今日工作..."
                        : ctx.todayReport
                          ? "更新今日工作梳理"
                          : "完成今日梳理并获取成长反馈"}
                    </span>
                  </button>
                )}
              </form>
            </section>

            {/* 提交后呈现三段式成长教练反馈卡 */}
            {fb && (
              <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <h2 className="section-title">
                    <Compass size={18} color="var(--terra)" />
                    <span>AI 每日梳理、纠偏与成长反馈</span>
                  </h2>
                  <span className="badge badge-ok">{fb.alignmentLabel}</span>
                </div>

                <p style={{ margin: 0, fontSize: 14.5 }}>{fb.summary}</p>

                {((fb.workStructuring && fb.workStructuring.length > 0) ||
                  fb.recognizedProgress.length > 0) && (
                  <div className="sand-well">
                    <strong style={{ fontSize: 13.5, display: "block", marginBottom: 6 }}>
                      1. 今日产出结构化梳理
                    </strong>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, display: "flex", flexDirection: "column", gap: 4 }}>
                      {(fb.workStructuring && fb.workStructuring.length > 0
                        ? fb.workStructuring
                        : fb.recognizedProgress
                      ).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {(fb.courseCorrection || fb.gentleReminder) && (
                  <div className="warm-well">
                    <strong style={{ fontSize: 13.5, display: "block", marginBottom: 4, color: "var(--warn-fg)" }}>
                      2. 职责方向校准与纠偏提醒
                    </strong>
                    <p style={{ margin: 0, fontSize: 13.5 }}>
                      {fb.courseCorrection || fb.gentleReminder}
                    </p>
                  </div>
                )}

                <div className="sand-well">
                  <strong style={{ fontSize: 13.5, display: "block", marginBottom: 6 }}>
                    3. 下一步行动与个人成长建议
                  </strong>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, display: "flex", flexDirection: "column", gap: 5 }}>
                    {fb.nextSteps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                  {fb.growthAdvice && (
                    <div
                      style={{
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: "1px solid var(--hairline)",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        fontSize: 13.5,
                        color: "var(--terra)",
                        fontWeight: 600,
                      }}
                    >
                      <TrendingUp size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                      <span>成长锦囊：{fb.growthAdvice}</span>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
