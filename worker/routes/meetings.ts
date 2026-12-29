import { Hono } from "hono";
import { z } from "zod";
import {
  canManageProject,
  requireAdmin,
  requireAuth,
  type AuthVariables,
  type WorkerEnv,
} from "../auth";
import { getBeijingDateStr, getNowIso, safeJsonParse } from "../utils";
import {
  addDaysYmd,
  ingestAndMergeMeeting,
  refreshProjectProgressAndAssessment,
} from "../ai/pipelines";
import type {
  MeetingActionItemView,
  MeetingParsedSummary,
  MeetingPlatform,
  MeetingRecordView,
} from "../../shared/types";

export const meetingRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

function mapActionRow(r: Record<string, unknown>): MeetingActionItemView {
  const pid = r.project_id ? String(r.project_id) : null;
  const uid = r.owner_user_id ? String(r.owner_user_id) : null;
  const due = r.due_date ? String(r.due_date) : null;
  const title = String(r.title ?? "");
  return {
    id: String(r.id),
    meetingId: String(r.meeting_id),
    meetingTitle: r.meeting_title ? String(r.meeting_title) : undefined,
    meetingDate: r.meeting_date ? String(r.meeting_date) : undefined,
    meetingUrl: r.meeting_url ? String(r.meeting_url) : null,
    projectId: pid,
    projectName: r.project_name ? String(r.project_name) : null,
    ownerUserId: uid,
    ownerUserName: r.owner_user_name ? String(r.owner_user_name) : null,
    ownerRawName: String(r.owner_raw_name ?? ""),
    title,
    expectedOutcome: String(r.expected_outcome ?? ""),
    priority: (r.priority as MeetingActionItemView["priority"]) ?? "P1",
    startDate: r.start_date ? String(r.start_date) : null,
    dueDate: due,
    originalQuote: String(r.original_quote ?? ""),
    status: (r.status as MeetingActionItemView["status"]) ?? "pending_confirm",
    linkedDeliverableId: r.linked_deliverable_id ? String(r.linked_deliverable_id) : null,
    hasCompleteThreeElements: Boolean(pid && uid && due && title.trim()),
    createdAt: String(r.created_at),
  };
}

function mapMeetingRow(
  r: Record<string, unknown>,
  actions: MeetingActionItemView[]
): MeetingRecordView {
  return {
    id: String(r.id),
    platform: (r.platform as MeetingPlatform) ?? "manual",
    title: String(r.title),
    meetingDate: String(r.meeting_date),
    externalUrl: r.external_url ? String(r.external_url) : null,
    rawTranscript: String(r.raw_transcript),
    aiSummary: safeJsonParse<MeetingParsedSummary | null>(
      r.ai_summary_json as string | null,
      null
    ),
    actionItems: actions,
    syncedProjectCount: Number(r.synced_project_count ?? 0),
    createdByName: r.created_by_name ? String(r.created_by_name) : null,
    createdAt: String(r.created_at),
  };
}

