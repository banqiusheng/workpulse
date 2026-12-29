import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin, requireAuth, type AuthVariables, type WorkerEnv } from "../auth";
import {
  getBeijingDateStr,
  getIsoWeekInfo,
  getNowIso,
  getWeekdayInfo,
  safeJsonParse,
  serializeDailyReportRow,
  serializeWeeklyReportRow,
} from "../utils";
import { callStructuredLlm, loadLlmSettings } from "../ai/gateway";
import {
  buildAndSendReportNotification,
  loadWebhookSettings,
  sendGroupWebhookMessage,
} from "../webhooks";
import {
  broadcastCheckinFormToEnabledPlatforms,
  loadIntegrationsConfig,
  type StoredIntegrationsConfig,
} from "../integrations/hub";
import type { ProjectAssessment, ProjectProgressLog } from "../../shared/types";

export const dashboardRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

dashboardRoutes.use("*", requireAuth, requireAdmin);

const SIGNAL_PRIORITY: Record<string, number> = {
  at_risk: 0,
  drifting: 1,
  low_info: 2,
  aligned: 3,
};

dashboardRoutes.get("/admin", async (c) => {
  const today = getBeijingDateStr();
  const reqDate = c.req.query("date");
  const dateStr = reqDate && /^\d{4}-\d{2}-\d{2}$/.test(reqDate) ? reqDate : today;
  const weekInfo = getIsoWeekInfo(dateStr);
  const weekday = getWeekdayInfo(dateStr);

  // 单次 D1 batch RPC 批量合并全部 7 条看板查询！
  const [llmRowRes, usersRes, projectsRes, dailyRes, exemptRes, weeklyRes, logsRes] =
    await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(`SELECT value_json FROM system_settings WHERE key = 'llm_config' LIMIT 1`),
      c.env.DB.prepare(
        `SELECT id, name, username, job_title, system_role FROM users WHERE is_active = 1 ORDER BY name ASC`
      ),
      c.env.DB.prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count
         FROM projects p
         WHERE p.status IN ('planning', 'active')
         ORDER BY
           CASE p.health_status WHEN 'delayed' THEN 0 WHEN 'at_risk' THEN 1 ELSE 2 END,
           p.updated_at DESC`
      ),
      c.env.DB.prepare(
        `SELECT r.*, u.name AS user_name, u.job_title AS user_job_title
         FROM daily_reports r
         JOIN users u ON u.id = r.user_id
         WHERE r.report_date = ?`
      ).bind(dateStr),
      c.env.DB.prepare(
        `SELECT e.user_id, e.reason, u.name AS user_name, u.job_title
         FROM attendance_exemptions e
         JOIN users u ON u.id = e.user_id
         WHERE e.exempt_date = ?`
      ).bind(dateStr),
      c.env.DB.prepare(
        `SELECT w.*, u.name AS user_name, u.job_title AS user_job_title
         FROM weekly_reports w
         JOIN users u ON u.id = w.user_id
         WHERE w.week_key = ?`
      ).bind(weekInfo.weekKey),
      c.env.DB.prepare(
        `SELECT l.*, u.name AS user_name, p.name AS project_name,
                ms.title AS milestone_title, d.title AS deliverable_title
         FROM project_progress_logs l
         JOIN users u ON u.id = l.user_id
         LEFT JOIN projects p ON p.id = l.project_id
         LEFT JOIN project_milestones ms ON ms.id = l.milestone_id
         LEFT JOIN member_deliverables d ON d.id = l.deliverable_id
         WHERE l.source_type = 'daily' AND l.log_date = ?`
      ).bind(dateStr),
    ]);

  const storedLlm = safeJsonParse<{ apiKey?: string }>(
    llmRowRes.results?.[0]?.value_json as string | undefined,
    {}
  );
  const hasLlmKey = Boolean((storedLlm.apiKey ?? "").trim() || (c.env.LLM_API_KEY ?? "").trim());

  const logsByReportId = new Map<string, ProjectProgressLog[]>();
  for (const l of logsRes.results ?? []) {
    const rid = l.source_report_id ? String(l.source_report_id) : "";
    if (!rid) continue;
    const item: ProjectProgressLog = {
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
    };
    const arr = logsByReportId.get(rid) ?? [];
    arr.push(item);
    logsByReportId.set(rid, arr);
  }

  const dailyReports = (dailyRes.results ?? [])
    .map((r) => serializeDailyReportRow(r, logsByReportId.get(String(r.id)) ?? [], "admin"))
    .sort((a, b) => {
      const pa = SIGNAL_PRIORITY[a.managerEval?.signal ?? "aligned"] ?? 3;
      const pb = SIGNAL_PRIORITY[b.managerEval?.signal ?? "aligned"] ?? 3;
      return pa - pb;
    });

  const weeklyReports = (weeklyRes.results ?? [])
    .map((w) => serializeWeeklyReportRow(w, "admin"))
    .sort((a, b) => {
      const pa = SIGNAL_PRIORITY[a.managerEval?.signal ?? "aligned"] ?? 3;
      const pb = SIGNAL_PRIORITY[b.managerEval?.signal ?? "aligned"] ?? 3;
      return pa - pb;
    });

  const activeUsers = (usersRes.results ?? []) as Array<{
    id: string;
    name: string;
    username: string;
    job_title: string;
    system_role: string;
  }>;
  const submittedIds = new Set(dailyReports.map((r) => r.userId));
  const exemptList = (exemptRes.results ?? []) as Array<{
    user_id: string;
    reason: string;
    user_name: string;
    job_title: string;
  }>;
  const exemptIds = new Set(exemptList.map((e) => e.user_id));

  const submittedUsers = activeUsers.filter((u) => submittedIds.has(u.id));
  const missingUsers = activeUsers.filter(
    (u) => !submittedIds.has(u.id) && !exemptIds.has(u.id)
  );

  const projectsHealth = (projectsRes.results ?? []).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    code: String(p.code),
    stage: String(p.stage ?? ""),
    targetDate: p.target_date ? String(p.target_date) : null,
    healthStatus: String(p.health_status),
    overallProgress: Number(p.overall_progress ?? 0),
    memberCount: Number(p.member_count ?? 0),
    aiAssessment: safeJsonParse<ProjectAssessment | null>(
      p.ai_project_assessment_json as string | null,
      null
    ),
  }));

  return c.json({
    date: dateStr,
    today,
    isWorkday: weekday.isWorkday,
    weekdayLabel: weekday.label,
    weekInfo,
    setupChecklist: {
      hasLlmKey,
      memberCount: activeUsers.length,
      projectCount: projectsHealth.length,
    },
    attendance: {
      totalActive: activeUsers.length,
      submittedUsers,
      missingUsers,
      exemptUsers: exemptList.map((e) => ({
        id: e.user_id,
        name: e.user_name,
        job_title: e.job_title,
        reason: e.reason,
      })),
    },
    projectsHealth,
    dailyReports,
    weeklyReports,
  });
});

dashboardRoutes.post("/push-webhook", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const mode = body.mode === "daily_digest" ? "daily_digest" : "missing_reminder";
  const dateStr =
    typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      ? body.date
      : getBeijingDateStr();

  const originUrl = new URL(c.req.url).origin;
  try {
    const res = await buildAndSendReportNotification(c.env, mode, dateStr, true, originUrl);
    return c.json({ ok: true, ...res });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "推送失败";
    return c.json({ error: msg }, 502);
  }
});

// ============================================================================
// 系统设置路由（AI 模型网关 & 群机器人 Webhook）
// ============================================================================

export const settingsRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

settingsRoutes.use("*", requireAuth, requireAdmin);

settingsRoutes.get("/", async (c) => {
  const [llm, webhook, integrations] = await Promise.all([
    loadLlmSettings(c.env),
    loadWebhookSettings(c.env.DB),
    loadIntegrationsConfig(c.env.DB),
  ]);
  return c.json({
    llm: llm.publicView,
    webhook,
    integrations: integrations.publicView,
  });
});

settingsRoutes.put("/integrations", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const { stored: current } = await loadIntegrationsConfig(c.env.DB);

  const bIn = (body.brand ?? {}) as Partial<StoredIntegrationsConfig["brand"]>;
  const fIn = (body.feishu ?? {}) as Partial<StoredIntegrationsConfig["feishu"]>;
  const wIn = (body.wecom ?? {}) as Partial<StoredIntegrationsConfig["wecom"]>;
  const dIn = (body.dingtalk ?? {}) as Partial<StoredIntegrationsConfig["dingtalk"]>;

  const next: StoredIntegrationsConfig = {
    brand: {
      brandName: (bIn.brandName ?? current.brand.brandName).trim() || "脉搏工坊",
      brandSubtitle:
        (bIn.brandSubtitle ?? current.brand.brandSubtitle).trim() ||
        "项目甘特 · 每日梳理 · 成长画像",
      publicBaseUrl: (bIn.publicBaseUrl ?? current.brand.publicBaseUrl).trim().replace(/\/+$/, ""),
    },
    feishu: {
      enabled: fIn.enabled ?? current.feishu.enabled,
      appId: (fIn.appId ?? current.feishu.appId).trim(),
      appSecret:
        fIn.appSecret && fIn.appSecret.trim() ? fIn.appSecret.trim() : current.feishu.appSecret,
      verificationToken:
        fIn.verificationToken && fIn.verificationToken.trim()
          ? fIn.verificationToken.trim()
          : current.feishu.verificationToken,
      botWebhookUrl: (fIn.botWebhookUrl ?? current.feishu.botWebhookUrl).trim(),
      enableInteractiveCardCheckin:
        fIn.enableInteractiveCardCheckin ?? current.feishu.enableInteractiveCardCheckin,
      enableMeetingAutoSync: fIn.enableMeetingAutoSync ?? current.feishu.enableMeetingAutoSync,
    },
    wecom: {
      enabled: wIn.enabled ?? current.wecom.enabled,
      corpId: (wIn.corpId ?? current.wecom.corpId).trim(),
      agentId: (wIn.agentId ?? current.wecom.agentId).trim(),
      corpSecret:
        wIn.corpSecret && wIn.corpSecret.trim() ? wIn.corpSecret.trim() : current.wecom.corpSecret,
      callbackToken:
        wIn.callbackToken && wIn.callbackToken.trim()
          ? wIn.callbackToken.trim()
          : current.wecom.callbackToken,
      botWebhookUrl: (wIn.botWebhookUrl ?? current.wecom.botWebhookUrl).trim(),
      enableChatCheckin: wIn.enableChatCheckin ?? current.wecom.enableChatCheckin,
      enableTencentMeetingWebhook:
        wIn.enableTencentMeetingWebhook ?? current.wecom.enableTencentMeetingWebhook,
      tencentMeetingSecret:
        wIn.tencentMeetingSecret && wIn.tencentMeetingSecret.trim()
          ? wIn.tencentMeetingSecret.trim()
          : current.wecom.tencentMeetingSecret,
    },
    dingtalk: {
      enabled: dIn.enabled ?? current.dingtalk.enabled,
      appKey: (dIn.appKey ?? current.dingtalk.appKey).trim(),
      appSecret:
        dIn.appSecret && dIn.appSecret.trim() ? dIn.appSecret.trim() : current.dingtalk.appSecret,
      robotCode: (dIn.robotCode ?? current.dingtalk.robotCode).trim(),
      botWebhookUrl: (dIn.botWebhookUrl ?? current.dingtalk.botWebhookUrl).trim(),
      webhookSignSecret:
        dIn.webhookSignSecret && dIn.webhookSignSecret.trim()
          ? dIn.webhookSignSecret.trim()
          : current.dingtalk.webhookSignSecret,
      enableCardCheckin: dIn.enableCardCheckin ?? current.dingtalk.enableCardCheckin,
      enableFlashMeetingSync: dIn.enableFlashMeetingSync ?? current.dingtalk.enableFlashMeetingSync,
    },
  };

  await c.env.DB.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES ('im_integrations_config', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(next), getNowIso())
    .run();

  const updated = await loadIntegrationsConfig(c.env.DB);
  return c.json({ integrations: updated.publicView });
});

settingsRoutes.post("/integrations/broadcast-checkin", async (c) => {
  const originUrl = new URL(c.req.url).origin;
  const result = await broadcastCheckinFormToEnabledPlatforms(c.env, originUrl);
  if (result.pushedPlatforms.length === 0) {
    return c.json(
      {
        error:
          result.errors[0] ||
          "请先启用至少一个办公平台（飞书/企微/钉钉）并填写其群机器人 Webhook 地址",
      },
      400
    );
  }
  return c.json({ ok: true, ...result });
});

const SaveLlmSchema = z.object({
  provider: z.enum(["gemini", "openai_compatible"]),
  baseUrl: z.string().trim().url("请填写完整的模型接口 Base URL"),
  fastModel: z.string().trim().min(1, "请填写快速模型名称"),
  reasoningModel: z.string().trim().min(1, "请填写主力评估模型名称"),
  apiKey: z.string().trim().optional(),
  clearStoredKey: z.boolean().optional(),
});

settingsRoutes.put("/llm", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = SaveLlmSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "模型参数格式错误" }, 400);
  }

  const current = await loadLlmSettings(c.env);
  let nextApiKey = current.config.apiKey ?? "";
  if (parsed.data.clearStoredKey) {
    nextApiKey = "";
  } else if (parsed.data.apiKey && parsed.data.apiKey.length > 0) {
    nextApiKey = parsed.data.apiKey;
  }

  const toStore = {
    provider: parsed.data.provider,
    baseUrl: parsed.data.baseUrl.replace(/\/+$/, ""),
    fastModel: parsed.data.fastModel,
    reasoningModel: parsed.data.reasoningModel,
    apiKey: nextApiKey,
  };

  await c.env.DB.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES ('llm_config', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(toStore), getNowIso())
    .run();

  const updated = await loadLlmSettings(c.env);
  return c.json({ llm: updated.publicView });
});

settingsRoutes.post("/llm/test", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const startedAt = Date.now();
  try {
    const result = await callStructuredLlm({
      env: c.env,
      tier: "fast",
      systemPrompt: "你是连通性测试助手，请返回 JSON：{ \"ok\": true, \"message\": \"模型连通正常\" }",
      userPrompt: "执行连通性自检",
      schema: z.object({ ok: z.boolean(), message: z.string() }),
      overrideSettings: {
        provider: body.provider,
        baseUrl: body.baseUrl,
        fastModel: body.fastModel,
        reasoningModel: body.reasoningModel,
        ...(body.apiKey ? { apiKey: String(body.apiKey).trim() } : {}),
      },
    });
    return c.json({
      ok: true,
      latencyMs: Date.now() - startedAt,
      message: result.message,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "连通性测试失败";
    return c.json({ error: msg }, 502);
  }
});

const SaveWebhookSchema = z.object({
  enabled: z.boolean(),
  platform: z.enum(["wecom", "feishu", "dingtalk"]),
  webhookUrl: z.string().trim(),
  remindMissingAt18: z.boolean().default(true),
  pushDigestAt2130: z.boolean().default(true),
});

settingsRoutes.put("/webhook", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = SaveWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "Webhook 配置格式错误" }, 400);
  }

  await c.env.DB.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES ('webhook_config', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(parsed.data), getNowIso())
    .run();

  return c.json({ webhook: parsed.data });
});

settingsRoutes.post("/webhook/test", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const platform = (body.platform ?? "wecom") as "wecom" | "feishu" | "dingtalk";
  const webhookUrl = typeof body.webhookUrl === "string" ? body.webhookUrl.trim() : "";

  const originUrl = new URL(c.req.url).origin;
  try {
    await sendGroupWebhookMessage({
      platform,
      webhookUrl,
      title: "脉搏工坊 · 群机器人日报填报通道已打通",
      markdownLines: [
        "团队群机器人通知与填报直达卡片已就绪。",
        "成员可直接点击下方按钮或扫描工作台二维码填写今日工作梳理与日报。",
      ],
      actionUrl: `${originUrl}/checkin`,
      actionLabel: "立即填写今日日报",
    });
    return c.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Webhook 测试发送失败";
    return c.json({ error: msg }, 502);
  }
});
