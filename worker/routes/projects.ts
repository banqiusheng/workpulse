import { Hono } from "hono";
import { z } from "zod";
import {
  canManageProject,
  canViewProject,
  mapUserRow,
  requireAdmin,
  requireAuth,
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
import {
  addDaysYmd,
  decomposeProjectBaseline,
  refreshProjectProgressAndAssessment,
  type DecomposedBaselineResult,
} from "../ai/pipelines";
import type {
  AiDecomposeStatus,
  DecomposedBaselineDraft,
  MemberDeliverable,
  ProjectAssessment,
  ProjectMemberInfo,
  ProjectMilestone,
  ProjectProgressLog,
  ProjectRole,
  ProjectSummary,
} from "../../shared/types";

export const projectRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

projectRoutes.use("*", requireAuth);

function resolveDecomposeStatus(row: Record<string, unknown>): {
  status: AiDecomposeStatus;
  error: string | null;
} {
  const rawStatus = (row.ai_decompose_status as AiDecomposeStatus) ?? "idle";
  const startedAt = row.ai_decompose_started_at ? String(row.ai_decompose_started_at) : null;
  if (rawStatus === "running" && startedAt) {
    const elapsed = Date.now() - Date.parse(startedAt);
    if (Number.isFinite(elapsed) && elapsed > 180_000) {
      return { status: "failed", error: "后台拆解响应超时，请点击重新触发" };
    }
  }
  return {
    status: rawStatus,
    error: row.ai_decompose_error ? String(row.ai_decompose_error) : null,
  };
}

function mapProjectSummary(row: Record<string, unknown>): ProjectSummary {
  const dec = resolveDecomposeStatus(row);
  return {
    id: String(row.id),
    name: String(row.name),
    code: String(row.code),
    description: String(row.description),
    stage: String(row.stage ?? "进行中"),
    status: (row.status as ProjectSummary["status"]) ?? "active",
    startDate: row.start_date ? String(row.start_date) : null,
    targetDate: row.target_date ? String(row.target_date) : null,
    healthStatus: (row.health_status as ProjectSummary["healthStatus"]) ?? "on_track",
    overallProgress: Number(row.overall_progress ?? 0),
    aiAssessment: safeJsonParse<ProjectAssessment | null>(
      row.ai_project_assessment_json as string | null,
      null
    ),
    aiDecomposeStatus: dec.status,
    aiDecomposeStartedAt: row.ai_decompose_started_at ? String(row.ai_decompose_started_at) : null,
    aiDecomposeFinishedAt: row.ai_decompose_finished_at
      ? String(row.ai_decompose_finished_at)
      : null,
    aiDecomposeError: dec.error,
    hasPendingDecomposeDraft: Boolean(row.ai_decompose_draft_json),
    memberCount: Number(row.member_count ?? 0),
    myProjectRole: row.my_project_role ? (row.my_project_role as ProjectRole) : null,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: String(row.updated_at),
  };
}

/**
 * 为尚未设置甘特排期起止日期的既有交付项提供合理的默认排期区间，
 * 确保老数据无需重新录入也能立即在「人物×工作内容甘特图」上直观呈现。
 */
function interpolateDeliverableDates(
  rawStart: string | null,
  rawEnd: string | null,
  projStart: string | null,
  projTarget: string | null,
  projCreatedIso: string | undefined,
  sortOrder: number,
  totalCount: number
): { startDate: string; endDate: string } {
  if (rawStart && rawEnd) {
    return rawEnd >= rawStart ? { startDate: rawStart, endDate: rawEnd } : { startDate: rawStart, endDate: rawStart };
  }
  const baseAnchor =
    projStart || (projCreatedIso ? projCreatedIso.slice(0, 10) : getBeijingDateStr());

  if (rawStart && !rawEnd) {
    return { startDate: rawStart, endDate: addDaysYmd(rawStart, 4) };
  }
  if (!rawStart && rawEnd) {
    return { startDate: baseAnchor <= rawEnd ? baseAnchor : addDaysYmd(rawEnd, -3), endDate: rawEnd };
  }

  // 双空时按序号阶梯排布在项目周期或 10 天敏捷窗口内
  const spanDays =
    projTarget && projTarget > baseAnchor
      ? Math.max(5, Math.min(35, Math.round((Date.parse(projTarget) - Date.parse(baseAnchor)) / 86400000) + 1))
      : 10;
  const slots = Math.max(1, totalCount);
  const offsetStart = Math.floor((sortOrder / slots) * Math.max(1, spanDays - 3));
  const duration = Math.max(2, Math.ceil(spanDays / Math.min(slots, 3)));
  const computedStart = addDaysYmd(baseAnchor, offsetStart);
  const maxEnd = addDaysYmd(baseAnchor, spanDays);
  const rawComputedEnd = addDaysYmd(computedStart, duration);
  return {
    startDate: computedStart,
    endDate: rawComputedEnd <= maxEnd ? rawComputedEnd : maxEnd,
  };
}

async function persistBaselineToDb(params: {
  env: WorkerEnv;
  projectId: string;
  milestones: Array<{
    id?: string | null;
    title: string;
    acceptanceCriteria: string;
    startDate?: string | null;
    targetDate?: string | null;
  }>;
  deliverables: Array<{
    id?: string | null;
    userId: string;
    milestoneIndex?: number | null;
    milestoneId?: string | null;
    title: string;
    expectedOutcome: string;
    priority: "P0" | "P1" | "P2";
    startDate?: string | null;
    endDate?: string | null;
  }>;
}): Promise<void> {
  const { env, projectId, milestones, deliverables } = params;
  const now = getNowIso();

  const [existingMsRes, existingDelRes] = await Promise.all([
    env.DB.prepare(`SELECT id FROM project_milestones WHERE project_id = ?`)
      .bind(projectId)
      .all<{ id: string }>(),
    env.DB.prepare(`SELECT id FROM member_deliverables WHERE project_id = ?`)
      .bind(projectId)
      .all<{ id: string }>(),
  ]);

  const existingMsIds = new Set((existingMsRes.results ?? []).map((r) => r.id));
  const existingDelIds = new Set((existingDelRes.results ?? []).map((r) => r.id));

  const keptMsIds = new Set<string>();
  const resolvedMilestoneIdsByIndex: string[] = [];
  const stmts: D1PreparedStatement[] = [];

  milestones.forEach((ms, idx) => {
    const validExistingId = ms.id && existingMsIds.has(ms.id) ? ms.id : null;
    const msId = validExistingId ?? crypto.randomUUID();
    resolvedMilestoneIdsByIndex.push(msId);

    if (validExistingId) {
      keptMsIds.add(validExistingId);
      stmts.push(
        env.DB.prepare(
          `UPDATE project_milestones
           SET title = ?, acceptance_criteria = ?, start_date = ?, target_date = ?, sort_order = ?, updated_at = ?
           WHERE id = ? AND project_id = ?`
        ).bind(
          ms.title,
          ms.acceptanceCriteria,
          ms.startDate || null,
          ms.targetDate || null,
          idx,
          now,
          validExistingId,
          projectId
        )
      );
    } else {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO project_milestones
           (id, project_id, title, acceptance_criteria, start_date, target_date, sort_order, status, ai_progress, latest_summary, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, '', ?)`
        ).bind(
          msId,
          projectId,
          ms.title,
          ms.acceptanceCriteria,
          ms.startDate || null,
          ms.targetDate || null,
          idx,
          now
        )
      );
    }
  });

  for (const oldId of existingMsIds) {
    if (!keptMsIds.has(oldId)) {
      stmts.push(
        env.DB.prepare(`DELETE FROM project_milestones WHERE id = ? AND project_id = ?`).bind(
          oldId,
          projectId
        )
      );
    }
  }

  const keptDelIds = new Set<string>();
  deliverables.forEach((del, idx) => {
    const validExistingId = del.id && existingDelIds.has(del.id) ? del.id : null;
    const delId = validExistingId ?? crypto.randomUUID();

    let linkedMsId: string | null = null;
    if (
      del.milestoneIndex !== null &&
      del.milestoneIndex !== undefined &&
      resolvedMilestoneIdsByIndex[del.milestoneIndex]
    ) {
      linkedMsId = resolvedMilestoneIdsByIndex[del.milestoneIndex];
    } else if (del.milestoneId && keptMsIds.has(del.milestoneId)) {
      linkedMsId = del.milestoneId;
    }

    if (validExistingId) {
      keptDelIds.add(validExistingId);
      stmts.push(
        env.DB.prepare(
          `UPDATE member_deliverables
           SET user_id = ?, milestone_id = ?, title = ?, expected_outcome = ?, priority = ?, start_date = ?, end_date = ?, sort_order = ?, updated_at = ?
           WHERE id = ? AND project_id = ?`
        ).bind(
          del.userId,
          linkedMsId,
          del.title,
          del.expectedOutcome,
          del.priority,
          del.startDate || null,
          del.endDate || null,
          idx,
          now,
          validExistingId,
          projectId
        )
      );
    } else {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO member_deliverables
           (id, project_id, milestone_id, user_id, title, expected_outcome, priority, start_date, end_date, status, ai_progress, latest_progress_note, sort_order, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, '', ?, ?)`
        ).bind(
          delId,
          projectId,
          linkedMsId,
          del.userId,
          del.title,
          del.expectedOutcome,
          del.priority,
          del.startDate || null,
          del.endDate || null,
          idx,
          now
        )
      );
    }
  });

  for (const oldId of existingDelIds) {
    if (!keptDelIds.has(oldId)) {
      stmts.push(
        env.DB.prepare(`DELETE FROM member_deliverables WHERE id = ? AND project_id = ?`).bind(
          oldId,
          projectId
        )
      );
    }
  }

  // 清除待确认草案状态
  stmts.push(
    env.DB.prepare(
      `UPDATE projects
       SET ai_decompose_status = 'completed',
           ai_decompose_draft_json = NULL,
           ai_decompose_error = NULL,
           updated_at = ?
       WHERE id = ?`
    ).bind(now, projectId)
  );

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  await refreshProjectProgressAndAssessment(env, projectId, false);
}

