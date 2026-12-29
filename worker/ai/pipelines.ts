import { z } from "zod";
import type { WorkerEnv } from "../auth";
import { callStructuredLlm } from "./gateway";
import {
  clampAiProgress,
  computeEffectiveProgress,
  formatUtcDateToYmd,
  getBeijingDateStr,
  getNowIso,
  parseYmdToUtcDate,
  safeJsonParse,
} from "../utils";
import type {
  GrowthDimensions,
  MeetingParsedSummary,
  MeetingPlatform,
  ProjectAssessment,
} from "../../shared/types";

export function addDaysYmd(ymd: string, days: number): string {
  const dt = parseYmdToUtcDate(ymd);
  return formatUtcDateToYmd(new Date(dt.getTime() + days * 86400000));
}

// ============================================================================
// 1. 项目阶段里程碑 + 每人核心交付基线 + 甘特排期 AI 拆解管线
// ============================================================================

const DecomposedBaselineSchema = z.object({
  milestones: z
    .array(
      z.object({
        existingId: z.string().nullable().optional(),
        title: z.string().min(1),
        acceptanceCriteria: z.string().default(""),
        startDate: z.string().nullable().optional(),
        targetDate: z.string().nullable().optional(),
      })
    )
    .min(1)
    .max(8),
  memberDeliverables: z
    .array(
      z.object({
        existingId: z.string().nullable().optional(),
        userId: z.string().min(1),
        milestoneIndex: z.number().int().min(0).optional(),
        title: z.string().min(1),
        expectedOutcome: z.string().default(""),
        priority: z.enum(["P0", "P1", "P2"]).default("P1"),
        startDate: z.string().nullable().optional(),
        endDate: z.string().nullable().optional(),
      })
    )
    .min(1)
    .max(40),
});

export type DecomposedBaselineResult = z.infer<typeof DecomposedBaselineSchema>;

export async function decomposeProjectBaseline(params: {
  env: WorkerEnv;
  project: {
    name: string;
    description: string;
    stage: string;
    startDate: string | null;
    targetDate: string | null;
  };
  members: Array<{
    userId: string;
    userName: string;
    jobTitle: string;
    generalResponsibilities: string;
    projectRole: string;
    projectResponsibilities: string;
  }>;
  existingMilestones: Array<{
    id: string;
    title: string;
    status: string;
    effectiveProgress: number;
    startDate?: string | null;
    targetDate?: string | null;
  }>;
  existingDeliverables: Array<{
    id: string;
    userId: string;
    title: string;
    status: string;
    effectiveProgress: number;
    startDate?: string | null;
    endDate?: string | null;
  }>;
}): Promise<DecomposedBaselineResult> {
  const today = getBeijingDateStr();
  const baseStart = params.project.startDate || today;
  const baseEnd =
    params.project.targetDate && params.project.targetDate >= baseStart
      ? params.project.targetDate
      : addDaysYmd(baseStart, 14);

  const systemPrompt = `你是一位资深研发与业务项目管理专家。
请根据「项目目标背景、排期范围（基准起点 ${baseStart}，目标节点 ${baseEnd}）」以及「项目成员的公司级常态职责 + 本项目专项职责」，将项目拆解为可直接渲染在【人物×工作内容甘特图】上的：
1) 阶段里程碑（milestones，建议 2~4 个阶段节点，每个阶段必须规划合理的 startDate 和 targetDate，格式 YYYY-MM-DD）；
2) 每人核心交付基线（memberDeliverables，每位成员聚焦 2~4 项可验证产出，每项必须规划合理的 startDate 和 endDate，格式 YYYY-MM-DD，体现先后排期节奏，方便甘特图直观展示谁在哪几天负责哪块工作）。

增量保护原则：
- 如果传入了 existingMilestones / existingDeliverables，对于仍有效或已有进展的项，请务必保留其 existingId（若其原先缺少日期则为其补全合理的 startDate / endDate），仅针对新需求或新成员新增项（新项 existingId 设为 null）。
- memberDeliverables 中的 userId 必须严格使用输入成员列表中的真实 userId。

严格输出 JSON：
{
  "milestones": [
    { "existingId": null, "title": "阶段名称", "acceptanceCriteria": "验收标准", "startDate": "YYYY-MM-DD", "targetDate": "YYYY-MM-DD" }
  ],
  "memberDeliverables": [
    { "existingId": null, "userId": "成员真实userId", "milestoneIndex": 0, "title": "核心交付项名称", "expectedOutcome": "交付验收标准", "priority": "P0", "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" }
  ]
}`;

  const userPrompt = JSON.stringify(
    {
      today,
      project: params.project,
      members: params.members,
      existingMilestones: params.existingMilestones,
      existingDeliverables: params.existingDeliverables,
    },
    null,
    2
  );

  return callStructuredLlm({
    env: params.env,
    tier: "reasoning",
    systemPrompt,
    userPrompt,
    schema: DecomposedBaselineSchema,
  });
}

// ============================================================================
// 2. 日报提交前防误判轻量预检管线
// ============================================================================

const PrecheckSchema = z.object({
  needsClarification: z.boolean(),
  question: z.string().nullable().default(null),
});

