import { useEffect, useState } from "react";
import { Award, Compass, FileText, History, Sparkles, Target, TrendingUp, Users } from "lucide-react";
import { apiFetch, readSwrCache, writeSwrCache } from "../api";
import { AvatarBadge, ProgressRing, RadarChart5D } from "../components/VisualPrimitives";
import { TeamMembersPage } from "./TeamAndSettings";
import type {
  DailyReportView,
  TeamMemberGrowthCard,
  UserPublic,
  WeeklyReportView,
} from "../../shared/types";

interface GrowthPortraitsPageProps {
  currentUser: UserPublic;
  initialSubTab?: "portraits" | "roster";
  onSubTabChange?: (tab: "portraits" | "roster") => void;
}

export function GrowthPortraitsPage({
  currentUser,
  initialSubTab = "portraits",
  onSubTabChange,
}: GrowthPortraitsPageProps) {
  const [subTab, setSubTab] = useState<"portraits" | "roster">(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);
  const cached = readSwrCache<TeamMemberGrowthCard[]>("growth_portraits");
  const [cards, setCards] = useState<TeamMemberGrowthCard[]>(cached ?? []);
  const [selectedUserId, setSelectedUserId] = useState<string>(currentUser.id);
  const [loading, setLoading] = useState(!cached);
  const [generating, setGenerating] = useState(false);
  const [memberReports, setMemberReports] = useState<{
    dailyReports: DailyReportView[];
    weeklyReports: WeeklyReportView[];
  } | null>(null);
  const [loadingReports, setLoadingReports] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function loadPortraits() {
    if (!cards.length) setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ portraits: TeamMemberGrowthCard[] }>("/api/growth/portraits");
      setCards(res.portraits);
      writeSwrCache("growth_portraits", res.portraits);
      if (res.portraits.length > 0 && !res.portraits.some((c) => c.user.id === selectedUserId)) {
        setSelectedUserId(res.portraits[0].user.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载团队成长画像失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadPortraits();
  }, []);

  async function handleGenerateSnapshot(uid: string, name: string) {
    setGenerating(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/growth/portraits/${uid}/generate`, { method: "POST" });
      setToast(`已根据近期日报、周报与交付记录生成 ${name} 的最新一期阶段成长画像`);
      await loadPortraits();
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成成长画像失败");
    } finally {
      setGenerating(false);
    }
  }

  const activeCard = cards.find((c) => c.user.id === selectedUserId) ?? cards[0] ?? null;
  const latest = activeCard?.latestSnapshot ?? null;
  const previous = activeCard?.historySnapshots?.[1] ?? null;
  const canGenerateForSelected =
    activeCard &&
    (currentUser.systemRole === "admin" || currentUser.id === activeCard.user.id);

  useEffect(() => {
    if (!activeCard || !canGenerateForSelected) {
      setMemberReports(null);
      return;
    }
    setLoadingReports(true);
    apiFetch<{ dailyReports: DailyReportView[]; weeklyReports: WeeklyReportView[] }>(
      `/api/reports/history?userId=${encodeURIComponent(activeCard.user.id)}&limit=15`
    )
      .then((res) => setMemberReports(res))
      .catch(() => setMemberReports(null))
      .finally(() => setLoadingReports(false));
  }, [activeCard?.user.id, canGenerateForSelected]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <header className="page-header">
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <h1 className="page-title">
            {currentUser.systemRole === "admin" ? "团队与成长画像" : "全员成长画像"}
          </h1>

          {currentUser.systemRole === "admin" && (
            <div className="seg-bar">
              <button
                type="button"
                className={`seg-btn ${subTab === "portraits" ? "active" : ""}`}
                onClick={() => {
                  setSubTab("portraits");
                  onSubTabChange?.("portraits");
                }}
              >
                <TrendingUp size={14} />
                <span>成长画像</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${subTab === "roster" ? "active" : ""}`}
                onClick={() => {
                  setSubTab("roster");
                  onSubTabChange?.("roster");
                }}
              >
                <Users size={14} />
                <span>成员与职责管理</span>
              </button>
            </div>
          )}
        </div>

        {subTab === "portraits" && activeCard && canGenerateForSelected && (
          <button
            type="button"
            className="btn-primary"
            disabled={generating}
            onClick={() => void handleGenerateSnapshot(activeCard.user.id, activeCard.user.name)}
          >
            <Sparkles size={15} />
            <span>
              {generating
                ? "正在提炼..."
                : latest
                  ? `更新 ${activeCard.user.name} 画像`
                  : `生成 ${activeCard.user.name} 画像`}
            </span>
          </button>
        )}
      </header>

      {subTab === "roster" && currentUser.systemRole === "admin" ? (
        <TeamMembersPage embedded />
      ) : (
        <>
          {error && <div className="banner-error">{error}</div>}
          {toast && <div className="banner-ok">{toast}</div>}

          {loading ? (
            <div className="bento-card">正在加载团队成长画像...</div>
          ) : (
        <>
          {/* 顶部全员名片切换画廊 */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: 12,
            }}
          >
            {cards.map((c) => {
              const sel = c.user.id === activeCard?.user.id;
              const completionRate =
                c.totalDeliverablesCount > 0
                  ? Math.round((c.completedDeliverablesCount / c.totalDeliverablesCount) * 100)
                  : 0;

              return (
                <button
                  key={c.user.id}
                  type="button"
                  onClick={() => setSelectedUserId(c.user.id)}
                  style={{
                    background: sel ? "var(--charcoal)" : "var(--surface)",
                    color: sel ? "var(--cream)" : "var(--ink)",
                    borderRadius: 18,
                    padding: "14px 16px",
                    border: sel ? "1px solid var(--charcoal)" : "1px solid var(--hairline)",
                    boxShadow: "var(--shadow-card)",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    textAlign: "left",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                    <AvatarBadge name={c.user.name} size={40} />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 15, display: "block" }}>{c.user.name}</strong>
                      <span
                        style={{
                          fontSize: 12,
                          color: sel ? "var(--charcoal-muted)" : "var(--ink-secondary)",
                          display: "block",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {c.user.jobTitle || "团队成员"}
                      </span>
                      <span
                        className="num"
                        style={{
                          fontSize: 11.5,
                          color: sel ? "var(--amber)" : "var(--ink-muted)",
                        }}
                      >
                        梳理 {c.totalReportsCount} 篇 · 快照 {c.historySnapshots.length} 期
                      </span>
                    </div>
                  </div>
                  {c.totalDeliverablesCount > 0 && (
                    <span
                      className="num"
                      style={{
                        fontSize: 13,
                        fontWeight: 800,
                        color: sel ? "var(--amber)" : "var(--terra)",
                      }}
                    >
                      {completionRate}%
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activeCard && (
            <>
              {/* 当前选中成员深度画像主舱 */}
              <section className="bento-card">
                <div className="workspace-split">
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                      <AvatarBadge name={activeCard.user.name} size={56} />
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>
                            {activeCard.user.name}
                          </h2>
                          <span className="badge badge-neutral">
                            {activeCard.user.jobTitle || "团队成员"}
                          </span>
                          {latest && <span className="badge badge-charcoal">{latest.periodLabel}</span>}
                        </div>
                        <p style={{ margin: "4px 0 0", fontSize: 13.5, color: "var(--ink-secondary)" }}>
                          常态职责定位：{activeCard.user.generalResponsibilities || "暂未补充常态职责"}
                        </p>
                      </div>
                    </div>

                    {latest ? (
                      <div className="warm-well" style={{ padding: "14px 16px" }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: "var(--warn-fg)", marginBottom: 4 }}>
                          当前阶段成长定位
                        </div>
                        <div style={{ fontSize: 16, fontWeight: 800, color: "var(--ink)" }}>
                          “{latest.stagePositioning}”
                        </div>
                      </div>
                    ) : (
                      <div className="sand-well">
                        <p style={{ margin: 0, fontSize: 14, color: "var(--ink-secondary)" }}>
                          该成员暂未生成阶段性成长画像快照。
                          {canGenerateForSelected
                            ? "点击右上角按钮，AI 将结合他的岗位职责、负责项目与历史汇报自动提炼首期成长画像。"
                            : ""}
                        </p>
                      </div>
                    )}

                    {/* 当前负责的项目与进度 */}
                    <div className="sand-well">
                      <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 10 }}>
                        当前主攻项目与交付担当
                      </div>
                      {activeCard.projects.length === 0 ? (
                        <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                          当前主要承担公司级常态支撑职责
                        </span>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                          {activeCard.projects.map((p) => (
                            <div
                              key={p.id}
                              style={{
                                background: "var(--surface)",
                                borderRadius: 12,
                                padding: "9px 13px",
                                border: "1px solid var(--hairline)",
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                              }}
                            >
                              <ProgressRing value={p.progress} size={38} strokeWidth={4} />
                              <div>
                                <strong style={{ fontSize: 13.5, display: "block" }}>{p.name}</strong>
                                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                  {p.role === "project_lead" ? "项目负责人" : "核心成员"}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 右栏：五维雷达图（叠加对比上期虚线与本期实线） */}
                  <div className="sand-well" style={{ textAlign: "center", padding: "16px 14px" }}>
                    <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 4 }}>
                      五维能力与执行成长雷达
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginBottom: 8 }}>
                      {previous ? "实线：当前阶段 ｜ 虚线：上一阶段对比" : "基于职责聚焦、交付质量与日常复盘综合刻画"}
                    </div>
                    <RadarChart5D
                      current={
                        latest?.dimensions ?? {
                          focus: 75,
                          delivery: 75,
                          problemSolving: 75,
                          collaboration: 78,
                          growth: 76,
                        }
                      }
                      previous={previous?.dimensions ?? null}
                    />
                  </div>
                </div>

                {/* 三大成长教练支柱卡片 */}
                {latest && (
                  <div className="coach-grid" style={{ marginTop: 18 }}>
                    <div className="coach-pillar">
                      <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, color: "var(--ok-fg)" }}>
                        <Award size={17} />
                        <span>本阶段高光优势与突破</span>
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, display: "flex", flexDirection: "column", gap: 6 }}>
                        {latest.strengths.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="coach-pillar">
                      <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, color: "var(--warn-fg)" }}>
                        <Compass size={17} />
                        <span>日常工作需注意校准与优化点</span>
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, display: "flex", flexDirection: "column", gap: 6 }}>
                        {latest.corrections.map((c, i) => (
                          <li key={i}>{c}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="coach-pillar">
                      <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, color: "var(--terra)" }}>
                        <TrendingUp size={17} />
                        <span>下一阶段成长目标与方法建议</span>
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, display: "flex", flexDirection: "column", gap: 6 }}>
                        {latest.nextGrowthGoals.map((g, i) => (
                          <li key={i}>{g}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </section>

              {/* 历史阶段性成长跃迁时间轴 */}
              {activeCard.historySnapshots.length > 0 && (
                <section className="bento-card">
                  <div className="section-head">
                    <h3 className="section-title">
                      <History size={18} />
                      <span>{activeCard.user.name} 的阶段性成长演进轨迹</span>
                    </h3>
                    <span className="badge badge-neutral num">
                      共沉淀 {activeCard.historySnapshots.length} 期快照
                    </span>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {activeCard.historySnapshots.map((snap, idx) => (
                      <div key={snap.id} className="sand-well">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className={idx === 0 ? "badge badge-charcoal" : "badge badge-neutral"}>
                              {snap.periodLabel}
                            </span>
                            <strong>{snap.stagePositioning}</strong>
                          </div>
                          <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                            {snap.createdAt.slice(0, 10)} · 基于 {snap.reportCountBasis} 篇汇报样本
                          </span>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                          {snap.keyMilestones.map((km, ki) => (
                            <span key={ki} className="badge badge-ok">
                              <Target size={12} />
                              <span>{km}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 近期原始日报与历史快照改为可折叠面板，按需展开不刷屏 */}
              {canGenerateForSelected && (
                <details className="report-list-shell">
                  <summary
                    className="report-list-toolbar"
                    style={{ cursor: "pointer", listStyle: "none", borderBottom: "none" }}
                  >
                    <span className="section-title">
                      <FileText size={16} />
                      <span>{activeCard.user.name} 的近期原始日报与周报（点击展开）</span>
                    </span>
                    <span className="badge badge-neutral num">
                      {memberReports?.dailyReports.length ?? 0} 篇日报 ·{" "}
                      {memberReports?.weeklyReports.length ?? 0} 篇周报
                    </span>
                  </summary>

                  <div style={{ borderTop: "1px solid var(--hairline)" }}>
                    {loadingReports ? (
                      <div style={{ padding: 18, fontSize: 13.5, color: "var(--ink-muted)" }}>
                        正在读取原始日报...
                      </div>
                    ) : !memberReports ||
                      (memberReports.dailyReports.length === 0 &&
                        memberReports.weeklyReports.length === 0) ? (
                      <div style={{ padding: 18, fontSize: 13.5, color: "var(--ink-muted)" }}>
                        暂无已提交记录。
                      </div>
                    ) : (
                      <div>
                        {memberReports.dailyReports.map((rep) => (
                          <div
                            key={rep.id}
                            className="report-accordion-item"
                            style={{ padding: "13px 20px" }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                              <strong className="num" style={{ fontSize: 13 }}>
                                {rep.reportDate} · 日报 v{rep.version}
                              </strong>
                              <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                {rep.submittedAt.replace("T", " ").slice(0, 16)}
                              </span>
                            </div>
                            <p className="report-raw-prose">{rep.rawContent}</p>
                          </div>
                        ))}
                        {memberReports.weeklyReports.map((wk) => (
                          <div
                            key={wk.id}
                            className="report-accordion-item"
                            style={{ padding: "13px 20px" }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                              <strong className="num" style={{ fontSize: 13 }}>
                                {wk.weekKey} · 周报 v{wk.version}
                              </strong>
                              <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                {wk.weekStartDate} ~ {wk.weekEndDate}
                              </span>
                            </div>
                            <p className="report-raw-prose">{wk.summaryContent}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </details>
              )}
            </>
          )}
        </>
      )}
        </>
      )}
    </div>
  );
}