projectRoutes.get("/", async (c) => {
  const user = c.get("user");
  if (user.systemRole === "admin") {
    const res = await c.env.DB.prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
              (SELECT pm2.project_role FROM project_members pm2 WHERE pm2.project_id = p.id AND pm2.user_id = ?) AS my_project_role
       FROM projects p
       ORDER BY
         CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END,
         p.updated_at DESC`
    )
      .bind(user.id)
      .all<Record<string, unknown>>();

    return c.json({ projects: (res.results ?? []).map(mapProjectSummary) });
  }

  const res = await c.env.DB.prepare(
    `SELECT p.*,
            (SELECT COUNT(*) FROM project_members pm_cnt WHERE pm_cnt.project_id = p.id) AS member_count,
            pm.project_role AS my_project_role
     FROM projects p
     JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
     ORDER BY
       CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END,
       p.updated_at DESC`
  )
    .bind(user.id)
    .all<Record<string, unknown>>();

  return c.json({ projects: (res.results ?? []).map(mapProjectSummary) });
});

// 跨项目全局「甘特图 + 人物 + 工作内容 + 全部项目与在职人员」单次批查询聚合接口（3 合 1 请求）
projectRoutes.get("/gantt/overview", async (c) => {
  const user = c.get("user");
  const allProjStmt =
    user.systemRole === "admin"
      ? c.env.DB.prepare(
          `SELECT p.*,
                  (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
                  (SELECT pm2.project_role FROM project_members pm2 WHERE pm2.project_id = p.id AND pm2.user_id = ?) AS my_project_role
           FROM projects p
           ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, p.updated_at DESC`
        ).bind(user.id)
      : c.env.DB.prepare(
          `SELECT p.*,
                  (SELECT COUNT(*) FROM project_members pm_cnt WHERE pm_cnt.project_id = p.id) AS member_count,
                  pm.project_role AS my_project_role
           FROM projects p
           JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
           ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, p.updated_at DESC`
        ).bind(user.id);

  const delStmt =
    user.systemRole === "admin"
      ? c.env.DB.prepare(
          `SELECT d.*, u.name AS user_name, u.job_title AS user_job_title,
                  p.name AS project_name, ms.title AS milestone_title
           FROM member_deliverables d
           JOIN users u ON u.id = d.user_id
           JOIN projects p ON p.id = d.project_id
           LEFT JOIN project_milestones ms ON ms.id = d.milestone_id
           WHERE p.status IN ('planning', 'active')
           ORDER BY u.name ASC, d.sort_order ASC`
        )
      : c.env.DB.prepare(
          `SELECT d.*, u.name AS user_name, u.job_title AS user_job_title,
                  p.name AS project_name, ms.title AS milestone_title
           FROM member_deliverables d
           JOIN project_members pm_vis ON pm_vis.project_id = d.project_id AND pm_vis.user_id = ?
           JOIN users u ON u.id = d.user_id
           JOIN projects p ON p.id = d.project_id
           LEFT JOIN project_milestones ms ON ms.id = d.milestone_id
           WHERE p.status IN ('planning', 'active')
           ORDER BY u.name ASC, d.sort_order ASC`
        ).bind(user.id);

  const actStmt =
    user.systemRole === "admin"
      ? c.env.DB.prepare(
          `SELECT l.deliverable_id, l.log_date
           FROM project_progress_logs l
           JOIN projects p ON p.id = l.project_id
           WHERE p.status IN ('planning', 'active') AND l.deliverable_id IS NOT NULL`
        )
      : c.env.DB.prepare(
          `SELECT l.deliverable_id, l.log_date
           FROM project_progress_logs l
           JOIN project_members pm_vis ON pm_vis.project_id = l.project_id AND pm_vis.user_id = ?
           JOIN projects p ON p.id = l.project_id
           WHERE p.status IN ('planning', 'active') AND l.deliverable_id IS NOT NULL`
        ).bind(user.id);

  const usersStmt = c.env.DB.prepare(
    `SELECT id, username, name, system_role, job_title, general_responsibilities, must_change_password, is_active, created_at
     FROM users WHERE is_active = 1 ORDER BY name ASC`
  );

  // 全部 4 条查询通过单次 D1 batch RPC 一次性返回！
  const [projRowsRes, delRes, actRes, usersRes] = await c.env.DB.batch<Record<string, unknown>>([
    allProjStmt,
    delStmt,
    actStmt,
    usersStmt,
  ]);

  const allProjects = (projRowsRes.results ?? []).map(mapProjectSummary);
  const activeUsers = (usersRes.results ?? []).map(mapUserRow);
  const projMap = new Map(allProjects.map((p) => [p.id, p]));
  const rawDels = delRes.results ?? [];

  const deliverables: MemberDeliverable[] = rawDels.map((d, idx) => {
    const aiProg = Number(d.ai_progress ?? 0);
    const manualProg =
      d.manual_progress !== null && d.manual_progress !== undefined
        ? Number(d.manual_progress)
        : null;
    const status = (d.status as MemberDeliverable["status"]) ?? "pending";
    const proj = projMap.get(String(d.project_id));
    const dates = interpolateDeliverableDates(
      d.start_date ? String(d.start_date) : null,
      d.end_date ? String(d.end_date) : null,
      proj?.startDate ?? null,
      proj?.targetDate ?? null,
      proj?.createdAt,
      Number(d.sort_order ?? idx),
      rawDels.filter((x) => x.project_id === d.project_id).length
    );
    return {
      id: String(d.id),
      projectId: String(d.project_id),
      projectName: String(d.project_name),
      milestoneId: d.milestone_id ? String(d.milestone_id) : null,
      milestoneTitle: d.milestone_title ? String(d.milestone_title) : null,
      userId: String(d.user_id),
      userName: String(d.user_name),
      userJobTitle: String(d.user_job_title ?? ""),
      title: String(d.title),
      expectedOutcome: String(d.expected_outcome ?? ""),
      priority: (d.priority as MemberDeliverable["priority"]) ?? "P1",
      startDate: dates.startDate,
      endDate: dates.endDate,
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

  const activityDatesByDeliverable: Record<string, string[]> = {};
  for (const r of actRes.results ?? []) {
    const did = String(r.deliverable_id);
    const ldt = String(r.log_date);
    const arr = activityDatesByDeliverable[did] ?? [];
    if (!arr.includes(ldt)) arr.push(ldt);
    activityDatesByDeliverable[did] = arr;
  }

  return c.json({
    today: getBeijingDateStr(),
    projects: allProjects.filter((p) => p.status === "planning" || p.status === "active"),
    allProjects,
    activeUsers,
    deliverables,
    activityDatesByDeliverable,
  });
});

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1, "请输入项目名称").max(80),
  code: z
    .string()
    .trim()
    .min(2, "项目代号至少 2 个字符")
    .max(24)
    .regex(/^[A-Za-z0-9_-]+$/, "项目代号仅支持字母、数字、短横线或下划线"),
  description: z.string().trim().min(4, "请简要描述项目目标与工作范围").max(2000),
  stage: z.string().trim().max(40).default("第一阶段 · 核心研发"),
  status: z.enum(["planning", "active", "paused", "completed"]).default("active"),
  startDate: z.string().nullable().optional(),
  targetDate: z.string().nullable().optional(),
  members: z
    .array(
      z.object({
        userId: z.string().min(1),
        projectRole: z.enum(["project_lead", "member"]).default("member"),
        projectResponsibilities: z.string().trim().min(1, "请填写成员在本项目内的职责"),
      })
    )
    .default([]),
});

projectRoutes.post("/", requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = CreateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "项目参数校验失败" }, 400);
  }

  const d = parsed.data;
  const dup = await c.env.DB.prepare(`SELECT id FROM projects WHERE UPPER(code) = UPPER(?)`)
    .bind(d.code)
    .first();
  if (dup) {
    return c.json({ error: `项目代号「${d.code.toUpperCase()}」已被占用` }, 409);
  }

  const projectId = crypto.randomUUID();
  const now = getNowIso();
  const defaultStart = d.startDate || getBeijingDateStr();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO projects
       (id, name, code, description, stage, status, start_date, target_date, health_status, overall_progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'on_track', 0, ?, ?)`
    ).bind(
      projectId,
      d.name,
      d.code.toUpperCase(),
      d.description,
      d.stage,
      d.status,
      defaultStart,
      d.targetDate || null,
      now,
      now
    ),
  ];

  const seenUsers = new Set<string>();
  for (const m of d.members) {
    if (seenUsers.has(m.userId)) continue;
    seenUsers.add(m.userId);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO project_members (id, project_id, user_id, project_role, project_responsibilities, joined_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        projectId,
        m.userId,
        m.projectRole,
        m.projectResponsibilities,
        now
      )
    );
  }

  await c.env.DB.batch(stmts);
  return c.json({ projectId }, 201);
});

