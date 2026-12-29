import { Hono } from "hono";
import { z } from "zod";
import {
  getAuthenticatedUser,
  mapUserRow,
  requireAuth,
  type AppContext,
  type AuthVariables,
  type WorkerEnv,
} from "../auth";
import {
  computeEffectiveProgress,
  getBeijingDateStr,
  getNowIso,
  safeJsonParse,
  serializeDailyReportRow,
} from "../utils";
import { evaluateReportAndSyncProjects, precheckDailyReport } from "../ai/pipelines";
import type { EmployeeFeedback, ProjectProgressLog, UserPublic } from "../../shared/types";

export const checkinRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

async function resolveCheckinUser(c: AppContext, token?: string | null): Promise<UserPublic | null> {
  const cleanToken = (token ?? "").trim();
  if (cleanToken && cleanToken.startsWith("chk_")) {
    const row = await c.env.DB.prepare(
      `SELECT * FROM users WHERE checkin_token = ? AND is_active = 1`
    )
      .bind(cleanToken)
      .first<Record<string, unknown>>();
    if (row) return mapUserRow(row);
  }
  return getAuthenticatedUser(c);
}

// 独立扫码 / 机器人卡片直达入口上下文查询（支持免密专属 Token 或设备已存会话，未登录则返回成员名单供快速选名登录）
checkinRoutes.get("/context", async (c) => {
  const token = c.req.query("token");
  const user = await resolveCheckinUser(c, token);
  const today = getBeijingDateStr();

  if (!user) {
    const membersRes = await c.env.DB.prepare(
      `SELECT username, name, job_title, avatar_color FROM users WHERE is_active = 1 ORDER BY system_role ASC, name ASC`
    ).all<{ username: string; name: string; job_title: string; avatar_color: string }>();

    return c.json({
      authenticated: false,
      today,
      teamRoster: membersRes.results ?? [],
    });
  }

  const [todayReportRow, prevReportRow, deliverablesRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
       FROM daily_reports r JOIN users u ON u.id = r.user_id
       WHERE r.user_id = ? AND r.report_date = ?`
    )
      .bind(user.id, today)
      .first<Record<string, unknown>>(),
    c.env.DB.prepare(
      `SELECT report_date, employee_feedback_json
       FROM daily_reports
       WHERE user_id = ? AND report_date < ? AND ai_status = 'completed'
       ORDER BY report_date DESC LIMIT 1`
    )
      .bind(user.id, today)
      .first<{ report_date: string; employee_feedback_json: string | null }>(),
    c.env.DB.prepare(
      `SELECT d.id, d.title, d.priority, d.status, d.ai_progress, d.manual_progress, d.end_date, p.name AS project_name
       FROM member_deliverables d
       JOIN projects p ON p.id = d.project_id
       WHERE d.user_id = ? AND p.status IN ('planning', 'active') AND d.status != 'verified_done'
       ORDER BY CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, d.sort_order ASC`
    )
      .bind(user.id)
      .all<Record<string, unknown>>(),
  ]);

  let todayReport = null;
  if (todayReportRow) {
    const logsRes = await c.env.DB.prepare(
      `SELECT l.*, u.name AS user_name, p.name AS project_name, d.title AS deliverable_title
       FROM project_progress_logs l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN projects p ON p.id = l.project_id
       LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
       WHERE l.source_type = 'daily' AND l.source_report_id = ?`
    )
      .bind(String(todayReportRow.id))
      .all<Record<string, unknown>>();

    const logs: ProjectProgressLog[] = (logsRes.results ?? []).map((l) => ({
      id: String(l.id),
      sourceType: "daily",
      sourceReportId: String(todayReportRow.id),
      userId: user.id,
      userName: String(l.user_name),
      logDate: String(l.log_date),
      projectId: l.project_id ? String(l.project_id) : null,
      projectName: l.project_name ? String(l.project_name) : null,
      milestoneId: null,
      milestoneTitle: null,
      deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
      deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
      extractedWork: String(l.extracted_work),
      impactNote: String(l.impact_note ?? ""),
      blockerNote: l.blocker_note ? String(l.blocker_note) : null,
      createdAt: String(l.created_at),
    }));
    todayReport = serializeDailyReportRow(todayReportRow, logs, user.systemRole);
  }

  const prevFb = safeJsonParse<EmployeeFeedback | null>(
    prevReportRow?.employee_feedback_json,
    null
  );

  return c.json({
    authenticated: true,
    today,
    user: {
      id: user.id,
      name: user.name,
      jobTitle: user.jobTitle,
    },
    activeDeliverables: (deliverablesRes.results ?? []).map((d) => ({
      id: String(d.id),
      projectName: String(d.project_name),
      title: String(d.title),
      priority: String(d.priority),
      endDate: d.end_date ? String(d.end_date) : null,
      progress: computeEffectiveProgress(
        Number(d.ai_progress ?? 0),
        d.manual_progress as number | null,
        String(d.status)
      ),
    })),
    previousCoachAdvice: prevFb
      ? {
          fromDate: prevReportRow!.report_date,
          nextSteps: prevFb.nextSteps ?? [],
          growthAdvice: prevFb.growthAdvice ?? null,
        }
      : null,
    todayReport,
  });
});

checkinRoutes.post("/precheck", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const user = await resolveCheckinUser(c, body.token);
  if (!user) return c.json({ error: "请先选择身份登录" }, 401);

  const rawContent = typeof body.rawContent === "string" ? body.rawContent.trim() : "";
  if (!rawContent) return c.json({ error: "请先输入今日工作内容" }, 400);

  const delRes = await c.env.DB.prepare(
    `SELECT d.title, d.priority, d.status, d.ai_progress, d.manual_progress, d.end_date, d.source_meeting_title, p.name AS project_name
     FROM member_deliverables d JOIN projects p ON p.id = d.project_id
     WHERE d.user_id = ? AND p.status IN ('planning', 'active') AND d.status != 'verified_done'`
  )
    .bind(user.id)
    .all<Record<string, unknown>>();

  try {
    const res = await precheckDailyReport({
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
    return c.json(res);
  } catch {
    return c.json({ needsClarification: false, question: null });
  }
});

const QuickSubmitSchema = z.object({
  token: z.string().nullable().optional(),
  rawContent: z.string().trim().min(2, "请输入今日工作内容").max(8000),
  clarificationQuestion: z.string().nullable().optional(),
  clarificationAnswer: z.string().trim().max(1000).nullable().optional(),
});

checkinRoutes.post("/submit", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = QuickSubmitSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "内容不能为空" }, 400);
  }

  const user = await resolveCheckinUser(c, parsed.data.token);
  if (!user) return c.json({ error: "请先验证您的身份后再提交" }, 401);

  const reportDate = getBeijingDateStr();
  const now = getNowIso();
  const existing = await c.env.DB.prepare(
    `SELECT id, version FROM daily_reports WHERE user_id = ? AND report_date = ?`
  )
    .bind(user.id, reportDate)
    .first<{ id: string; version: number }>();

  const reportId = existing ? existing.id : crypto.randomUUID();
  const nextVersion = existing ? Number(existing.version) + 1 : 1;

  if (existing) {
    await c.env.DB.prepare(
      `UPDATE daily_reports
       SET raw_content = ?, clarification_question = ?, clarification_answer = ?, version = ?, ai_status = 'processing', ai_error = NULL, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        parsed.data.rawContent,
        parsed.data.clarificationQuestion ?? null,
        parsed.data.clarificationAnswer ?? null,
        nextVersion,
        now,
        reportId
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO daily_reports
       (id, user_id, report_date, raw_content, clarification_question, clarification_answer, is_backfill, version, ai_status, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 1, 'processing', ?, ?)`
    )
      .bind(
        reportId,
        user.id,
        reportDate,
        parsed.data.rawContent,
        parsed.data.clarificationQuestion ?? null,
        parsed.data.clarificationAnswer ?? null,
        now,
        now
      )
      .run();
  }

  const combined = parsed.data.clarificationAnswer
    ? `${parsed.data.rawContent}\n\n【补充说明】：${parsed.data.clarificationAnswer}`
    : parsed.data.rawContent;

  try {
    await evaluateReportAndSyncProjects({
      env: c.env,
      sourceType: "daily",
      reportId,
      reportDate,
      userId: user.id,
      rawTextForAi: combined,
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
     FROM daily_reports r JOIN users u ON u.id = r.user_id WHERE r.id = ?`
  )
    .bind(reportId)
    .first<Record<string, unknown>>();

  return c.json({
    report: finalRow ? serializeDailyReportRow(finalRow, [], user.systemRole) : null,
  });
});

// 生成/刷新本人专属免登扫码打卡令牌
checkinRoutes.post("/my-token", requireAuth, async (c) => {
  const user = c.get("user");
  const existingRow = await c.env.DB.prepare(`SELECT checkin_token FROM users WHERE id = ?`)
    .bind(user.id)
    .first<{ checkin_token: string | null }>();

  const body = await c.req.json().catch(() => ({}));
  if (existingRow?.checkin_token && !body.rotate) {
    return c.json({ token: existingRow.checkin_token });
  }

  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const token =
    "chk_" +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

  await c.env.DB.prepare(`UPDATE users SET checkin_token = ?, updated_at = ? WHERE id = ?`)
    .bind(token, getNowIso(), user.id)
    .run();

  return c.json({ token });
});
