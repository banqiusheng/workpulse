import { Hono } from "hono";
import { createSession, mapUserRow, type AuthVariables, type WorkerEnv } from "../auth";
import { getBeijingDateStr, getNowIso, safeJsonParse } from "../utils";
import { evaluateReportAndSyncProjects, ingestAndMergeMeeting } from "../ai/pipelines";
import type { AllIntegrationsPublic, EmployeeFeedback, UserPublic } from "../../shared/types";

export interface StoredIntegrationsConfig {
  brand: {
    brandName: string;
    brandSubtitle: string;
    publicBaseUrl: string;
  };
  feishu: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    verificationToken: string;
    botWebhookUrl: string;
    enableInteractiveCardCheckin: boolean;
    enableMeetingAutoSync: boolean;
  };
  wecom: {
    enabled: boolean;
    corpId: string;
    agentId: string;
    corpSecret: string;
    callbackToken: string;
    botWebhookUrl: string;
    enableChatCheckin: boolean;
    enableTencentMeetingWebhook: boolean;
    tencentMeetingSecret: string;
  };
  dingtalk: {
    enabled: boolean;
    appKey: string;
    appSecret: string;
    robotCode: string;
    botWebhookUrl: string;
    webhookSignSecret: string;
    enableCardCheckin: boolean;
    enableFlashMeetingSync: boolean;
  };
}

const DEFAULT_CONFIG: StoredIntegrationsConfig = {
  brand: {
    brandName: "脉搏工坊",
    brandSubtitle: "项目甘特 · 每日梳理 · 成长画像",
    publicBaseUrl: "",
  },
  feishu: {
    enabled: false,
    appId: "",
    appSecret: "",
    verificationToken: "",
    botWebhookUrl: "",
    enableInteractiveCardCheckin: true,
    enableMeetingAutoSync: true,
  },
  wecom: {
    enabled: false,
    corpId: "",
    agentId: "",
    corpSecret: "",
    callbackToken: "",
    botWebhookUrl: "",
    enableChatCheckin: true,
    enableTencentMeetingWebhook: true,
    tencentMeetingSecret: "",
  },
  dingtalk: {
    enabled: false,
    appKey: "",
    appSecret: "",
    robotCode: "",
    botWebhookUrl: "",
    webhookSignSecret: "",
    enableCardCheckin: true,
    enableFlashMeetingSync: true,
  },
};

function maskShort(val: string): string {
  if (!val) return "";
  if (val.length <= 6) return "••••••";
  return `${val.slice(0, 3)}••••${val.slice(-3)}`;
}

