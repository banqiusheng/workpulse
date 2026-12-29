import { Hono } from "hono";
import { requireAuth, type AuthVariables, type WorkerEnv } from "../auth";
import { computeEffectiveProgress, safeJsonParse } from "../utils";
import { generateMemberGrowthPortrait } from "../ai/pipelines";
import type {
  GrowthDimensions,
  MemberGrowthSnapshot,
  TeamMemberGrowthCard,
} from "../../shared/types";
import { mapUserRow } from "../auth";

export const growthRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AuthVariables }>();

growthRoutes.use("*", requireAuth);

function mapSnapshotRow(row: Record<string, unknown>): MemberGrowthSnapshot {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    periodLabel: String(row.period_label),
    stagePositioning: String(row.stage_positioning),
    dimensions: safeJsonParse<GrowthDimensions>(row.dimensions_json as string, {
      focus: 78,
      delivery: 78,
      problemSolving: 75,
      collaboration: 80,
      growth: 78,
    }),
    strengths: safeJsonParse<string[]>(row.strengths_json as string, []),
    corrections: safeJsonParse<string[]>(row.corrections_json as string, []),
    nextGrowthGoals: safeJsonParse<string[]>(row.next_growth_goals_json as string, []),
    keyMilestones: safeJsonParse<string[]>(row.key_milestones_json as string, []),
    reportCountBasis: Number(row.report_count_basis ?? 0),
    createdAt: String(row.created_at),
  };
}

// 面向团队所有成员开放的阶段性成长画像列表（单次 DB.batch 极速返回）
growthRoutes.get("/portraits", async (c) => {
  const [usersRes, membershipsRes, deliverablesRes, reportsCntRes, snapsRes] =
    await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(
        `SELECT id, username, name, system_role, job_title, general_responsibilities, must_change_password, is_active, avatar_color, created_at
         FROM users WHERE is_active = 1 ORDER BY system_role ASC, created_at ASC`
      ),
      c.env.DB.prepare(
        `SELECT pm.user_id, pm.project_role, p.id AS project_id, p.name AS project_name, p.overall_progress
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         WHERE p.status IN ('planning', 'active')`
      ),
      c.env.DB.prepare(
        `SELECT user_id, status, ai_progress, manual_progress FROM member_deliverables`
      ),
      c.env.DB.prepare(`SELECT user_id, COUNT(*) AS cnt FROM daily_reports GROUP BY user_id`),
      c.env.DB.prepare(`SELECT * FROM member_growth_snapshots ORDER BY created_at DESC`),
    ]);

  const reportCntMap = new Map(
    (reportsCntRes.results ?? []).map((r) => [String(r.user_id), Number(r.cnt)])
  );

  const cards: TeamMemberGrowthCard[] = (usersRes.results ?? []).map((uRow) => {
    const u = mapUserRow(uRow);
    // 确保公开接口不回传个人专属打卡免密 token
    delete u.checkinToken;

    const myProjs = (membershipsRes.results ?? [])
      .filter((m) => String(m.user_id) === u.id)
      .map((m) => ({
        id: String(m.project_id),
        name: String(m.project_name),
        role: String(m.project_role),
        progress: Number(m.overall_progress ?? 0),
      }));

    const myDels = (deliverablesRes.results ?? []).filter((d) => String(d.user_id) === u.id);
    const doneCnt = myDels.filter(
      (d) =>
        String(d.status) === "verified_done" ||
        computeEffectiveProgress(
          Number(d.ai_progress ?? 0),
          d.manual_progress as number | null,
          String(d.status)
        ) >= 90
    ).length;

    const mySnaps = (snapsRes.results ?? [])
      .filter((s) => String(s.user_id) === u.id)
      .map(mapSnapshotRow);

    return {
      user: u,
      projects: myProjs,
      totalReportsCount: reportCntMap.get(u.id) ?? 0,
      completedDeliverablesCount: doneCnt,
      totalDeliverablesCount: myDels.length,
      latestSnapshot: mySnaps[0] ?? null,
      historySnapshots: mySnaps.slice(0, 8),
    };
  });

  return c.json({ portraits: cards });
});

// 生成 / 刷新某位成员的新一期阶段成长画像快照（管理员或成员本人可触发）
growthRoutes.post("/portraits/:userId/generate", async (c) => {
  const viewer = c.get("user");
  const targetUserId = c.req.param("userId");

  if (viewer.systemRole !== "admin" && viewer.id !== targetUserId) {
    return c.json({ error: "仅管理员或员工本人可生成新一期个人成长画像" }, 403);
  }

  try {
    const res = await generateMemberGrowthPortrait({
      env: c.env,
      userId: targetUserId,
    });
    return c.json({ ok: true, snapshotId: res.snapshotId, portrait: res.data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "生成阶段成长画像失败";
    return c.json({ error: msg }, 502);
  }
});