export async function precheckDailyReport(params: {
  env: WorkerEnv;
  user: { name: string; jobTitle: string; generalResponsibilities: string };
  rawContent: string;
  activeDeliverables: Array<{
    projectName: string;
    title: string;
    priority: string;
    effectiveProgress: number;
    endDate?: string | null;
    sourceMeetingTitle?: string | null;
  }>;
}): Promise<{ needsClarification: boolean; question: string | null }> {
  const trimmed = params.rawContent.trim();
  if (trimmed.length < 8) {
    return {
      needsClarification: true,
      question: "今天的记录稍显简略，能否补充一句具体推进的事项、产出或遇到的阻碍？这样我能更准确帮你梳理和规划下一步。",
    };
  }

  // 【会议决议反向盯防硬机制】：若存在临近截止（剩 <= 2 天或已逾期）的未完结会议交办事项且日报只字未提，主动温和追问！
  const urgentThreshold = addDaysYmd(getBeijingDateStr(), 2);
  for (const d of params.activeDeliverables) {
    if (d.sourceMeetingTitle && d.endDate && d.endDate <= urgentThreshold) {
      const cleanTitle = d.title.replace(/[（）()【】\[\]·\s]/g, "");
      const keywords: string[] = [];
      for (let i = 0; i <= cleanTitle.length - 2; i += 2) {
        keywords.push(cleanTitle.slice(i, i + 2));
      }
      const mentioned = keywords.some((kw) => kw.length >= 2 && trimmed.includes(kw));
      if (!mentioned) {
        return {
          needsClarification: true,
          question: `【会议交办跟进】《${d.sourceMeetingTitle}》定下由您负责的「${d.title}」（截止 ${d.endDate}）今日有推进或遇到卡点吗？补充一句可同步更新甘特看板。`,
        };
      }
    }
  }

  const systemPrompt = `你是团队贴心的每日工作梳理教练。员工刚写完今日工作草稿，请快速判断是否需要温和追问 1 句话以防误判。
仅在以下情况将 needsClarification 设为 true：
1) 表述过于空泛（如只写“今天写代码、开会”，看不出具体推进了哪件事或什么结果）；
2) 手头有明确的 P0/P1 项目交付项，但整篇日报全是无关杂事且未说明原因（如是否有临时紧急插单或外部阻塞）。
若已写清具体工作，直接放行（needsClarification: false, question: null）。追问不超过 45 字。
输出 JSON：{ "needsClarification": boolean, "question": string | null }`;

  return callStructuredLlm({
    env: params.env,
    tier: "fast",
    systemPrompt,
    userPrompt: JSON.stringify(
      {
        member: params.user,
        activeDeliverables: params.activeDeliverables,
        draftDailyReport: trimmed,
      },
      null,
      2
    ),
    schema: PrecheckSchema,
  });
}

// ============================================================================
// 3. 日报 / 周报分拣 + 「梳理·纠偏·成长」教练反馈 + 管理双视角 + 项目联动引擎
// ============================================================================

const ReportEvaluationObjectSchema = z.object({
  routedItems: z
    .array(
      z.object({
        projectId: z.string().nullable().default(null),
        milestoneId: z.string().nullable().default(null),
        deliverableId: z.string().nullable().default(null),
        extractedWork: z.string().min(1),
        impactNote: z.string().default(""),
        blockerNote: z.string().nullable().default(null),
        updatedDeliverableAiProgress: z.number().min(0).max(90).nullable().optional(),
        suggestedDeliverableStatus: z
          .enum(["pending", "in_progress", "ready_for_review"])
          .catch("in_progress")
          .nullable()
          .optional(),
      })
    )
    .default([]),
  employeeFeedback: z
    .object({
      alignmentLabel: z
        .enum([
          "符合项目预期",
          "基本符合（含日常/临时支撑）",
          "偏离当前阶段重点",
          "信息待细化",
        ])
        .catch("基本符合（含日常/临时支撑）"),
      summary: z.string().default("已完成今日工作记录梳理与项目进度归集。"),
      workStructuring: z.array(z.string()).default([]),
      recognizedProgress: z.array(z.string()).default([]),
      courseCorrection: z
        .string()
        .nullable()
        .optional()
        .transform((v) => v ?? undefined),
      gentleReminder: z
        .string()
        .nullable()
        .optional()
        .transform((v) => v ?? undefined),
      nextSteps: z
        .array(z.string())
        .default(["继续按计划推进当前负责的核心交付事项"])
        .transform((arr) =>
          arr.length > 0 ? arr.slice(0, 5) : ["继续按计划推进当前负责的核心交付事项"]
        ),
      growthAdvice: z
        .string()
        .nullable()
        .optional()
        .transform((v) => v ?? undefined),
    })
    .default({}),
  managerEval: z
    .object({
      signal: z.enum(["aligned", "drifting", "at_risk", "low_info"]).catch("aligned"),
      headline: z.string().default("工作推进正常"),
      riskFlags: z.array(z.string()).default([]),
      focusRatioEstimate: z.number().min(0).max(100).catch(80),
      recommendedManagerAction: z
        .string()
        .nullable()
        .optional()
        .transform((v) => v ?? undefined),
    })
    .default({}),
});

const ReportEvaluationSchema = z.preprocess((val) => {
  if (Array.isArray(val)) {
    return { routedItems: val, employeeFeedback: {}, managerEval: {} };
  }
  return val;
}, ReportEvaluationObjectSchema);

const ProjectHealthEvalSchema = z.object({
  healthStatus: z.enum(["on_track", "at_risk", "delayed"]),
  executiveSummary: z.string().min(1),
  keyAdvances: z.array(z.string()).default([]),
  bottlenecksAndRisks: z.array(z.string()).default([]),
  recommendedActions: z.array(z.string()).default([]),
});