export async function loadIntegrationsConfig(db: D1Database): Promise<{
  stored: StoredIntegrationsConfig;
  publicView: AllIntegrationsPublic;
}> {
  const row = await db
    .prepare(`SELECT value_json FROM system_settings WHERE key = 'im_integrations_config' LIMIT 1`)
    .first<{ value_json: string }>();

  const raw = safeJsonParse<Partial<StoredIntegrationsConfig>>(row?.value_json, {});
  const stored: StoredIntegrationsConfig = {
    brand: { ...DEFAULT_CONFIG.brand, ...(raw.brand ?? {}) },
    feishu: { ...DEFAULT_CONFIG.feishu, ...(raw.feishu ?? {}) },
    wecom: { ...DEFAULT_CONFIG.wecom, ...(raw.wecom ?? {}) },
    dingtalk: { ...DEFAULT_CONFIG.dingtalk, ...(raw.dingtalk ?? {}) },
  };

  const publicView: AllIntegrationsPublic = {
    brand: stored.brand,
    feishu: {
      enabled: stored.feishu.enabled,
      appId: stored.feishu.appId,
      hasAppSecret: Boolean(stored.feishu.appSecret),
      verificationTokenMasked: maskShort(stored.feishu.verificationToken),
      botWebhookUrl: stored.feishu.botWebhookUrl,
      enableInteractiveCardCheckin: stored.feishu.enableInteractiveCardCheckin,
      enableMeetingAutoSync: stored.feishu.enableMeetingAutoSync,
    },
    wecom: {
      enabled: stored.wecom.enabled,
      corpId: stored.wecom.corpId,
      agentId: stored.wecom.agentId,
      hasCorpSecret: Boolean(stored.wecom.corpSecret),
      hasCallbackToken: Boolean(stored.wecom.callbackToken),
      botWebhookUrl: stored.wecom.botWebhookUrl,
      enableChatCheckin: stored.wecom.enableChatCheckin,
      enableTencentMeetingWebhook: stored.wecom.enableTencentMeetingWebhook,
      hasTencentMeetingSecret: Boolean(stored.wecom.tencentMeetingSecret),
    },
    dingtalk: {
      enabled: stored.dingtalk.enabled,
      appKey: stored.dingtalk.appKey,
      hasAppSecret: Boolean(stored.dingtalk.appSecret),
      robotCode: stored.dingtalk.robotCode,
      botWebhookUrl: stored.dingtalk.botWebhookUrl,
      hasWebhookSignSecret: Boolean(stored.dingtalk.webhookSignSecret),
      enableCardCheckin: stored.dingtalk.enableCardCheckin,
      enableFlashMeetingSync: stored.dingtalk.enableFlashMeetingSync,
    },
  };

  return { stored, publicView };
}

function normalizePhone(p?: string | null): string {
  if (!p) return "";
  return p.replace(/^\+?86[-\s]?/, "").replace(/\D/g, "");
}

/**
 * 跨平台实名与别名精准人员匹配器：
 * 优先级：三方平台唯一 ID -> 手机号/账号 -> 真实姓名 -> 会议语音别名库（自动回写绑定三方 ID）
 */
