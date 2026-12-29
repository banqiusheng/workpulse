import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AuthVariables, type WorkerEnv } from "../auth";
import {
  computeEffectiveProgress,
  getBeijingDateStr,
  getIsoWeekInfo,
  getNowIso,
  getRecentDays,
  getWeekdayInfo,
  safeJsonParse,
  serializeDailyReportRow,
  serializeWeeklyReportRow,
} from "../utils";
import {
  evaluateReportAndSyncProjects,
  generateWeeklyDraftFromDaily,
  precheckDailyReport,
} from "../ai/pipelines";
import type {
  DayAttendanceChip,
  EmployeeFeedback,
  MemberDeliverable,
  ProjectProgressLog,
} from "../../shared/types";

export const reportRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

reportRoutes.use("*", requireAuth);

async function fetchRoutedLogsForReport(
  db: D1Database,
  sourceType: "daily" | "weekly",
  reportId: string
): Promise<ProjectProgressLog[]> {
  const res = await db
    .prepare(
      `SELECT l.*, u.name AS user_name, p.name AS project_name,
              ms.title AS milestone_title, d.title AS deliverable_title
       FROM project_progress_logs l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN projects p ON p.id = l.project_id
       LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
       LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
       WHERE l.source_type = ? AND l.source_report_id = ?
       ORDER BY l.created_at ASC`
    )
    .bind(sourceType, reportId)
    .all<Record<string, unknown>>();

  return (res.results ?? []).map((l) => ({
    id: String(l.id),
    sourceType: l.source_type as ProjectProgressLog["sourceType"],
    sourceReportId: l.source_report_id ? String(l.source_report_id) : null,
    userId: String(l.user_id),
    userName: String(l.user_name),
    logDate: String(l.log_date),
    projectId: l.project_id ? String(l.project_id) : null,
    projectName: l.project_name ? String(l.project_name) : null,
    milestoneId: l.milestone_id ? String(l.milestone_id) : null,
    milestoneTitle: l.milestone_title ? String(l.milestone_title) : null,
    deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
    deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
    extractedWork: String(l.extracted_work),
    impactNote: String(l.impact_note ?? ""),
    blockerNote: l.blocker_note ? String(l.blocker_note) : null,
    createdAt: String(l.created_at),
  }));
}

