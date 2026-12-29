import type {
  DailyReportView,
  EmployeeFeedback,
  ManagerEvaluation,
  ProjectProgressLog,
  SystemRole,
  WeeklyReportView,
} from "../shared/types";

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export function getBeijingDateObj(now = new Date()): Date {
  return new Date(now.getTime() + BEIJING_OFFSET_MS);
}

export function getBeijingDateStr(now = new Date()): string {
  return getBeijingDateObj(now).toISOString().slice(0, 10);
}

export function getNowIso(): string {
  return new Date().toISOString();
}

const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function parseYmdToUtcDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatUtcDateToYmd(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function getWeekdayInfo(ymd: string): { dayOfWeek: number; label: string; isWorkday: boolean } {
  const dt = parseYmdToUtcDate(ymd);
  const day = dt.getUTCDay();
  return {
    dayOfWeek: day,
    label: WEEKDAY_NAMES[day] ?? "",
    isWorkday: day >= 1 && day <= 5,
  };
}

export function getRecentDays(anchorYmd: string, count = 7): string[] {
  const anchor = parseYmdToUtcDate(anchorYmd);
  const list: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(anchor.getTime() - i * 86400000);
    list.push(formatUtcDateToYmd(dt));
  }
  return list;
}

export function getIsoWeekInfo(ymd: string): {
  weekKey: string;
  weekStartDate: string;
  weekEndDate: string;
} {
  const dt = parseYmdToUtcDate(ymd);
  const dayNum = dt.getUTCDay() || 7; // Monday = 1 .. Sunday = 7
  const monday = new Date(dt.getTime() - (dayNum - 1) * 86400000);
  const sunday = new Date(monday.getTime() + 6 * 86400000);

  // ISO week year calculation via Thursday
  const thursday = new Date(monday.getTime() + 3 * 86400000);
  const isoYear = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Monday = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  const weekNo = Math.floor((monday.getTime() - week1Monday.getTime()) / (7 * 86400000)) + 1;

  return {
    weekKey: `${isoYear}-W${String(weekNo).padStart(2, "0")}`,
    weekStartDate: formatUtcDateToYmd(monday),
    weekEndDate: formatUtcDateToYmd(sunday),
  };
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 业务防返工核心规则（Check 16）：
 * - AI 估算进度最高封顶 90%（待人工确认验收），不可单凭日报口头描述自动标记 100% 完结。
 * - 若管理员或项目负责人设置了 manualProgress（人工校准锚点），始终以人工校准值为准。
 */
export function clampAiProgress(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(90, Math.max(0, Math.round(val)));
}

export function computeEffectiveProgress(
  aiProgress: number,
  manualProgress: number | null | undefined,
  status?: string
): number {
  if (status === "verified_done") return 100;
  if (manualProgress !== null && manualProgress !== undefined) {
    return Math.min(100, Math.max(0, Math.round(manualProgress)));
  }
  return clampAiProgress(aiProgress);
}

/**
 * 业务防返工核心规则（Check 11）：
 * 严格按身份裁剪个人报告返回字段，非全局管理员绝不返回 managerEval（管理风险信号灯与私密诊断）。
 */
export function serializeDailyReportRow(
  row: Record<string, unknown>,
  routedItems: ProjectProgressLog[],
  viewerRole: SystemRole
): DailyReportView {
  const base: DailyReportView = {
    id: String(row.id),
    userId: String(row.user_id),
    userName: row.user_name ? String(row.user_name) : undefined,
    userJobTitle: row.user_job_title ? String(row.user_job_title) : undefined,
    reportDate: String(row.report_date),
    rawContent: String(row.raw_content),
    clarificationQuestion: row.clarification_question ? String(row.clarification_question) : null,
    clarificationAnswer: row.clarification_answer ? String(row.clarification_answer) : null,
    isBackfill: Number(row.is_backfill) === 1,
    version: Number(row.version ?? 1),
    aiStatus: (row.ai_status as DailyReportView["aiStatus"]) ?? "completed",
    aiError: row.ai_error ? String(row.ai_error) : null,
    employeeFeedback: safeJsonParse<EmployeeFeedback | null>(
      row.employee_feedback_json as string | null,
      null
    ),
    routedItems,
    submittedAt: String(row.submitted_at),
    updatedAt: String(row.updated_at),
  };

  if (viewerRole === "admin") {
    base.managerEval = safeJsonParse<ManagerEvaluation | null>(
      row.manager_eval_json as string | null,
      null
    );
  }

  return base;
}

export function serializeWeeklyReportRow(
  row: Record<string, unknown>,
  viewerRole: SystemRole
): WeeklyReportView {
  const base: WeeklyReportView = {
    id: String(row.id),
    userId: String(row.user_id),
    userName: row.user_name ? String(row.user_name) : undefined,
    userJobTitle: row.user_job_title ? String(row.user_job_title) : undefined,
    weekKey: String(row.week_key),
    weekStartDate: String(row.week_start_date),
    weekEndDate: String(row.week_end_date),
    summaryContent: String(row.summary_content),
    reflectionAndBlockers: String(row.reflection_and_blockers ?? ""),
    nextWeekPlan: String(row.next_week_plan ?? ""),
    version: Number(row.version ?? 1),
    aiStatus: (row.ai_status as WeeklyReportView["aiStatus"]) ?? "completed",
    aiError: row.ai_error ? String(row.ai_error) : null,
    employeeFeedback: safeJsonParse<EmployeeFeedback | null>(
      row.employee_feedback_json as string | null,
      null
    ),
    submittedAt: String(row.submitted_at),
    updatedAt: String(row.updated_at),
  };

  if (viewerRole === "admin") {
    base.managerEval = safeJsonParse<ManagerEvaluation | null>(
      row.manager_eval_json as string | null,
      null
    );
  }

  return base;
}