export async function resolveUserByExternalHints(
  db: D1Database,
  hints: {
    feishuOpenId?: string;
    wecomUserId?: string;
    dingtalkUserId?: string;
    phone?: string;
    name?: string;
  }
): Promise<UserPublic | null> {
  const res = await db
    .prepare(`SELECT * FROM users WHERE is_active = 1`)
    .all<Record<string, unknown>>();
  const users = res.results ?? [];

  const cleanPhone = normalizePhone(hints.phone);
  const cleanName = (hints.name ?? "").trim().toLowerCase();

  let matched: Record<string, unknown> | undefined;

  if (hints.feishuOpenId) {
    matched = users.find((u) => String(u.feishu_open_id || "") === hints.feishuOpenId);
  }
  if (!matched && hints.wecomUserId) {
    matched = users.find(
      (u) =>
        String(u.wecom_user_id || "").toLowerCase() === hints.wecomUserId!.toLowerCase() ||
        String(u.username || "").toLowerCase() === hints.wecomUserId!.toLowerCase()
    );
  }
  if (!matched && hints.dingtalkUserId) {
    matched = users.find((u) => String(u.dingtalk_user_id || "") === hints.dingtalkUserId);
  }
  if (!matched && cleanPhone) {
    matched = users.find(
      (u) =>
        normalizePhone(String(u.phone || "")) === cleanPhone ||
        normalizePhone(String(u.username || "")) === cleanPhone
    );
  }
  if (!matched && cleanName) {
    matched = users.find((u) => {
      if (String(u.name || "").trim().toLowerCase() === cleanName) return true;
      const aliases = String(u.meeting_aliases || "")
        .split(/[,，、;\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      return aliases.includes(cleanName);
    });
  }

  if (!matched) return null;

  // 若通过手机号或姓名匹配成功，自动补绑外部 ID，后续回调 O(1) 秒级直连
  const uid = String(matched.id);
  if (hints.feishuOpenId && !matched.feishu_open_id) {
    await db
      .prepare(`UPDATE users SET feishu_open_id = ?, updated_at = ? WHERE id = ?`)
      .bind(hints.feishuOpenId, getNowIso(), uid)
      .run();
  } else if (hints.wecomUserId && !matched.wecom_user_id) {
    await db
      .prepare(`UPDATE users SET wecom_user_id = ?, updated_at = ? WHERE id = ?`)
      .bind(hints.wecomUserId, getNowIso(), uid)
      .run();
  } else if (hints.dingtalkUserId && !matched.dingtalk_user_id) {
    await db
      .prepare(`UPDATE users SET dingtalk_user_id = ?, updated_at = ? WHERE id = ?`)
      .bind(hints.dingtalkUserId, getNowIso(), uid)
      .run();
  }

  return mapUserRow(matched);
}

/**
 * 钉钉群自定义机器人加签（HMAC-SHA256）URL 生成器
 */
export async function buildSignedDingtalkUrl(
  webhookUrl: string,
  signSecret?: string
): Promise<string> {
  const sec = (signSecret ?? "").trim();
  if (!sec) return webhookUrl;
  const timestamp = Date.now();
  const stringToSign = `${timestamp}\n${sec}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sec),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(stringToSign));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
  const sep = webhookUrl.includes("?") ? "&" : "?";
  return `${webhookUrl}${sep}timestamp=${timestamp}&sign=${encodeURIComponent(sigB64)}`;
}

/**
 * 生成飞书原生内嵌输入框交互卡片（员工无需跳网页，直接在飞书聊天框填表提交）
 */
export function buildFeishuInlineFormCard(params: {
  brandName: string;
  dateStr: string;
  checkinUrl: string;
  promptText?: string;
}) {
  return {
    msg_type: "interactive",
    card: {
      schema: "2.0",
      header: {
        template: "orange",
        title: {
          tag: "plain_text",
          content: `${params.brandName} · ${params.dateStr} 每日工作梳理表单`,
        },
      },
      body: {
        elements: [
          {
            tag: "markdown",
            content:
              params.promptText ||
              "直接在下方输入框随手写下今日推进的事项（跨项目工作与日常杂事写在一起即可），点击提交后 AI 将自动梳理产出并同步至项目甘特图：",
          },
          {
            tag: "form",
            name: "daily_checkin_form",
            elements: [
              {
                tag: "input",
                name: "daily_report_text",
                placeholder: {
                  tag: "plain_text",
                  content: "输入今日完成或推进的具体事项...",
                },
                input_type: "multiline_text",
                rows: 4,
                required: true,
              },
              {
                tag: "button",
                name: "submit_daily_btn",
                text: { tag: "plain_text", content: "直接提交并获取 AI 成长梳理" },
                type: "primary",
                action_type: "form_submit",
                value: { action: "submit_daily_report", date: params.dateStr },
              },
            ],
          },
          {
            tag: "markdown",
            content: `手机扫码或浏览器打开：[前往独立填报页](${params.checkinUrl})`,
          },
        ],
      },
    },
  };
}

/**
 * 接收来自飞书交互卡片 / 企微应用对话 / 钉钉机器人对话提交的日报正文并入库评估
 */
async function submitReportFromImChannel(params: {
  env: WorkerEnv;
  user: UserPublic;
  rawContent: string;
  channelLabel: string;
}): Promise<{ version: number; feedback: EmployeeFeedback | null }> {
  const { env, user, rawContent, channelLabel } = params;
  const reportDate = getBeijingDateStr();
  const now = getNowIso();

  const existing = await env.DB.prepare(
    `SELECT id, version FROM daily_reports WHERE user_id = ? AND report_date = ?`
  )
    .bind(user.id, reportDate)
    .first<{ id: string; version: number }>();

  const reportId = existing ? existing.id : crypto.randomUUID();
  const nextVersion = existing ? Number(existing.version) + 1 : 1;

  if (existing) {
    await env.DB.prepare(
      `UPDATE daily_reports SET raw_content = ?, version = ?, ai_status = 'processing', ai_error = NULL, updated_at = ? WHERE id = ?`
    )
      .bind(rawContent, nextVersion, now, reportId)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO daily_reports
       (id, user_id, report_date, raw_content, is_backfill, version, ai_status, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 1, 'processing', ?, ?)`
    )
      .bind(reportId, user.id, reportDate, rawContent, now, now)
      .run();
  }

  try {
    await evaluateReportAndSyncProjects({
      env,
      sourceType: "daily",
      reportId,
      reportDate,
      userId: user.id,
      rawTextForAi: `【来源：${channelLabel}】\n${rawContent}`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "AI 评估暂不可用";
    await env.DB.prepare(`UPDATE daily_reports SET ai_status = 'failed', ai_error = ? WHERE id = ?`)
      .bind(msg, reportId)
      .run();
  }

  const row = await env.DB.prepare(
    `SELECT employee_feedback_json FROM daily_reports WHERE id = ?`
  )
    .bind(reportId)
    .first<{ employee_feedback_json: string | null }>();

  return {
    version: nextVersion,
    feedback: safeJsonParse<EmployeeFeedback | null>(row?.employee_feedback_json, null),
  };
}

/**
 * 一键向所有已启用的办公平台（飞书 + 企微 + 钉钉）群机器人推送交互式填报入口
 */
export async function broadcastCheckinFormToEnabledPlatforms(
  env: WorkerEnv,
  originUrl: string
): Promise<{ pushedPlatforms: string[]; errors: string[] }> {
  const { stored } = await loadIntegrationsConfig(env.DB);
  const baseUrl = (stored.brand.publicBaseUrl || originUrl).replace(/\/+$/, "");
  const dateStr = getBeijingDateStr();
  const pushedPlatforms: string[] = [];
  const errors: string[] = [];

  // 1. 飞书推送原生表单交互卡片
  if (stored.feishu.enabled && stored.feishu.botWebhookUrl) {
    try {
      const feishuUrl = stored.feishu.appId
        ? `${baseUrl}/api/integrations/feishu/oauth`
        : `${baseUrl}/checkin`;
      const cardPayload = buildFeishuInlineFormCard({
        brandName: stored.brand.brandName,
        dateStr,
        checkinUrl: feishuUrl,
      });
      const r = await fetch(stored.feishu.botWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cardPayload),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      pushedPlatforms.push("飞书");
    } catch (e) {
      errors.push(`飞书推送失败: ${e instanceof Error ? e.message : "未知错误"}`);
    }
  }

  // 2. 企业微信推送免登卡片链接
  if (stored.wecom.enabled && stored.wecom.botWebhookUrl) {
    try {
      const wecomCheckinUrl =
        stored.wecom.corpId && stored.wecom.agentId
          ? `${baseUrl}/api/integrations/wecom/oauth`
          : `${baseUrl}/checkin`;
      const r = await fetch(stored.wecom.botWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msgtype: "markdown",
          markdown: {
            content: `**${stored.brand.brandName} · ${dateStr} 每日工作梳理**\n> 花 1 分钟随手记录今日推进的工作，AI 自动帮您梳理产出、校准方向并同步至项目甘特看板。\n\n👉 [点击免登填写今日日报](${wecomCheckinUrl})`,
          },
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      pushedPlatforms.push("企业微信");
    } catch (e) {
      errors.push(`企业微信推送失败: ${e instanceof Error ? e.message : "未知错误"}`);
    }
  }

  // 3. 钉钉推送加签互动 ActionCard
  if (stored.dingtalk.enabled && stored.dingtalk.botWebhookUrl) {
    try {
      const signedUrl = await buildSignedDingtalkUrl(
        stored.dingtalk.botWebhookUrl,
        stored.dingtalk.webhookSignSecret
      );
      const dtUrl = `${baseUrl}/checkin`;
      const r = await fetch(signedUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msgtype: "actionCard",
          actionCard: {
            title: `${stored.brand.brandName} · 每日工作梳理`,
            text: `### ${stored.brand.brandName} · ${dateStr} 每日工作梳理\n\n无需分表选项目，一段话记录今日进展，AI 自动同步项目甘特图并生成成长反馈。（亦可在群内直接 @机器人 发送日报内容）`,
            singleTitle: "立即填写今日日报",
            singleURL: dtUrl,
          },
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      pushedPlatforms.push("钉钉");
    } catch (e) {
      errors.push(`钉钉推送失败: ${e instanceof Error ? e.message : "未知错误"}`);
    }
  }

  return { pushedPlatforms, errors };
}

// ============================================================================
// 开放平台回调路由（飞书 / 企业微信 / 钉钉 / 腾讯会议）
// ============================================================================

export const platformIntegrationRoutes = new Hono<{
  Bindings: WorkerEnv;
  Variables: AuthVariables;
}>();

// 1A. 飞书交互卡片表单提交回调
platformIntegrationRoutes.post("/feishu/card-action", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // 兼容飞书卡片回调 URL 首次配置 challenge 握手
  if (typeof body.challenge === "string") {
    return c.json({ challenge: body.challenge });
  }

  const operator = (body.operator ?? {}) as Record<string, unknown>;
  const openId = String(operator.open_id ?? body.open_id ?? "");
  const action = (body.action ?? {}) as Record<string, unknown>;
  const formVal = (action.form_value ?? {}) as Record<string, unknown>;
  const reportText = String(formVal.daily_report_text ?? "").trim();

  if (!reportText) {
    return c.json({
      toast: { type: "warning", content: "请先输入今日工作内容再提交" },
    });
  }

  const user = await resolveUserByExternalHints(c.env.DB, { feishuOpenId: openId });
  if (!user) {
    return c.json({
      toast: {
        type: "error",
        content: `未匹配到您的飞书身份(${openId.slice(0, 10)})，请管理员在「人员与职责」中绑定您的飞书 OpenID 或先通过飞书免登链接登录一次`,
      },
    });
  }

  const { version, feedback } = await submitReportFromImChannel({
    env: c.env,
    user,
    rawContent: reportText,
    channelLabel: "飞书交互卡片直填",
  });

  return c.json({
    toast: { type: "success", content: `${user.name} 今日日报已保存 (v${version})` },
    card: {
      type: "raw",
      data: {
        header: {
          template: "green",
          title: {
            tag: "plain_text",
            content: `${user.name} · 今日工作梳理已完成 (v${version})`,
          },
        },
        elements: [
          {
            tag: "markdown",
            content: `**汇报原文：**\n${reportText}\n\n---\n**AI 成长教练反馈：**\n${
              feedback
                ? `- **对齐判断**：${feedback.alignmentLabel}\n- **总结**：${feedback.summary}\n${
                    feedback.courseCorrection ? `- **方向纠偏**：${feedback.courseCorrection}\n` : ""
                  }- **明日建议**：${feedback.nextSteps.join("；")}`
                : "原文已安全落库，可进入看板查看详情。"
            }`,
          },
        ],
      },
    },
  });
});

// 1B. 飞书事件订阅（机器人私聊写日报 + 飞书妙记会议完成事件自动拉取拆单）
platformIntegrationRoutes.post("/feishu/events", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.challenge === "string") {
    return c.json({ challenge: body.challenge });
  }

  const { stored } = await loadIntegrationsConfig(c.env.DB);
  const header = (body.header ?? {}) as Record<string, unknown>;
  const incomingToken = String(header.token ?? body.token ?? "");
  if (
    stored.feishu.verificationToken &&
    incomingToken &&
    incomingToken !== stored.feishu.verificationToken
  ) {
    return c.json({ error: "飞书事件 Verification Token 校验不通过" }, 401);
  }

  const eventType = String(header.event_type ?? body.type ?? "");
  const event = (body.event ?? {}) as Record<string, unknown>;

  // 飞书会议 / 妙记纪要推送事件兼容处理
  if (eventType.includes("meeting") || eventType.includes("minutes") || body.transcript) {
    if (stored.feishu.enabled && !stored.feishu.enableMeetingAutoSync) {
      return c.json({ ok: true, skipped: "feishu_meeting_sync_disabled" });
    }
    const title = String(event.topic ?? body.title ?? "飞书会议自动归并");
    const transcript = String(event.transcript ?? body.transcript ?? "");
    if (transcript.length >= 10) {
      await ingestAndMergeMeeting({
        env: c.env,
        platform: "feishu",
        title,
        meetingDate: getBeijingDateStr(),
        externalUrl: event.url ? String(event.url) : null,
        rawTranscript: transcript,
        createdByUserId: null,
      });
    }
    return c.json({ ok: true });
  }

  // 飞书私聊机器人直接发文字写日报
  if (eventType === "im.message.receive_v1") {
    const sender = ((event.sender ?? {}) as Record<string, unknown>).sender_id as
      | Record<string, unknown>
      | undefined;
    const openId = String(sender?.open_id ?? "");
    const msgObj = (event.message ?? {}) as Record<string, unknown>;
    const contentJson = safeJsonParse<{ text?: string }>(String(msgObj.content ?? "{}"), {});
    const text = (contentJson.text ?? "").replace(/@_user_\d+/g, "").trim();

    if (openId && text.length >= 4) {
      const user = await resolveUserByExternalHints(c.env.DB, { feishuOpenId: openId });
      if (user) {
        await submitReportFromImChannel({
          env: c.env,
          user,
          rawContent: text,
          channelLabel: "飞书机器人对话",
        });
      }
    }
  }

  return c.json({ ok: true });
});

// 1C. 飞书网页免登跳转 (/api/integrations/feishu/oauth)
platformIntegrationRoutes.get("/feishu/oauth", async (c) => {
  const { stored } = await loadIntegrationsConfig(c.env.DB);
  const origin = (stored.brand.publicBaseUrl || new URL(c.req.url).origin).replace(/\/+$/, "");
  const redirectUri = `${origin}/api/integrations/feishu/oauth`;
  const code = c.req.query("code");

  if (!stored.feishu.appId || !stored.feishu.appSecret) {
    return c.redirect(`${origin}/checkin`);
  }

  if (!code) {
    const authUrl = `https://open.feishu.cn/open-apis/authen/v1/authorize?app_id=${encodeURIComponent(
      stored.feishu.appId
    )}&redirect_uri=${encodeURIComponent(redirectUri)}`;
    return c.redirect(authUrl);
  }

  try {
    const tokenResp = await fetch(
      "https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_id: stored.feishu.appId,
          app_secret: stored.feishu.appSecret,
        }),
      }
    );
    const tokenData = (await tokenResp.json()) as { app_access_token?: string };
    if (tokenData.app_access_token) {
      const userResp = await fetch(
        "https://open.feishu.cn/open-apis/authen/v1/oidc/access_token",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenData.app_access_token}`,
          },
          body: JSON.stringify({ grant_type: "authorization_code", code }),
        }
      );
      const uAccess = (await userResp.json()) as { data?: { access_token?: string } };
      if (uAccess.data?.access_token) {
        const infoResp = await fetch("https://open.feishu.cn/open-apis/authen/v1/user_info", {
          headers: { Authorization: `Bearer ${uAccess.data.access_token}` },
        });
        const info = (await infoResp.json()) as {
          data?: { open_id?: string; name?: string; mobile?: string };
        };
        const matched = await resolveUserByExternalHints(c.env.DB, {
          feishuOpenId: info.data?.open_id,
          phone: info.data?.mobile,
          name: info.data?.name,
        });
        if (matched) {
          await createSession(c, matched.id);
        }
      }
    }
  } catch {
    // 降级跳转至手动点名页
  }
  return c.redirect(`${origin}/checkin`);
});

// 2A. 企业微信 OAuth2 静默免登 (/api/integrations/wecom/oauth)
platformIntegrationRoutes.get("/wecom/oauth", async (c) => {
  const { stored } = await loadIntegrationsConfig(c.env.DB);
  const origin = (stored.brand.publicBaseUrl || new URL(c.req.url).origin).replace(/\/+$/, "");
  const redirectUri = `${origin}/api/integrations/wecom/oauth`;
  const code = c.req.query("code");

  if (!stored.wecom.corpId || !stored.wecom.corpSecret) {
    return c.redirect(`${origin}/checkin`);
  }

  if (!code) {
    const authUrl = `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${encodeURIComponent(
      stored.wecom.corpId
    )}&redirect_uri=${encodeURIComponent(
      redirectUri
    )}&response_type=code&scope=snsapi_base&agentid=${encodeURIComponent(
      stored.wecom.agentId
    )}#wechat_redirect`;
    return c.redirect(authUrl);
  }

  try {
    const tkRes = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(
        stored.wecom.corpId
      )}&corpsecret=${encodeURIComponent(stored.wecom.corpSecret)}`
    );
    const tk = (await tkRes.json()) as { access_token?: string };
    if (tk.access_token) {
      const uiRes = await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo?access_token=${encodeURIComponent(
          tk.access_token
        )}&code=${encodeURIComponent(code)}`
      );
      const ui = (await uiRes.json()) as { UserId?: string; userid?: string };
      const wecomUid = ui.UserId || ui.userid;
      if (wecomUid) {
        const matched = await resolveUserByExternalHints(c.env.DB, { wecomUserId: wecomUid });
        if (matched) {
          await createSession(c, matched.id);
        }
      }
    }
  } catch {
    // fallback
  }
  return c.redirect(`${origin}/checkin`);
});