projectRoutes.get("/:id", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");

  // 单次 D1 batch 一次性取回项目主体、成员列表、里程碑、交付项、进展流水、成员原始日报与在职名册！
  const memberReportsStmt =
    user.systemRole === "admin"
      ? c.env.DB.prepare(
          `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
           FROM daily_reports r
           JOIN project_members pm ON pm.user_id = r.user_id AND pm.project_id = ?
           JOIN users u ON u.id = r.user_id
           ORDER BY r.report_date DESC, r.updated_at DESC
           LIMIT 30`
        ).bind(projectId)
      : c.env.DB.prepare(
          `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
           FROM daily_reports r
           JOIN project_members pm ON pm.user_id = r.user_id AND pm.project_id = ?
           JOIN users u ON u.id = r.user_id
           WHERE r.user_id = ?
           ORDER BY r.report_date DESC, r.updated_at DESC
           LIMIT 20`
        ).bind(projectId, user.id);

  const [
    projRes,
    membersRes,
    milestonesRes,
    deliverablesRes,
    logsRes,
    activeUsersRes,
    memberReportsRes,
  ] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
                (SELECT pm2.project_role FROM project_members pm2 WHERE pm2.project_id = p.id AND pm2.user_id = ?) AS my_project_role
         FROM projects p WHERE p.id = ? LIMIT 1`
      ).bind(user.id, projectId),
      c.env.DB.prepare(
        `SELECT pm.*, u.name AS user_name, u.job_title, u.general_responsibilities, u.avatar_color
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = ?
         ORDER BY CASE pm.project_role WHEN 'project_lead' THEN 0 ELSE 1 END, u.name ASC`
      ).bind(projectId),
      c.env.DB.prepare(
        `SELECT m.*, u.name AS calibrated_by_name
         FROM project_milestones m
         LEFT JOIN users u ON u.id = m.calibrated_by
         WHERE m.project_id = ?
         ORDER BY m.sort_order ASC, m.updated_at ASC`
      ).bind(projectId),
      c.env.DB.prepare(
        `SELECT d.*, u.name AS user_name, u.job_title AS user_job_title, ms.title AS milestone_title
         FROM member_deliverables d
         JOIN users u ON u.id = d.user_id
         LEFT JOIN project_milestones ms ON ms.id = d.milestone_id
         WHERE d.project_id = ?
         ORDER BY d.sort_order ASC, u.name ASC`
      ).bind(projectId),
      c.env.DB.prepare(
        `SELECT l.*, u.name AS user_name, ms.title AS milestone_title, d.title AS deliverable_title,
                dr.raw_content AS daily_raw_content, dr.version AS daily_version,
                wr.summary_content AS weekly_summary_content, wr.version AS weekly_version
         FROM project_progress_logs l
         JOIN users u ON u.id = l.user_id
         LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
         LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
         LEFT JOIN daily_reports dr ON l.source_type = 'daily' AND dr.id = l.source_report_id
         LEFT JOIN weekly_reports wr ON l.source_type = 'weekly' AND wr.id = l.source_report_id
         WHERE l.project_id = ?
         ORDER BY l.log_date DESC, l.created_at DESC
         LIMIT 100`
      ).bind(projectId),
      c.env.DB.prepare(
        `SELECT id, username, name, system_role, job_title, general_responsibilities, must_change_password, is_active, created_at
         FROM users WHERE is_active = 1 ORDER BY name ASC`
      ),
      memberReportsStmt,
    ]);

  const projRow = projRes.results?.[0] ?? null;
  if (!projRow) {
    return c.json({ error: "项目不存在" }, 404);
  }

  const myProjRole = projRow.my_project_role ? String(projRow.my_project_role) : null;
  if (user.systemRole !== "admin" && !myProjRole) {
    return c.json({ error: "无权查看该项目" }, 403);
  }

  const canManage = user.systemRole === "admin" || myProjRole === "project_lead";
  const projSummary = mapProjectSummary(projRow);
  const activeUsers = (activeUsersRes.results ?? []).map(mapUserRow);

  const members: ProjectMemberInfo[] = (membersRes.results ?? []).map((m) => ({
    id: String(m.id),
    projectId: String(m.project_id),
    userId: String(m.user_id),
    userName: String(m.user_name),
    jobTitle: String(m.job_title ?? ""),
    generalResponsibilities: String(m.general_responsibilities ?? ""),
    projectRole: (m.project_role as ProjectRole) ?? "member",
    projectResponsibilities: String(m.project_responsibilities),
    avatarColor: m.avatar_color ? String(m.avatar_color) : undefined,
    joinedAt: String(m.joined_at),
  }));

  const milestones: ProjectMilestone[] = (milestonesRes.results ?? []).map((m, idx, arr) => {
    const aiProg = Number(m.ai_progress ?? 0);
    const manualProg =
      m.manual_progress !== null && m.manual_progress !== undefined
        ? Number(m.manual_progress)
        : null;
    const status = (m.status as ProjectMilestone["status"]) ?? "pending";
    const dates = interpolateDeliverableDates(
      m.start_date ? String(m.start_date) : null,
      m.target_date ? String(m.target_date) : null,
      projSummary.startDate,
      projSummary.targetDate,
      projSummary.createdAt,
      idx,
      arr.length
    );
    return {
      id: String(m.id),
      projectId: String(m.project_id),
      title: String(m.title),
      acceptanceCriteria: String(m.acceptance_criteria ?? ""),
      startDate: dates.startDate,
      targetDate: dates.endDate,
      sortOrder: Number(m.sort_order ?? 0),
      status,
      aiProgress: aiProg,
      manualProgress: manualProg,
      effectiveProgress: computeEffectiveProgress(aiProg, manualProg, status),
      calibratedBy: m.calibrated_by ? String(m.calibrated_by) : null,
      calibratedByName: m.calibrated_by_name ? String(m.calibrated_by_name) : null,
      calibratedAt: m.calibrated_at ? String(m.calibrated_at) : null,
      latestSummary: String(m.latest_summary ?? ""),
      updatedAt: String(m.updated_at),
    };
  });

  const rawDels = deliverablesRes.results ?? [];
  const deliverables: MemberDeliverable[] = rawDels.map((d, idx) => {
    const aiProg = Number(d.ai_progress ?? 0);
    const manualProg =
      d.manual_progress !== null && d.manual_progress !== undefined
        ? Number(d.manual_progress)
        : null;
    const status = (d.status as MemberDeliverable["status"]) ?? "pending";
    const dates = interpolateDeliverableDates(
      d.start_date ? String(d.start_date) : null,
      d.end_date ? String(d.end_date) : null,
      projSummary.startDate,
      projSummary.targetDate,
      projSummary.createdAt,
      Number(d.sort_order ?? idx),
      rawDels.length
    );
    return {
      id: String(d.id),
      projectId: String(d.project_id),
      milestoneId: d.milestone_id ? String(d.milestone_id) : null,
      milestoneTitle: d.milestone_title ? String(d.milestone_title) : null,
      userId: String(d.user_id),
      userName: String(d.user_name),
      userJobTitle: String(d.user_job_title ?? ""),
      title: String(d.title),
      expectedOutcome: String(d.expected_outcome ?? ""),
      priority: (d.priority as MemberDeliverable["priority"]) ?? "P1",
      startDate: dates.startDate,
      endDate: dates.endDate,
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

  const progressLogs: ProjectProgressLog[] = (logsRes.results ?? []).map((l) => {
    const canSeeRaw = user.systemRole === "admin" || String(l.user_id) === user.id;
    const rawText = canSeeRaw
      ? (l.daily_raw_content as string | null) ??
        (l.weekly_summary_content as string | null) ??
        null
      : null;
    const ver =
      l.daily_version !== null && l.daily_version !== undefined
        ? Number(l.daily_version)
        : l.weekly_version !== null && l.weekly_version !== undefined
          ? Number(l.weekly_version)
          : null;
    return {
      id: String(l.id),
      sourceType: l.source_type as ProjectProgressLog["sourceType"],
      sourceLabel: l.source_label ? String(l.source_label) : null,
      meetingId: l.meeting_id ? String(l.meeting_id) : null,
      sourceReportId: l.source_report_id ? String(l.source_report_id) : null,
      userId: String(l.user_id),
      userName: String(l.user_name),
      logDate: String(l.log_date),
      projectId: String(l.project_id),
      projectName: String(projRow.name),
      milestoneId: l.milestone_id ? String(l.milestone_id) : null,
      milestoneTitle: l.milestone_title ? String(l.milestone_title) : null,
      deliverableId: l.deliverable_id ? String(l.deliverable_id) : null,
      deliverableTitle: l.deliverable_title ? String(l.deliverable_title) : null,
      extractedWork: String(l.extracted_work),
      impactNote: String(l.impact_note ?? ""),
      blockerNote: l.blocker_note ? String(l.blocker_note) : null,
      rawReportContent: rawText,
      reportVersion: ver,
      createdAt: String(l.created_at),
    };
  });

  const memberDailyReports = (memberReportsRes.results ?? []).map((row) =>
    serializeDailyReportRow(row, [], user.systemRole)
  );

  const pendingDraft = canManage
    ? safeJsonParse<DecomposedBaselineDraft | null>(
        projRow.ai_decompose_draft_json as string | null,
        null
      )
    : null;

  return c.json({
    today: getBeijingDateStr(),
    project: projSummary,
    canManage,
    pendingDraft,
    activeUsers,
    members,
    milestones,
    deliverables,
    progressLogs,
    memberDailyReports,
  });
});

// 轻量轮询拆解任务实时状态接口
projectRoutes.get("/:id/decompose-status", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canViewProject(c.env.DB, user, projectId))) {
    return c.json({ error: "无权查看" }, 403);
  }
  const row = await c.env.DB.prepare(
    `SELECT ai_decompose_status, ai_decompose_started_at, ai_decompose_finished_at, ai_decompose_error, ai_decompose_draft_json
     FROM projects WHERE id = ?`
  )
    .bind(projectId)
    .first<Record<string, unknown>>();
  if (!row) return c.json({ error: "项目不存在" }, 404);

  const dec = resolveDecomposeStatus(row);
  return c.json({
    status: dec.status,
    startedAt: row.ai_decompose_started_at ? String(row.ai_decompose_started_at) : null,
    finishedAt: row.ai_decompose_finished_at ? String(row.ai_decompose_finished_at) : null,
    error: dec.error,
    draft: safeJsonParse<DecomposedBaselineDraft | null>(
      row.ai_decompose_draft_json as string | null,
      null
    ),
  });
});

projectRoutes.post("/:id/dismiss-draft", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "无权操作" }, 403);
  }
  await c.env.DB.prepare(
    `UPDATE projects SET ai_decompose_status = 'idle', ai_decompose_draft_json = NULL, ai_decompose_error = NULL WHERE id = ?`
  )
    .bind(projectId)
    .run();
  return c.json({ ok: true });
});

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().min(4).max(2000).optional(),
  stage: z.string().trim().max(40).optional(),
  status: z.enum(["planning", "active", "paused", "completed"]).optional(),
  startDate: z.string().nullable().optional(),
  targetDate: z.string().nullable().optional(),
  healthStatus: z.enum(["on_track", "at_risk", "delayed"]).optional(),
});

projectRoutes.patch("/:id", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "仅管理员或本项目负责人可修改项目信息" }, 403);
  }

  const existing = await c.env.DB.prepare(`SELECT * FROM projects WHERE id = ?`)
    .bind(projectId)
    .first<Record<string, unknown>>();
  if (!existing) {
    return c.json({ error: "项目不存在" }, 404);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = UpdateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数校验未通过" }, 400);
  }

  const d = parsed.data;
  await c.env.DB.prepare(
    `UPDATE projects
     SET name = ?,
         description = ?,
         stage = ?,
         status = ?,
         start_date = ?,
         target_date = ?,
         health_status = ?,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      d.name ?? String(existing.name),
      d.description ?? String(existing.description),
      d.stage ?? String(existing.stage),
      d.status ?? String(existing.status),
      d.startDate !== undefined ? d.startDate || null : (existing.start_date ?? null),
      d.targetDate !== undefined ? d.targetDate || null : (existing.target_date ?? null),
      d.healthStatus ?? String(existing.health_status),
      getNowIso(),
      projectId
    )
    .run();

  return c.json({ ok: true });
});