export async function evaluateReportAndSyncProjects(params: {
  env: WorkerEnv;
  sourceType: "daily" | "weekly";
  reportId: string;
  reportDate: string;
  userId: string;
  rawTextForAi: string;
  executionCtx?: { waitUntil(promise: Promise<unknown>): void };
}): Promise<void> {
  const { env, sourceType, reportId, reportDate, userId, rawTextForAi, executionCtx } = params;
  const nowIso = getNowIso();

  const userRow = await env.DB.prepare(
    `SELECT id, name, job_title, general_responsibilities FROM users WHERE id = ?`
  )
    .bind(userId)
    .first<{ id: string; name: string; job_title: string; general_responsibilities: string }>();

  if (!userRow) return;

  const membershipsRes = await env.DB.prepare(
    `SELECT pm.project_id, pm.project_role, pm.project_responsibilities,
            p.name AS project_name, p.code AS project_code, p.description AS project_desc,
            p.stage, p.target_date
     FROM project_members pm
     JOIN projects p ON p.id = pm.project_id
     WHERE pm.user_id = ? AND p.status IN ('planning', 'active')`
  )
    .bind(userId)
    .all<Record<string, unknown>>();

  const memberships = membershipsRes.results ?? [];
  const projectIds = memberships.map((m) => String(m.project_id));

  let candidateMilestones: Array<Record<string, unknown>> = [];
  let candidateDeliverables: Array<Record<string, unknown>> = [];

  if (projectIds.length > 0) {
    const placeholders = projectIds.map(() => "?").join(",");
    const msRes = await env.DB.prepare(
      `SELECT id, project_id, title, acceptance_criteria, start_date, target_date, status, ai_progress, manual_progress
       FROM project_milestones WHERE project_id IN (${placeholders}) ORDER BY sort_order ASC`
    )
      .bind(...projectIds)
      .all<Record<string, unknown>>();
    candidateMilestones = msRes.results ?? [];

    const delRes = await env.DB.prepare(
      `SELECT id, project_id, milestone_id, title, expected_outcome, priority, start_date, end_date, status, ai_progress, manual_progress, latest_progress_note
       FROM member_deliverables WHERE user_id = ? AND project_id IN (${placeholders}) ORDER BY sort_order ASC`
    )
      .bind(userId, ...projectIds)
      .all<Record<string, unknown>>();
    candidateDeliverables = delRes.results ?? [];
  }

  const recentReportsRes = await env.DB.prepare(
    `SELECT report_date, raw_content, clarification_answer
     FROM daily_reports
     WHERE user_id = ? AND report_date < ?
     ORDER BY report_date DESC LIMIT 5`
  )
    .bind(userId, reportDate)
    .all<{ report_date: string; raw_content: string; clarification_answer: string | null }>();

  const validProjectIds = new Set(projectIds);
  const validMilestoneIds = new Set(candidateMilestones.map((m) => String(m.id)));
  const validDeliverableIds = new Set(candidateDeliverables.map((d) => String(d.id)));

  const systemPrompt = `你是一位兼具工程洞察力与人才成长教练思维的研发管理导师。
本工具最核心的使命是：**帮每位员工清晰梳理今天做了什么、针对他负责的事项及时发现并纠正偏差、指引他下一步如何行动与专业成长**；同时将工作自动归集到项目进展中。

请分析员工提交的${sourceType === "daily" ? "日报" : "周报"}，严格完成以下三部分：

一、【智能分拣 routedItems】
- 拆分为 1~6 条独立工作事项，匹配真实 projectId、milestoneId、deliverableId；非项目杂事全部设为 null。
- 若推进了具体 deliverableId，估算累计完成度 updatedDeliverableAiProgress（0~90 整数，封顶 90 代表待人工验收）及状态 suggestedDeliverableStatus。

二、【员工成长教练反馈 employeeFeedback（员工本人可见，真诚、具体、有启发性）】
- alignmentLabel：["符合项目预期", "基本符合（含日常/临时支撑）", "偏离当前阶段重点", "信息待细化"] 四选一。
- summary：总体评价今日产出价值与负责事项的契合度。
- workStructuring：帮员工把零散流水账梳理提炼为 1~4 条结构清晰的「价值产出点」（告诉他今天实际沉淀了什么）。
- recognizedProgress：已确认推进的关键节点。
- courseCorrection：【重点·动作纠偏】针对他负责的核心交付项与甘特排期，检查他今天在干的事情在优先级、工作方法或时间分配上有没有需要及时纠正的地方（若有偏离或陷在边缘细节，温和但明确地指出该如何纠偏；若非常聚焦，也给出保持节奏的具体提醒）。
- nextSteps：明日/下阶段最关键的 1~3 条具体推进动作。
- growthAdvice：【重点·成长建议】结合他的岗位职责与近期连续表现，给出 1 句切实可落地的能力进阶或工作方法成长建议（如系统化思考、提前暴露风险、自动化提效、验收闭环意识等）。

三、【管理视角私密诊断 managerEval（仅管理员可见，直白呈现风险）】
- signal："aligned" | "drifting" | "at_risk" | "low_info"
- headline：25 字以内直白管理判断。
- riskFlags：具体风险标签（如连续多日卡点、主线未推进、表述空泛）。
- focusRatioEstimate：0~100 主线精力占比估算。
- recommendedManagerAction：管理员是否需介入支持或对齐。

严格仅输出如下根级 JSON 对象（顶层必须是包含 routedItems、employeeFeedback、managerEval 三个键的 Object，严禁直接返回顶层数组）：
{
  "routedItems": [
    {
      "projectId": "匹配的项目ID或null",
      "milestoneId": "匹配的里程碑ID或null",
      "deliverableId": "匹配的交付项ID或null",
      "extractedWork": "提炼的具体推进事项",
      "impactNote": "产出价值或影响说明",
      "blockerNote": null,
      "updatedDeliverableAiProgress": 35,
      "suggestedDeliverableStatus": "in_progress"
    }
  ],
  "employeeFeedback": {
    "alignmentLabel": "基本符合（含日常/临时支撑）",
    "summary": "总体评价今日工作与职责契合度",
    "workStructuring": ["价值产出点1", "价值产出点2"],
    "recognizedProgress": ["已确认推进的节点"],
    "courseCorrection": "针对负责事项的方向校准建议",
    "nextSteps": ["明日关键推进动作1", "动作2"],
    "growthAdvice": "可落地的个人工作方法或能力成长建议"
  },
  "managerEval": {
    "signal": "aligned",
    "headline": "25字以内管理诊断结论",
    "riskFlags": [],
    "focusRatioEstimate": 80,
    "recommendedManagerAction": "无需额外介入或具体建议"
  }
}`;

  const userPrompt = JSON.stringify(
    {
      reportType: sourceType,
      reportDate,
      member: {
        name: userRow.name,
        jobTitle: userRow.job_title,
        generalResponsibilities: userRow.general_responsibilities,
      },
      assignedProjects: memberships.map((m) => ({
        projectId: m.project_id,
        projectName: m.project_name,
        projectStage: m.stage,
        targetDate: m.target_date,
        projectRole: m.project_role,
        projectResponsibilities: m.project_responsibilities,
      })),
      candidateMilestones: candidateMilestones.map((m) => ({
        milestoneId: m.id,
        projectId: m.project_id,
        title: m.title,
        startDate: m.start_date,
        targetDate: m.target_date,
        currentProgress: computeEffectiveProgress(
          Number(m.ai_progress ?? 0),
          m.manual_progress as number | null,
          String(m.status)
        ),
      })),
      candidateDeliverables: candidateDeliverables.map((d) => ({
        deliverableId: d.id,
        projectId: d.project_id,
        milestoneId: d.milestone_id,
        title: d.title,
        expectedOutcome: d.expected_outcome,
        priority: d.priority,
        startDate: d.start_date,
        endDate: d.end_date,
        status: d.status,
        currentEffectiveProgress: computeEffectiveProgress(
          Number(d.ai_progress ?? 0),
          d.manual_progress as number | null,
          String(d.status)
        ),
      })),
      recentHistoryReports: recentReportsRes.results ?? [],
      currentSubmissionText: rawTextForAi,
    },
    null,
    2
  );

  const evalResult = await callStructuredLlm({
    env,
    tier: "reasoning",
    systemPrompt,
    userPrompt,
    schema: ReportEvaluationSchema,
  });

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `DELETE FROM project_progress_logs WHERE source_type = ? AND source_report_id = ?`
    ).bind(sourceType, reportId),
  ];

  const touchedProjectIds = new Set<string>();

  for (const item of evalResult.routedItems) {
    const safeProjId = item.projectId && validProjectIds.has(item.projectId) ? item.projectId : null;
    const safeMsId =
      safeProjId && item.milestoneId && validMilestoneIds.has(item.milestoneId)
        ? item.milestoneId
        : null;
    const safeDelId =
      safeProjId && item.deliverableId && validDeliverableIds.has(item.deliverableId)
        ? item.deliverableId
        : null;

    if (safeProjId) touchedProjectIds.add(safeProjId);

    statements.push(
      env.DB.prepare(
        `INSERT INTO project_progress_logs
         (id, source_type, source_label, source_report_id, user_id, log_date, project_id, milestone_id, deliverable_id, extracted_work, impact_note, blocker_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        sourceType,
        sourceType === "daily" ? "日报归集" : "周报归集",
        reportId,
        userId,
        reportDate,
        safeProjId,
        safeMsId,
        safeDelId,
        item.extractedWork,
        item.impactNote ?? "",
        item.blockerNote ?? null,
        nowIso
      )
    );

    if (safeDelId) {
      const existingDel = candidateDeliverables.find((d) => String(d.id) === safeDelId);
      const isVerifiedDone = existingDel && String(existingDel.status) === "verified_done";
      if (!isVerifiedDone) {
        const nextAiProg =
          item.updatedDeliverableAiProgress !== null &&
          item.updatedDeliverableAiProgress !== undefined
            ? clampAiProgress(item.updatedDeliverableAiProgress)
            : clampAiProgress(Number(existingDel?.ai_progress ?? 0));
        const nextStatus =
          item.suggestedDeliverableStatus ?? String(existingDel?.status ?? "in_progress");

        statements.push(
          env.DB.prepare(
            `UPDATE member_deliverables
             SET ai_progress = ?,
                 status = CASE WHEN status = 'verified_done' THEN 'verified_done' ELSE ? END,
                 latest_progress_note = ?,
                 updated_at = ?
             WHERE id = ?`
          ).bind(nextAiProg, nextStatus, `[${reportDate}] ${item.extractedWork}`, nowIso, safeDelId)
        );
      }
    }
  }

  const normalizedFeedback = {
    ...evalResult.employeeFeedback,
    gentleReminder:
      evalResult.employeeFeedback.courseCorrection || evalResult.employeeFeedback.gentleReminder,
  };

  const tableName = sourceType === "daily" ? "daily_reports" : "weekly_reports";
  statements.push(
    env.DB.prepare(
      `UPDATE ${tableName}
       SET ai_status = 'completed',
           ai_error = NULL,
           employee_feedback_json = ?,
           manager_eval_json = ?,
           updated_at = ?
       WHERE id = ?`
    ).bind(
      JSON.stringify(normalizedFeedback),
      JSON.stringify(evalResult.managerEval),
      nowIso,
      reportId
    )
  );

  await env.DB.batch(statements);

  for (const projectId of touchedProjectIds) {
    if (executionCtx && typeof executionCtx.waitUntil === "function") {
      // 先同步刷新数值进度，再将项目级 AI 综述放到后台异步刷新，提交响应提速一倍
      await refreshProjectProgressAndAssessment(env, projectId, false);
      executionCtx.waitUntil(
        refreshProjectProgressAndAssessment(env, projectId, true).catch(() => {})
      );
    } else {
      await refreshProjectProgressAndAssessment(env, projectId, true);
    }
  }
}

export async function refreshProjectProgressAndAssessment(
  env: WorkerEnv,
  projectId: string,
  runLlmAssessment = true
): Promise<void> {
  const nowIso = getNowIso();
  const project = await env.DB.prepare(`SELECT * FROM projects WHERE id = ?`)
    .bind(projectId)
    .first<Record<string, unknown>>();
  if (!project) return;

  const milestonesRes = await env.DB.prepare(
    `SELECT * FROM project_milestones WHERE project_id = ? ORDER BY sort_order ASC`
  )
    .bind(projectId)
    .all<Record<string, unknown>>();
  const milestones = milestonesRes.results ?? [];

  const deliverablesRes = await env.DB.prepare(
    `SELECT d.*, u.name AS user_name
     FROM member_deliverables d
     JOIN users u ON u.id = d.user_id
     WHERE d.project_id = ?
     ORDER BY d.sort_order ASC`
  )
    .bind(projectId)
    .all<Record<string, unknown>>();
  const deliverables = deliverablesRes.results ?? [];

  const msUpdates: D1PreparedStatement[] = [];
  const milestoneEffectiveScores: number[] = [];

  for (const ms of milestones) {
    const msId = String(ms.id);
    const linked = deliverables.filter((d) => String(d.milestone_id ?? "") === msId);
    let computedAi = Number(ms.ai_progress ?? 0);
    if (linked.length > 0) {
      const sum = linked.reduce(
        (acc, d) =>
          acc +
          computeEffectiveProgress(
            Number(d.ai_progress ?? 0),
            d.manual_progress as number | null,
            String(d.status)
          ),
        0
      );
      computedAi = clampAiProgress(Math.round(sum / linked.length));
      if (String(ms.status) !== "verified_done") {
        const nextMsStatus =
          computedAi > 0 && String(ms.status) === "pending" ? "in_progress" : String(ms.status);
        msUpdates.push(
          env.DB.prepare(
            `UPDATE project_milestones SET ai_progress = ?, status = ?, updated_at = ? WHERE id = ?`
          ).bind(computedAi, nextMsStatus, nowIso, msId)
        );
      }
    }

    const eff = computeEffectiveProgress(
      computedAi,
      ms.manual_progress as number | null,
      String(ms.status)
    );
    milestoneEffectiveScores.push(eff);
  }

  if (msUpdates.length > 0) {
    await env.DB.batch(msUpdates);
  }

  let overallProgress = Number(project.overall_progress ?? 0);
  if (deliverables.length > 0) {
    const delScores = deliverables.map((d) =>
      computeEffectiveProgress(
        Number(d.ai_progress ?? 0),
        d.manual_progress as number | null,
        String(d.status)
      )
    );
    overallProgress = Math.round(delScores.reduce((a, b) => a + b, 0) / delScores.length);
  } else if (milestoneEffectiveScores.length > 0) {
    overallProgress = Math.round(
      milestoneEffectiveScores.reduce((a, b) => a + b, 0) / milestoneEffectiveScores.length
    );
  }

  if (!runLlmAssessment) {
    await env.DB.prepare(`UPDATE projects SET overall_progress = ?, updated_at = ? WHERE id = ?`)
      .bind(overallProgress, nowIso, projectId)
      .run();
    return;
  }

  const logsRes = await env.DB.prepare(
    `SELECT l.log_date, l.source_label, l.extracted_work, l.impact_note, l.blocker_note, u.name AS user_name
     FROM project_progress_logs l
     JOIN users u ON u.id = l.user_id
     WHERE l.project_id = ?
     ORDER BY l.log_date DESC, l.created_at DESC LIMIT 15`
  )
    .bind(projectId)
    .all<Record<string, unknown>>();

  try {
    const healthEval = await callStructuredLlm({
      env,
      tier: "fast",
      systemPrompt: `你是项目PMO总监。根据项目目标日期、阶段里程碑与每人交付项甘特进度、以及最近团队汇报和会议归集的进展流水，评估项目整体健康度。
输出 JSON：
{
  "healthStatus": "on_track" | "at_risk" | "delayed",
  "executiveSummary": "60~120字的项目整体进展判断",
  "keyAdvances": ["近期关键进展1", "关键进展2"],
  "bottlenecksAndRisks": ["当前卡点或滞后风险（无则空数组）"],
  "recommendedActions": ["下一步推进或协调建议1", "建议2"]
}`,
      userPrompt: JSON.stringify(
        {
          project: {
            name: project.name,
            description: project.description,
            stage: project.stage,
            targetDate: project.target_date,
            overallProgress,
          },
          deliverables: deliverables.map((d) => ({
            owner: d.user_name,
            title: d.title,
            priority: d.priority,
            startDate: d.start_date,
            endDate: d.end_date,
            status: d.status,
            progress: computeEffectiveProgress(
              Number(d.ai_progress ?? 0),
              d.manual_progress as number | null,
              String(d.status)
            ),
            latestNote: d.latest_progress_note,
          })),
          recentProgressLogs: logsRes.results ?? [],
        },
        null,
        2
      ),
      schema: ProjectHealthEvalSchema,
    });

    const assessmentPayload: ProjectAssessment = {
      ...healthEval,
      evaluatedAt: nowIso,
    };

    await env.DB.prepare(
      `UPDATE projects
       SET overall_progress = ?,
           health_status = ?,
           ai_project_assessment_json = ?,
           updated_at = ?
       WHERE id = ?`
    )
      .bind(
        overallProgress,
        healthEval.healthStatus,
        JSON.stringify(assessmentPayload),
        nowIso,
        projectId
      )
      .run();
  } catch {
    await env.DB.prepare(`UPDATE projects SET overall_progress = ?, updated_at = ? WHERE id = ?`)
      .bind(overallProgress, nowIso, projectId)
      .run();
  }
}

// ============================================================================
// 4. 基于本周日报 + 本周已归并会议纪要 一键生成周报初稿管线
// ============================================================================

const WeeklyDraftSchema = z.object({
  summaryContent: z.string().min(1),
  reflectionAndBlockers: z.string().default(""),
  nextWeekPlan: z.string().min(1),
  untouchedDeliverableReminders: z.array(z.string()).default([]),
});

export async function generateWeeklyDraftFromDaily(params: {
  env: WorkerEnv;
  userId: string;
  weekStartDate: string;
  weekEndDate: string;
}): Promise<z.infer<typeof WeeklyDraftSchema>> {
  const { env, userId, weekStartDate, weekEndDate } = params;

  const [userRow, dailyRes, deliverablesRes, meetingLogsRes, meetingsRes] = await Promise.all([
    env.DB.prepare(`SELECT name, job_title, general_responsibilities FROM users WHERE id = ?`)
      .bind(userId)
      .first<{ name: string; job_title: string; general_responsibilities: string }>(),
    env.DB.prepare(
      `SELECT report_date, raw_content, clarification_answer
       FROM daily_reports
       WHERE user_id = ? AND report_date >= ? AND report_date <= ?
       ORDER BY report_date ASC`
    )
      .bind(userId, weekStartDate, weekEndDate)
      .all<{ report_date: string; raw_content: string; clarification_answer: string | null }>(),
    env.DB.prepare(
      `SELECT d.title, d.priority, d.status, d.ai_progress, d.manual_progress, p.name AS project_name
       FROM member_deliverables d
       JOIN projects p ON p.id = d.project_id
       WHERE d.user_id = ? AND p.status IN ('planning', 'active')
       ORDER BY p.name ASC, d.sort_order ASC`
    )
      .bind(userId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT l.log_date, l.extracted_work, l.impact_note, p.name AS project_name
       FROM project_progress_logs l
       LEFT JOIN projects p ON p.id = l.project_id
       WHERE l.user_id = ? AND l.meeting_id IS NOT NULL AND l.log_date >= ? AND l.log_date <= ?`
    )
      .bind(userId, weekStartDate, weekEndDate)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT title, platform, meeting_date, ai_summary_json
       FROM meeting_records
       WHERE meeting_date >= ? AND meeting_date <= ?
       ORDER BY meeting_date ASC`
    )
      .bind(weekStartDate, weekEndDate)
      .all<{ title: string; platform: string; meeting_date: string; ai_summary_json: string | null }>(),
  ]);

  const relevantMeetings = (meetingsRes.results ?? [])
    .map((m) => ({
      title: m.title,
      platform: m.platform,
      date: m.meeting_date,
      summary: safeJsonParse<MeetingParsedSummary | null>(m.ai_summary_json, null),
    }))
    .filter(
      (m) =>
        m.summary &&
        (m.summary.attendeeNames.some((n) => userRow?.name && n.includes(userRow.name)) ||
          m.summary.projectDecisions.some((d) => d.ownerName === userRow?.name))
    );

  const systemPrompt = `你是高效周报与会议归并助手。请根据该成员本周（${weekStartDate} 至 ${weekEndDate}）提交的日报、本周参会归并的会议决议（relevantMeetings / meetingProgressLogs）以及手头负责的项目交付基线，生成一份条理清晰、去水分的周报初稿。
要求：
1) summaryContent：按项目分点汇总本周实际完成的核心产出，并将本周会议中与他相关的关键决议/评审结论自然归并进去；
2) reflectionAndBlockers：提炼本周暴露过的卡点、需协调事项或工作方式改进复盘；
3) nextWeekPlan：结合未完结的 P0/P1 核心交付项与会议定下的下一步动作，拟定下周重点计划（2~4 条）；
4) untouchedDeliverableReminders：列出手头 P0/P1 基线中本周暂未触及的事项名称。

