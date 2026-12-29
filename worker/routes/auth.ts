import { Hono } from "hono";
import { z } from "zod";
import {
  createSession,
  destroySession,
  getAuthenticatedUser,
  hashPassword,
  mapUserRow,
  requireAuth,
  verifyPassword,
  type AuthVariables,
  type WorkerEnv,
} from "../auth";
import { getNowIso } from "../utils";

export const authRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

authRoutes.get("/status", async (c) => {
  const countRow = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{
    cnt: number;
  }>();
  const initialized = Number(countRow?.cnt ?? 0) > 0;
  const user = initialized ? await getAuthenticatedUser(c) : null;
  return c.json({ initialized, user });
});

const SetupSchema = z.object({
  username: z.string().trim().min(2, "登录账号至少 2 个字符").max(40),
  name: z.string().trim().min(1, "请输入管理员姓名").max(40),
  password: z.string().min(6, "初始密码至少 6 位").max(100),
  jobTitle: z.string().trim().max(60).default("创始人 / 负责人"),
  generalResponsibilities: z
    .string()
    .trim()
    .max(500)
    .default("负责公司整体业务方向、项目优先级决策与团队统筹协调"),
});

authRoutes.post("/setup", async (c) => {
  const countRow = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{
    cnt: number;
  }>();
  if (Number(countRow?.cnt ?? 0) > 0) {
    return c.json({ error: "系统已完成初始化，请直接登录" }, 400);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = SetupSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数校验失败" }, 400);
  }

  const { username, name, password, jobTitle, generalResponsibilities } = parsed.data;
  const id = crypto.randomUUID();
  const now = getNowIso();
  const pwdHash = await hashPassword(password);

  await c.env.DB.prepare(
    `INSERT INTO users
     (id, username, name, password_hash, must_change_password, system_role, job_title, general_responsibilities, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, 'admin', ?, ?, 1, ?, ?)`
  )
    .bind(id, username.toLowerCase(), name, pwdHash, jobTitle, generalResponsibilities, now, now)
    .run();

  await createSession(c, id);
  const row = await c.env.DB.prepare(`SELECT * FROM users WHERE id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();

  return c.json({ user: row ? mapUserRow(row) : null });
});

const LoginSchema = z.object({
  username: z.string().trim().min(1, "请输入登录账号"),
  password: z.string().min(1, "请输入密码"),
});

authRoutes.post("/login", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "请输入账号和密码" }, 400);
  }

  const row = await c.env.DB.prepare(`SELECT * FROM users WHERE LOWER(username) = LOWER(?)`)
    .bind(parsed.data.username)
    .first<Record<string, unknown>>();

  if (!row) {
    return c.json({ error: "账号或密码不正确" }, 401);
  }
  if (Number(row.is_active) !== 1) {
    return c.json({ error: "该账号已停用，请联系管理员" }, 403);
  }

  const valid = await verifyPassword(parsed.data.password, String(row.password_hash));
  if (!valid) {
    return c.json({ error: "账号或密码不正确" }, 401);
  }

  await createSession(c, String(row.id));
  return c.json({ user: mapUserRow(row) });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码"),
  newPassword: z.string().min(6, "新密码至少 6 位").max(100),
});

authRoutes.post("/change-password", requireAuth, async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const parsed = ChangePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "参数有误" }, 400);
  }

  const row = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .bind(user.id)
    .first<{ password_hash: string }>();

  if (!row || !(await verifyPassword(parsed.data.currentPassword, row.password_hash))) {
    return c.json({ error: "当前密码验证未通过" }, 400);
  }

  const nextHash = await hashPassword(parsed.data.newPassword);
  await c.env.DB.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`
  )
    .bind(nextHash, getNowIso(), user.id)
    .run();

  return c.json({ ok: true });
});