const SyncMembersSchema = z.object({
  members: z.array(
    z.object({
      userId: z.string().min(1),
      projectRole: z.enum(["project_lead", "member"]).default("member"),
      projectResponsibilities: z.string().trim().min(1, "请填写每位项目成员在本项目中的职责"),
    })
  ),
});

projectRoutes.put("/:id/members", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "无权维护该项目成员" }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = SyncMembersSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "成员配置格式有误" }, 400);
  }

  const now = getNowIso();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`DELETE FROM project_members WHERE project_id = ?`).bind(projectId),
  ];

  const seen = new Set<string>();
  for (const m of parsed.data.members) {
    if (seen.has(m.userId)) continue;
    seen.add(m.userId);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO project_members (id, project_id, user_id, project_role, project_responsibilities, joined_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        projectId,
        m.userId,
        m.projectRole,
        m.projectResponsibilities,
        now
      )
    );
  }

  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

/**
 * 后台异步 AI 工作拆解引擎（离开页面不中断！）：
 * 1. 立即在数据库标记 ai_decompose_status = 'running' 并返回；
 * 2. 通过 Worker ctx.waitUntil 在边缘后台独立完成推理；
 * 3. 若项目原本无任何基线，直接自动落库生效（status = 'completed'）；
 *    若项目已有基线，将草案持久化存入 ai_decompose_draft_json（status = 'draft_ready'），供随时返回页面核对合并。
 */