严格输出如下 JSON 对象（键名必须完全一致）：
{
  "summaryContent": "按项目分点的本周核心产出总结",
  "reflectionAndBlockers": "卡点复盘与需协调事项",
  "nextWeekPlan": "下周重点推进计划",
  "untouchedDeliverableReminders": ["暂未触及的交付项名称"]
}`;

  return callStructuredLlm({
    env,
    tier: "fast",
    systemPrompt,
    userPrompt: JSON.stringify(
      {
        member: userRow,
        weekRange: { weekStartDate, weekEndDate },
        dailyReportsThisWeek: dailyRes.results ?? [],
        meetingProgressLogs: meetingLogsRes.results ?? [],
        relevantMeetings,
        activeDeliverables: (deliverablesRes.results ?? []).map((d) => ({
          projectName: d.project_name,
          title: d.title,
          priority: d.priority,
          progress: computeEffectiveProgress(
            Number(d.ai_progress ?? 0),
            d.manual_progress as number | null,
            String(d.status)
          ),
        })),
      },
      null,
      2
    ),
    schema: WeeklyDraftSchema,
  });
}

// ============================================================================
// 5. 面向全员的「阶段性成长画像」AI 提炼管线
// ============================================================================

const GrowthPortraitSchema = z.object({
  periodLabel: z.string().min(1),
  stagePositioning: z.string().min(1),
  dimensions: z.object({
    focus: z.number().int().min(40).max(98),
    delivery: z.number().int().min(40).max(98),
    problemSolving: z.number().int().min(40).max(98),
    collaboration: z.number().int().min(40).max(98),
    growth: z.number().int().min(40).max(98),
  }),
  strengths: z.array(z.string()).min(1).max(4),
  corrections: z.array(z.string()).min(1).max(3),
  nextGrowthGoals: z.array(z.string()).min(1).max(3),
  keyMilestones: z.array(z.string()).min(1).max(4),
});

export async function generateMemberGrowthPortrait(params: {
  env: WorkerEnv;
  userId: string;
}): Promise<{
  snapshotId: string;
  reportCountBasis: number;
  data: z.infer<typeof GrowthPortraitSchema>;
}> {
  const { env, userId } = params;
  const today = getBeijingDateStr();

  const [userRow, projectsRes, deliverablesRes, dailyRes, weeklyRes, prevSnapsRes] =
    await Promise.all([
      env.DB.prepare(`SELECT id, name, job_title, general_responsibilities FROM users WHERE id = ?`)
        .bind(userId)
        .first<{ id: string; name: string; job_title: string; general_responsibilities: string }>(),
      env.DB.prepare(
        `SELECT p.name, p.stage, pm.project_role, pm.project_responsibilities
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         WHERE pm.user_id = ?`
      )
        .bind(userId)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT d.title, d.priority, d.status, d.ai_progress, d.manual_progress, d.latest_progress_note, p.name AS project_name
         FROM member_deliverables d
         JOIN projects p ON p.id = d.project_id
         WHERE d.user_id = ?`
      )
        .bind(userId)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT report_date, raw_content, employee_feedback_json
         FROM daily_reports WHERE user_id = ? ORDER BY report_date DESC LIMIT 15`
      )
        .bind(userId)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT week_key, summary_content, reflection_and_blockers, next_week_plan
         FROM weekly_reports WHERE user_id = ? ORDER BY week_key DESC LIMIT 4`
      )
        .bind(userId)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT period_label, stage_positioning, dimensions_json, created_at
         FROM member_growth_snapshots WHERE user_id = ? ORDER BY created_at DESC LIMIT 3`
      )
        .bind(userId)
        .all<Record<string, unknown>>(),
    ]);

  if (!userRow) throw new Error("未找到该成员");

  const reportCountBasis = (dailyRes.results?.length ?? 0) + (weeklyRes.results?.length ?? 0);
  const seqNo = (prevSnapsRes.results?.length ?? 0) + 1;

  const systemPrompt = `你是一位关注员工长期成长与实战能力跃迁的组织发展导师。