// 2B. 企业微信消息回调（兼容企微连接器/应用推送文字或语音转文字直接写日报）
platformIntegrationRoutes.all("/wecom/callback", async (c) => {
  if (c.req.method === "GET") {
    const echostr = c.req.query("echostr") ?? "ok";
    return c.text(echostr);
  }
  const rawText = await c.req.text();
  let wecomUid = "";
  let content = "";

  if (rawText.trim().startsWith("{")) {
    const j = safeJsonParse<Record<string, unknown>>(rawText, {});
    wecomUid = String(j.FromUserName ?? j.userId ?? "");
    content = String(j.Content ?? j.content ?? "");
  } else {
    const fromMatch = rawText.match(/<FromUserName><!\[CDATA\[(.*?)\]\]><\/FromUserName>/);
    const contentMatch = rawText.match(/<Content><!\[CDATA\[(.*?)\]\]><\/Content>/);
    wecomUid = fromMatch?.[1] ?? "";
    content = contentMatch?.[1] ?? "";
  }

  if (wecomUid && content.trim().length >= 4) {
    const user = await resolveUserByExternalHints(c.env.DB, { wecomUserId: wecomUid });
    if (user) {
      await submitReportFromImChannel({
        env: c.env,
        user,
        rawContent: content.trim(),
        channelLabel: "企业微信对话直填",
      });
    }
  }
  return c.text("success");
});