projectRoutes.post("/:id/ai-decompose", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "仅管理员或本项目负责人可执行 AI 工作拆解" }, 403);
  }

  const project = await c.env.DB.prepare(`SELECT * FROM projects WHERE id = ?`)
    .bind(projectId)
    .first<Record<string, unknown>>();
  if (!project) {
    return c.json({ error: "项目不存在" }, 404);
  }

  const decState = resolveDecomposeStatus(project);
  if (decState.status === "running") {
    return c.json({
      status: "running",
      startedAt: project.ai_decompose_started_at,
      message: "AI 正在后台拆解中，请稍候",
    });
  }

  const membersRes = await c.env.DB.prepare(
    `SELECT pm.*, u.name AS user_name, u.job_title, u.general_responsibilities
     FROM project_members pm
     JOIN users u ON u.id = pm.user_id
     WHERE pm.project_id = ?`
  )
    .bind(projectId)
    .all<Record<string, unknown>>();

  const members = membersRes.results ?? [];
  if (members.length === 0) {
    return c.json({ error: "请先在项目中添加至少 1 名成员并填写其项目职责，再执行 AI 拆解" }, 400);
  }

  const startedAt = getNowIso();
  await c.env.DB.prepare(
    `UPDATE projects
     SET ai_decompose_status = 'running',
         ai_decompose_started_at = ?,
         ai_decompose_finished_at = NULL,
         ai_decompose_error = NULL
     WHERE id = ?`
  )
    .bind(startedAt, projectId)
    .run();

  const backgroundJob = async () => {
    try {
      const [msRes, delRes] = await Promise.all([
        c.env.DB.prepare(
          `SELECT id, title, start_date, target_date, status, ai_progress, manual_progress
           FROM project_milestones WHERE project_id = ? ORDER BY sort_order ASC`
        )
          .bind(projectId)
          .all<Record<string, unknown>>(),
        c.env.DB.prepare(
          `SELECT id, user_id, title, start_date, end_date, status, ai_progress, manual_progress
           FROM member_deliverables WHERE project_id = ? ORDER BY sort_order ASC`
        )
          .bind(projectId)
          .all<Record<string, unknown>>(),
      ]);

      const existingMs = msRes.results ?? [];
      const existingDels = delRes.results ?? [];

      const draft: DecomposedBaselineResult = await decomposeProjectBaseline({
        env: c.env,
        project: {
          name: String(project.name),
          description: String(project.description),
          stage: String(project.stage ?? ""),
          startDate: project.start_date
            ? String(project.start_date)
            : project.created_at
              ? String(project.created_at).slice(0, 10)
              : getBeijingDateStr(),
          targetDate: project.target_date ? String(project.target_date) : null,
        },
        members: members.map((m) => ({
          userId: String(m.user_id),
          userName: String(m.user_name),
          jobTitle: String(m.job_title ?? ""),
          generalResponsibilities: String(m.general_responsibilities ?? ""),
          projectRole: String(m.project_role),
          projectResponsibilities: String(m.project_responsibilities),
        })),
        existingMilestones: existingMs.map((m) => ({
          id: String(m.id),
          title: String(m.title),
          startDate: m.start_date ? String(m.start_date) : null,
          targetDate: m.target_date ? String(m.target_date) : null,
          status: String(m.status),
          effectiveProgress: computeEffectiveProgress(
            Number(m.ai_progress ?? 0),
            m.manual_progress as number | null,
            String(m.status)
          ),
        })),
        existingDeliverables: existingDels.map((d) => ({
          id: String(d.id),
          userId: String(d.user_id),
          title: String(d.title),
          startDate: d.start_date ? String(d.start_date) : null,
          endDate: d.end_date ? String(d.end_date) : null,
          status: String(d.status),
          effectiveProgress: computeEffectiveProgress(
            Number(d.ai_progress ?? 0),
            d.manual_progress as number | null,
            String(d.status)
          ),
        })),
      });

      const finishedAt = getNowIso();
      // 全新空项目直接落库生效，省去二次等待；已有基线的项目存入草案待人工核对合并
      if (existingMs.length === 0 && existingDels.length === 0) {
        await persistBaselineToDb({
          env: c.env,
          projectId,
          milestones: draft.milestones.map((m) => ({
            id: m.existingId ?? null,
            title: m.title,
            acceptanceCriteria: m.acceptanceCriteria ?? "",
            startDate: m.startDate ?? null,
            targetDate: m.targetDate ?? null,
          })),
          deliverables: draft.memberDeliverables.map((d) => ({
            id: d.existingId ?? null,
            userId: d.userId,
            milestoneIndex: d.milestoneIndex ?? 0,
            title: d.title,
            expectedOutcome: d.expectedOutcome ?? "",
            priority: d.priority ?? "P1",
            startDate: d.startDate ?? null,
            endDate: d.endDate ?? null,
          })),
        });
        await c.env.DB.prepare(
          `UPDATE projects SET ai_decompose_status = 'completed', ai_decompose_finished_at = ? WHERE id = ?`
        )
          .bind(finishedAt, projectId)
          .run();
      } else {
        await c.env.DB.prepare(
          `UPDATE projects
           SET ai_decompose_status = 'draft_ready',
               ai_decompose_finished_at = ?,
               ai_decompose_draft_json = ?,
               ai_decompose_error = NULL
           WHERE id = ?`
        )
          .bind(finishedAt, JSON.stringify(draft), projectId)
          .run();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI 拆解调用失败";
      await c.env.DB.prepare(
        `UPDATE projects
         SET ai_decompose_status = 'failed',
             ai_decompose_finished_at = ?,
             ai_decompose_error = ?
         WHERE id = ?`
      )
        .bind(getNowIso(), msg, projectId)
        .run();
    }
  };

  let scheduledInBg = false;
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === "function") {
      c.executionCtx.waitUntil(backgroundJob());
      scheduledInBg = true;
    }
  } catch {
    scheduledInBg = false;
  }

  if (!scheduledInBg) {
    await backgroundJob();
  }

  return c.json({
    status: "running",
    startedAt,
    async: scheduledInBg,
  });
});