本画像面向团队全员公开展示，旨在帮助每位成员看清自己的职责主轴、阶段性成长变化、日常工作中需要持续优化的习惯，以及下一阶段的进阶方向（语气温和坦诚、有建设性、有教练感，不搞空洞鸡汤，也不做羞辱式批判）。

请综合该成员的岗位职责、项目分工、交付基线进展、近期日报周报及历史画像快照（若有），输出本期阶段成长画像 JSON：
{
  "periodLabel": "${today.slice(0, 7)} 阶段画像 · 第 ${seqNo} 期",
  "stagePositioning": "一句话精准概括他当前所处的能力与职责成长阶段（20~42字）",
  "dimensions": {
    "focus": 40~98整数（目标聚焦度：主线优先级把控）,
    "delivery": 40~98整数（交付兑现力：产出闭环与质量）,
    "problemSolving": 40~98整数（问题突破力：复杂卡点攻坚）,
    "collaboration": 40~98整数（协作支撑度：上下游配合与日常担当）,
    "growth": 40~98整数（复盘成长力：反思迭代与方法升级）
  },
  "strengths": ["本阶段展现出的具体优势与高光表现1", "表现2"],
  "corrections": ["针对负责事项，日常工作节奏或方式上建议注意校准/优化的点（建设性教练表达）"],
  "nextGrowthGoals": ["下一阶段核心能力进阶目标与实操建议1", "目标2"],
  "keyMilestones": ["当前承担或已推进的代表性成果节点1", "节点2"]
}`;

  const portrait = await callStructuredLlm({
    env,
    tier: "reasoning",
    systemPrompt,
    userPrompt: JSON.stringify(
      {
        today,
        member: userRow,
        projects: projectsRes.results ?? [],
        deliverables: (deliverablesRes.results ?? []).map((d) => ({
          projectName: d.project_name,
          title: d.title,
          priority: d.priority,
          status: d.status,
          progress: computeEffectiveProgress(
            Number(d.ai_progress ?? 0),
            d.manual_progress as number | null,
            String(d.status)
          ),
          latestNote: d.latest_progress_note,
        })),
        recentDailyReports: dailyRes.results ?? [],
        recentWeeklyReports: weeklyRes.results ?? [],
        previousSnapshots: (prevSnapsRes.results ?? []).map((s) => ({
          periodLabel: s.period_label,
          stagePositioning: s.stage_positioning,
          dimensions: safeJsonParse<GrowthDimensions | null>(s.dimensions_json as string, null),
          createdAt: s.created_at,
        })),
      },
      null,
      2
    ),
    schema: GrowthPortraitSchema,
  });

  const snapshotId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO member_growth_snapshots
     (id, user_id, period_label, stage_positioning, dimensions_json, strengths_json, corrections_json, next_growth_goals_json, key_milestones_json, report_count_basis, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      snapshotId,
      userId,
      portrait.periodLabel,
      portrait.stagePositioning,
      JSON.stringify(portrait.dimensions),
      JSON.stringify(portrait.strengths),
      JSON.stringify(portrait.corrections),
      JSON.stringify(portrait.nextGrowthGoals),
      JSON.stringify(portrait.keyMilestones),
      reportCountBasis,
      getNowIso()
    )
    .run();

  return { snapshotId, reportCountBasis, data: portrait };
}

// ============================================================================
// 6. 钉钉 / 飞书 / 微信（腾讯会议）会议内容识别与自动归并引擎
// ============================================================================

const MeetingParseSchema = z.object({
  executiveOverview: z.string().min(1),
  attendeeNames: z.array(z.string()).default([]),
  projectDecisions: z.array(
    z.object({
      projectId: z.string().nullable().default(null),
      projectName: z.string().default("未归属项目 / 综合议题"),
      deliverableId: z.string().nullable().optional(),
      ownerUserId: z.string().nullable().optional(),
      ownerName: z.string().default("待指派"),
      decisionAndProgress: z.string().min(1),
      nextAction: z.string().default(""),
      updatedDeliverableAiProgress: z.number().min(0).max(90).nullable().optional(),
    })
  ),
  actionItems: z
    .array(
      z.object({
        projectId: z.string().nullable().default(null),
        ownerUserId: z.string().nullable().default(null),
        ownerRawName: z.string().default("待指派"),
        title: z.string().min(1),
        expectedOutcome: z.string().default(""),
        priority: z.enum(["P0", "P1", "P2"]).default("P1"),
        dueDate: z.string().nullable().default(null),
        originalQuote: z.string().default(""),
      })
    )
    .default([]),
  weeklyMergeDigest: z.array(z.string()).default([]),
});

export async function ingestAndMergeMeeting(params: {
  env: WorkerEnv;
  platform: MeetingPlatform;
  title: string;
  meetingDate: string;
  externalUrl: string | null;
  rawTranscript: string;
  createdByUserId: string | null;
}): Promise<{
  meetingId: string;
  summary: MeetingParsedSummary;
  syncedProjectCount: number;
  extractedActionCount: number;
}> {
  const { env, platform, title, meetingDate, externalUrl, rawTranscript, createdByUserId } = params;
  const nowIso = getNowIso();

  const [usersRes, projectsRes, deliverablesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, job_title, phone, meeting_aliases FROM users WHERE is_active = 1`
    ).all<{
      id: string;
      name: string;
      job_title: string;
      phone: string;
      meeting_aliases: string;
    }>(),
    env.DB.prepare(
      `SELECT id, name, code, stage, description FROM projects WHERE status IN ('planning', 'active')`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT d.id, d.project_id, d.user_id, d.title, d.priority, d.ai_progress, u.name AS user_name
       FROM member_deliverables d
       JOIN projects p ON p.id = d.project_id
       JOIN users u ON u.id = d.user_id
       WHERE p.status IN ('planning', 'active')`
    ).all<Record<string, unknown>>(),
  ]);

  const users = usersRes.results ?? [];
  const projects = projectsRes.results ?? [];
  const deliverables = deliverablesRes.results ?? [];

  const validUserIds = new Set(users.map((u) => u.id));
  const validProjectIds = new Set(projects.map((p) => String(p.id)));
  const validDeliverableIds = new Set(deliverables.map((d) => String(d.id)));
  const fallbackUserId = createdByUserId ?? users[0]?.id ?? null;

  function matchUserByAlias(candidateId?: string | null, rawName?: string): string | null {
    if (candidateId && validUserIds.has(candidateId)) return candidateId;
    const clean = (rawName ?? "").trim().toLowerCase();
    if (!clean || clean === "待指派" || clean === "团队共同") return null;
    for (const u of users) {
      if (u.name.toLowerCase() === clean || clean.includes(u.name.toLowerCase())) return u.id;
      const aliases = (u.meeting_aliases || "")
        .split(/[,，、;\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (aliases.some((a) => a === clean || clean.includes(a))) return u.id;
    }
    return null;
  }

  const systemPrompt = `你是企业会议决议提取与「责任到人」行动项拆解引擎（对接飞书妙记、钉钉闪记、微信/腾讯会议）。
请分析会议纪要或逐字稿，完成两件事：
1) 提取已确认的项目进展与拍板结论（projectDecisions），用于同步项目进展流水与参会人周报（weeklyMergeDigest）；
2) 提取所有需要会后具体落实到人的待办行动项（actionItems），用于进入「三要素派单确认池」并转化为人物甘特图排期条！