async function getOrCreateMeetingIngestToken(db: D1Database): Promise<string> {
  const row = await db
    .prepare(`SELECT value_json FROM system_settings WHERE key = 'meeting_ingest_token'`)
    .first<{ value_json: string }>();
  const existing = safeJsonParse<{ token?: string }>(row?.value_json, {});
  if (existing.token) return existing.token;

  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const token =
    "mtg_" +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  await db
    .prepare(
      `INSERT INTO system_settings (key, value_json, updated_at)
       VALUES ('meeting_ingest_token', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .bind(JSON.stringify({ token }), getNowIso())
    .run();
  return token;
}

const IngestMeetingSchema = z.object({
  platform: z.enum(["feishu", "dingtalk", "wechat_tencent", "manual"]).default("feishu"),
  title: z.string().trim().min(2, "请输入会议主题").max(160),
  meetingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  externalUrl: z.string().trim().max(500).nullable().optional(),
  rawTranscript: z
    .string()
    .trim()
    .min(10, "请粘贴会议纪要或逐字稿内容（至少 10 个字）")
    .max(60000),
});

// 1. 外部钉钉 / 飞书 / 腾讯会议自动化 Webhook 接入端点（校验 X-Meeting-Token）
export const externalMeetingWebhookRoutes = new Hono<{ Bindings: WorkerEnv }>();

externalMeetingWebhookRoutes.post("/ingest", async (c) => {
  const headerToken =
    c.req.header("X-Meeting-Token") ||
    c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ||
    c.req.query("token") ||
    "";
  const expectedToken = await getOrCreateMeetingIngestToken(c.env.DB);
  if (!headerToken || headerToken !== expectedToken) {
    return c.json({ error: "无效的会议接入密钥 (X-Meeting-Token)" }, 401);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = IngestMeetingSchema.safeParse({
    platform: body.platform ?? "feishu",
    title: body.title ?? body.topic ?? "外部自动同步会议",
    meetingDate: body.meetingDate ?? getBeijingDateStr(),
    externalUrl: body.externalUrl ?? body.url ?? null,
    rawTranscript: body.rawTranscript ?? body.transcript ?? body.summary ?? "",
  });

  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "会议推送参数有误" }, 400);
  }

  try {
    const result = await ingestAndMergeMeeting({
      env: c.env,
      platform: parsed.data.platform,
      title: parsed.data.title,
      meetingDate: parsed.data.meetingDate ?? getBeijingDateStr(),
      externalUrl: parsed.data.externalUrl ?? null,
      rawTranscript: parsed.data.rawTranscript,
      createdByUserId: null,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "会议内容识别归并失败";
    return c.json({ error: msg }, 502);
  }
});

// 2. 系统内会议识别与「三要素落实上甘特图」派单中心接口
meetingRoutes.use("*", requireAuth);

meetingRoutes.get("/", async (c) => {
  const user = c.get("user");
  const [meetingsRes, actionsRes, projectsRes, usersRes] =
    await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(
        `SELECT m.*, u.name AS created_by_name
         FROM meeting_records m
         LEFT JOIN users u ON u.id = m.created_by
         ORDER BY m.meeting_date DESC, m.created_at DESC
         LIMIT 30`
      ),
      c.env.DB.prepare(
        `SELECT a.*, m.title AS meeting_title, m.meeting_date, m.external_url AS meeting_url,
                p.name AS project_name, u.name AS owner_user_name
         FROM meeting_action_items a
         JOIN meeting_records m ON m.id = a.meeting_id
         LEFT JOIN projects p ON p.id = a.project_id
         LEFT JOIN users u ON u.id = a.owner_user_id
         ORDER BY CASE a.status WHEN 'pending_confirm' THEN 0 ELSE 1 END, a.created_at DESC
         LIMIT 120`
      ),
      c.env.DB.prepare(
        `SELECT id, name, code FROM projects WHERE status IN ('planning', 'active') ORDER BY updated_at DESC`
      ),
      c.env.DB.prepare(
        `SELECT id, name, job_title FROM users WHERE is_active = 1 ORDER BY name ASC`
      ),
    ]);

  const allActions = (actionsRes.results ?? []).map(mapActionRow);
  const actionsByMtg = new Map<string, MeetingActionItemView[]>();
  for (const act of allActions) {
    const list = actionsByMtg.get(act.meetingId) ?? [];
    list.push(act);
    actionsByMtg.set(act.meetingId, list);
  }

  const ingestToken =
    user.systemRole === "admin" ? await getOrCreateMeetingIngestToken(c.env.DB) : undefined;

  return c.json({
    meetings: (meetingsRes.results ?? []).map((r) =>
      mapMeetingRow(r, actionsByMtg.get(String(r.id)) ?? [])
    ),
    pendingActions: allActions.filter((a) => a.status === "pending_confirm"),
    projectOptions: projectsRes.results ?? [],
    userOptions: usersRes.results ?? [],
    ingestToken,
  });
});

meetingRoutes.post("/ingest", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const parsed = IngestMeetingSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "请完善会议主题与内容" }, 400);
  }

  try {
    const result = await ingestAndMergeMeeting({
      env: c.env,
      platform: parsed.data.platform,
      title: parsed.data.title,
      meetingDate: parsed.data.meetingDate ?? getBeijingDateStr(),
      externalUrl: parsed.data.externalUrl ?? null,
      rawTranscript: parsed.data.rawTranscript,
      createdByUserId: user.id,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "AI 识别会议失败";
    return c.json({ error: msg }, 502);
  }
});

// 三要素核验并将会议待办正式立项写入「人物甘特看板」！
const PromoteActionSchema = z.object({
  projectId: z.string().min(1, "请选择归属项目"),
  ownerUserId: z.string().min(1, "请指定唯一责任人"),
  title: z.string().trim().min(1, "请填写具体交付事项"),
  expectedOutcome: z.string().trim().default(""),
  priority: z.enum(["P0", "P1", "P2"]).default("P1"),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "请设置明确的截止日期"),
});

meetingRoutes.post("/actions/:actionId/promote", async (c) => {
  const user = c.get("user");
  const actionId = c.req.param("actionId");

  const actRow = await c.env.DB.prepare(
    `SELECT a.*, m.title AS meeting_title, m.meeting_date, m.external_url AS meeting_url
     FROM meeting_action_items a
     JOIN meeting_records m ON m.id = a.meeting_id
     WHERE a.id = ?`
  )
    .bind(actionId)
    .first<Record<string, unknown>>();

  if (!actRow) return c.json({ error: "会议待办项不存在" }, 404);
  if (String(actRow.status) === "promoted_to_gantt") {
    return c.json({ error: "该会议决议已立项至甘特看板，无需重复下发" }, 400);
  }

  const body = await c.req.json().catch(() => ({}));
  const mergedInput = {
    projectId: body.projectId ?? actRow.project_id ?? "",
    ownerUserId: body.ownerUserId ?? actRow.owner_user_id ?? "",
    title: body.title ?? actRow.title ?? "",
    expectedOutcome: body.expectedOutcome ?? actRow.expected_outcome ?? "",
    priority: body.priority ?? actRow.priority ?? "P1",
    startDate: body.startDate || actRow.start_date || actRow.meeting_date || getBeijingDateStr(),
    dueDate:
      body.dueDate ||
      actRow.due_date ||
      addDaysYmd(String(actRow.meeting_date || getBeijingDateStr()), 3),
  };

  const parsed = PromoteActionSchema.safeParse(mergedInput);
  if (!parsed.success) {
    return c.json(
      {
        error: `落实到甘特看板前须补齐三要素：${parsed.error.issues[0]?.message ?? "参数缺失"}`,
      },
      400
    );
  }

  const d = parsed.data;
  if (!(await canManageProject(c.env.DB, user, d.projectId))) {
    return c.json({ error: "仅管理员或该项目的负责人可将会议决议派单入项" }, 403);
  }

  const now = getNowIso();
  const deliverableId = crypto.randomUUID();

  // 自动确保责任人已在该项目的成员列表中，避免甘特泳道与日报右侧漏展示
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO project_members (id, project_id, user_id, project_role, project_responsibilities, joined_at)
       VALUES (?, ?, ?, 'member', '承接并推进会议拍板决议事项', ?)`
    ).bind(crypto.randomUUID(), d.projectId, d.ownerUserId, now),
    c.env.DB.prepare(
      `INSERT INTO member_deliverables
       (id, project_id, milestone_id, user_id, title, expected_outcome, priority, start_date, end_date, status, ai_progress, latest_progress_note, source_meeting_id, source_meeting_title, source_quote, source_url, sort_order, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?, 99, ?)`
    ).bind(
      deliverableId,
      d.projectId,
      d.ownerUserId,
      d.title,
      d.expectedOutcome,
      d.priority,
      d.startDate ?? getBeijingDateStr(),
      d.dueDate,
      `[会议立项] 源自《${String(actRow.meeting_title)}》，截止 ${d.dueDate}`,
      String(actRow.meeting_id),
      String(actRow.meeting_title),
      String(actRow.original_quote ?? ""),
      actRow.meeting_url ? String(actRow.meeting_url) : null,
      now
    ),
    c.env.DB.prepare(
      `UPDATE meeting_action_items
       SET project_id = ?, owner_user_id = ?, title = ?, expected_outcome = ?, priority = ?, start_date = ?, due_date = ?, status = 'promoted_to_gantt', linked_deliverable_id = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      d.projectId,
      d.ownerUserId,
      d.title,
      d.expectedOutcome,
      d.priority,
      d.startDate ?? getBeijingDateStr(),
      d.dueDate,
      deliverableId,
      now,
      actionId
    ),
    c.env.DB.prepare(
      `INSERT INTO project_progress_logs
       (id, source_type, source_label, meeting_id, source_report_id, user_id, log_date, project_id, milestone_id, deliverable_id, extracted_work, impact_note, blocker_note, created_at)
       VALUES (?, 'weekly', '会议派单立项', ?, NULL, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`
    ).bind(
      crypto.randomUUID(),
      String(actRow.meeting_id),
      d.ownerUserId,
      getBeijingDateStr(),
      d.projectId,
      deliverableId,
      `会议决议正式落实到人：《${String(actRow.meeting_title)}》→「${d.title}」（截止 ${d.dueDate}）`,
      String(actRow.original_quote || d.expectedOutcome || "已进入人物甘特看板追踪与日报盯防"),
      now
    ),
  ];

  await c.env.DB.batch(stmts);
  await refreshProjectProgressAndAssessment(c.env, d.projectId, false);

  return c.json({ ok: true, deliverableId });
});

meetingRoutes.patch("/actions/:actionId/dismiss", async (c) => {
  const user = c.get("user");
  if (user.systemRole !== "admin") {
    return c.json({ error: "仅管理员可忽略会议待办" }, 403);
  }
  const actionId = c.req.param("actionId");
  await c.env.DB.prepare(
    `UPDATE meeting_action_items SET status = 'dismissed', updated_at = ? WHERE id = ?`
  )
    .bind(getNowIso(), actionId)
    .run();
  return c.json({ ok: true });
});

meetingRoutes.post("/rotate-token", requireAdmin, async (c) => {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const token =
    "mtg_" +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  await c.env.DB.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES ('meeting_ingest_token', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify({ token }), getNowIso())
    .run();
  return c.json({ ingestToken: token });
});
