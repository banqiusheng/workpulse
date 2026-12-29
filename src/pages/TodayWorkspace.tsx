import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  CalendarOff,
  CheckCircle2,
  Compass,
  FileText,
  Layers,
  QrCode,
  RefreshCw,
  Send,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import { apiFetch, readSwrCache, writeSwrCache } from "../api";
import type {
  DailyReportView,
  DayAttendanceChip,
  MemberDeliverable,
  UserPublic,
  WeeklyReportView,
} from "../../shared/types";

interface AssignedProjectBrief {
  id: string;
  name: string;
  code: string;
  stage: string;
  targetDate: string | null;
  projectRole: string;
  projectResponsibilities: string;
  deliverables: MemberDeliverable[];
}

export interface WorkspacePayload {
  today: string;
  selectedDate: string;
  selectedDateExemptReason: string | null;
  weekInfo: { weekKey: string; weekStartDate: string; weekEndDate: string };
  recent7Days: DayAttendanceChip[];
  assignedProjects: AssignedProjectBrief[];
  previousAdvice: { fromDate: string; nextSteps: string[] } | null;
  dailyReport: DailyReportView | null;
  weeklyReport: WeeklyReportView | null;
}

interface TodayWorkspaceProps {
  currentUser: UserPublic;
  initialWorkspace?: WorkspacePayload | null;
  onNavigate: (tab: string, projectId?: string) => void;
  onOpenQrModal: () => void;
}

function alignmentBadgeClass(label?: string): string {
  if (!label) return "badge badge-neutral";
  if (label === "符合项目预期") return "badge badge-ok";
  if (label.startsWith("基本符合")) return "badge badge-ok";
  if (label === "偏离当前阶段重点") return "badge badge-warn";
  return "badge badge-neutral";
}