export async function buildWorkspacePayload(
  db: D1Database,
  user: import("../../shared/types").UserPublic,
  requestedDate?: string | null
) {
  const today = getBeijingDateStr();
  const selectedDate =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= today
      ? requestedDate
      : today;

  const recentDates = getRecentDays(today, 7);
  const minDate = recentDates[0];
  const weekInfo = getIsoWeekInfo(selectedDate);

  // 单次 D1 batch RPC 批量合并全部 9 条查询，跨洋延迟从多次往返压缩为 1 次！
  const [
    recentReportsRes,
    recentExemptionsRes,
    selectedReportRes,
    selectedLogsRes,
    selectedExemptionRes,
    prevCompletedRes,
    weeklyRes,
    activeProjectsRes,
    activeDeliverablesRes,
  ] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT report_date, version FROM daily_reports WHERE user_id = ? AND report_date >= ? AND report_date <= ?`
      )
      .bind(user.id, minDate, today),
    db
      .prepare(
        `SELECT exempt_date, reason FROM attendance_exemptions WHERE user_id = ? AND exempt_date >= ? AND exempt_date <= ?`
      )
      .bind(user.id, minDate, today),
    db
      .prepare(
        `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
         FROM daily_reports r
         JOIN users u ON u.id = r.user_id
         WHERE r.user_id = ? AND r.report_date = ? LIMIT 1`
      )
      .bind(user.id, selectedDate),
    db
      .prepare(
        `SELECT l.*, u.name AS user_name, p.name AS project_name,
                ms.title AS milestone_title, d.title AS deliverable_title
         FROM project_progress_logs l
         JOIN daily_reports dr ON dr.id = l.source_report_id AND l.source_type = 'daily'
         JOIN users u ON u.id = l.user_id
         LEFT JOIN projects p ON p.id = l.project_id
         LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
         LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
         WHERE dr.user_id = ? AND dr.report_date = ?
         ORDER BY l.created_at ASC`
      )
      .bind(user.id, selectedDate),
    db
      .prepare(`SELECT reason FROM attendance_exemptions WHERE user_id = ? AND exempt_date = ? LIMIT 1`)
      .bind(user.id, selectedDate),
    db
      .prepare(
        `SELECT report_date, employee_feedback_json
         FROM daily_reports
         WHERE user_id = ? AND report_date < ? AND ai_status = 'completed'
         ORDER BY report_date DESC LIMIT 1`
      )
      .bind(user.id, selectedDate),
    db
      .prepare(
        `SELECT w.*, u.name AS user_name, u.job_title AS user_job_title
         FROM weekly_reports w
         JOIN users u ON u.id = w.user_id
         WHERE w.user_id = ? AND w.week_key = ? LIMIT 1`
      )
      .bind(user.id, weekInfo.weekKey),
    db
      .prepare(
        `SELECT p.id, p.name, p.code, p.stage, p.target_date, pm.project_role, pm.project_responsibilities
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         WHERE pm.user_id = ? AND p.status IN ('planning', 'active')
         ORDER BY p.updated_at DESC`
      )
      .bind(user.id),
    db
      .prepare(
        `SELECT d.*, p.name AS project_name, ms.title AS milestone_title
         FROM member_deliverables d
         JOIN projects p ON p.id = d.project_id
         LEFT JOIN project_milestones ms ON ms.id = d.milestone_id
         WHERE d.user_id = ? AND p.status IN ('planning', 'active')
         ORDER BY
           CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
           d.sort_order ASC`
      )
      .bind(user.id),
  ]);

  const submittedMap = new Map(
    (recentReportsRes.results ?? []).map((r) => [String(r.report_date), Number(r.version)])
  );
  const exemptMap = new Map(
    (recentExemptionsRes.results ?? []).map((e) => [String(e.exempt_date), String(e.reason)])
  );

  const recent7Days: DayAttendanceChip[] = recentDates.map((dt) => {
    const wk = getWeekdayInfo(dt);
    const ver = submittedMap.get(dt);
    const ex = exemptMap.get(dt);
    let status: DayAttendanceChip["status"] = "missing";
    if (ver !== undefined) {
      status = "submitted";
    } else if (ex !== undefined) {
      status = "exempt";
    } else if (!wk.isWorkday) {
      status = "rest";
    }
    return {
      date: dt,
      weekdayLabel: wk.label,
      isWorkday: wk.isWorkday,
      status,
      exemptReason: ex,
      version: ver,
    };
  });

  const selectedReportRow = selectedReportRes.results?.[0] ?? null;
  const selectedExemption = selectedExemptionRes.results?.[0] ?? null;
  const prevCompletedReport = prevCompletedRes.results?.[0] ?? null;
  const weeklyRow = weeklyRes.results?.[0] ?? null;

  let dailyReportView = null;
  if (selectedReportRow) {
    const logs: ProjectProgressLog[] = (selectedLogsRes.results ?? []).map((l) => ({
      id: String(l.id),
      sourceType: l.source_type as ProjectProgressLog["sourceType"],
      sourceReportId: l.source_report_id ? String(l.source_report_id) : null,
      userId: String(l.user_id),
      userName: String(l.user_name),
      logDate: String(l.log_date),
      projectId: l.project_id ? String(l.project_id) : null,
      projectName: l.project_name ? String(l.project_name) : null,
      milestoneId: l.milestone_id ? String(l.milestone_id) : null,
      milestoneTitle: l.milestone_title ? String(l.milestone_title) : null,
      deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
      deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
      extractedWork: String(l.extracted_work),
      impactNote: String(l.impact_note ?? ""),
      blockerNote: l.blocker_note ? String(l.blocker_note) : null,
      createdAt: String(l.created_at),
    }));
    dailyReportView = serializeDailyReportRow(selectedReportRow, logs, user.systemRole);
  }

  const weeklyReportView = weeklyRow ? serializeWeeklyReportRow(weeklyRow, user.systemRole) : null;

  const prevFeedback = safeJsonParse<EmployeeFeedback | null>(
    prevCompletedReport?.employee_feedback_json as string | null,
    null
  );

  const deliverables: MemberDeliverable[] = (activeDeliverablesRes.results ?? []).map((d) => {
    const aiProg = Number(d.ai_progress ?? 0);
    const manualProg =
      d.manual_progress !== null && d.manual_progress !== undefined
        ? Number(d.manual_progress)
        : null;
    const status = (d.status as MemberDeliverable["status"]) ?? "pending";
    return {
      id: String(d.id),
      projectId: String(d.project_id),
      projectName: String(d.project_name),
      milestoneId: d.milestone_id ? String(d.milestone_id) : null,
      milestoneTitle: d.milestone_title ? String(d.milestone_title) : null,
      userId: String(d.user_id),
      title: String(d.title),
      expectedOutcome: String(d.expected_outcome ?? ""),
      priority: (d.priority as MemberDeliverable["priority"]) ?? "P1",
      startDate: d.start_date ? String(d.start_date) : null,
      endDate: d.end_date ? String(d.end_date) : null,
      status,
      aiProgress: aiProg,
      manualProgress: manualProg,
      effectiveProgress: computeEffectiveProgress(aiProg, manualProg, status),
      calibratedBy: d.calibrated_by ? String(d.calibrated_by) : null,
      calibratedAt: d.calibrated_at ? String(d.calibrated_at) : null,
      latestProgressNote: String(d.latest_progress_note ?? ""),
      sourceMeetingId: d.source_meeting_id ? String(d.source_meeting_id) : null,
      sourceMeetingTitle: d.source_meeting_title ? String(d.source_meeting_title) : null,
      sourceQuote: d.source_quote ? String(d.source_quote) : null,
      sourceUrl: d.source_url ? String(d.source_url) : null,
      sortOrder: Number(d.sort_order ?? 0),
      updatedAt: String(d.updated_at),
    };
  });

  const assignedProjects = (activeProjectsRes.results ?? []).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    code: String(p.code),
    stage: String(p.stage ?? ""),
    targetDate: p.target_date ? String(p.target_date) : null,
    projectRole: String(p.project_role),
    projectResponsibilities: String(p.project_responsibilities),
    deliverables: deliverables.filter((d) => d.projectId === String(p.id)),
  }));

  return {
    today,
    selectedDate,
    selectedDateExemptReason: selectedExemption?.reason ? String(selectedExemption.reason) : null,
    weekInfo,
    recent7Days,
    assignedProjects,
    previousAdvice: prevFeedback
      ? {
          fromDate: String(prevCompletedReport!.report_date),
          nextSteps: prevFeedback.nextSteps ?? [],
        }
      : null,
    dailyReport: dailyReportView,
    weeklyReport: weeklyReportView,
  };
}

export async function buildDailyOverviewPayload(
  db: D1Database,
  user: import("../../shared/types").UserPublic,
  requestedDate?: string | null
) {
  const today = getBeijingDateStr();
  const dateStr =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= today
      ? requestedDate
      : today;
  const weekday = getWeekdayInfo(dateStr);

  const [usersRes, reportsRes, logsRes, exemptionsRes] = await db.batch<Record<string, unknown>>([
    db.prepare(
      `SELECT id, name, job_title FROM users WHERE is_active = 1 ORDER BY name ASC`
    ),
    db
      .prepare(
        `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
         FROM daily_reports r
         JOIN users u ON u.id = r.user_id
         WHERE r.report_date = ? AND u.is_active = 1
         ORDER BY r.submitted_at DESC`
      )
      .bind(dateStr),
    db
      .prepare(
        `SELECT l.*, u.name AS user_name, p.name AS project_name,
                ms.title AS milestone_title, d.title AS deliverable_title
         FROM project_progress_logs l
         JOIN daily_reports dr ON dr.id = l.source_report_id AND l.source_type = 'daily'
         JOIN users u ON u.id = l.user_id
         LEFT JOIN projects p ON p.id = l.project_id
         LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
         LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
         WHERE dr.report_date = ?
         ORDER BY l.created_at ASC`
      )
      .bind(dateStr),
    db
      .prepare(
        `SELECT e.user_id, e.reason, u.name AS user_name, u.job_title
         FROM attendance_exemptions e
         JOIN users u ON u.id = e.user_id
         WHERE e.exempt_date = ? AND u.is_active = 1`
      )
      .bind(dateStr),
  ]);

  const activeUsers = (usersRes.results ?? []).map((u) => ({
    id: String(u.id),
    name: String(u.name),
    jobTitle: String(u.job_title ?? ""),
  }));

  const logsByRep = new Map<string, ProjectProgressLog[]>();
  for (const l of logsRes.results ?? []) {
    const rid = String(l.source_report_id ?? "");
    const list = logsByRep.get(rid) ?? [];
    list.push({
      id: String(l.id),
      sourceType: "daily",
      sourceReportId: rid,
      userId: String(l.user_id),
      userName: String(l.user_name),
      logDate: String(l.log_date),
      projectId: l.project_id ? String(l.project_id) : null,
      projectName: l.project_name ? String(l.project_name) : null,
      milestoneId: l.milestone_id ? String(l.milestone_id) : null,
      milestoneTitle: l.milestone_title ? String(l.milestone_title) : null,
      deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
      deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
      extractedWork: String(l.extracted_work),
      impactNote: String(l.impact_note ?? ""),
      blockerNote: l.blocker_note ? String(l.blocker_note) : null,
      createdAt: String(l.created_at),
    });
    logsByRep.set(rid, list);
  }

  const submittedReports = (reportsRes.results ?? []).map((row) =>
    serializeDailyReportRow(row, logsByRep.get(String(row.id)) ?? [], user.systemRole)
  );

  const submittedUserIds = new Set(submittedReports.map((r) => r.userId));
  const exemptUsers = (exemptionsRes.results ?? [])
    .filter((e) => !submittedUserIds.has(String(e.user_id)))
    .map((e) => ({
      id: String(e.user_id),
      name: String(e.user_name),
      jobTitle: String(e.job_title ?? ""),
      reason: String(e.reason ?? "请假/免交"),
    }));
  const exemptIds = new Set(exemptUsers.map((e) => e.id));

  const missingUsers = activeUsers.filter(
    (u) => !submittedUserIds.has(u.id) && !exemptIds.has(u.id)
  );

  return {
    date: dateStr,
    today,
    weekdayLabel: weekday.label,
    isWorkday: weekday.isWorkday,
    mySubmittedToday:
      dateStr === today
        ? submittedUserIds.has(user.id)
        : undefined,
    counts: {
      totalActive: activeUsers.length,
      shouldSubmitCount: Math.max(0, activeUsers.length - exemptUsers.length),
      submittedCount: submittedReports.length,
      missingCount: missingUsers.length,
      exemptCount: exemptUsers.length,
    },
    missingUsers,
    exemptUsers,
    submittedReports,
  };
}

reportRoutes.get("/overview", async (c) => {
  const user = c.get("user");
  const payload = await buildDailyOverviewPayload(c.env.DB, user, c.req.query("date"));
  return c.json(payload);
});

reportRoutes.get("/workspace", async (c) => {
  const user = c.get("user");
  const payload = await buildWorkspacePayload(c.env.DB, user, c.req.query("date"));
  return c.json(payload);
});

// 提交前防误判轻量预检（即使模型未配置或异常也绝不阻断员工提交）
reportRoutes.post("/daily/precheck", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const rawContent = typeof body.rawContent === "string" ? body.rawContent.trim() : "";
  if (!rawContent) {
    return c.json({ error: "请先输入今日工作内容" }, 400);
  }

  const delRes = await c.env.DB.prepare(
    `SELECT d.title, d.priority, d.status, d.ai_progress, d.manual_progress, d.end_date, d.source_meeting_title, p.name AS project_name
     FROM member_deliverables d
     JOIN projects p ON p.id = d.project_id
     WHERE d.user_id = ? AND p.status IN ('planning', 'active') AND d.status != 'verified_done'`
  )
    .bind(user.id)
    .all<Record<string, unknown>>();

  try {
    const check = await precheckDailyReport({
      env: c.env,
      user: {
        name: user.name,
        jobTitle: user.jobTitle,
        generalResponsibilities: user.generalResponsibilities,
      },
      rawContent,
      activeDeliverables: (delRes.results ?? []).map((d) => ({
        projectName: String(d.project_name),
        title: String(d.title),
        priority: String(d.priority),
        endDate: d.end_date ? String(d.end_date) : null,
        sourceMeetingTitle: d.source_meeting_title ? String(d.source_meeting_title) : null,
        effectiveProgress: computeEffectiveProgress(
          Number(d.ai_progress ?? 0),
          d.manual_progress as number | null,
          String(d.status)
        ),
      })),
    });
    return c.json(check);
  } catch {
    return c.json({ needsClarification: false, question: null });
  }
});

const SubmitDailySchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不正确"),
  rawContent: z.string().trim().min(2, "请输入工作汇报内容").max(8000),
  clarificationQuestion: z.string().nullable().optional(),
  clarificationAnswer: z.string().trim().max(1000).nullable().optional(),
});

reportRoutes.post("/daily", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const parsed = SubmitDailySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "汇报内容校验未通过" }, 400);
  }

  const today = getBeijingDateStr();
  const { reportDate, rawContent, clarificationQuestion, clarificationAnswer } = parsed.data;

  if (reportDate > today) {
    return c.json({ error: "不能提前提交未来日期的日报" }, 400);
  }

  const recent7 = getRecentDays(today, 7);
  if (reportDate < recent7[0] && user.systemRole !== "admin") {
    return c.json({ error: "仅支持补交或修改最近 7 天内的日报，更早工作请汇入周报" }, 400);
  }

  const now = getNowIso();
  const existing = await c.env.DB.prepare(
    `SELECT id, version, is_backfill FROM daily_reports WHERE user_id = ? AND report_date = ?`
  )
    .bind(user.id, reportDate)
    .first<{ id: string; version: number; is_backfill: number }>();

  const reportId = existing ? existing.id : crypto.randomUUID();
  const nextVersion = existing ? Number(existing.version) + 1 : 1;
  const isBackfill = existing ? existing.is_backfill : reportDate < today ? 1 : 0;

  // Step 1: 先将原文安全落库（防模型异常丢数据），若当天曾标请假则自动解除免交状态
  const saveStmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`DELETE FROM attendance_exemptions WHERE user_id = ? AND exempt_date = ?`).bind(
      user.id,
      reportDate
    ),
  ];

  if (existing) {
    saveStmts.push(
      c.env.DB.prepare(
        `UPDATE daily_reports
         SET raw_content = ?,
             clarification_question = ?,
             clarification_answer = ?,
             version = ?,
             ai_status = 'processing',
             ai_error = NULL,
             updated_at = ?
         WHERE id = ?`
      ).bind(
        rawContent,
        clarificationQuestion ?? null,
        clarificationAnswer ?? null,
        nextVersion,
        now,
        reportId
      )
    );
  } else {
    saveStmts.push(
      c.env.DB.prepare(
        `INSERT INTO daily_reports
         (id, user_id, report_date, raw_content, clarification_question, clarification_answer, is_backfill, version, ai_status, submitted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'processing', ?, ?)`
      ).bind(
        reportId,
        user.id,
        reportDate,
        rawContent,
        clarificationQuestion ?? null,
        clarificationAnswer ?? null,
        isBackfill,
        now,
        now
      )
    );
  }

  await c.env.DB.batch(saveStmts);

  // Step 2: 触发 AI 分拣、双视角评估与项目进展回写
  const combinedText = clarificationAnswer
    ? `${rawContent}\n\n【补充背景说明（针对“${clarificationQuestion ?? "偏离/简略说明"}”）】：${clarificationAnswer}`
    : rawContent;

  let execCtx: { waitUntil(promise: Promise<unknown>): void } | undefined;
  try {
    execCtx = c.executionCtx;
  } catch {
    execCtx = undefined;
  }

  try {
    await evaluateReportAndSyncProjects({
      env: c.env,
      sourceType: "daily",
      reportId,
      reportDate,
      userId: user.id,
      rawTextForAi: combinedText,
      executionCtx: execCtx,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "AI 评估暂不可用";
    await c.env.DB.prepare(
      `UPDATE daily_reports SET ai_status = 'failed', ai_error = ?, updated_at = ? WHERE id = ?`
    )
      .bind(errMsg, getNowIso(), reportId)
      .run();
  }

  const finalRow = await c.env.DB.prepare(
    `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
     FROM daily_reports r
     JOIN users u ON u.id = r.user_id
     WHERE r.id = ?`
  )
    .bind(reportId)
    .first<Record<string, unknown>>();

  const routed = await fetchRoutedLogsForReport(c.env.DB, "daily", reportId);
  return c.json({
    report: finalRow ? serializeDailyReportRow(finalRow, routed, user.systemRole) : null,
  });
});

reportRoutes.post("/daily/:id/retry-ai", async (c) => {
  const user = c.get("user");
  const reportId = c.req.param("id");
  const row = await c.env.DB.prepare(`SELECT * FROM daily_reports WHERE id = ?`)
    .bind(reportId)
    .first<Record<string, unknown>>();

  if (!row) return c.json({ error: "日报不存在" }, 404);
  if (String(row.user_id) !== user.id && user.systemRole !== "admin") {
    return c.json({ error: "无权操作他人日报" }, 403);
  }

  const combinedText = row.clarification_answer
    ? `${String(row.raw_content)}\n\n【补充背景说明】：${String(row.clarification_answer)}`
    : String(row.raw_content);

  let retryExecCtx: { waitUntil(promise: Promise<unknown>): void } | undefined;
  try {
    retryExecCtx = c.executionCtx;
  } catch {
    retryExecCtx = undefined;
  }

  try {
    await evaluateReportAndSyncProjects({
      env: c.env,
      sourceType: "daily",
      reportId,
      reportDate: String(row.report_date),
      userId: String(row.user_id),
      rawTextForAi: combinedText,
      executionCtx: retryExecCtx,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "AI 重评失败";
    await c.env.DB.prepare(
      `UPDATE daily_reports SET ai_status = 'failed', ai_error = ?, updated_at = ? WHERE id = ?`
    )
      .bind(errMsg, getNowIso(), reportId)
      .run();
  }

  const finalRow = await c.env.DB.prepare(
    `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
     FROM daily_reports r
     JOIN users u ON u.id = r.user_id
     WHERE r.id = ?`
  )
    .bind(reportId)
    .first<Record<string, unknown>>();
  const routed = await fetchRoutedLogsForReport(c.env.DB, "daily", reportId);

  return c.json({
    report: finalRow ? serializeDailyReportRow(finalRow, routed, user.systemRole) : null,
  });
});

// 请假 / 免交标记接口
const ExemptionSchema = z.object({
  userId: z.string().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  exempt: z.boolean(),
  reason: z.string().trim().max(80).default("请假 / 免交"),
});

reportRoutes.post("/exemption", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const parsed = ExemptionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
  }

  const targetUserId =
    parsed.data.userId && user.systemRole === "admin" ? parsed.data.userId : user.id;

  if (!parsed.data.exempt) {
    await c.env.DB.prepare(
      `DELETE FROM attendance_exemptions WHERE user_id = ? AND exempt_date = ?`
    )
      .bind(targetUserId, parsed.data.date)
      .run();
    return c.json({ ok: true, exempt: false });
  }

  await c.env.DB.prepare(
    `INSERT INTO attendance_exemptions (id, user_id, exempt_date, reason, marked_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, exempt_date) DO UPDATE SET reason = excluded.reason, marked_by = excluded.marked_by`
  )
    .bind(
      crypto.randomUUID(),
      targetUserId,
      parsed.data.date,
      parsed.data.reason,
      user.id,
      getNowIso()
    )
    .run();

  return c.json({ ok: true, exempt: true });
});

// 基于本周日报一键生成周报初稿
reportRoutes.post("/weekly/draft", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const anchorDate =
    typeof body.anchorDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.anchorDate)
      ? body.anchorDate
      : getBeijingDateStr();

  const weekInfo = getIsoWeekInfo(anchorDate);
  try {
    const draft = await generateWeeklyDraftFromDaily({
      env: c.env,
      userId: user.id,
      weekStartDate: weekInfo.weekStartDate,
      weekEndDate: weekInfo.weekEndDate,
    });
    return c.json({ weekInfo, draft });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "生成周报初稿失败";
    return c.json({ error: msg }, 502);
  }
});

const SubmitWeeklySchema = z.object({
  anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  summaryContent: z.string().trim().min(4, "请填写本周核心产出总结").max(10000),
  reflectionAndBlockers: z.string().trim().max(5000).default(""),
  nextWeekPlan: z.string().trim().min(2, "请填写下周工作计划").max(5000),
});

reportRoutes.post("/weekly", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const parsed = SubmitWeeklySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "周报内容校验未通过" }, 400);
  }

  const anchorDate = parsed.data.anchorDate ?? getBeijingDateStr();
  const { weekKey, weekStartDate, weekEndDate } = getIsoWeekInfo(anchorDate);
  const now = getNowIso();

  const existing = await c.env.DB.prepare(
    `SELECT id, version FROM weekly_reports WHERE user_id = ? AND week_key = ?`
  )
    .bind(user.id, weekKey)
    .first<{ id: string; version: number }>();

  const reportId = existing ? existing.id : crypto.randomUUID();
  const nextVersion = existing ? Number(existing.version) + 1 : 1;

  if (existing) {
    await c.env.DB.prepare(
      `UPDATE weekly_reports
       SET summary_content = ?,
           reflection_and_blockers = ?,
           next_week_plan = ?,
           version = ?,
           ai_status = 'processing',
           ai_error = NULL,
           updated_at = ?
       WHERE id = ?`
    )
      .bind(
        parsed.data.summaryContent,
        parsed.data.reflectionAndBlockers,
        parsed.data.nextWeekPlan,
        nextVersion,
        now,
        reportId
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO weekly_reports
       (id, user_id, week_key, week_start_date, week_end_date, summary_content, reflection_and_blockers, next_week_plan, version, ai_status, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'processing', ?, ?)`
    )
      .bind(
        reportId,
        user.id,
        weekKey,
        weekStartDate,
        weekEndDate,
        parsed.data.summaryContent,
        parsed.data.reflectionAndBlockers,
        parsed.data.nextWeekPlan,
        now,
        now
      )
      .run();
  }

  const combinedWeekly = `【本周核心产出总结（${weekKey}：${weekStartDate} ~ ${weekEndDate}）】\n${parsed.data.summaryContent}\n\n【卡点复盘与需协调资源】\n${parsed.data.reflectionAndBlockers || "无"}\n\n【下周重点工作计划】\n${parsed.data.nextWeekPlan}`;

  try {
    await evaluateReportAndSyncProjects({
      env: c.env,
      sourceType: "weekly",
      reportId,
      reportDate: anchorDate,
      userId: user.id,
      rawTextForAi: combinedWeekly,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "AI 周报评估暂不可用";
    await c.env.DB.prepare(
      `UPDATE weekly_reports SET ai_status = 'failed', ai_error = ?, updated_at = ? WHERE id = ?`
    )
      .bind(errMsg, getNowIso(), reportId)
      .run();
  }

  const finalRow = await c.env.DB.prepare(
    `SELECT w.*, u.name AS user_name, u.job_title AS user_job_title
     FROM weekly_reports w
     JOIN users u ON u.id = w.user_id
     WHERE w.id = ?`
  )
    .bind(reportId)
    .first<Record<string, unknown>>();

  return c.json({
    report: finalRow ? serializeWeeklyReportRow(finalRow, user.systemRole) : null,
  });
});

