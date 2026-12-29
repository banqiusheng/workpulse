import type { WebhookSettings } from "../shared/types";
import type { WorkerEnv } from "./auth";
import { getBeijingDateStr, getWeekdayInfo, safeJsonParse } from "./utils";

const DEFAULT_WEBHOOK: WebhookSettings = {
  enabled: false,
  platform: "wecom",
  webhookUrl: "",
  remindMissingAt18: true,
  pushDigestAt2130: true,
};

export async function loadWebhookSettings(db: D1Database): Promise<WebhookSettings> {
  const row = await db
    .prepare(`SELECT value_json FROM system_settings WHERE key = 'webhook_config'`)
    .first<{ value_json: string }>();
  const parsed = safeJsonParse<Partial<WebhookSettings>>(row?.value_json, {});
  return {
    enabled: Boolean(parsed.enabled ?? DEFAULT_WEBHOOK.enabled),
    platform: parsed.platform ?? DEFAULT_WEBHOOK.platform,
    webhookUrl: (parsed.webhookUrl ?? "").trim(),
    remindMissingAt18: parsed.remindMissingAt18 ?? true,
    pushDigestAt2130: parsed.pushDigestAt2130 ?? true,
  };
}

export async function sendGroupWebhookMessage(params: {
  platform: WebhookSettings["platform"];
  webhookUrl: string;
  title: string;
  markdownLines: string[];
  actionUrl?: string;
  actionLabel?: string;
}): Promise<void> {
  const { platform, webhookUrl, title, markdownLines, actionUrl, actionLabel } = params;
  if (!webhookUrl) {
    throw new Error("未配置群机器人 Webhook 地址");
  }

  const linkLine = actionUrl ? `\n\n👉 [${actionLabel || "点击立即填写今日日报"}](${actionUrl})` : "";
  const content = `**${title}**\n${markdownLines.join("\n")}${linkLine}`;
  let payload: unknown;

  if (platform === "wecom") {
    payload = {
      msgtype: "markdown",
      markdown: { content },
    };
  } else if (platform === "dingtalk") {
    payload = actionUrl
      ? {
          msgtype: "actionCard",
          actionCard: {
            title,
            text: `### ${title}\n\n${markdownLines.join("\n\n")}`,
            singleTitle: actionLabel || "立即填写今日日报",
            singleURL: actionUrl,
          },
        }
      : {
          msgtype: "markdown",
          markdown: { title, text: content },
        };
  } else {
    // 飞书自定义机器人卡片（自带一键跳转填报按钮）
    const elements: Array<Record<string, unknown>> = [
      {
        tag: "markdown",
        content: markdownLines.join("\n"),
      },
    ];
    if (actionUrl) {
      elements.push({
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: actionLabel || "立即填写今日日报" },
            type: "primary",
            url: actionUrl,
          },
        ],
      });
    }
    payload = {
      msg_type: "interactive",
      card: {
        header: {
          template: "orange",
          title: { tag: "plain_text", content: title },
        },
        elements,
      },
    };
  }

  const resp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Webhook 推送失败 (HTTP ${resp.status}): ${body.slice(0, 160)}`);
  }
}

export async function buildAndSendReportNotification(
  env: WorkerEnv,
  mode: "missing_reminder" | "daily_digest",
  dateStr = getBeijingDateStr(),
  force = false,
  originUrl = ""
): Promise<{ sent: boolean; reason?: string }> {
  const settings = await loadWebhookSettings(env.DB);
  if (!force) {
    if (!settings.enabled || !settings.webhookUrl) {
      return { sent: false, reason: "群机器人推送未启用" };
    }
    const wk = getWeekdayInfo(dateStr);
    if (!wk.isWorkday) {
      return { sent: false, reason: "非工作日跳过自动推送" };
    }
  }
  if (!settings.webhookUrl) {
    throw new Error("请先在「系统设置」中填写群机器人 Webhook 地址");
  }

  const checkinUrl = originUrl ? `${originUrl.replace(/\/+$/, "")}/checkin` : undefined;

  const [usersRes, reportsRes, exemptRes, projectsRes] = await Promise.all([
    env.DB.prepare(`SELECT id, name FROM users WHERE is_active = 1 ORDER BY name ASC`).all<{
      id: string;
      name: string;
    }>(),
    env.DB.prepare(`SELECT user_id FROM daily_reports WHERE report_date = ?`)
      .bind(dateStr)
      .all<{ user_id: string }>(),
    env.DB.prepare(`SELECT user_id FROM attendance_exemptions WHERE exempt_date = ?`)
      .bind(dateStr)
      .all<{ user_id: string }>(),
    env.DB.prepare(
      `SELECT name, overall_progress, health_status, ai_project_assessment_json
       FROM projects WHERE status = 'active' ORDER BY updated_at DESC`
    ).all<Record<string, unknown>>(),
  ]);

  const submittedIds = new Set((reportsRes.results ?? []).map((r) => r.user_id));
  const exemptIds = new Set((exemptRes.results ?? []).map((e) => e.user_id));
  const allUsers = usersRes.results ?? [];

  const missingNames = allUsers
    .filter((u) => !submittedIds.has(u.id) && !exemptIds.has(u.id))
    .map((u) => u.name);

  if (mode === "missing_reminder") {
    if (missingNames.length === 0 && !force) {
      return { sent: false, reason: "今日全员已交齐，无需催交" };
    }
    const lines =
      missingNames.length > 0
        ? [
            `日期：${dateStr}`,
            `已交：${submittedIds.size} 人 ｜ 请假免交：${exemptIds.size} 人`,
            `待梳理汇报：${missingNames.join("、")}`,
            `花 1 分钟随手记录今日推进的工作，AI 将帮你梳理产出、校准方向并同步项目甘特图。`,
          ]
        : [`日期：${dateStr}`, `今日团队全员（${submittedIds.size} 人）已完成工作梳理与日报提交！`];

    await sendGroupWebhookMessage({
      platform: settings.platform,
      webhookUrl: settings.webhookUrl,
      title: `每日工作梳理与日报打卡 · ${dateStr}`,
      markdownLines: lines,
      actionUrl: checkinUrl,
      actionLabel: "立即填写今日日报",
    });
    return { sent: true };
  }

  const healthLabel: Record<string, string> = {
    on_track: "正常推进",
    at_risk: "存在风险",
    delayed: "进度滞后",
  };

  const projLines = (projectsRes.results ?? []).map((p) => {
    const assess = safeJsonParse<{ executiveSummary?: string } | null>(
      p.ai_project_assessment_json as string | null,
      null
    );
    const st = healthLabel[String(p.health_status)] ?? "推进中";
    const summary = assess?.executiveSummary ? ` — ${assess.executiveSummary}` : "";
    return `- **${String(p.name)}**（${Number(p.overall_progress ?? 0)}% · ${st}）${summary}`;
  });

  await sendGroupWebhookMessage({
    platform: settings.platform,
    webhookUrl: settings.webhookUrl,
    title: `每日 AI 项目进展简报 · ${dateStr}`,
    markdownLines: [
      `团队提交：已交 ${submittedIds.size} 人 / 待交 ${missingNames.length} 人 / 免交 ${exemptIds.size} 人`,
      ...(missingNames.length > 0 ? [`待补交人员：${missingNames.join("、")}`] : []),
      "",
      "**活跃项目实时状态：**",
      ...(projLines.length > 0 ? projLines : ["- 暂无进行中项目"]),
    ],
    actionUrl: originUrl,
    actionLabel: "打开项目甘特看板",
  });

  return { sent: true };
}