export function TodayWorkspace({
  currentUser,
  initialWorkspace,
  onNavigate,
  onOpenQrModal,
}: TodayWorkspaceProps) {
  const swrKey = `workspace_${currentUser.id}`;
  const cachedInit = initialWorkspace ?? readSwrCache<WorkspacePayload>(swrKey);

  const [mode, setMode] = useState<"daily" | "weekly">("daily");
  const [selectedDate, setSelectedDate] = useState<string>(cachedInit?.selectedDate ?? "");
  const [data, setData] = useState<WorkspacePayload | null>(cachedInit);
  const [loading, setLoading] = useState(!cachedInit);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [rawContent, setRawContent] = useState(() => {
    if (cachedInit?.dailyReport) return cachedInit.dailyReport.rawContent;
    if (cachedInit?.selectedDate) {
      return localStorage.getItem(`wr_daily_draft_${currentUser.id}_${cachedInit.selectedDate}`) ?? "";
    }
    return "";
  });
  const [clarifyQuestion, setClarifyQuestion] = useState<string | null>(null);
  const [clarifyAnswer, setClarifyAnswer] = useState("");
  const [submittingDaily, setSubmittingDaily] = useState(false);
  const [retryingAi, setRetryingAi] = useState(false);

  const [weeklySummary, setWeeklySummary] = useState(
    cachedInit?.weeklyReport?.summaryContent ?? ""
  );
  const [weeklyBlockers, setWeeklyBlockers] = useState(
    cachedInit?.weeklyReport?.reflectionAndBlockers ?? ""
  );
  const [weeklyNextPlan, setWeeklyNextPlan] = useState(
    cachedInit?.weeklyReport?.nextWeekPlan ?? ""
  );
  const [untouchedHints, setUntouchedHints] = useState<string[]>([]);
  const [generatingDraft, setGeneratingDraft] = useState(false);
  const [submittingWeekly, setSubmittingWeekly] = useState(false);

  // 个人历史原始日报与周报台账
  const [myHistory, setMyHistory] = useState<{
    dailyReports: DailyReportView[];
    weeklyReports: WeeklyReportView[];
  } | null>(null);
  const [showMyArchive, setShowMyArchive] = useState(false);
  const [loadingArchive, setLoadingArchive] = useState(false);

  async function loadMyArchive() {
    setLoadingArchive(true);
    try {
      const res = await apiFetch<{
        dailyReports: DailyReportView[];
        weeklyReports: WeeklyReportView[];
      }>("/api/reports/history?limit=30");
      setMyHistory(res);
    } catch {
      // ignore
    } finally {
      setLoadingArchive(false);
    }
  }

  const draftStorageKey = (dt: string) => `wr_daily_draft_${currentUser.id}_${dt}`;

  function applyWorkspaceState(res: WorkspacePayload) {
    setData(res);
    setSelectedDate(res.selectedDate);
    setClarifyQuestion(null);
    setClarifyAnswer("");
    if (res.selectedDate === res.today) {
      writeSwrCache(swrKey, res);
    }

    if (res.dailyReport) {
      setRawContent(res.dailyReport.rawContent);
      if (res.dailyReport.clarificationQuestion && res.dailyReport.clarificationAnswer) {
        setClarifyQuestion(res.dailyReport.clarificationQuestion);
        setClarifyAnswer(res.dailyReport.clarificationAnswer);
      }
    } else {
      const savedDraft = localStorage.getItem(draftStorageKey(res.selectedDate));
      setRawContent(savedDraft ?? "");
    }

    if (res.weeklyReport) {
      setWeeklySummary(res.weeklyReport.summaryContent);
      setWeeklyBlockers(res.weeklyReport.reflectionAndBlockers);
      setWeeklyNextPlan(res.weeklyReport.nextWeekPlan);
    } else {
      setWeeklySummary("");
      setWeeklyBlockers("");
      setWeeklyNextPlan("");
    }
  }

  async function loadWorkspace(targetDate?: string) {
    if (!data) setLoading(true);
    setError(null);
    try {
      const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : "";
      const res = await apiFetch<WorkspacePayload>(`/api/reports/workspace${qs}`);
      applyWorkspaceState(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载汇报工作台失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // 如果顶层 /api/bootstrap 已刚刚把新鲜 workspace 传进来，首屏无需再发第二次请求！
    if (initialWorkspace) {
      applyWorkspaceState(initialWorkspace);
      setLoading(false);
      return;
    }
    void loadWorkspace();
  }, [initialWorkspace]);

  function handleDailyTextChange(val: string) {
    setRawContent(val);
    if (selectedDate && !data?.dailyReport) {
      if (val.trim()) {
        localStorage.setItem(draftStorageKey(selectedDate), val);
      } else {
        localStorage.removeItem(draftStorageKey(selectedDate));
      }
    }
  }

  async function handleInitialDailyClick(e: React.FormEvent) {
    e.preventDefault();
    if (!rawContent.trim()) {
      setError("请先填写今日完成或推进的工作内容");
      return;
    }
    setError(null);
    setToast(null);

    if (!clarifyQuestion) {
      setSubmittingDaily(true);
      try {
        const check = await apiFetch<{ needsClarification: boolean; question: string | null }>(
          "/api/reports/daily/precheck",
          {
            method: "POST",
            body: JSON.stringify({ rawContent }),
          }
        );
        if (check.needsClarification && check.question) {
          setClarifyQuestion(check.question);
          setSubmittingDaily(false);
          return;
        }
      } catch {
        // 降级直接提交
      }
    }

    await performDailySubmit(clarifyQuestion, clarifyAnswer);
  }

  async function performDailySubmit(q: string | null, ans: string | null) {
    setSubmittingDaily(true);
    setError(null);
    try {
      await apiFetch<{ report: DailyReportView }>("/api/reports/daily", {
        method: "POST",
        body: JSON.stringify({
          reportDate: selectedDate,
          rawContent,
          clarificationQuestion: q,
          clarificationAnswer: ans?.trim() ? ans.trim() : null,
        }),
      });
      localStorage.removeItem(draftStorageKey(selectedDate));
      setToast("今日工作已梳理保存，并自动同步至项目甘特图");
      await loadWorkspace(selectedDate);
      if (showMyArchive) void loadMyArchive();
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交日报失败");
    } finally {
      setSubmittingDaily(false);
    }
  }

  async function handleRetryAi() {
    if (!data?.dailyReport) return;
    setRetryingAi(true);
    setError(null);
    try {
      await apiFetch(`/api/reports/daily/${data.dailyReport.id}/retry-ai`, {
        method: "POST",
      });
      await loadWorkspace(selectedDate);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重试 AI 评估失败");
    } finally {
      setRetryingAi(false);
    }
  }

  async function handleToggleExemption() {
    if (!data) return;
    const isCurrentlyExempt = Boolean(data.selectedDateExemptReason);
    setError(null);
    try {
      await apiFetch("/api/reports/exemption", {
        method: "POST",
        body: JSON.stringify({
          date: selectedDate,
          exempt: !isCurrentlyExempt,
          reason: "请假 / 调休免交",
        }),
      });
      setToast(!isCurrentlyExempt ? `已将 ${selectedDate} 标记为请假免交` : "已恢复为正常应交状态");
      await loadWorkspace(selectedDate);
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function handleGenerateWeeklyDraft() {
    setGeneratingDraft(true);
    setError(null);
    try {
      const res = await apiFetch<{
        draft: {
          summaryContent: string;
          reflectionAndBlockers: string;
          nextWeekPlan: string;
          untouchedDeliverableReminders: string[];
        };
      }>("/api/reports/weekly/draft", {
        method: "POST",
        body: JSON.stringify({ anchorDate: selectedDate || data?.today }),
      });
      setWeeklySummary(res.draft.summaryContent);
      if (res.draft.reflectionAndBlockers) {
        setWeeklyBlockers(res.draft.reflectionAndBlockers);
      }
      setWeeklyNextPlan(res.draft.nextWeekPlan);
      setUntouchedHints(res.draft.untouchedDeliverableReminders ?? []);
      setToast("已自动融合本周日报与参会决议生成周报初稿，请核对补充后提交");
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成周报初稿失败");
    } finally {
      setGeneratingDraft(false);
    }
  }

  async function handleSubmitWeekly(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingWeekly(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch<{ report: WeeklyReportView }>("/api/reports/weekly", {
        method: "POST",
        body: JSON.stringify({
          anchorDate: selectedDate || data?.today,
          summaryContent: weeklySummary,
          reflectionAndBlockers: weeklyBlockers,
          nextWeekPlan: weeklyNextPlan,
        }),
      });
      setToast("本周周报已提交并完成项目进展同步");
      await loadWorkspace(selectedDate);
    } catch (err) {
      setError(err instanceof Error ? err.message : "周报提交失败");
    } finally {
      setSubmittingWeekly(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="bento-card">
        <p style={{ margin: 0, color: "var(--ink-secondary)" }}>正在加载您的汇报工作台...</p>
      </div>
    );
  }

  const report = data?.dailyReport ?? null;
  const weekly = data?.weeklyReport ?? null;
  const isBackfillDate = Boolean(data && selectedDate < data.today);
  const fb = report?.employeeFeedback ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <header className="hero-header-card">
        <div>
          <h1 className="page-title">每日工作梳理与成长汇报</h1>
          <p className="page-subtitle">
            随手记录今日推进，AI 自动帮您梳理产出结构、校准负责事项方向并同步至项目甘特图
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="btn-secondary" onClick={onOpenQrModal}>
            <QrCode size={15} />
            <span>扫码 / 群链接填报</span>
          </button>

          <div className="seg-bar" role="tablist" aria-label="汇报类型切换">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "daily"}
              className={`seg-btn ${mode === "daily" ? "active" : ""}`}
              onClick={() => setMode("daily")}
            >
              <FileText size={15} strokeWidth={1.9} />
              <span>每日梳理</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "weekly"}
              className={`seg-btn ${mode === "weekly" ? "active" : ""}`}
              onClick={() => setMode("weekly")}
            >
              <Layers size={15} strokeWidth={1.9} />
              <span className="num">本周周报 ({data?.weekInfo.weekKey})</span>
            </button>
          </div>
        </div>
      </header>

      {error && (
        <div className="banner-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn-ghost" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}

      {toast && (
        <div className="banner-ok" role="status">
          <span>{toast}</span>
          <button type="button" className="btn-ghost" onClick={() => setToast(null)}>
            知道了
          </button>
        </div>
      )}

      <div className="workspace-split">
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {mode === "daily" ? (
            <>
              <section className="bento-card">
                <div style={{ marginBottom: 16 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 8,
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-secondary)" }}>
                      最近 7 天记录（点击任意日期可补交或修改重评）
                    </span>
                    <span className="num" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      当前日期：{selectedDate}
                      {isBackfillDate && !report ? " · 补交模式" : ""}
                    </span>
                  </div>

                  <div className="day-strip">
                    {(data?.recent7Days ?? []).map((chip) => {
                      const isSel = chip.date === selectedDate;
                      const dotCls =
                        chip.status === "submitted"
                          ? "dot-submitted"
                          : chip.status === "missing"
                            ? "dot-missing"
                            : chip.status === "exempt"
                              ? "dot-exempt"
                              : "dot-rest";
                      const stText =
                        chip.status === "submitted"
                          ? "已交"
                          : chip.status === "missing"
                            ? "待交"
                            : chip.status === "exempt"
                              ? "免交"
                              : "休息";

                      return (
                        <button
                          key={chip.date}
                          type="button"
                          className={`day-chip num ${isSel ? "selected" : ""}`}
                          onClick={() => void loadWorkspace(chip.date)}
                        >
                          <span className="day-chip-top">
                            <span>{chip.weekdayLabel}</span>
                            <span className={`status-dot ${dotCls}`} title={stText} />
                          </span>
                          <span className="day-chip-date">{chip.date.slice(5)}</span>
                          <span style={{ fontSize: 11.5, opacity: 0.82 }}>{stText}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {data?.selectedDateExemptReason && !report && (
                  <div className="warm-well" style={{ marginBottom: 14 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 14 }}>
                        当日已登记为「{data.selectedDateExemptReason}」，不计入缺交名单。如仍需提交可直接填写覆盖。
                      </span>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void handleToggleExemption()}
                      >
                        取消免交
                      </button>
                    </div>
                  </div>
                )}

                <form onSubmit={handleInitialDailyClick} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="field-group">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <label className="field-label" htmlFor="daily-raw-input">
                        {selectedDate === data?.today ? "今日做了哪些工作" : `${selectedDate} 工作记录`}
                      </label>
                      {report && (
                        <span className="badge badge-neutral num">
                          已提交 v{report.version}
                          {report.isBackfill ? " · 补交" : ""}
                        </span>
                      )}
                    </div>
                    <textarea
                      id="daily-raw-input"
                      className="textarea-control"
                      placeholder="无需分表选项目，直接用大白话写下今天推进的事项、阶段结果或遇到的阻碍。例如：&#10;1. 教师档案系统完成了客户意见台账优先级梳理，和产品对齐了第一批改版边界；&#10;2. 师训系统修复了批量导入校验报错；&#10;3. 下午临时配合排查了半小时服务器证书问题。"
                      value={rawContent}
                      onChange={(e) => handleDailyTextChange(e.target.value)}
                    />
                  </div>

                  {clarifyQuestion && (
                    <div className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, color: "var(--warn-fg)" }}>
                        <Sparkles size={16} strokeWidth={1.9} />
                        <span>AI 梳理轻提示（可选补充，避免误判方向偏离）</span>
                      </div>
                      <p style={{ margin: 0, fontSize: 14, color: "var(--ink)" }}>{clarifyQuestion}</p>
                      <input
                        type="text"
                        className="input-control"
                        placeholder="可补一句原因或具体产出（如：今天有紧急客户环境插单）..."
                        value={clarifyAnswer}
                        onChange={(e) => setClarifyAnswer(e.target.value)}
                      />
                      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={submittingDaily}
                          onClick={() => void performDailySubmit(clarifyQuestion, clarifyAnswer)}
                        >
                          <Send size={15} strokeWidth={1.9} />
                          <span>{submittingDaily ? "AI 正在梳理..." : "附带说明正式提交"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={submittingDaily}
                          onClick={() => void performDailySubmit(clarifyQuestion, null)}
                        >
                          <span>无需补充，直接提交</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {!clarifyQuestion && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <button
                        type="submit"
                        className="btn-primary"
                        disabled={submittingDaily || !rawContent.trim()}
                      >
                        <Send size={16} strokeWidth={1.9} />
                        <span>
                          {submittingDaily
                            ? "AI 正在梳理产出与评估方向..."
                            : report
                              ? `更新工作记录并重新梳理 (v${report.version + 1})`
                              : isBackfillDate
                                ? "补交记录并获取梳理建议"
                                : "完成今日梳理并获取成长建议"}
                        </span>
                      </button>

                      {!report && !data?.selectedDateExemptReason && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void handleToggleExemption()}
                        >
                          <CalendarOff size={15} strokeWidth={1.8} />
                          <span>请假 / 今日免交</span>
                        </button>
                      )}
                    </div>
                  )}
                </form>
              </section>

              {/* 提交后：项目自动分拣 + 三段式（梳理·纠偏·成长）教练卡片 */}
              {report && (
                <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="section-head" style={{ marginBottom: 0 }}>
                    <h2 className="section-title">
                      <Compass size={19} color="var(--terra)" strokeWidth={1.9} />
                      <span>已存档原始日报与 AI 成长指引</span>
                    </h2>
                    {fb && (
                      <span className={alignmentBadgeClass(fb.alignmentLabel)}>
                        {fb.alignmentLabel}
                      </span>
                    )}
                  </div>

                  {/* 只读原始日报存档卡：让提交人清晰确认原文已原封不动落库 */}
                  <div className="sand-well">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        marginBottom: 6,
                      }}
                    >
                      <strong style={{ fontSize: 13, color: "var(--terra)" }}>
                        原始日报存档（{report.reportDate} · v{report.version}）
                      </strong>
                      <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        提交时间：{report.submittedAt.replace("T", " ").slice(0, 16)}
                      </span>
                    </div>
                    <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 14, lineHeight: 1.65 }}>
                      {report.rawContent}
                    </p>
                    {report.clarificationAnswer && (
                      <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--warn-fg)" }}>
                        补充说明：{report.clarificationAnswer}
                      </p>
                    )}
                  </div>

                  {report.aiStatus === "failed" && (
                    <div className="warm-well" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, color: "var(--warn-fg)" }}>
                        <AlertCircle size={17} />
                        <span>您的日报原文已安全保存，但 AI 梳理暂未完成</span>
                      </div>
                      <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-secondary)" }}>
                        原因：{report.aiError || "模型服务超时或未配置密钥"}
                      </p>
                      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={retryingAi}
                          onClick={() => void handleRetryAi()}
                        >
                          <RefreshCw size={14} />
                          <span>{retryingAi ? "正在重评..." : "重新触发 AI 梳理"}</span>
                        </button>
                        {currentUser.systemRole === "admin" && (
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => onNavigate("settings")}
                          >
                            前往配置 AI 模型密钥
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {fb && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.65 }}>{fb.summary}</p>

                      {((fb.workStructuring && fb.workStructuring.length > 0) ||
                        fb.recognizedProgress.length > 0) && (
                        <div className="sand-well">
                          <strong style={{ fontSize: 13.5, display: "block", marginBottom: 6 }}>
                            1. 今日产出结构化梳理
                          </strong>
                          <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 5, fontSize: 13.5 }}>
                            {(fb.workStructuring && fb.workStructuring.length > 0
                              ? fb.workStructuring
                              : fb.recognizedProgress
                            ).map((item, i) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {(fb.courseCorrection || fb.gentleReminder) && (
                        <div className="warm-well">
                          <strong style={{ fontSize: 13.5, display: "block", marginBottom: 4, color: "var(--warn-fg)" }}>
                            2. 针对负责事项的方向校准与纠偏
                          </strong>
                          <p style={{ margin: 0, fontSize: 13.5 }}>
                            {fb.courseCorrection || fb.gentleReminder}
                          </p>
                        </div>
                      )}

                      <div className="sand-well">
                        <strong style={{ fontSize: 13.5, display: "block", marginBottom: 6 }}>
                          3. 明日优先行动与成长建议
                        </strong>
                        <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
                          {fb.nextSteps.map((step, idx) => (
                            <li key={idx} style={{ fontSize: 13.5 }}>
                              {step}
                            </li>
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
                              fontWeight: 700,
                            }}
                          >
                            <TrendingUp size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                            <span>成长进阶建议：{fb.growthAdvice}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {report.routedItems.length > 0 && (
                    <div className="sand-well">
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-secondary)", marginBottom: 8 }}>
                        已自动归集写入项目甘特图流水：
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {report.routedItems.map((item) => (
                          <div
                            key={item.id}
                            style={{
                              background: "var(--surface)",
                              borderRadius: 10,
                              padding: "9px 12px",
                              border: "1px solid var(--hairline)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              {item.projectName ? (
                                <span className="badge badge-charcoal">{item.projectName}</span>
                              ) : (
                                <span className="badge badge-neutral">日常 / 非项目事务</span>
                              )}
                              {item.deliverableTitle && (
                                <span className="badge badge-neutral">关联工作：{item.deliverableTitle}</span>
                              )}
                            </div>
                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{item.extractedWork}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}
            </>
          ) : (
            /* 周报模式（自动融合本周日报 + 已识别归并的会议决议） */
            <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="section-head" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="section-title num">
                    本周工作与成长周报 · {data?.weekInfo.weekKey}
                  </h2>
                  <p className="field-hint num" style={{ marginTop: 2 }}>
                    统计周期：{data?.weekInfo.weekStartDate} 至 {data?.weekInfo.weekEndDate}（自动合并本周日报与参会决议）
                  </p>
                </div>

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={generatingDraft}
                  onClick={() => void handleGenerateWeeklyDraft()}
                >
                  <Sparkles size={15} strokeWidth={1.9} />
                  <span>{generatingDraft ? "正在汇总日报与会议..." : "AI 汇总日报+会议生成初稿"}</span>
                </button>
              </div>

              {untouchedHints.length > 0 && (
                <div className="warm-well" style={{ fontSize: 13.5 }}>
                  <strong>核对提示：</strong>
                  您手头有以下 P0/P1 交付事项在本周记录中暂未提及（若实际有推进可在下方补齐，或列入下周重点）：
                  {untouchedHints.join("、")}
                </div>
              )}

              <form onSubmit={handleSubmitWeekly} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field-group">
                  <label className="field-label" htmlFor="wk-summary">
                    本周各项目核心产出总结
                  </label>
                  <textarea
                    id="wk-summary"
                    className="textarea-control"
                    style={{ minHeight: 155 }}
                    placeholder="点击右上角「AI 汇总日报+会议生成初稿」一键生成，您只需核对微调..."
                    value={weeklySummary}
                    onChange={(e) => setWeeklySummary(e.target.value)}
                    required
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="wk-blockers">
                    卡点复盘、需纠正习惯与需协调资源（选填）
                  </label>
                  <textarea
                    id="wk-blockers"
                    className="textarea-control"
                    style={{ minHeight: 88 }}
                    placeholder="本周遇到的阻碍、反思可改进的工作方式或需团队协调的事项..."
                    value={weeklyBlockers}
                    onChange={(e) => setWeeklyBlockers(e.target.value)}
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="wk-next">
                    下周重点推进计划
                  </label>
                  <textarea
                    id="wk-next"
                    className="textarea-control"
                    style={{ minHeight: 105 }}
                    placeholder="下周计划攻克的核心交付节点..."
                    value={weeklyNextPlan}
                    onChange={(e) => setWeeklyNextPlan(e.target.value)}
                    required
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <button type="submit" className="btn-primary" disabled={submittingWeekly}>
                    <Send size={16} strokeWidth={1.9} />
                    <span>
                      {submittingWeekly
                        ? "AI 正在评估周报..."
                        : weekly
                          ? `更新周报并重新评估 (v${weekly.version + 1})`
                          : "提交周报并同步项目甘特图"}
                    </span>
                  </button>
                  {weekly && (
                    <span className="badge badge-neutral num">已提交 v{weekly.version}</span>
                  )}
                </div>
              </form>

              {weekly?.employeeFeedback && (
                <div className="sand-well" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <strong>周度 AI 梳理与成长建议</strong>
                    <span className={alignmentBadgeClass(weekly.employeeFeedback.alignmentLabel)}>
                      {weekly.employeeFeedback.alignmentLabel}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 14 }}>{weekly.employeeFeedback.summary}</p>
                  {weekly.employeeFeedback.growthAdvice && (
                    <p style={{ margin: 0, fontSize: 13.5, color: "var(--terra)", fontWeight: 700 }}>
                      成长建议：{weekly.employeeFeedback.growthAdvice}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {/* 历史原始日报与周报归档台账（随时查阅过往所有一手原文） */}
          <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div>
                <h2 className="section-title" style={{ margin: 0 }}>
                  <FileText size={18} strokeWidth={1.9} />
                  <span>我的历史原始日报与周报台账</span>
                </h2>
                <p className="field-hint" style={{ margin: "2px 0 0" }}>
                  按日期倒序查阅您提交过的全部原始汇报原文与 AI 梳理记录
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const next = !showMyArchive;
                  setShowMyArchive(next);
                  if (next && !myHistory) void loadMyArchive();
                }}
              >
                <span>{showMyArchive ? "收起历史台账" : "展开查看历史原始日报"}</span>
              </button>
            </div>

            {showMyArchive && (
              loadingArchive ? (
                <div className="sand-well" style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                  正在加载您的历史原始日报...
                </div>
              ) : !myHistory ||
                (myHistory.dailyReports.length === 0 && myHistory.weeklyReports.length === 0) ? (
                <div className="sand-well" style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                  暂无已提交的历史原始日报记录。
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {myHistory.dailyReports.map((item) => {
                    const canLoadToEdit = (data?.recent7Days ?? []).some(
                      (c) => c.date === item.reportDate
                    );
                    return (
                      <div key={item.id} className="sand-well" style={{ padding: "12px 14px" }}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                            marginBottom: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span className="badge badge-charcoal num">{item.reportDate}</span>
                            <span className="badge badge-neutral num">原始日报 v{item.version}</span>
                            <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                              {item.submittedAt.replace("T", " ").slice(0, 16)}
                            </span>
                          </div>
                          {canLoadToEdit && (
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ minHeight: 28, padding: "2px 10px", fontSize: 12.5 }}
                              onClick={() => {
                                setMode("daily");
                                void loadWorkspace(item.reportDate);
                                window.scrollTo({ top: 0, behavior: "smooth" });
                              }}
                            >
                              载入编辑
                            </button>
                          )}
                        </div>
                        <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 14, lineHeight: 1.6 }}>
                          {item.rawContent}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )
            )}
          </section>
        </div>

        {/* 右侧辅助标尺舱 */}
        <aside style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {data?.previousAdvice && data.previousAdvice.nextSteps.length > 0 && (
            <section className="bento-card" style={{ padding: 18 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                <CheckCircle2 size={17} color="var(--terra)" strokeWidth={2} />
                <h3 style={{ fontSize: 15.5, fontWeight: 800, margin: 0 }}>
                  上次梳理建议今日聚焦
                </h3>
              </div>
              <p className="field-hint num" style={{ marginBottom: 8 }}>
                来自 {data.previousAdvice.fromDate} AI 教练建议
              </p>
              <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
                {data.previousAdvice.nextSteps.map((s, idx) => (
                  <li key={idx} style={{ fontSize: 13.5 }}>
                    {s}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="bento-card" style={{ padding: 18 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Target size={17} strokeWidth={2} />
                <h3 style={{ fontSize: 15.5, fontWeight: 800, margin: 0 }}>
                  我负责的项目与工作内容
                </h3>
              </div>
            </div>

            {data?.assignedProjects.length === 0 ? (
              <div className="sand-well" style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                您当前暂未分配到进行中的项目，所写日报将按公司常态职责梳理与沉淀成长画像。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {(data?.assignedProjects ?? []).map((proj) => (
                  <div key={proj.id} className="sand-well" style={{ padding: 13 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 6,
                      }}
                    >
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{
                          padding: 0,
                          minHeight: "auto",
                          fontWeight: 800,
                          color: "var(--ink)",
                          textAlign: "left",
                        }}
                        onClick={() => onNavigate("projects", proj.id)}
                      >
                        {proj.name}
                      </button>
                      <span className="badge badge-neutral">{proj.stage}</span>
                    </div>
                    <p style={{ fontSize: 12.5, color: "var(--ink-secondary)", margin: "0 0 10px" }}>
                      职责：{proj.projectResponsibilities}
                    </p>

                    {proj.deliverables.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                        暂未拆解具体交付项
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {proj.deliverables.map((del) => (
                          <div
                            key={del.id}
                            style={{
                              background: "var(--surface)",
                              borderRadius: 10,
                              padding: "9px 11px",
                              border: "1px solid var(--hairline)",
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 6,
                                marginBottom: 5,
                              }}
                            >
                              <span style={{ fontSize: 13, fontWeight: 700 }}>
                                [{del.priority}] {del.title}
                              </span>
                              <span className="num" style={{ fontSize: 12.5, fontWeight: 800 }}>
                                {del.effectiveProgress}%
                              </span>
                            </div>
                            {del.sourceMeetingTitle && (
                              <div style={{ fontSize: 11.5, color: "var(--terra)", fontWeight: 700, marginBottom: 4 }}>
                                会议交办：《{del.sourceMeetingTitle}》{del.endDate ? ` · 截止 ${del.endDate}` : ""}
                              </div>
                            )}
                            <div className="progress-track">
                              <div
                                className={`progress-fill ${del.status === "verified_done" ? "done" : ""}`}
                                style={{ width: `${del.effectiveProgress}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
