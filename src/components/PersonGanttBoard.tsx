import { useMemo, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, Crosshair } from "lucide-react";
import { AvatarBadge } from "./VisualPrimitives";
import type { MemberDeliverable, ProjectMemberInfo, ProjectMilestone } from "../../shared/types";

interface PersonGanttBoardProps {
  today: string;
  milestones?: ProjectMilestone[];
  members?: ProjectMemberInfo[];
  deliverables: MemberDeliverable[];
  activityDatesByDeliverable?: Record<string, string[]>;
  showProjectTag?: boolean;
  onSelectDeliverable?: (del: MemberDeliverable) => void;
}

function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fmtYmd(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

function addDays(ymd: string, delta: number): string {
  return fmtYmd(new Date(parseYmd(ymd).getTime() + delta * 86400000));
}

function diffDays(a: string, b: string): number {
  return Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 86400000);
}

const SHORT_WD = ["日", "一", "二", "三", "四", "五", "六"];

export function PersonGanttBoard({
  today,
  milestones = [],
  members = [],
  deliverables,
  activityDatesByDeliverable = {},
  showProjectTag = false,
  onSelectDeliverable,
}: PersonGanttBoardProps) {
  const [windowDays, setWindowDays] = useState<14 | 24>(14);
  const [offsetDays, setOffsetDays] = useState<number>(-2);

  const windowStart = useMemo(() => addDays(today, offsetDays), [today, offsetDays]);
  const dayColumns = useMemo(() => {
    const cols: Array<{ ymd: string; md: string; wd: string; isWeekend: boolean; isToday: boolean }> = [];
    for (let i = 0; i < windowDays; i++) {
      const ymd = addDays(windowStart, i);
      const dt = parseYmd(ymd);
      const day = dt.getUTCDay();
      cols.push({
        ymd,
        md: ymd.slice(5).replace("-", "/"),
        wd: SHORT_WD[day] ?? "",
        isWeekend: day === 0 || day === 6,
        isToday: ymd === today,
      });
    }
    return cols;
  }, [windowStart, windowDays, today]);

  // 按人物分组构建甘特泳道（既有已分配工作的人物，也包含项目内暂无任务的人物）
  const swimlanes = useMemo(() => {
    const map = new Map<
      string,
      {
        userId: string;
        userName: string;
        jobTitle: string;
        projectRole?: string;
        responsibilities?: string;
        items: MemberDeliverable[];
      }
    >();

    for (const m of members) {
      map.set(m.userId, {
        userId: m.userId,
        userName: m.userName,
        jobTitle: m.jobTitle,
        projectRole: m.projectRole,
        responsibilities: m.projectResponsibilities,
        items: [],
      });
    }

    for (const d of deliverables) {
      const existing = map.get(d.userId);
      if (existing) {
        existing.items.push(d);
      } else {
        map.set(d.userId, {
          userId: d.userId,
          userName: d.userName ?? "成员",
          jobTitle: d.userJobTitle ?? "",
          items: [d],
        });
      }
    }

    return Array.from(map.values());
  }, [members, deliverables]);

  const leftColWidth = 310;
  const gridTemplate = `${leftColWidth}px minmax(620px, 1fr)`;
  const colTemplate = `repeat(${windowDays}, minmax(40px, 1fr))`;

  const todayIdx = diffDays(windowStart, today);
  const todayLinePercent =
    todayIdx >= 0 && todayIdx < windowDays ? ((todayIdx + 0.5) / windowDays) * 100 : null;

  function computeBarPosition(startDate: string | null, endDate: string | null) {
    const s = startDate || today;
    const e = endDate && endDate >= s ? endDate : s;
    const startIdx = diffDays(windowStart, s);
    const endIdx = diffDays(windowStart, e);

    if (endIdx < 0 || startIdx >= windowDays) {
      return null;
    }

    const clampedStart = Math.max(0, startIdx);
    const clampedEnd = Math.min(windowDays - 1, endIdx);
    const leftPct = (clampedStart / windowDays) * 100;
    const spanCols = Math.max(1, clampedEnd - clampedStart + 1);
    const widthPct = (spanCols / windowDays) * 100;
    return { leftPct, widthPct };
  }

  return (
    <section className="gantt-shell" aria-label="人物与工作内容甘特图看板">
      <div className="gantt-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Calendar size={17} color="var(--terra)" />
          <strong style={{ fontSize: 15 }}>人物 × 工作内容甘特排期看板</strong>
          <span className="badge badge-neutral">点击任意进度条可校准排期与进度</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="seg-bar">
            <button
              type="button"
              className={`seg-btn ${windowDays === 14 ? "active" : ""}`}
              style={{ padding: "5px 12px", fontSize: 12.5 }}
              onClick={() => setWindowDays(14)}
            >
              14 天双周
            </button>
            <button
              type="button"
              className={`seg-btn ${windowDays === 24 ? "active" : ""}`}
              style={{ padding: "5px 12px", fontSize: 12.5 }}
              onClick={() => setWindowDays(24)}
            >
              24 天全景
            </button>
          </div>

          <div style={{ display: "inline-flex", gap: 4 }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ minHeight: 34, padding: "0 10px" }}
              onClick={() => setOffsetDays((d) => d - 7)}
              aria-label="前移一周"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={{ minHeight: 34, padding: "0 12px", fontSize: 12.5 }}
              onClick={() => setOffsetDays(-2)}
            >
              <Crosshair size={13} />
              <span>今日</span>
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={{ minHeight: 34, padding: "0 10px" }}
              onClick={() => setOffsetDays((d) => d + 7)}
              aria-label="后移一周"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </div>

      <div className="gantt-scroll-viewport">
        <div className="gantt-table">
          {/* 表头日期轴 */}
          <div className="gantt-row header-row" style={{ gridTemplateColumns: gridTemplate }}>
            <div className="gantt-left-sticky" style={{ fontWeight: 800, fontSize: 13 }}>
              <span>负责人 / 交付工作内容</span>
              <span style={{ fontSize: 12, color: "var(--ink-muted)", fontWeight: 600 }}>完成度</span>
            </div>
            <div className="gantt-timeline-cells" style={{ gridTemplateColumns: colTemplate, minHeight: 46 }}>
              {dayColumns.map((col) => (
                <div
                  key={col.ymd}
                  className={`gantt-day-col-head num ${col.isWeekend ? "is-weekend" : ""} ${col.isToday ? "is-today" : ""}`}
                >
                  <span>{col.isToday ? "今日" : `周${col.wd}`}</span>
                  <strong>{col.md}</strong>
                </div>
              ))}
            </div>
          </div>

          {/* 阶段里程碑横幅条（若有） */}
          {milestones.length > 0 && (
            <div
              className="gantt-row"
              style={{ gridTemplateColumns: gridTemplate, background: "#f7f4f0" }}
            >
              <div className="gantt-left-sticky" style={{ padding: "8px 16px" }}>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: "var(--charcoal)" }}>
                  项目阶段里程碑
                </span>
                <span className="badge badge-charcoal num">{milestones.length} 阶段</span>
              </div>
              <div className="gantt-timeline-cells" style={{ gridTemplateColumns: colTemplate, minHeight: 40 }}>
                {dayColumns.map((col) => (
                  <div
                    key={col.ymd}
                    className={`gantt-grid-bg-cell ${col.isWeekend ? "is-weekend" : ""} ${col.isToday ? "is-today" : ""}`}
                  />
                ))}
                {todayLinePercent !== null && (
                  <div className="gantt-today-line" style={{ left: `${todayLinePercent}%` }} />
                )}
                {milestones.map((ms) => {
                  const pos = computeBarPosition(ms.startDate, ms.targetDate);
                  if (!pos) return null;
                  return (
                    <div
                      key={ms.id}
                      style={{
                        position: "absolute",
                        left: `calc(${pos.leftPct}% + 3px)`,
                        width: `calc(${pos.widthPct}% - 6px)`,
                        top: 7,
                        bottom: 7,
                        background: "var(--charcoal)",
                        color: "var(--amber)",
                        borderRadius: 999,
                        padding: "0 10px",
                        fontSize: 11.5,
                        fontWeight: 700,
                        display: "flex",
                        alignItems: "center",
                        overflow: "hidden",
                        whiteSpace: "nowrap",
                        zIndex: 3,
                      }}
                      title={`${ms.title} (${ms.startDate} ~ ${ms.targetDate})`}
                    >
                      {ms.title} · {ms.effectiveProgress}%
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 人物泳道与工作内容排期条 */}
          {swimlanes.length === 0 ? (
            <div style={{ padding: "32px 20px", textAlign: "center", color: "var(--ink-secondary)" }}>
              当前暂无拆解的工作交付项，点击「AI 自动拆解工作基线」即可一键生成人物甘特排期。
            </div>
          ) : (
            swimlanes.map((lane) => {
              const avgProg =
                lane.items.length > 0
                  ? Math.round(
                      lane.items.reduce((acc, x) => acc + x.effectiveProgress, 0) / lane.items.length
                    )
                  : 0;

              return (
                <div key={lane.userId}>
                  {/* 人物泳道标题栏 */}
                  <div
                    className="gantt-row person-swimlane-head"
                    style={{ gridTemplateColumns: gridTemplate }}
                  >
                    <div className="gantt-left-sticky" style={{ padding: "10px 16px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <AvatarBadge name={lane.userName} size={32} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong style={{ fontSize: 14.5 }}>{lane.userName}</strong>
                            {lane.projectRole === "project_lead" && (
                              <span className="badge badge-charcoal" style={{ fontSize: 10.5, padding: "1px 7px" }}>
                                负责人
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 11.5,
                              color: "var(--ink-muted)",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              maxWidth: 185,
                            }}
                          >
                            {lane.responsibilities || lane.jobTitle || "项目成员"}
                          </div>
                        </div>
                      </div>
                      <span className="badge badge-neutral num">
                        {lane.items.length} 项 · {avgProg}%
                      </span>
                    </div>

                    <div
                      className="gantt-timeline-cells"
                      style={{ gridTemplateColumns: colTemplate, minHeight: 42 }}
                    >
                      {dayColumns.map((col) => (
                        <div
                          key={col.ymd}
                          className={`gantt-grid-bg-cell ${col.isWeekend ? "is-weekend" : ""} ${col.isToday ? "is-today" : ""}`}
                        />
                      ))}
                      {todayLinePercent !== null && (
                        <div className="gantt-today-line" style={{ left: `${todayLinePercent}%` }} />
                      )}
                    </div>
                  </div>

                  {/* 该人物负责的各项具体工作内容行 */}
                  {lane.items.map((item) => {
                    const pos = computeBarPosition(item.startDate, item.endDate);
                    const actDates = activityDatesByDeliverable[item.id] ?? [];
                    const isDone = item.status === "verified_done";

                    return (
                      <div
                        key={item.id}
                        className="gantt-row"
                        style={{ gridTemplateColumns: gridTemplate, background: "#ffffff" }}
                      >
                        <div className="gantt-left-sticky" style={{ padding: "9px 16px 9px 26px" }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span
                                className={
                                  item.priority === "P0" ? "badge badge-warn" : "badge badge-neutral"
                                }
                                style={{ fontSize: 10.5, padding: "1px 6px" }}
                              >
                                {item.priority}
                              </span>
                              {item.sourceMeetingTitle && (
                                <span
                                  className="badge badge-charcoal"
                                  style={{ fontSize: 10, padding: "1px 6px" }}
                                  title={`源自会议：${item.sourceMeetingTitle}`}
                                >
                                  会议决议
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onSelectDeliverable?.(item)}
                                style={{
                                  border: "none",
                                  background: "transparent",
                                  padding: 0,
                                  fontWeight: 700,
                                  fontSize: 13.5,
                                  color: "var(--ink)",
                                  cursor: "pointer",
                                  textAlign: "left",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                                title={item.title}
                              >
                                {item.title}
                              </button>
                            </div>
                            {showProjectTag && item.projectName && (
                              <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                                项目：{item.projectName}
                              </div>
                            )}
                          </div>

                          <span
                            className={`num ${isDone ? "badge badge-ok" : item.manualProgress !== null ? "badge badge-charcoal" : "badge badge-neutral"}`}
                          >
                            {item.effectiveProgress}%
                          </span>
                        </div>

                        <div
                          className="gantt-timeline-cells"
                          style={{ gridTemplateColumns: colTemplate, minHeight: 50 }}
                        >
                          {dayColumns.map((col) => (
                            <div
                              key={col.ymd}
                              className={`gantt-grid-bg-cell ${col.isWeekend ? "is-weekend" : ""} ${col.isToday ? "is-today" : ""}`}
                            />
                          ))}
                          {todayLinePercent !== null && (
                            <div
                              className="gantt-today-line"
                              style={{ left: `${todayLinePercent}%` }}
                            />
                          )}

                          {pos ? (
                            <button
                              type="button"
                              className={`gantt-bar-button ${isDone ? "is-done" : ""}`}
                              style={{
                                left: `calc(${pos.leftPct}% + 3px)`,
                                width: `calc(${pos.widthPct}% - 6px)`,
                              }}
                              onClick={() => onSelectDeliverable?.(item)}
                              title={`${item.title}\n排期：${item.startDate} 至 ${item.endDate}\n当前进度：${item.effectiveProgress}%${item.latestProgressNote ? `\n最新动态：${item.latestProgressNote}` : ""}`}
                            >
                              <span
                                className="gantt-bar-fill"
                                style={{ width: `${item.effectiveProgress}%` }}
                              />
                              <span className="gantt-bar-label num">
                                {item.title} · {item.effectiveProgress}%
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-ghost num"
                              style={{
                                position: "absolute",
                                left: 10,
                                fontSize: 11.5,
                                zIndex: 3,
                              }}
                              onClick={() => onSelectDeliverable?.(item)}
                            >
                              排期在当前窗口外 ({item.startDate} ~ {item.endDate}) · 点击查看
                            </button>
                          )}

                          {/* 日报/会议实际推进打卡圆点 */}
                          {actDates.map((ad) => {
                            const idx = diffDays(windowStart, ad);
                            if (idx < 0 || idx >= windowDays) return null;
                            const pct = ((idx + 0.5) / windowDays) * 100;
                            return (
                              <span
                                key={ad}
                                className="gantt-activity-dot"
                                style={{ left: `calc(${pct}% - 3.5px)` }}
                                title={`${ad} 有汇报/会议推进记录`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
