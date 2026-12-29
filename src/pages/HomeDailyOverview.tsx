import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  PenSquare,
  RefreshCw,
  Search,
} from "lucide-react";
import { apiFetch, readSwrCache, writeSwrCache } from "../api";
import { AvatarBadge } from "../components/VisualPrimitives";
import type { AlignmentSignal, DailyReportView, UserPublic } from "../../shared/types";

export interface DailyOverviewPayload {
  date: string;
  today: string;
  weekdayLabel: string;
  isWorkday: boolean;
  mySubmittedToday?: boolean;
  counts: {
    totalActive: number;
    shouldSubmitCount: number;
    submittedCount: number;
    missingCount: number;
    exemptCount: number;
  };
  missingUsers: Array<{ id: string; name: string; jobTitle: string }>;
  exemptUsers: Array<{ id: string; name: string; jobTitle: string; reason: string }>;
  submittedReports: DailyReportView[];
}

interface HomeDailyOverviewProps {
  currentUser: UserPublic;
  initialOverview?: DailyOverviewPayload | null;
  onNavigate: (tab: string, projectId?: string) => void;
  onMySubmitStatusChange?: (submitted: boolean) => void;
}

function addDaysStr(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function oneLinePreview(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean;
}

function signalBadge(sig?: AlignmentSignal) {
  if (sig === "at_risk") return { cls: "badge badge-risk", text: "有卡点" };
  if (sig === "drifting") return { cls: "badge badge-warn", text: "偏日常杂事" };
  if (sig === "low_info") return { cls: "badge badge-neutral", text: "简略" };
  return null;
}

export function HomeDailyOverview({
  currentUser,
  initialOverview,
  onNavigate,
  onMySubmitStatusChange,
}: HomeDailyOverviewProps) {
  const cacheKey = `home_overview_${currentUser.id}`;
  const cached = initialOverview ?? readSwrCache<DailyOverviewPayload>(cacheKey);

  const [data, setData] = useState<DailyOverviewPayload | null>(cached);
  const [selectedDate, setSelectedDate] = useState<string>(cached?.date ?? "");
  const [viewMode, setViewMode] = useState<"day" | "recent_all">("day");
  const [recentReports, setRecentReports] = useState<DailyReportView[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showAllMissing, setShowAllMissing] = useState(false);
  const [searchText, setSearchText] = useState("");

  const [loading, setLoading] = useState(!cached);
  const [pushing, setPushing] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const isAdmin = currentUser.systemRole === "admin";

  function applyDefaultExpansion(reports: DailyReportView[]) {
    // 人少（<= 3 人）默认直接展开方便一眼读完；人多（> 3 人）默认自动折叠成紧凑单行列表！
    const autoOpen = reports.length <= 3;
    const next: Record<string, boolean> = {};
    reports.forEach((r) => {
      next[r.id] = autoOpen;
    });
    setExpandedIds(next);
  }

  async function loadOverview(targetDate?: string) {
    if (!data) setLoading(true);
    setError(null);
    try {
      const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : "";
      const res = await apiFetch<DailyOverviewPayload>(`/api/reports/overview${qs}`);
      setData(res);
      setSelectedDate(res.date);
      applyDefaultExpansion(res.submittedReports);
      if (res.date === res.today) {
        writeSwrCache(cacheKey, res);
        if (typeof res.mySubmittedToday === "boolean") {
          onMySubmitStatusChange?.(res.mySubmittedToday);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载今日日报统计失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadRecentArchive() {
    setLoadingRecent(true);
    setError(null);
    try {
      const url = isAdmin
        ? "/api/reports/history?userId=all&limit=50"
        : "/api/reports/history?limit=30";
      const res = await apiFetch<{ dailyReports: DailyReportView[] }>(url);
      setRecentReports(res.dailyReports);
      applyDefaultExpansion(res.dailyReports);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载历史日报失败");
    } finally {
      setLoadingRecent(false);
    }
  }

  useEffect(() => {
    if (initialOverview) {
      setData(initialOverview);
      setSelectedDate(initialOverview.date);
      applyDefaultExpansion(initialOverview.submittedReports);
      setLoading(false);
      return;
    }
    void loadOverview();
  }, [initialOverview]);

  async function handleToggleExempt(userId: string, userName: string, exempt: boolean) {
    if (!data) return;
    try {
      await apiFetch("/api/reports/exemption", {
        method: "POST",
        body: JSON.stringify({
          userId,
          date: data.date,
          exempt,
          reason: "请假免交",
        }),
      });
      setToast(exempt ? `已将 ${userName} 标为请假免交` : `已恢复 ${userName} 为应写状态`);
      await loadOverview(data.date);
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新免交状态失败");
    }
  }

  async function handlePushReminder() {
    if (!data) return;
    setPushing(true);
    setError(null);
    try {
      await apiFetch("/api/dashboard/push-webhook", {
        method: "POST",
        body: JSON.stringify({ mode: "missing_reminder", date: data.date }),
      });
      setToast("已向群内发送未写日报提醒");
    } catch (err) {
      setError(err instanceof Error ? err.message : "群提醒发送失败，请检查系统设置中的机器人配置");
    } finally {
      setPushing(false);
    }
  }

  async function handleRetryAi(reportId: string) {
    setRetryingId(reportId);
    setError(null);
    try {
      await apiFetch(`/api/reports/daily/${reportId}/retry-ai`, { method: "POST" });
      setToast("已完成 AI 重新梳理");
      if (viewMode === "day") {
        await loadOverview(selectedDate);
      } else {
        await loadRecentArchive();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "重新梳理失败");
    } finally {
      setRetryingId(null);
    }
  }

  const activeSourceList = viewMode === "day" ? (data?.submittedReports ?? []) : recentReports;

  const filteredReports = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    if (!kw) return activeSourceList;
    return activeSourceList.filter(
      (r) =>
        (r.userName ?? "").toLowerCase().includes(kw) ||
        r.rawContent.toLowerCase().includes(kw) ||
        r.reportDate.includes(kw)
    );
  }, [activeSourceList, searchText]);

  const allExpanded =
    filteredReports.length > 0 && filteredReports.every((r) => Boolean(expandedIds[r.id]));

  function toggleAll(open: boolean) {
    const next: Record<string, boolean> = { ...expandedIds };
    filteredReports.forEach((r) => {
      next[r.id] = open;
    });
    setExpandedIds(next);
  }

  function toggleOne(id: string) {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const mySubmitted = Boolean(
    data?.mySubmittedToday ??
      data?.submittedReports.some((r) => r.userId === currentUser.id && data.date === data.today)
  );

  const missingList = data?.missingUsers ?? [];
  const MISSING_COLLAPSE_LIMIT = 8;
  const visibleMissing = showAllMissing
    ? missingList
    : missingList.slice(0, MISSING_COLLAPSE_LIMIT);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* 清爽无框顶栏：左侧日期切换，右侧去写日报主按钮 */}
      <header className="page-header">
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h1 className="page-title">日报总览</h1>

          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: "var(--surface)",
              border: "1px solid var(--hairline-strong)",
              borderRadius: 10,
              padding: "2px 4px",
              gap: 2,
            }}
          >
            <button
              type="button"
              className="btn-ghost"
              style={{ minHeight: 30, padding: "0 6px" }}
              aria-label="前一天"
              onClick={() => {
                setViewMode("day");
                if (selectedDate) void loadOverview(addDaysStr(selectedDate, -1));
              }}
            >
              <ChevronLeft size={16} />
            </button>
            <input
              type="date"
              aria-label="选择日期"
              className="num"
              max={data?.today}
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) {
                  setViewMode("day");
                  setSelectedDate(e.target.value);
                  void loadOverview(e.target.value);
                }
              }}
              style={{
                border: "none",
                background: "transparent",
                fontWeight: 700,
                fontSize: 13.5,
                color: "var(--ink)",
                padding: "4px 6px",
                cursor: "pointer",
              }}
            />
            {data && (
              <span style={{ fontSize: 12.5, color: "var(--ink-muted)", paddingRight: 6 }}>
                {data.weekdayLabel}
              </span>
            )}
            <button
              type="button"
              className="btn-ghost"
              style={{ minHeight: 30, padding: "0 6px" }}
              aria-label="后一天"
              disabled={!data || selectedDate >= data.today}
              onClick={() => {
                setViewMode("day");
                if (selectedDate) void loadOverview(addDaysStr(selectedDate, 1));
              }}
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {data && selectedDate !== data.today && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setViewMode("day");
                void loadOverview(data.today);
              }}
            >
              回到今天
            </button>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {isAdmin && data && data.counts.missingCount > 0 && (
            <button
              type="button"
              className="btn-secondary"
              disabled={pushing}
              onClick={() => void handlePushReminder()}
            >
              <Bell size={14} />
              <span>{pushing ? "发送中..." : "群内催交"}</span>
            </button>
          )}

          <button
            type="button"
            className={mySubmitted ? "btn-secondary" : "btn-primary"}
            onClick={() => onNavigate("write")}
          >
            <PenSquare size={15} />
            <span>{mySubmitted ? "修改我的今日日报" : "写今日日报"}</span>
          </button>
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

      {loading || !data ? (
        <div className="bento-card" style={{ color: "var(--ink-muted)" }}>
          正在统计今日日报情况...
        </div>
      ) : (
        <>
          {/* 第一块：一目了然的「已写人数 / 未写人数 / 未写名单」横条 */}
          <section className="overview-stats-bar" aria-label="日报提交统计">
            <div className="overview-stat-cell">
              <div className="overview-stat-label">
                <span className="status-dot dot-submitted" />
                <span>已写日报</span>
              </div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                <span className="overview-stat-num num" style={{ color: "var(--ok-fg)" }}>
                  {data.counts.submittedCount}
                </span>
                <span className="num" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                  / {data.counts.shouldSubmitCount} 人
                </span>
              </div>
            </div>

            <div className="overview-stat-cell">
              <div className="overview-stat-label">
                <span
                  className={`status-dot ${data.counts.missingCount > 0 ? "dot-missing" : "dot-submitted"}`}
                />
                <span>未写日报</span>
              </div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                <span
                  className="overview-stat-num num"
                  style={{
                    color: data.counts.missingCount > 0 ? "var(--terra)" : "var(--ok-fg)",
                  }}
                >
                  {data.counts.missingCount}
                </span>
                <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>人</span>
              </div>
            </div>

            <div className="overview-stat-cell">
              <div className="overview-stat-label">
                <span>
                  {data.counts.missingCount === 0
                    ? "今日全员交齐"
                    : `未写人员（${data.counts.missingCount} 人）`}
                </span>
                {data.counts.exemptCount > 0 && (
                  <span className="num" style={{ color: "var(--ink-muted)" }}>
                    · 请假免交 {data.counts.exemptCount} 人
                  </span>
                )}
              </div>

              {data.counts.missingCount === 0 && data.counts.exemptCount === 0 ? (
                <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ok-fg)" }}>
                  所有应写成员均已提交日报
                </div>
              ) : (
                <div className="missing-people-wrap">
                  {visibleMissing.map((u) => (
                    <span key={u.id} className="person-chip missing">
                      <span>{u.name}</span>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleToggleExempt(u.id, u.name, true)}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--ink-muted)",
                            fontSize: 11.5,
                            cursor: "pointer",
                            padding: "0 2px",
                          }}
                          title="标为当日请假免交"
                        >
                          免交
                        </button>
                      )}
                    </span>
                  ))}

                  {missingList.length > MISSING_COLLAPSE_LIMIT && (
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ minHeight: 26, padding: "0 8px", fontSize: 12 }}
                      onClick={() => setShowAllMissing(!showAllMissing)}
                    >
                      {showAllMissing
                        ? "收起名单"
                        : `展开全部 ${missingList.length} 人`}
                    </button>
                  )}

                  {data.exemptUsers.map((ex) => (
                    <span key={ex.id} className="person-chip" style={{ color: "var(--ink-muted)" }}>
                      <span>{ex.name}（免交）</span>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleToggleExempt(ex.id, ex.name, false)}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--ink-muted)",
                            fontSize: 11.5,
                            cursor: "pointer",
                            padding: 0,
                            textDecoration: "underline",
                          }}
                        >
                          撤销
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 第二块：已写人员日报列表（支持单人折叠展开 + 一键全部折叠/展开 + 搜索） */}
          <section className="report-list-shell" aria-label="已写人员日报列表">
            <div className="report-list-toolbar">
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div className="seg-bar">
                  <button
                    type="button"
                    className={`seg-btn ${viewMode === "day" ? "active" : ""}`}
                    onClick={() => {
                      setViewMode("day");
                      if (data) applyDefaultExpansion(data.submittedReports);
                    }}
                  >
                    <span className="num">当日已写 ({data.submittedReports.length})</span>
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${viewMode === "recent_all" ? "active" : ""}`}
                    onClick={() => {
                      setViewMode("recent_all");
                      void loadRecentArchive();
                    }}
                  >
                    <span>{isAdmin ? "全员历史日报" : "我的历史日报"}</span>
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {(activeSourceList.length >= 4 || searchText) && (
                  <div style={{ position: "relative", width: 185 }}>
                    <Search
                      size={14}
                      color="var(--ink-muted)"
                      style={{ position: "absolute", left: 10, top: 10, pointerEvents: "none" }}
                    />
                    <input
                      type="search"
                      aria-label="搜索姓名或日报内容"
                      className="input-control"
                      placeholder="搜姓名或关键词..."
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      style={{ padding: "5px 10px 5px 30px", fontSize: 13 }}
                    />
                  </div>
                )}

                {filteredReports.length > 1 && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => toggleAll(!allExpanded)}
                  >
                    {allExpanded ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                    <span>{allExpanded ? "全部折叠" : "全部展开"}</span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn-ghost"
                  aria-label="刷新列表"
                  onClick={() => {
                    if (viewMode === "day") void loadOverview(selectedDate);
                    else void loadRecentArchive();
                  }}
                >
                  <RefreshCw size={14} />
                </button>
              </div>
            </div>

            {viewMode === "recent_all" && loadingRecent ? (
              <div style={{ padding: "28px 20px", color: "var(--ink-muted)", fontSize: 14 }}>
                正在读取历史日报...
              </div>
            ) : filteredReports.length === 0 ? (
              <div
                style={{
                  padding: "36px 20px",
                  textAlign: "center",
                  color: "var(--ink-muted)",
                  fontSize: 14,
                }}
              >
                {searchText
                  ? "没有匹配的日报内容"
                  : viewMode === "day"
                    ? `${data.date} 暂无人提交日报`
                    : "暂无历史日报记录"}
              </div>
            ) : (
              <div>
                {filteredReports.map((rep) => {
                  const isOpen = Boolean(expandedIds[rep.id]);
                  const projectNames = Array.from(
                    new Set(
                      rep.routedItems
                        .map((i) => i.projectName)
                        .filter((n): n is string => Boolean(n))
                    )
                  );
                  const adminSig = isAdmin ? signalBadge(rep.managerEval?.signal) : null;

                  return (
                    <div
                      key={rep.id}
                      className={`report-accordion-item ${isOpen ? "expanded" : ""}`}
                    >
                      <button
                        type="button"
                        className="report-accordion-trigger"
                        aria-expanded={isOpen}
                        onClick={() => toggleOne(rep.id)}
                      >
                        <AvatarBadge name={rep.userName || "员"} size={32} />

                        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 14.5, color: "var(--ink)" }}>
                              {rep.userName}
                            </strong>
                            {rep.userJobTitle && (
                              <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                                {rep.userJobTitle}
                              </span>
                            )}
                            {viewMode === "recent_all" && (
                              <span className="badge badge-neutral num">{rep.reportDate}</span>
                            )}
                            {projectNames.map((pn) => (
                              <span key={pn} className="badge badge-neutral">
                                {pn}
                              </span>
                            ))}
                            {adminSig && <span className={adminSig.cls}>{adminSig.text}</span>}
                          </div>

                          {!isOpen && (
                            <div className="report-preview-line">
                              {oneLinePreview(rep.rawContent)}
                            </div>
                          )}
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                            {rep.submittedAt.replace("T", " ").slice(11, 16)}
                            {rep.version > 1 ? ` · v${rep.version}` : ""}
                          </span>
                          <ChevronDown
                            size={16}
                            color="var(--ink-muted)"
                            style={{
                              transform: isOpen ? "rotate(180deg)" : "rotate(0deg)",
                              transition: "transform 140ms ease-out",
                            }}
                          />
                        </div>
                      </button>

                      {isOpen && (
                        <div className="report-accordion-body">
                          <p className="report-raw-prose">{rep.rawContent}</p>

                          {rep.clarificationAnswer && (
                            <div style={{ fontSize: 13, color: "var(--warn-fg)" }}>
                              补充说明：{rep.clarificationAnswer}
                            </div>
                          )}

                          {/* 极简一行 AI 梳理附注（不抢员工原文视觉中心） */}
                          {rep.employeeFeedback ? (
                            <div className="report-ai-footnote">
                              <div>
                                <strong style={{ color: "var(--ink)" }}>AI 梳理：</strong>
                                {rep.employeeFeedback.summary}
                              </div>
                              {rep.employeeFeedback.nextSteps.length > 0 && (
                                <div>
                                  <strong style={{ color: "var(--ink)" }}>下一步：</strong>
                                  {rep.employeeFeedback.nextSteps.join("；")}
                                </div>
                              )}
                              {isAdmin && rep.managerEval && (
                                <div style={{ color: "var(--ink-muted)", fontSize: 12.5 }}>
                                  管理视角（仅管理员可见）：{rep.managerEval.headline} · 主线聚焦{" "}
                                  <span className="num">{rep.managerEval.focusRatioEstimate}%</span>
                                </div>
                              )}
                            </div>
                          ) : rep.aiStatus === "failed" ? (
                            <div
                              className="report-ai-footnote"
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                              }}
                            >
                              <span>AI 尚未完成归集（原文已安全存档）</span>
                              {(isAdmin || rep.userId === currentUser.id) && (
                                <button
                                  type="button"
                                  className="btn-ghost"
                                  style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
                                  disabled={retryingId === rep.id}
                                  onClick={() => void handleRetryAi(rep.id)}
                                >
                                  <RefreshCw size={12} />
                                  <span>{retryingId === rep.id ? "梳理中..." : "重新梳理"}</span>
                                </button>
                              )}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>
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