// 3A. 钉钉机器人对话 / 互动卡片回调写日报 (/api/integrations/dingtalk/callback)
platformIntegrationRoutes.post("/dingtalk/callback", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const staffId = String(body.senderStaffId ?? body.userId ?? "");
  const senderNick = String(body.senderNick ?? body.userName ?? "");
  const textObj = (body.text ?? {}) as Record<string, unknown>;
  const content = String(textObj.content ?? body.daily_report_text ?? body.content ?? "").trim();

  if (!content) {
    return c.json({
      msgtype: "text",
      text: { content: "请直接发送您今日推进的工作事项，系统将自动为您梳理并同步甘特看板。" },
    });
  }

  const user = await resolveUserByExternalHints(c.env.DB, {
    dingtalkUserId: staffId || undefined,
    name: senderNick || undefined,
  });

  if (!user) {
    return c.json({
      msgtype: "text",
      text: {
        content: `暂未识别到您的钉钉身份（${senderNick || staffId}），请管理员在「人员与职责」中配置您的姓名别名或钉钉 UserID。`,
      },
    });
  }

  const { version, feedback } = await submitReportFromImChannel({
    env: c.env,
    user,
    rawContent: content,
    channelLabel: "钉钉机器人直填",
  });

  return c.json({
    msgtype: "markdown",
    markdown: {
      title: `${user.name} 今日工作梳理已保存`,
      text: `### ${user.name} · 今日梳理已落库 (v${version})\n\n${
        feedback
          ? `- **预期对齐**：${feedback.alignmentLabel}\n- **总结**：${feedback.summary}\n${
              feedback.courseCorrection ? `- **方向校准**：${feedback.courseCorrection}\n` : ""
            }- **下一步建议**：${feedback.nextSteps.join("；")}`
          : "您的日报已安全归档至项目甘特图。"
      }`,
    },
  });
});