const SaveBaselineSchema = z.object({
  milestones: z.array(
    z.object({
      id: z.string().nullable().optional(),
      title: z.string().trim().min(1, "里程碑标题不能为空"),
      acceptanceCriteria: z.string().trim().default(""),
      startDate: z.string().nullable().optional(),
      targetDate: z.string().nullable().optional(),
    })
  ),
  deliverables: z.array(
    z.object({
      id: z.string().nullable().optional(),
      userId: z.string().min(1),
      milestoneIndex: z.number().int().min(0).nullable().optional(),
      milestoneId: z.string().nullable().optional(),
      title: z.string().trim().min(1, "交付基线标题不能为空"),
      expectedOutcome: z.string().trim().default(""),
      priority: z.enum(["P0", "P1", "P2"]).default("P1"),
      startDate: z.string().nullable().optional(),
      endDate: z.string().nullable().optional(),
    })
  ),
});

projectRoutes.put("/:id/baseline", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "仅管理员或本项目负责人可保存项目基线" }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = SaveBaselineSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "基线数据格式错误" }, 400);
  }

  await persistBaselineToDb({
    env: c.env,
    projectId,
    milestones: parsed.data.milestones,
    deliverables: parsed.data.deliverables,
  });

  return c.json({ ok: true });
});

// 人工进度校准 + 甘特起止排期微调接口
const CalibrateSchema = z.object({
  targetType: z.enum(["milestone", "deliverable"]),
  targetId: z.string().min(1),
  manualProgress: z.number().int().min(0).max(100).nullable(),
  status: z.string().min(1),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  note: z.string().trim().max(300).optional(),
});

