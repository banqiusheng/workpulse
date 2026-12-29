import { Hono } from "hono";
import { z } from "zod";
import {
  hashPassword,
  mapUserRow,
  requireAdmin,
  requireAuth,
  type AuthVariables,
  type WorkerEnv,
} from "../auth";
import { getNowIso } from "../utils";

export const userRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

userRoutes.use("*", requireAuth);

userRoutes.get("/", async (c) => {
  const viewer = c.get("user");
  if (viewer.systemRole === "admin") {
    const res = await c.env.DB.prepare(
      `SELECT u.*,
              (SELECT COUNT(*) FROM project_members pm
               JOIN projects p ON p.id = pm.project_id
               WHERE pm.user_id = u.id AND p.status IN ('planning', 'active')) AS active_project_count
       FROM users u
       ORDER BY u.is_active DESC, u.system_role ASC, u.created_at ASC`
    ).all<Record<string, unknown>>();

    const users = (res.results ?? []).map((r) => ({
      ...mapUserRow(r),
      activeProjectCount: Number(r.active_project_count ?? 0),
    }));
    return c.json({ users });
  }

  const res = await c.env.DB.prepare(
    `SELECT id, username, name, system_role, job_title, general_responsibilities, must_change_password, is_active, avatar_color, created_at
     FROM users WHERE is_active = 1 ORDER BY name ASC`
  ).all<Record<string, unknown>>();

  return c.json({
    users: (res.results ?? []).map(mapUserRow),
  });
});

const CreateUserSchema = z.object({
  username: z.string().trim().min(2, "登录账号至少 2 个字符").max(40),
  name: z.string().trim().min(1, "请输入姓名").max(40),
  initialPassword: z.string().min(6, "初始密码至少 6 位").max(100),
  systemRole: z.enum(["admin", "member"]).default("member"),
  jobTitle: z.string().trim().min(1, "请填写岗位名称").max(60),
  generalResponsibilities: z.string().trim().min(1, "请填写该成员的常态职责描述").max(800),
  phone: z.string().trim().max(30).default(""),
  meetingAliases: z.string().trim().max(200).default(""),
  feishuOpenId: z.string().trim().max(80).default(""),
  wecomUserId: z.string().trim().max(80).default(""),
  dingtalkUserId: z.string().trim().max(80).default(""),
});

userRoutes.post("/", requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = CreateUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数校验未通过" }, 400);
  }

  const d = parsed.data;
  const existing = await c.env.DB.prepare(
    `SELECT id FROM users WHERE LOWER(username) = LOWER(?)`
  )
    .bind(d.username)
    .first();

  if (existing) {
    return c.json({ error: `登录账号「${d.username}」已存在，请换一个账号` }, 409);
  }

  const id = crypto.randomUUID();
  const now = getNowIso();
  const pwdHash = await hashPassword(d.initialPassword);
  const autoPhone = d.phone || (/^1\d{10}$/.test(d.username) ? d.username : "");

  await c.env.DB.prepare(
    `INSERT INTO users
     (id, username, name, password_hash, must_change_password, system_role, job_title, general_responsibilities, phone, meeting_aliases, feishu_open_id, wecom_user_id, dingtalk_user_id, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  )
    .bind(
      id,
      d.username.toLowerCase(),
      d.name,
      pwdHash,
      d.systemRole,
      d.jobTitle,
      d.generalResponsibilities,
      autoPhone,
      d.meetingAliases,
      d.feishuOpenId,
      d.wecomUserId,
      d.dingtalkUserId,
      now,
      now
    )
    .run();

  const row = await c.env.DB.prepare(`SELECT * FROM users WHERE id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();

  return c.json({ user: row ? mapUserRow(row) : null }, 201);
});

const UpdateUserSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  systemRole: z.enum(["admin", "member"]).optional(),
  jobTitle: z.string().trim().max(60).optional(),
  generalResponsibilities: z.string().trim().max(800).optional(),
  phone: z.string().trim().max(30).optional(),
  meetingAliases: z.string().trim().max(200).optional(),
  feishuOpenId: z.string().trim().max(80).optional(),
  wecomUserId: z.string().trim().max(80).optional(),
  dingtalkUserId: z.string().trim().max(80).optional(),
  isActive: z.boolean().optional(),
});

userRoutes.patch("/:id", requireAdmin, async (c) => {
  const targetId = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const parsed = UpdateUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数校验未通过" }, 400);
  }

  const existing = await c.env.DB.prepare(`SELECT * FROM users WHERE id = ?`)
    .bind(targetId)
    .first<Record<string, unknown>>();
  if (!existing) {
    return c.json({ error: "未找到该成员" }, 404);
  }

  const nextRole = parsed.data.systemRole ?? String(existing.system_role);
  const nextActive =
    parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : Number(existing.is_active);

  if (String(existing.system_role) === "admin" && (nextRole !== "admin" || nextActive === 0)) {
    const adminCnt = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM users WHERE system_role = 'admin' AND is_active = 1 AND id != ?`
    )
      .bind(targetId)
      .first<{ cnt: number }>();
    if (Number(adminCnt?.cnt ?? 0) === 0) {
      return c.json({ error: "系统至少需保留一名启用中的管理员账号" }, 400);
    }
  }

  const now = getNowIso();
  await c.env.DB.prepare(
    `UPDATE users
     SET name = ?,
         system_role = ?,
         job_title = ?,
         general_responsibilities = ?,
         phone = ?,
         meeting_aliases = ?,
         feishu_open_id = ?,
         wecom_user_id = ?,
         dingtalk_user_id = ?,
         is_active = ?,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      parsed.data.name ?? String(existing.name),
      nextRole,
      parsed.data.jobTitle ?? String(existing.job_title),
      parsed.data.generalResponsibilities ?? String(existing.general_responsibilities),
      parsed.data.phone ?? String(existing.phone ?? ""),
      parsed.data.meetingAliases ?? String(existing.meeting_aliases ?? ""),
      parsed.data.feishuOpenId ?? String(existing.feishu_open_id ?? ""),
      parsed.data.wecomUserId ?? String(existing.wecom_user_id ?? ""),
      parsed.data.dingtalkUserId ?? String(existing.dingtalk_user_id ?? ""),
      nextActive,
      now,
      targetId
    )
    .run();

  if (nextActive === 0) {
    await c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(targetId).run();
  }

  const updated = await c.env.DB.prepare(`SELECT * FROM users WHERE id = ?`)
    .bind(targetId)
    .first<Record<string, unknown>>();

  return c.json({ user: updated ? mapUserRow(updated) : null });
});

userRoutes.post("/:id/reset-password", requireAdmin, async (c) => {
  const targetId = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const schema = z.object({ newPassword: z.string().min(6, "重置密码至少 6 位").max(100) });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "密码长度不符合要求" }, 400);
  }

  const existing = await c.env.DB.prepare(`SELECT id FROM users WHERE id = ?`).bind(targetId).first();
  if (!existing) {
    return c.json({ error: "成员不存在" }, 404);
  }

  const nextHash = await hashPassword(parsed.data.newPassword);
  await c.env.DB.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`
  )
    .bind(nextHash, getNowIso(), targetId)
    .run();

  return c.json({ ok: true });
});
