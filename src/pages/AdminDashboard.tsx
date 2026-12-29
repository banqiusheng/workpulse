import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronRight,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserX,
} from "lucide-react";
import { apiFetch, readSwrCache, writeSwrCache } from "../api";
import type {
  AlignmentSignal,
  DailyReportView,
  ProjectAssessment,
  WeeklyReportView,
} from "../../shared/types";

interface AdminDashboardPayload {
  date: string;
  today: string;
  isWorkday: boolean;
  weekdayLabel: string;
  weekInfo: { weekKey: string; weekStartDate: string; weekEndDate: string };
  setupChecklist: {
    hasLlmKey: boolean;
    memberCount: number;
    projectCount: number;
  };
  attendance: {
    totalActive: number;
    submittedUsers: Array<{ id: string; name: string; job_title: string }>;
    missingUsers: Array<{ id: string; name: string; job_title: string }>;
    exemptUsers: Array<{ id: string; name: string; job_title: string; reason: string }>;
  };
  projectsHealth: Array<{
    id: string;
    name: string;
    code: string;
    stage: string;
    targetDate: string | null;
    healthStatus: string;
    overallProgress: number;
    memberCount: number;
    aiAssessment: ProjectAssessment | null;
  }>;
  dailyReports: DailyReportView[];
  weeklyReports: WeeklyReportView[];
}

interface AdminDashboardProps {
  onNavigate: (tab: string, projectId?: string) => void;
}

function signalMeta(sig?: AlignmentSignal) {
  switch (sig) {
    case "at_risk":
      return { cls: "badge badge-risk", label: "风险滞后 / 卡点" };
    case "drifting":
      return { cls: "badge badge-warn", label: "存在偏离 / 杂事偏多" };
    case "low_info":
      return { cls: "badge badge-neutral", label: "表述过简 / 待核实" };
    case "aligned":
    default:
      return { cls: "badge badge-ok", label: "聚焦主线 / 符合预期" };
  }
}

