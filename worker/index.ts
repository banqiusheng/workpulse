import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { mapUserRow, sha256Hex, type AuthVariables, type WorkerEnv } from "./auth";
import { getNowIso } from "./utils";
import { authRoutes } from "./routes/auth";
import { userRoutes } from "./routes/users";
import { projectRoutes } from "./routes/projects";
import {
  buildDailyOverviewPayload,
  buildWorkspacePayload,
  reportRoutes,
} from "./routes/reports";
import { dashboardRoutes, settingsRoutes } from "./routes/dashboard";
import { growthRoutes } from "./routes/growth";
import { externalMeetingWebhookRoutes, meetingRoutes } from "./routes/meetings";
import { checkinRoutes } from "./routes/checkin";
import {
  broadcastCheckinFormToEnabledPlatforms,
  loadIntegrationsConfig,
  platformIntegrationRoutes,
} from "./integrations/hub";
import { buildAndSendReportNotification, loadWebhookSettings } from "./webhooks";

export const app = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      level: "error",
      path: c.req.path,
      method: c.req.method,
      message: err.message,
    })
  );
  return c.json({ error: "服务器内部处理异常，请稍后重试" }, 500);
});

app.get("/api/health", (c) =>
  c.json({ ok: true, service: "workpulse", version: "3.0-open-toolkit" })
);

app.get("/api/bootstrap", async (c) => {
  const t0 = Date.now();
  const origin = new URL(c.req.url).origin;
  const rawToken = getCookie(c, "wr_session");
  if (!rawToken) {
    const [cntRes, intg] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{ cnt: number }>(),
      loadIntegrationsConfig(c.env.DB),
    ]);
    c.header("Server-Timing", `boot;dur=${Date.now() - t0}`);
    return c.json({
      initialized: Number(cntRes?.cnt ?? 0) > 0,
      brand: intg.publicView.brand,
      origin,
      user: null,
      workspace: null,
    });
  }

  const sessionId = await sha256Hex(rawToken);
  const nowIso = getNowIso();
  const [cntRes, sessRes, intgRes] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`),
    c.env.DB.prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.expires_at > ? AND u.is_active = 1 LIMIT 1`
    ).bind(sessionId, nowIso),
    c.env.DB.prepare(
      `SELECT value_json FROM system_settings WHERE key = 'im_integrations_config' LIMIT 1`
    ),
  ]);

  const initialized = Number(cntRes.results?.[0]?.cnt ?? 0) > 0;
  let brand = {
    brandName: "脉搏工坊",
    brandSubtitle: "项目甘特 · 每日梳理 · 成长画像",
    publicBaseUrl: "",
  };
  try {
    const rawIntg = intgRes.results?.[0]?.value_json as string | undefined;
    if (rawIntg) {
      const parsed = JSON.parse(rawIntg);
      if (parsed.brand) brand = { ...brand, ...parsed.brand };
    }
  } catch {
    // default brand
  }

  const userRow = sessRes.results?.[0] ?? null;
  if (!userRow) {
    c.header("Server-Timing", `boot;dur=${Date.now() - t0}`);
    return c.json({ initialized, brand, origin, user: null, workspace: null });
  }

  const user = mapUserRow(userRow);
  const [workspace, overview] = await Promise.all([
    buildWorkspacePayload(c.env.DB, user),
    buildDailyOverviewPayload(c.env.DB, user),
  ]);
  c.header("Server-Timing", `boot;dur=${Date.now() - t0}`);
  return c.json({ initialized, brand, origin, user, workspace, overview });
});

app.route("/api/auth", authRoutes);
app.route("/api/users", userRoutes);
app.route("/api/projects", projectRoutes);
app.route("/api/reports", reportRoutes);
app.route("/api/dashboard", dashboardRoutes);
app.route("/api/settings", settingsRoutes);
app.route("/api/growth", growthRoutes);
app.route("/api/meetings", meetingRoutes);
app.route("/api/integrations/meetings", externalMeetingWebhookRoutes);
app.route("/api/integrations", platformIntegrationRoutes);
app.route("/api/checkin", checkinRoutes);

app.all("/api/*", (c) => c.json({ error: "接口路径不存在" }, 404));

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext) {
    const work = async () => {
      const [{ stored }, legacyWebhook] = await Promise.all([
        loadIntegrationsConfig(env.DB),
        loadWebhookSettings(env.DB),
      ]);
      const baseOrigin = stored.brand.publicBaseUrl || "http://localhost";

      if (controller.cron === "0 10 * * 1-5") {
        // 同时触发三方平台（飞书原生交互表单卡片 / 企微免登卡片 / 钉钉加签卡片）与传统群催交
        await broadcastCheckinFormToEnabledPlatforms(env, baseOrigin).catch(() => {});
        if (legacyWebhook.enabled && legacyWebhook.webhookUrl && legacyWebhook.remindMissingAt18) {
          await buildAndSendReportNotification(env, "missing_reminder", undefined, false, baseOrigin);
        }
      } else if (controller.cron === "30 13 * * 1-5") {
        if (legacyWebhook.enabled && legacyWebhook.webhookUrl && legacyWebhook.pushDigestAt2130) {
          await buildAndSendReportNotification(env, "daily_digest", undefined, false, baseOrigin);
        }
      }
    };
    ctx.waitUntil(work());
  },
} satisfies ExportedHandler<WorkerEnv>;