严格要求：
- 匹配人员时请同时参考 teamMembers 中的 name 和 meeting_aliases（语音昵称/简称）；若会上未明确具体哪个人负责，将 ownerUserId 设为 null、ownerRawName 设为 "待指派"（严禁随意编造责任人）。
- actionItems 每项务必包含：
  - projectId（匹配的真实项目 ID，无法确定则为 null）
  - ownerUserId（唯一责任人真实 ID，未定则为 null）
  - ownerRawName（会上提到的责任人称呼或 "待指派"）
  - title（简明可追踪的工作交付项名称）
  - expectedOutcome（具体交付标准）
  - priority（"P0" | "P1" | "P2"）
  - dueDate（根据会议日期 ${meetingDate} 推算出的 YYYY-MM-DD 截止日；若会上完全没提期限则设为 null 交由负责人指定）
  - originalQuote（摘录会议中拍板该事项的一句关键原话，方便甘特图溯源防扯皮）。

严格仅输出如下 JSON 对象（英文键名必须精确一致）：
{
  "executiveOverview": "会议核心拍板结论综述",
  "attendeeNames": ["参会人1", "参会人2"],
  "projectDecisions": [
    {
      "projectId": "真实项目ID或null",
      "projectName": "项目名称",
      "deliverableId": null,
      "ownerUserId": "真实用户ID或null",
      "ownerName": "负责人姓名",
      "decisionAndProgress": "拍板结论或确认进展",
      "nextAction": "下一步动作",
      "updatedDeliverableAiProgress": null
    }
  ],
  "actionItems": [
    {
      "projectId": "真实项目ID或null",
      "ownerUserId": "真实用户ID或null",
      "ownerRawName": "会上提到的称呼或待指派",
      "title": "待办交付事项名称",
      "expectedOutcome": "具体交付验收标准",
      "priority": "P1",
      "dueDate": "YYYY-MM-DD或null",
      "originalQuote": "会议拍板关键原话摘录"
    }
  ],
  "weeklyMergeDigest": ["可并入周报的会议决议摘要1"]
}`;

  const parsed = await callStructuredLlm({
    env,
    tier: "reasoning",
    systemPrompt,
    userPrompt: JSON.stringify(
      {
        meetingMeta: { platform, title, meetingDate },
        teamMembers: users,
        activeProjects: projects,
        candidateDeliverables: deliverables,
        transcriptOrMinutes: rawTranscript.slice(0, 24000),
      },
      null,
      2
    ),
    schema: MeetingParseSchema,
  });

  const meetingId = crypto.randomUUID();
  const platformNameMap: Record<MeetingPlatform, string> = {
    feishu: "飞书会议归并",
    dingtalk: "钉钉会议归并",
    wechat_tencent: "微信/腾讯会议归并",
    manual: "会议纪要归并",
  };

  const stmts: D1PreparedStatement[] = [];
  const touchedProjects = new Set<string>();

  for (const dec of parsed.projectDecisions) {
    const safeProjId = dec.projectId && validProjectIds.has(dec.projectId) ? dec.projectId : null;
    const safeDelId =
      safeProjId && dec.deliverableId && validDeliverableIds.has(dec.deliverableId)
        ? dec.deliverableId
        : null;
    const matchedUid = matchUserByAlias(dec.ownerUserId, dec.ownerName);
    const safeOwnerId = matchedUid ?? fallbackUserId;

    if (safeProjId && safeOwnerId) {
      touchedProjects.add(safeProjId);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO project_progress_logs
           (id, source_type, source_label, meeting_id, source_report_id, user_id, log_date, project_id, milestone_id, deliverable_id, extracted_work, impact_note, blocker_note, created_at)
           VALUES (?, 'weekly', ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`
        ).bind(
          crypto.randomUUID(),
          platformNameMap[platform],
          meetingId,
          safeOwnerId,
          meetingDate,
          safeProjId,
          safeDelId,
          `【${title}】${dec.decisionAndProgress}`,
          dec.nextAction ? `下一步行动：${dec.nextAction}` : "会议决议同步",
          nowIso
        )
      );

      if (safeDelId && dec.updatedDeliverableAiProgress !== null && dec.updatedDeliverableAiProgress !== undefined) {
        stmts.push(
          env.DB.prepare(
            `UPDATE member_deliverables
             SET ai_progress = CASE WHEN status = 'verified_done' THEN ai_progress ELSE ? END,
                 latest_progress_note = ?,
                 updated_at = ?
             WHERE id = ?`
          ).bind(
            clampAiProgress(dec.updatedDeliverableAiProgress),
            `[会议 ${meetingDate}] ${dec.decisionAndProgress}`,
            nowIso,
            safeDelId
          )
        );
      }
    }
  }

  const summaryToSave: MeetingParsedSummary = {
    executiveOverview: parsed.executiveOverview,
    attendeeNames: parsed.attendeeNames,
    projectDecisions: parsed.projectDecisions.map((d) => ({
      projectId: d.projectId && validProjectIds.has(d.projectId) ? d.projectId : null,
      projectName: d.projectName,
      deliverableId: d.deliverableId ?? null,
      ownerUserId: d.ownerUserId ?? null,
      ownerName: d.ownerName,
      decisionAndProgress: d.decisionAndProgress,
      nextAction: d.nextAction,
    })),
    weeklyMergeDigest: parsed.weeklyMergeDigest,
  };

  // 将提取的待办行动项写入「会议三要素核验与派单池」
  for (const act of parsed.actionItems) {
    const safeProjId =
      act.projectId && validProjectIds.has(act.projectId)
        ? act.projectId
        : projects.length === 1
          ? String(projects[0].id)
          : null;
    const resolvedUid = matchUserByAlias(act.ownerUserId, act.ownerRawName);
    const validDue =
      act.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(act.dueDate) ? act.dueDate : null;

    stmts.push(
      env.DB.prepare(
        `INSERT INTO meeting_action_items
         (id, meeting_id, project_id, owner_user_id, owner_raw_name, title, expected_outcome, priority, start_date, due_date, original_quote, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_confirm', ?, ?)`
      ).bind(
        crypto.randomUUID(),
        meetingId,
        safeProjId,
        resolvedUid,
        act.ownerRawName || "待指派",
        act.title,
        act.expectedOutcome || "",
        act.priority || "P1",
        meetingDate,
        validDue,
        act.originalQuote || "",
        nowIso,
        nowIso
      )
    );
  }

  stmts.unshift(
    env.DB.prepare(
      `INSERT INTO meeting_records
       (id, platform, title, meeting_date, external_url, raw_transcript, ai_summary_json, synced_project_count, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      meetingId,
      platform,
      title,
      meetingDate,
      externalUrl || null,
      rawTranscript,
      JSON.stringify(summaryToSave),
      touchedProjects.size,
      createdByUserId,
      nowIso
    )
  );

  await env.DB.batch(stmts);

  for (const pid of touchedProjects) {
    await refreshProjectProgressAndAssessment(env, pid, true);
  }

  return {
    meetingId,
    summary: summaryToSave,
    syncedProjectCount: touchedProjects.size,
    extractedActionCount: parsed.actionItems.length,
  };
}