reportRoutes.get("/history", async (c) => {
  const user = c.get("user");
  const queryUserId = c.req.query("userId");
  const rawLimit = Number(c.req.query("limit") ?? 30);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 30;

  const isAllTeam = queryUserId === "all" && user.systemRole === "admin";
  const targetUserId =
    queryUserId && queryUserId !== "all" && user.systemRole === "admin"
      ? queryUserId
      : user.id;

  const dailyStmt = isAllTeam
    ? c.env.DB.prepare(
        `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
         FROM daily_reports r
         JOIN users u ON u.id = r.user_id
         ORDER BY r.report_date DESC, r.updated_at DESC LIMIT ?`
      ).bind(limit)
    : c.env.DB.prepare(
        `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
         FROM daily_reports r
         JOIN users u ON u.id = r.user_id
         WHERE r.user_id = ?
         ORDER BY r.report_date DESC, r.updated_at DESC LIMIT ?`
      ).bind(targetUserId, limit);

  const weeklyStmt = isAllTeam
    ? c.env.DB.prepare(
        `SELECT w.*, u.name AS user_name, u.job_title AS user_job_title
         FROM weekly_reports w
         JOIN users u ON u.id = w.user_id
         ORDER BY w.week_key DESC, w.updated_at DESC LIMIT ?`
      ).bind(Math.min(limit, 30))
    : c.env.DB.prepare(
        `SELECT w.*, u.name AS user_name, u.job_title AS user_job_title
         FROM weekly_reports w
         JOIN users u ON u.id = w.user_id
         WHERE w.user_id = ?
         ORDER BY w.week_key DESC, w.updated_at DESC LIMIT ?`
      ).bind(targetUserId, Math.min(limit, 20));

  const [dailyRes, weeklyRes] = await c.env.DB.batch<Record<string, unknown>>([
    dailyStmt,
    weeklyStmt,
  ]);

  const dailyRows = dailyRes.results ?? [];
  const logsByReportId = new Map<string, ProjectProgressLog[]>();

  if (dailyRows.length > 0) {
    const ids = dailyRows.map((r) => String(r.id));
    const ph = ids.map(() => "?").join(",");
    const logsRes = await c.env.DB.prepare(
      `SELECT l.*, u.name AS user_name, p.name AS project_name,
              ms.title AS milestone_title, d.title AS deliverable_title
       FROM project_progress_logs l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN projects p ON p.id = l.project_id
       LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
       LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
       WHERE l.source_type = 'daily' AND l.source_report_id IN (${ph})
       ORDER BY l.created_at ASC`
    )
      .bind(...ids)
      .all<Record<string, unknown>>();

    for (const l of logsRes.results ?? []) {
      const rid = String(l.source_report_id ?? "");
      const arr = logsByReportId.get(rid) ?? [];
      arr.push({
        id: String(l.id),
        sourceType: l.source_type as ProjectProgressLog["sourceType"],
        sourceReportId: rid || null,
        userId: String(l.user_id),
        userName: String(l.user_name),
        logDate: String(l.log_date),
        projectId: l.project_id ? String(l.project_id) : null,
        projectName: l.project_name ? String(l.project_name) : null,
        milestoneId: l.milestone_id ? String(l.milestone_id) : null,
        milestoneTitle: l.milestone_title ? String(l.milestone_title) : null,
        deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
        deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
        extractedWork: String(l.extracted_work),
        impactNote: String(l.impact_note ?? ""),
        blockerNote: l.blocker_note ? String(l.blocker_note) : null,
        createdAt: String(l.created_at),
      });
      logsByReportId.set(rid, arr);
    }
  }

  const dailyList = dailyRows.map((row) =>
    serializeDailyReportRow(row, logsByReportId.get(String(row.id)) ?? [], user.systemRole)
  );

  const weeklyList = (weeklyRes.results ?? []).map((row) =>
    serializeWeeklyReportRow(row, user.systemRole)
  );

  return c.json({ dailyReports: dailyList, weeklyReports: weeklyList });
});
