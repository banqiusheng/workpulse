import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context, Next } from "hono";
import type { SystemRole, UserPublic } from "../shared/types";
import { getNowIso } from "./utils";

export interface WorkerEnv {
  DB: D1Database;
  LLM_API_KEY?: string;
  APP_SECRET?: string;
}

export interface AuthVariables {
  user: UserPublic;
}

export type AppContext = Context<{ Bindings: WorkerEnv; Variables: AuthVariables }>;

const SESSION_COOKIE_NAME = "wr_session";
const SESSION_TTL_DAYS = 30;
const PBKDF2_ITERATIONS = 100_000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuf = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(hashBuf));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    expected.length * 8
  );
  return constantTimeEqual(new Uint8Array(derivedBits), expected);
}

export async function createSession(c: AppContext, userId: string): Promise<void> {
  const rawTokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = bytesToHex(rawTokenBytes);
  const sessionId = await sha256Hex(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 86400 * 1000);

  await c.env.DB.prepare(
    `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  )
    .bind(sessionId, userId, expires.toISOString(), now.toISOString())
    .run();

  const isSecure = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecure,
    path: "/",
    maxAge: SESSION_TTL_DAYS * 86400,
  });
}

export async function destroySession(c: AppContext): Promise<void> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (rawToken) {
    const sessionId = await sha256Hex(rawToken);
    await c.env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(sessionId).run();
  }
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
}

export function mapUserRow(row: Record<string, unknown>): UserPublic {
  return {
    id: String(row.id),
    username: String(row.username),
    name: String(row.name),
    systemRole: (row.system_role as SystemRole) ?? "member",
    jobTitle: String(row.job_title ?? ""),
    generalResponsibilities: String(row.general_responsibilities ?? ""),
    phone: String(row.phone ?? ""),
    meetingAliases: String(row.meeting_aliases ?? ""),
    feishuOpenId: String(row.feishu_open_id ?? ""),
    wecomUserId: String(row.wecom_user_id ?? ""),
    dingtalkUserId: String(row.dingtalk_user_id ?? ""),
    mustChangePassword: Number(row.must_change_password ?? 0) === 1,
    isActive: Number(row.is_active ?? 1) === 1,
    avatarColor: row.avatar_color ? String(row.avatar_color) : "",
    createdAt: String(row.created_at),
  };
}

export async function getAuthenticatedUser(c: AppContext): Promise<UserPublic | null> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  const sessionId = await sha256Hex(rawToken);
  const nowIso = getNowIso();
  const row = await c.env.DB.prepare(
    `SELECT u.*
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ? AND u.is_active = 1`
  )
    .bind(sessionId, nowIso)
    .first<Record<string, unknown>>();

  if (!row) return null;
  return mapUserRow(row);
}

export async function requireAuth(c: AppContext, next: Next) {
  const user = await getAuthenticatedUser(c);
  if (!user) {
    return c.json({ error: "登录态已失效，请重新登录" }, 401);
  }
  c.set("user", user);
  await next();
}

export async function requireAdmin(c: AppContext, next: Next) {
  const user = c.get("user");
  if (!user || user.systemRole !== "admin") {
    return c.json({ error: "仅管理员可执行此操作" }, 403);
  }
  await next();
}

export async function getProjectMembershipRole(
  db: D1Database,
  projectId: string,
  userId: string
): Promise<"project_lead" | "member" | null> {
  const row = await db
    .prepare(`SELECT project_role FROM project_members WHERE project_id = ? AND user_id = ?`)
    .bind(projectId, userId)
    .first<{ project_role: "project_lead" | "member" }>();
  return row?.project_role ?? null;
}

export async function canManageProject(
  db: D1Database,
  user: UserPublic,
  projectId: string
): Promise<boolean> {
  if (user.systemRole === "admin") return true;
  const role = await getProjectMembershipRole(db, projectId, user.id);
  return role === "project_lead";
}

export async function canViewProject(
  db: D1Database,
  user: UserPublic,
  projectId: string
): Promise<boolean> {
  if (user.systemRole === "admin") return true;
  const role = await getProjectMembershipRole(db, projectId, user.id);
  return role !== null;
}