projectRoutes.patch("/:id/calibrate", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "仅管理员或本项目负责人可执行进度校准与排期调整" }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = CalibrateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "校准参数错误" }, 400);
  }

  const { targetType, targetId, manualProgress, status, startDate, endDate, note } = parsed.data;
  const now = getNowIso();
  const today = getBeijingDateStr();

  const effectiveManual = status === "verified_done" ? 100 : manualProgress;
  const stmts: D1PreparedStatement[] = [];

  if (targetType === "milestone") {
    const ms = await c.env.DB.prepare(
      `SELECT title, start_date, target_date FROM project_milestones WHERE id = ? AND project_id = ?`
    )
      .bind(targetId, projectId)
      .first<{ title: string; start_date: string | null; target_date: string | null }>();
    if (!ms) return c.json({ error: "里程碑不存在" }, 404);

    stmts.push(
      c.env.DB.prepare(
        `UPDATE project_milestones
         SET manual_progress = ?, status = ?, start_date = ?, target_date = ?, calibrated_by = ?, calibrated_at = ?, updated_at = ?
         WHERE id = ? AND project_id = ?`
      ).bind(
        effectiveManual,
        status,
        startDate !== undefined ? startDate : ms.start_date,
        endDate !== undefined ? endDate : ms.target_date,
        effectiveManual !== null ? user.id : null,
        effectiveManual !== null ? now : null,
        now,
        targetId,
        projectId
      )
    );

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO project_progress_logs
         (id, source_type, source_label, source_report_id, user_id, log_date, project_id, milestone_id, deliverable_id, extracted_work, impact_note, blocker_note, created_at)
         VALUES (?, 'manual_calibration', '人工校准', NULL, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`
      ).bind(
        crypto.randomUUID(),
        user.id,
        today,
        projectId,
        targetId,
        `校准阶段里程碑「${ms.title}」：状态 ${status}，核定完成度 ${effectiveManual !== null ? `${effectiveManual}%` : "恢复 AI 推算"}`,
        note || "负责人校准排期与进度",
        now
      )
    );
  } else {
    const del = await c.env.DB.prepare(
      `SELECT title, milestone_id, start_date, end_date FROM member_deliverables WHERE id = ? AND project_id = ?`
    )
      .bind(targetId, projectId)
      .first<{
        title: string;
        milestone_id: string | null;
        start_date: string | null;
        end_date: string | null;
      }>();
    if (!del) return c.json({ error: "交付基线项不存在" }, 404);

    stmts.push(
      c.env.DB.prepare(
        `UPDATE member_deliverables
         SET manual_progress = ?, status = ?, start_date = ?, end_date = ?, calibrated_by = ?, calibrated_at = ?, updated_at = ?
         WHERE id = ? AND project_id = ?`
      ).bind(
        effectiveManual,
        status,
        startDate !== undefined ? startDate : del.start_date,
        endDate !== undefined ? endDate : del.end_date,
        effectiveManual !== null ? user.id : null,
        effectiveManual !== null ? now : null,
        now,
        targetId,
        projectId
      )
    );

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO project_progress_logs
         (id, source_type, source_label, source_report_id, user_id, log_date, project_id, milestone_id, deliverable_id, extracted_work, impact_note, blocker_note, created_at)
         VALUES (?, 'manual_calibration', '人工校准', NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      ).bind(
        crypto.randomUUID(),
        user.id,
        today,
        projectId,
        del.milestone_id,
        targetId,
        `校准交付项「${del.title}」：状态 ${status}，核定完成度 ${effectiveManual !== null ? `${effectiveManual}%` : "恢复 AI 推算"}`,
        note || "负责人校准排期与进度",
        now
      )
    );
  }

  await c.env.DB.batch(stmts);
  await refreshProjectProgressAndAssessment(c.env, projectId, false);

  return c.json({ ok: true });
});

projectRoutes.post("/:id/refresh-assessment", async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  if (!(await canManageProject(c.env.DB, user, projectId))) {
    return c.json({ error: "无权刷新该项目评估" }, 403);
  }
  await refreshProjectProgressAndAssessment(c.env, projectId, true);
  return c.json({ ok: true });
});