export function AdminDashboard({ onNavigate }: AdminDashboardProps) {
  const cached = readSwrCache<AdminDashboardPayload>("admin_dash_today");
  const [selectedDate, setSelectedDate] = useState<string>(cached?.date ?? "");
  const [streamMode, setStreamMode] = useState<"daily" | "weekly">("daily");
  const [data, setData] = useState<AdminDashboardPayload | null>(cached);
  const [loading, setLoading] = useState(!cached);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function loadDashboard(dt?: string) {
    if (!data) setLoading(true);
    setError(null);
    try {
      const qs = dt ? `?date=${encodeURIComponent(dt)}` : "";
      const res = await apiFetch<AdminDashboardPayload>(`/api/dashboard/admin${qs}`);
      setData(res);
      setSelectedDate(res.date);
      if (res.date === res.today) writeSwrCache("admin_dash_today", res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载管理看板失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, []);

  async function handleMarkMemberExempt(userId: string, userName: string, exempt: boolean) {
    if (!data) return;
    try {
      await apiFetch("/api/reports/exemption", {
        method: "POST",
        body: JSON.stringify({
          userId,
          date: data.date,
          exempt,
          reason: "管理员登记免交",
        }),
      });
      setToast(exempt ? `已将 ${userName} 标记为当日免交` : `已恢复 ${userName} 为应交状态`);
      await loadDashboard(data.date);
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function handlePushGroupBot(mode: "missing_reminder" | "daily_digest") {
    if (!data) return;
    setPushing(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch("/api/dashboard/push-webhook", {
        method: "POST",
        body: JSON.stringify({ mode, date: data.date }),
      });
      setToast(mode === "missing_reminder" ? "已向群机器人发送未交提醒" : "已向群机器人推送每日 AI 项目简报");
    } catch (err) {
      setError(err instanceof Error ? err.message : "群消息推送失败");
    } finally {
      setPushing(false);
    }
  }

  const needsSetupGuide =
    data &&
    (!data.setupChecklist.hasLlmKey ||
      data.setupChecklist.memberCount <= 1 ||
      data.setupChecklist.projectCount === 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* 唯一页面级日期与动作控制栏 */}
      <header className="page-header">
        <div>
          <h1 className="page-title">团队汇报与项目风险驾驶舱</h1>
          <p className="page-subtitle">
            掌握当日汇报考勤、活跃项目健康度与仅管理员可见的偏离风险诊断
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Calendar size={16} color="var(--ink-secondary)" />
            <input
              type="date"
              aria-label="选择查看日期"
              className="input-control num"
              style={{ width: 162, padding: "7px 11px" }}
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                if (e.target.value) void loadDashboard(e.target.value);
              }}
            />
          </div>

          {data && selectedDate !== data.today && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void loadDashboard(data.today)}
            >
              回到今天
            </button>
          )}

          <button
            type="button"
            className="btn-secondary"
            disabled={pushing}
            onClick={() => void handlePushGroupBot("missing_reminder")}
          >
            <Bell size={15} />
            <span>群内催交提醒</span>
          </button>

          <button
            type="button"
            className="btn-primary"
            disabled={pushing}
            onClick={() => void handlePushGroupBot("daily_digest")}
          >
            <span>推送项目日报简报</span>
          </button>
        </div>
      </header>

      {error && <div className="banner-error">{error}</div>}
      {toast && <div className="banner-ok">{toast}</div>}

      {/* 零配置三步就绪引导舱（全部配齐后自动收起） */}
      {needsSetupGuide && data && (
        <section className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontWeight: 800, fontSize: 15.5 }}>
            系统上线 3 步快速就绪清单（完成后自动收起）：
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            <button
              type="button"
              className={data.setupChecklist.hasLlmKey ? "btn-secondary" : "btn-primary"}
              onClick={() => onNavigate("settings")}
            >
              <CheckCircle2 size={15} />
              <span>
                1. 配置 AI 模型密钥 {data.setupChecklist.hasLlmKey ? "（已就绪）" : "（待配置）"}
              </span>
            </button>
            <button
              type="button"
              className={data.setupChecklist.memberCount > 1 ? "btn-secondary" : "btn-primary"}
              onClick={() => onNavigate("team")}
            >
              <CheckCircle2 size={15} />
              <span className="num">
                2. 录入团队成员与常态职责（当前 {data.setupChecklist.memberCount} 人）
              </span>
            </button>
            <button
              type="button"
              className={data.setupChecklist.projectCount > 0 ? "btn-secondary" : "btn-primary"}
              onClick={() => onNavigate("projects")}
            >
              <CheckCircle2 size={15} />
              <span className="num">
                3. 创建项目并由 AI 拆解基线（当前 {data.setupChecklist.projectCount} 个）
              </span>
            </button>
          </div>
        </section>
      )}

      {loading || !data ? (
        <div className="bento-card">正在汇总当日团队进展...</div>
      ) : (
        <>
          {/* 第一层：当日考勤状态 & 活跃项目健康度双栏舱 */}
          <div className="two-col-grid">
            <section className="bento-card">
              <div className="section-head">
                <h2 className="section-title num">
                  {data.date}（{data.weekdayLabel}）汇报考勤
                </h2>
                <span className="badge badge-neutral num">
                  已交 {data.attendance.submittedUsers.length} / 应交{" "}
                  {data.attendance.totalActive - data.attendance.exemptUsers.length}
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="sand-well" style={{ padding: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, color: "var(--warn-fg)", marginBottom: 8 }}>
                    <UserX size={15} />
                    <span className="num">待提交（{data.attendance.missingUsers.length} 人）</span>
                  </div>
                  {data.attendance.missingUsers.length === 0 ? (
                    <span style={{ fontSize: 13.5, color: "var(--ok-fg)", fontWeight: 600 }}>
                      今日应交成员已全部交齐
                    </span>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {data.attendance.missingUsers.map((u) => (
                        <div
                          key={u.id}
                          style={{
                            background: "var(--surface)",
                            borderRadius: 999,
                            padding: "4px 6px 4px 12px",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            fontSize: 13,
                          }}
                        >
                          <strong>{u.name}</strong>
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ minHeight: 24, padding: "0 8px", fontSize: 12 }}
                            onClick={() => void handleMarkMemberExempt(u.id, u.name, true)}
                          >
                            标为免交
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="sand-well" style={{ padding: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, color: "var(--ok-fg)", marginBottom: 6 }}>
                    <UserCheck size={15} />
                    <span className="num">已提交（{data.attendance.submittedUsers.length} 人）</span>
                  </div>
                  <div style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                    {data.attendance.submittedUsers.length > 0
                      ? data.attendance.submittedUsers.map((u) => u.name).join("、")
                      : "暂无人提交"}
                  </div>
                </div>

                {data.attendance.exemptUsers.length > 0 && (
                  <div className="sand-well" style={{ padding: 12 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-muted)", marginBottom: 6 }}>
                      请假 / 免交（{data.attendance.exemptUsers.length} 人）：
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {data.attendance.exemptUsers.map((e) => (
                        <span key={e.id} className="badge badge-neutral">
                          {e.name}（{e.reason}）
                          <button
                            type="button"
                            style={{
                              border: "none",
                              background: "transparent",
                              cursor: "pointer",
                              fontSize: 11,
                              textDecoration: "underline",
                            }}
                            onClick={() => void handleMarkMemberExempt(e.id, e.name, false)}
                          >
                            撤销
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="bento-card">
              <div className="section-head">
                <h2 className="section-title">活跃项目健康度速览</h2>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onNavigate("projects")}
                >
                  <span>管理全部项目</span>
                  <ChevronRight size={15} />
                </button>
              </div>

              {data.projectsHealth.length === 0 ? (
                <div className="sand-well" style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                  暂无进行中项目
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {data.projectsHealth.map((proj) => {
                    const isRisk = proj.healthStatus === "delayed" || proj.healthStatus === "at_risk";
                    return (
                      <button
                        key={proj.id}
                        type="button"
                        className="sand-well"
                        style={{
                          border: "none",
                          textAlign: "left",
                          cursor: "pointer",
                          width: "100%",
                          padding: "12px 14px",
                        }}
                        onClick={() => onNavigate("projects", proj.id)}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <strong style={{ fontSize: 15 }}>{proj.name}</strong>
                            <span className={isRisk ? "badge badge-warn" : "badge badge-ok"}>
                              {proj.healthStatus === "delayed"
                                ? "进度滞后"
                                : proj.healthStatus === "at_risk"
                                  ? "存在风险"
                                  : "正常推进"}
                            </span>
                          </div>
                          <strong className="num" style={{ fontSize: 14 }}>
                            {proj.overallProgress}%
                          </strong>
                        </div>
                        <div className="progress-track" style={{ marginBottom: 6 }}>
                          <div className="progress-fill" style={{ width: `${proj.overallProgress}%` }} />
                        </div>
                        {proj.aiAssessment?.executiveSummary && (
                          <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                            {proj.aiAssessment.executiveSummary}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* 第二层：按风险优先级排序的管理视角审阅流 */}
          <section className="bento-card">
            <div className="section-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <ShieldAlert size={19} color="var(--terra)" />
                <h2 className="section-title">管理双视角审阅流（风险与偏离项自动置顶）</h2>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div className="seg-bar">
                  <button
                    type="button"
                    className={`seg-btn ${streamMode === "daily" ? "active" : ""}`}
                    onClick={() => setStreamMode("daily")}
                  >
                    <span className="num">当日日报 ({data.dailyReports.length})</span>
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${streamMode === "weekly" ? "active" : ""}`}
                    onClick={() => setStreamMode("weekly")}
                  >
                    <span className="num">本周周报 ({data.weeklyReports.length})</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="btn-ghost"
                  aria-label="刷新审阅流"
                  onClick={() => void loadDashboard(data.date)}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>

            {streamMode === "daily" ? (
              data.dailyReports.length === 0 ? (
                <div className="sand-well" style={{ color: "var(--ink-secondary)", fontSize: 14 }}>
                  所选日期（{data.date}）暂无已提交的日报。
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  {data.dailyReports.map((rep) => {
                    const sm = signalMeta(rep.managerEval?.signal);
                    return (
                      <article
                        key={rep.id}
                        className="sand-well"
                        style={{ display: "flex", flexDirection: "column", gap: 12 }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 16 }}>{rep.userName}</strong>
                            {rep.userJobTitle && (
                              <span className="badge badge-neutral">{rep.userJobTitle}</span>
                            )}
                            <span className="badge badge-neutral num">
                              v{rep.version}
                              {rep.isBackfill ? " · 补交" : ""}
                            </span>
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            {rep.managerEval && (
                              <span className="badge badge-charcoal num">
                                主线聚焦度 {rep.managerEval.focusRatioEstimate}%
                              </span>
                            )}
                            <span className={sm.cls}>{sm.label}</span>
                          </div>
                        </div>

                        {rep.managerEval && (
                          <div
                            style={{
                              background: "var(--surface)",
                              borderRadius: 11,
                              padding: "10px 13px",
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 14 }}>
                              <AlertTriangle size={15} color="var(--terra)" />
                              <span>管理私密诊断：{rep.managerEval.headline}</span>
                            </div>
                            {rep.managerEval.riskFlags.length > 0 && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {rep.managerEval.riskFlags.map((rf, idx) => (
                                  <span key={idx} className="badge badge-warn">
                                    {rf}
                                  </span>
                                ))}
                              </div>
                            )}
                            {rep.managerEval.recommendedManagerAction && (
                              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                                建议管理动作：{rep.managerEval.recommendedManagerAction}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="two-col-grid">
                          <div style={{ background: "var(--surface)", borderRadius: 11, padding: 13 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-muted)", marginBottom: 6 }}>
                              员工汇报原文 & 分拣归属
                            </div>
                            <p style={{ margin: "0 0 10px", whiteSpace: "pre-wrap", fontSize: 14 }}>
                              {rep.rawContent}
                            </p>
                            {rep.clarificationAnswer && (
                              <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--warn-fg)" }}>
                                补充说明：{rep.clarificationAnswer}
                              </p>
                            )}
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                              {rep.routedItems.map((it) => (
                                <span key={it.id} className="badge badge-neutral">
                                  {it.projectName || "日常事务"}
                                  {it.deliverableTitle ? ` · ${it.deliverableTitle}` : ""}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div style={{ background: "var(--surface)", borderRadius: 11, padding: 13 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-muted)", marginBottom: 6 }}>
                              展示给员工本人的建设性反馈与下一步指令
                            </div>
                            {rep.employeeFeedback ? (
                              <>
                                <p style={{ margin: "0 0 8px", fontSize: 13.5 }}>
                                  {rep.employeeFeedback.summary}
                                </p>
                                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5 }}>
                                  {rep.employeeFeedback.nextSteps.map((ns, i) => (
                                    <li key={i}>{ns}</li>
                                  ))}
                                </ul>
                              </>
                            ) : (
                              <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                                {rep.aiStatus === "failed" ? `AI 评估未完成：${rep.aiError}` : "评估处理中"}
                              </span>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )
            ) : data.weeklyReports.length === 0 ? (
              <div className="sand-well" style={{ color: "var(--ink-secondary)", fontSize: 14 }}>
                本周（{data.weekInfo.weekKey}）暂无已提交的周报。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {data.weeklyReports.map((wk) => {
                  const sm = signalMeta(wk.managerEval?.signal);
                  return (
                    <article key={wk.id} className="sand-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <div>
                          <strong style={{ fontSize: 16 }}>{wk.userName}</strong>{" "}
                          <span className="badge badge-neutral num">{wk.weekKey} · v{wk.version}</span>
                        </div>
                        <span className={sm.cls}>{sm.label}</span>
                      </div>
                      {wk.managerEval && (
                        <div style={{ background: "var(--surface)", borderRadius: 10, padding: "9px 12px", fontWeight: 700, fontSize: 13.5 }}>
                          管理诊断：{wk.managerEval.headline}
                        </div>
                      )}
                      <div className="two-col-grid">
                        <div style={{ background: "var(--surface)", borderRadius: 10, padding: 12 }}>
                          <strong style={{ fontSize: 13 }}>本周产出总结：</strong>
                          <p style={{ whiteSpace: "pre-wrap", fontSize: 13.5, margin: "4px 0 10px" }}>
                            {wk.summaryContent}
                          </p>
                          {wk.reflectionAndBlockers && (
                            <>
                              <strong style={{ fontSize: 13 }}>卡点与需协调：</strong>
                              <p style={{ whiteSpace: "pre-wrap", fontSize: 13.5, margin: "4px 0 0" }}>
                                {wk.reflectionAndBlockers}
                              </p>
                            </>
                          )}
                        </div>
                        <div style={{ background: "var(--surface)", borderRadius: 10, padding: 12 }}>
                          <strong style={{ fontSize: 13 }}>下周计划：</strong>
                          <p style={{ whiteSpace: "pre-wrap", fontSize: 13.5, margin: "4px 0 10px" }}>
                            {wk.nextWeekPlan}
                          </p>
                          {wk.employeeFeedback && (
                            <>
                              <strong style={{ fontSize: 13 }}>AI 周度对齐建议：</strong>
                              <p style={{ fontSize: 13.5, margin: "4px 0 0" }}>
                                {wk.employeeFeedback.summary}
                              </p>
                            </>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