// 3B. 钉钉闪记 / 钉钉会议自动归并接口
platformIntegrationRoutes.post("/dingtalk/meeting", async (c) => {
  const { stored } = await loadIntegrationsConfig(c.env.DB);
  if (stored.dingtalk.enabled && !stored.dingtalk.enableFlashMeetingSync) {
    return c.json({ ok: true, skipped: "dingtalk_meeting_sync_disabled" });
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const title = String(body.title ?? body.topic ?? "钉钉会议闪记同步");
  const transcript = String(body.rawTranscript ?? body.transcript ?? body.summary ?? "").trim();
  if (transcript.length < 10) {
    return c.json({ error: "会议转写内容为空或过短" }, 400);
  }
  const result = await ingestAndMergeMeeting({
    env: c.env,
    platform: "dingtalk",
    title,
    meetingDate: typeof body.meetingDate === "string" ? body.meetingDate : getBeijingDateStr(),
    externalUrl: body.url ? String(body.url) : null,
    rawTranscript: transcript,
    createdByUserId: null,
  });
  return c.json({ ok: true, ...result });
});

// 4. 腾讯会议企业版 Webhook 自动接入 (/api/integrations/tencent-meeting/webhook)
platformIntegrationRoutes.all("/tencent-meeting/webhook", async (c) => {
  if (c.req.method === "GET") {
    const checkStr = c.req.query("check_str") ?? "";
    // 腾讯会议 Webhook URL 校验要求原样或 Base64 解码返回 check_str
    try {
      return c.text(atob(checkStr));
    } catch {
      return c.text(checkStr || "ok");
    }
  }

  const { stored } = await loadIntegrationsConfig(c.env.DB);
  if (stored.wecom.enabled && !stored.wecom.enableTencentMeetingWebhook) {
    return c.json({ ok: true, skipped: "tencent_meeting_sync_disabled" });
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const payloadArr = Array.isArray(body.payload) ? body.payload : [body];
  let synced = 0;

  for (const item of payloadArr) {
    const rec = (item ?? {}) as Record<string, unknown>;
    const meetingInfo = (rec.meeting_info ?? rec) as Record<string, unknown>;
    const title = String(meetingInfo.subject ?? rec.title ?? "腾讯会议云录制自动归并");
    const transcript = String(
      rec.transcript ?? rec.rawTranscript ?? rec.minutes ?? ""
    ).trim();
    if (transcript.length >= 10) {
      await ingestAndMergeMeeting({
        env: c.env,
        platform: "wechat_tencent",
        title,
        meetingDate: getBeijingDateStr(),
        externalUrl: rec.url ? String(rec.url) : null,
        rawTranscript: transcript,
        createdByUserId: null,
      });
      synced++;
    }
  }

  return c.json({ ok: true, synced });
});
