import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "../worker/index";
import { parseJsonFromLlmOutput } from "../worker/ai/gateway";
import { clampAiProgress, computeEffectiveProgress, getIsoWeekInfo } from "../worker/utils";

/**
 * 基于 Node 24 原生 node:sqlite 的轻量级 D1Database 兼容测试适配器，
 * 直接加载真实 migrations/0001_init.sql 验证全链路 SQL、事务与 API 权限规则。
 */
function createMemoryD1(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const schemaSql1 = readFileSync(join(process.cwd(), "migrations", "0001_init.sql"), "utf8");
  const schemaSql2 = readFileSync(join(process.cwd(), "migrations", "0002_v2_upgrade.sql"), "utf8");
  const schemaSql3 = readFileSync(
    join(process.cwd(), "migrations", "0003_v3_integrations_and_accountability.sql"),
    "utf8"
  );
  sqlite.exec(schemaSql1);
  sqlite.exec(schemaSql2);
  sqlite.exec(schemaSql3);

  function makeStmt(sql: string, boundArgs: unknown[] = []): D1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        return makeStmt(sql, values);
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...(boundArgs as Array<string | number | null>)) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as unknown as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...(boundArgs as Array<string | number | null>)) as unknown as T[];
        return {
          results,
          success: true,
          meta: {} as D1Meta,
        };
      },
      async run(): Promise<D1Result> {
        const stmt = sqlite.prepare(sql);
        const isSelect = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql);
        if (isSelect) {
          const results = stmt.all(...(boundArgs as Array<string | number | null>));
          return {
            results,
            success: true,
            meta: {} as D1Meta,
          };
        }
        stmt.run(...(boundArgs as Array<string | number | null>));
        return {
          results: [],
          success: true,
          meta: {} as D1Meta,
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        return [];
      },
    } as unknown as D1PreparedStatement;
  }

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      sqlite.exec("BEGIN");
      try {
        const out: D1Result<T>[] = [];
        for (const s of statements) {
          out.push((await s.run()) as D1Result<T>);
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
  } as D1Database;
}

function extractSessionCookie(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  const match = raw.match(/wr_session=[^;]+/);
  return match ? match[0] : "";
}

describe("核心进度规则与工具函数单元测试", () => {
  it("AI 推算进度严格封顶 90%，人工校准锚点优先，已验收完结锁定 100%", () => {
    expect(clampAiProgress(98)).toBe(90);
    expect(clampAiProgress(-10)).toBe(0);
    expect(computeEffectiveProgress(85, null, "in_progress")).toBe(85);
    expect(computeEffectiveProgress(95, null, "in_progress")).toBe(90);
    // 人工回调校准至 55% 时，哪怕 AI 推算到 85%，有效进度也锁定为 55%
    expect(computeEffectiveProgress(85, 55, "in_progress")).toBe(55);
    expect(computeEffectiveProgress(60, null, "verified_done")).toBe(100);
  });

  it("ISO 自然周计算准确无跨年错位", () => {
    const info = getIsoWeekInfo("2026-12-29");
    expect(info.weekKey).toBe("2026-W53");
    expect(info.weekStartDate).toBe("2026-12-28");
    expect(info.weekEndDate).toBe("2027-01-03");
  });

  it("大模型 JSON 解析器兼容顶层数组与前后缀包裹文本，绝不误截断多元素数组", () => {
    const rawArr = `[\n  { "projectId": "p1", "extractedWork": "事项A" },\n  { "projectId": null, "extractedWork": "事项B" }\n]`;
    const parsed = parseJsonFromLlmOutput(rawArr) as Array<{ extractedWork: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[1].extractedWork).toBe("事项B");
  });
});

describe("全链路 API 权限边界、幂等重交与防丢数据回归测试", () => {
  let db: D1Database;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    db = createMemoryD1();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("零配置初始化、人员双层职责、项目可见性隔离、双视角隐私裁剪、幂等重交与人工校准", async () => {
    const env = { DB: db, LLM_API_KEY: "test-gemini-key" };

    // 1. 初始化首个管理员
    const setupRes = await app.request(
      "http://localhost/api/auth/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "boss",
          name: "郑总",
          password: "password123",
          jobTitle: "创始人",
          generalResponsibilities: "全局统筹",
        }),
      },
      env
    );
    expect(setupRes.status).toBe(200);
    const adminCookie = extractSessionCookie(setupRes);
    expect(adminCookie).toContain("wr_session=");

    // 重复调用 setup 必须被拒绝
    const dupSetup = await app.request(
      "http://localhost/api/auth/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "boss2", name: "X", password: "password123" }),
      },
      env
    );
    expect(dupSetup.status).toBe(400);

    // 禁止停用最后一个管理员
    const statusData = (await (
      await app.request("http://localhost/api/auth/status", { headers: { Cookie: adminCookie } }, env)
    ).json()) as { user: { id: string } };

    const disableLastAdmin = await app.request(
      `http://localhost/api/users/${statusData.user.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ isActive: false }),
      },
      env
    );
    expect(disableLastAdmin.status).toBe(400);

    // 2. 创建两名普通成员 Alice 与 Bob
    const createAlice = await app.request(
      "http://localhost/api/users",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          username: "alice",
          name: "李佑涛",
          initialPassword: "alice123",
          systemRole: "member",
          jobTitle: "全栈工程师",
          generalResponsibilities: "负责后端接口研发与线上日常巡检",
        }),
      },
      env
    );
    expect(createAlice.status).toBe(201);
    const aliceId = ((await createAlice.json()) as { user: { id: string } }).user.id;

    const createBob = await app.request(
      "http://localhost/api/users",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          username: "bob",
          name: "邓云艺",
          initialPassword: "bob12345",
          systemRole: "member",
          jobTitle: "产品经理",
          generalResponsibilities: "负责需求设计与验收",
        }),
      },
      env
    );
    const bobId = ((await createBob.json()) as { user: { id: string } }).user.id;

    // 3. 创建两个项目：P1 包含 Alice，P2 仅包含 Bob（测试可见性隔离）
    const p1Res = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          name: "师训系统升级",
          code: "SHIXUN",
          description: "完成报名审核与学时统计模块",
          members: [
            {
              userId: aliceId,
              projectRole: "member",
              projectResponsibilities: "负责报名审核接口与数据迁移",
            },
          ],
        }),
      },
      env
    );
    expect(p1Res.status).toBe(201);
    const p1Id = ((await p1Res.json()) as { projectId: string }).projectId;

    const p2Res = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          name: "内部财务核算",
          code: "FINANCE",
          description: "保密财务项目",
          members: [{ userId: bobId, projectRole: "project_lead", projectResponsibilities: "财务梳理" }],
        }),
      },
      env
    );
    const p2Id = ((await p2Res.json()) as { projectId: string }).projectId;

    // 保存 P1 的里程碑与 Alice 的核心交付基线
    const saveBaseRes = await app.request(
      `http://localhost/api/projects/${p1Id}/baseline`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          milestones: [{ title: "阶段一：报名审核流上线", acceptanceCriteria: "接口联调通过" }],
          deliverables: [
            {
              userId: aliceId,
              milestoneIndex: 0,
              title: "报名审核后端接口",
              expectedOutcome: "支持批量通过与驳回原因记录",
              priority: "P0",
            },
          ],
        }),
      },
      env
    );
    expect(saveBaseRes.status).toBe(200);

    const p1Detail = (await (
      await app.request(`http://localhost/api/projects/${p1Id}`, { headers: { Cookie: adminCookie } }, env)
    ).json()) as { milestones: Array<{ id: string }>; deliverables: Array<{ id: string }> };
    const msId = p1Detail.milestones[0].id;
    const delId = p1Detail.deliverables[0].id;

    // 4. Alice 登录，验证仅能看到 P1，访问 P2 返回 403，访问管理员看板返回 403
    const aliceLogin = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "alice123" }),
      },
      env
    );
    const aliceCookie = extractSessionCookie(aliceLogin);

    const aliceProjects = (await (
      await app.request("http://localhost/api/projects", { headers: { Cookie: aliceCookie } }, env)
    ).json()) as { projects: Array<{ id: string }> };
    expect(aliceProjects.projects.map((p) => p.id)).toEqual([p1Id]);

    const aliceAccessP2 = await app.request(
      `http://localhost/api/projects/${p2Id}`,
      { headers: { Cookie: aliceCookie } },
      env
    );
    expect(aliceAccessP2.status).toBe(403);

    const aliceAccessAdmin = await app.request(
      "http://localhost/api/dashboard/admin",
      { headers: { Cookie: aliceCookie } },
      env
    );
    expect(aliceAccessAdmin.status).toBe(403);

    // 5. Mock Gemini API 返回双视角评估，测试日报提交、隐私裁剪与修改重交幂等性
    let llmCallSeq = 0;
    globalThis.fetch = vi.fn(async () => {
      llmCallSeq++;
      // 奇数次为日报评估，偶数次为项目健康度评估
      if (llmCallSeq % 2 === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        routedItems: [
                          {
                            projectId: p1Id,
                            milestoneId: msId,
                            deliverableId: delId,
                            extractedWork: `完成报名审核接口 v${llmCallSeq}`,
                            impactNote: "主线推进",
                            blockerNote: null,
                            updatedDeliverableAiProgress: 80,
                            suggestedDeliverableStatus: "in_progress",
                          },
                          {
                            projectId: null,
                            milestoneId: null,
                            deliverableId: null,
                            extractedWork: "服务器 SSL 证书巡检",
                            impactNote: "常态运维",
                            blockerNote: null,
                          },
                        ],
                        employeeFeedback: {
                          alignmentLabel: "符合项目预期",
                          summary: "主线接口推进清晰，同时兼顾了日常运维。",
                          recognizedProgress: ["报名审核接口核心逻辑完成"],
                          nextSteps: ["明日与前端完成批量驳回联调"],
                        },
                        managerEval: {
                          signal: "drifting",
                          headline: "私密管理诊断：需关注运维杂事耗时",
                          riskFlags: ["运维插单占一定比例"],
                          focusRatioEstimate: 70,
                          recommendedManagerAction: "确认下周能否锁定联调节点",
                        },
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      healthStatus: "on_track",
                      executiveSummary: "报名审核流按期推进至 80%。",
                      keyAdvances: ["后端接口成型"],
                      bottlenecksAndRisks: [],
                      recommendedActions: ["安排前端联调"],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const wsInfo = (await (
      await app.request("http://localhost/api/reports/workspace", { headers: { Cookie: aliceCookie } }, env)
    ).json()) as { today: string };

    // 第一次提交日报
    const sub1 = await app.request(
      "http://localhost/api/reports/daily",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          reportDate: wsInfo.today,
          rawContent: "今天完成了师训系统报名审核接口，并巡检了 SSL 证书。",
        }),
      },
      env
    );
    expect(sub1.status).toBe(200);
    const sub1Data = (await sub1.json()) as {
      report: {
        version: number;
        employeeFeedback: { alignmentLabel: string };
        managerEval?: unknown;
        routedItems: unknown[];
      };
    };
    expect(sub1Data.report.version).toBe(1);
    expect(sub1Data.report.employeeFeedback.alignmentLabel).toBe("符合项目预期");
    // 铁律核验：员工本人绝对拿不到 managerEval 私密诊断字段！
    expect(sub1Data.report.managerEval).toBeUndefined();
    expect(sub1Data.report.routedItems).toHaveLength(2);

    // 同一天修改重交第二次：验证版本号 +1，且项目进展流水幂等替换不重复累加！
    const sub2 = await app.request(
      "http://localhost/api/reports/daily",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          reportDate: wsInfo.today,
          rawContent: "今天完成了师训系统报名审核接口与单测，并巡检了 SSL 证书。",
        }),
      },
      env
    );
    const sub2Data = (await sub2.json()) as { report: { version: number; routedItems: unknown[] } };
    expect(sub2Data.report.version).toBe(2);
    expect(sub2Data.report.routedItems).toHaveLength(2);

    const p1AfterResubmit = (await (
      await app.request(`http://localhost/api/projects/${p1Id}`, { headers: { Cookie: aliceCookie } }, env)
    ).json()) as { progressLogs: unknown[]; deliverables: Array<{ effectiveProgress: number }> };
    // 项目 P1 下只应有 1 条最新日报归集流水（非项目日常事务 project_id 为 null 不混入 P1，且第一次旧流水已被干净替换）
    expect(p1AfterResubmit.progressLogs).toHaveLength(1);
    expect(p1AfterResubmit.deliverables[0].effectiveProgress).toBe(80);

    // 6. 管理员在驾驶舱可完整看到 managerEval 私密诊断，并可手动将虚高的 80% 回调校准为 55%
    const adminDash = (await (
      await app.request(
        `http://localhost/api/dashboard/admin?date=${wsInfo.today}`,
        { headers: { Cookie: adminCookie } },
        env
      )
    ).json()) as {
      dailyReports: Array<{ managerEval?: { signal: string; headline: string } }>;
    };
    expect(adminDash.dailyReports).toHaveLength(1);
    expect(adminDash.dailyReports[0].managerEval?.signal).toBe("drifting");

    const calRes = await app.request(
      `http://localhost/api/projects/${p1Id}/calibrate`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          targetType: "deliverable",
          targetId: delId,
          manualProgress: 55,
          status: "in_progress",
          note: "尚未完成前端联调，回调至 55%",
        }),
      },
      env
    );
    expect(calRes.status).toBe(200);

    const p1AfterCal = (await (
      await app.request(`http://localhost/api/projects/${p1Id}`, { headers: { Cookie: adminCookie } }, env)
    ).json()) as { project: { overallProgress: number }; deliverables: Array<{ effectiveProgress: number }> };
    expect(p1AfterCal.deliverables[0].effectiveProgress).toBe(55);
    expect(p1AfterCal.project.overallProgress).toBe(55);
  });

  it("大模型超时或故障时，员工日报原文 100% 安全落库并支持后续一键重评", async () => {
    const env = { DB: db, LLM_API_KEY: "test-key" };

    const setupRes = await app.request(
      "http://localhost/api/auth/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", name: "管理员", password: "password123" }),
      },
      env
    );
    const cookie = extractSessionCookie(setupRes);
    const ws = (await (
      await app.request("http://localhost/api/reports/workspace", { headers: { Cookie: cookie } }, env)
    ).json()) as { today: string };

    // 模拟大模型接口返回 503 故障
    globalThis.fetch = vi.fn(async () => new Response("Service Unavailable", { status: 503 })) as unknown as typeof fetch;

    const subFail = await app.request(
      "http://localhost/api/reports/daily",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          reportDate: ws.today,
          rawContent: "核心数据库迁移脚本编写与压测验证。",
        }),
      },
      env
    );
    expect(subFail.status).toBe(200);
    const failReport = ((await subFail.json()) as {
      report: { id: string; rawContent: string; aiStatus: string };
    }).report;
    expect(failReport.rawContent).toBe("核心数据库迁移脚本编写与压测验证。");
    expect(failReport.aiStatus).toBe("failed");

    // 恢复大模型响应后一键重评成功
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      routedItems: [
                        {
                          projectId: null,
                          milestoneId: null,
                          deliverableId: null,
                          extractedWork: "核心数据库迁移脚本与压测",
                          impactNote: "基础设施加固",
                          blockerNote: null,
                        },
                      ],
                      employeeFeedback: {
                        alignmentLabel: "符合项目预期",
                        summary: "数据库压测扎实完成。",
                        recognizedProgress: ["迁移脚本压测通过"],
                        nextSteps: ["准备灰度上线"],
                      },
                      managerEval: {
                        signal: "aligned",
                        headline: "推进正常",
                        riskFlags: [],
                        focusRatioEstimate: 90,
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const retryRes = await app.request(
      `http://localhost/api/reports/daily/${failReport.id}/retry-ai`,
      { method: "POST", headers: { Cookie: cookie } },
      env
    );
    expect(retryRes.status).toBe(200);
    const retried = ((await retryRes.json()) as { report: { aiStatus: string } }).report;
    expect(retried.aiStatus).toBe("completed");
  });

  it("v2 新增能力回归：后台异步拆解、人物甘特排期、专属扫码令牌、全员成长画像与会议 Webhook 归并", async () => {
    const env = { DB: db, LLM_API_KEY: "test-v2-key" };

    const setupRes = await app.request(
      "http://localhost/api/auth/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "founder", name: "郑国威", password: "password123" }),
      },
      env
    );
    const adminCookie = extractSessionCookie(setupRes);
    const founderId = ((await setupRes.json()) as { user: { id: string } }).user.id;

    // 1. 生成个人免登打卡 Token 并验证 /api/checkin/context 免 Cookie 可识别身份
    const tokRes = await app.request(
      "http://localhost/api/checkin/my-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({}),
      },
      env
    );
    const { token } = (await tokRes.json()) as { token: string };
    expect(token.startsWith("chk_")).toBe(true);

    const chkCtx = (await (
      await app.request(`http://localhost/api/checkin/context?token=${token}`, {}, env)
    ).json()) as { authenticated: boolean; user: { name: string } };
    expect(chkCtx.authenticated).toBe(true);
    expect(chkCtx.user.name).toBe("郑国威");

    // 2. 创建项目并触发 AI 拆解（全新空项目应自动落库生成甘特起止日期）
    const pRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          name: "教师档案系统",
          code: "ARCHIVE",
          description: "客户意见迭代与验收",
          members: [{ userId: founderId, projectRole: "project_lead", projectResponsibilities: "统筹决策" }],
        }),
      },
      env
    );
    const projectId = ((await pRes.json()) as { projectId: string }).projectId;

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      milestones: [
                        {
                          existingId: null,
                          title: "阶段一：意见签认",
                          acceptanceCriteria: "清单确认",
                          startDate: "2026-12-29",
                          targetDate: "2027-01-02",
                        },
                      ],
                      memberDeliverables: [
                        {
                          existingId: null,
                          userId: founderId,
                          milestoneIndex: 0,
                          title: "客户意见优先级签认",
                          expectedOutcome: "基线冻结",
                          priority: "P0",
                          startDate: "2026-12-29",
                          endDate: "2026-12-31",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const decRes = await app.request(
      `http://localhost/api/projects/${projectId}/ai-decompose`,
      { method: "POST", headers: { Cookie: adminCookie } },
      env
    );
    expect(decRes.status).toBe(200);

    const ganttOv = (await (
      await app.request("http://localhost/api/projects/gantt/overview", { headers: { Cookie: adminCookie } }, env)
    ).json()) as { deliverables: Array<{ title: string; startDate: string; endDate: string }> };
    expect(ganttOv.deliverables).toHaveLength(1);
    expect(ganttOv.deliverables[0].startDate).toBe("2026-12-29");

    // 3. 生成阶段性成长画像快照并验证全员画像接口
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      periodLabel: "2026-12 阶段画像 · 第 1 期",
                      stagePositioning: "主导多系统客户需求收敛与高质量交付把关",
                      dimensions: {
                        focus: 90,
                        delivery: 86,
                        problemSolving: 88,
                        collaboration: 92,
                        growth: 89,
                      },
                      strengths: ["优先级决策果断"],
                      corrections: ["注意预留跨端回归缓冲期"],
                      nextGrowthGoals: ["建立标准化验收清单"],
                      keyMilestones: ["档案系统基线签认"],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const genGrowth = await app.request(
      `http://localhost/api/growth/portraits/${founderId}/generate`,
      { method: "POST", headers: { Cookie: adminCookie } },
      env
    );
    expect(genGrowth.status).toBe(200);

    const portraits = (await (
      await app.request("http://localhost/api/growth/portraits", { headers: { Cookie: adminCookie } }, env)
    ).json()) as { portraits: Array<{ user: { checkinToken?: string }; latestSnapshot: { stagePositioning: string } }> };
    expect(portraits.portraits[0].user.checkinToken).toBeUndefined();
    expect(portraits.portraits[0].latestSnapshot.stagePositioning).toContain("主导多系统");

    // 4. 会议 Webhook 外部自动识别归并至项目进度
    const mtgInfo = (await (
      await app.request("http://localhost/api/meetings", { headers: { Cookie: adminCookie } }, env)
    ).json()) as { ingestToken: string };
    expect(mtgInfo.ingestToken.startsWith("mtg_")).toBe(true);

    let mtgCall = 0;
    globalThis.fetch = vi.fn(async () => {
      mtgCall++;
      if (mtgCall === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        executiveOverview: "确认了档案系统第一批优化边界。",
                        attendeeNames: ["郑国威"],
                        projectDecisions: [
                          {
                            projectId,
                            projectName: "教师档案系统",
                            ownerUserId: founderId,
                            ownerName: "郑国威",
                            decisionAndProgress: "拍板锁定 P0 客户意见范围",
                            nextAction: "下发研发排期",
                          },
                        ],
                        weeklyMergeDigest: ["完成档案系统评审拍板"],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      healthStatus: "on_track",
                      executiveSummary: "会议决议已同步。",
                      keyAdvances: [],
                      bottlenecksAndRisks: [],
                      recommendedActions: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const extIngest = await app.request(
      "http://localhost/api/integrations/meetings/ingest",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Meeting-Token": mtgInfo.ingestToken,
        },
        body: JSON.stringify({
          platform: "wechat_tencent",
          title: "档案系统评审会",
          rawTranscript: "会议讨论并拍板了教师档案系统第一批客户优化意见。",
        }),
      },
      env
    );
    expect(extIngest.status).toBe(200);
    const extData = (await extIngest.json()) as { syncedProjectCount: number };
    expect(extData.syncedProjectCount).toBe(1);
  });

  it("v3 开源工具包闭环：后台三平台配置脱敏、飞书卡片/钉钉机器人直填日报、会议语音别名拆单上甘特图与日报反向盯防", async () => {
    const env = { DB: db, LLM_API_KEY: "test-v3-key" };

    // 1. 初始化管理员与一名研发成员（配置手机号、会议语音别名、飞书 OpenID 与钉钉 UserID）
    const setupRes = await app.request(
      "http://localhost/api/auth/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", name: "郑国威", password: "password123" }),
      },
      env
    );
    const adminCookie = extractSessionCookie(setupRes);

    const createDev = await app.request(
      "http://localhost/api/users",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          username: "13800138000",
          name: "郑圆圆",
          initialPassword: "password123",
          systemRole: "member",
          jobTitle: "核心研发",
          generalResponsibilities: "前端与接口交付",
          phone: "13800138000",
          meetingAliases: "圆圆,小郑工",
          feishuOpenId: "ou_feishu_yuanyuan_01",
          dingtalkUserId: "dt_staff_yuanyuan_01",
        }),
      },
      env
    );
    expect(createDev.status).toBe(201);
    const devUser = ((await createDev.json()) as {
      user: { id: string; meetingAliases: string; feishuOpenId: string };
    }).user;
    expect(devUser.meetingAliases).toBe("圆圆,小郑工");
    expect(devUser.feishuOpenId).toBe("ou_feishu_yuanyuan_01");

    // 2. 后台配置飞书 / 企微 / 钉钉及自定义工作台品牌，验证密钥脱敏与 /api/bootstrap 动态品牌输出
    const saveIntg = await app.request(
      "http://localhost/api/settings/integrations",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          brand: {
            brandName: "硅创工坊",
            brandSubtitle: "敏捷排期 · 会议追责 · 成长画像",
            publicBaseUrl: "https://workpulse.example.com",
          },
          feishu: {
            enabled: true,
            appId: "cli_a1b2c3d4",
            appSecret: "feishu_super_secret_999",
            verificationToken: "vtok_123456789",
            botWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/mock",
          },
          dingtalk: {
            enabled: true,
            appKey: "ding_key_01",
            appSecret: "ding_secret_999",
            webhookSignSecret: "SEC_ding_hmac_secret",
          },
        }),
      },
      env
    );
    expect(saveIntg.status).toBe(200);
    const intgData = ((await saveIntg.json()) as {
      integrations: {
        brand: { brandName: string };
        feishu: { hasAppSecret: boolean; verificationTokenMasked: string; appSecret?: string };
        dingtalk: { hasWebhookSignSecret: boolean };
      };
    }).integrations;
    expect(intgData.brand.brandName).toBe("硅创工坊");
    expect(intgData.feishu.hasAppSecret).toBe(true);
    expect(intgData.feishu.appSecret).toBeUndefined();
    expect(intgData.feishu.verificationTokenMasked).toContain("••••");
    expect(intgData.dingtalk.hasWebhookSignSecret).toBe(true);

    const bootData = (await (
      await app.request("http://localhost/api/bootstrap", {}, env)
    ).json()) as { brand: { brandName: string } };
    expect(bootData.brand.brandName).toBe("硅创工坊");

    // 飞书 challenge URL 握手验证与错误 Token 拦截验证
    const challengeRes = await app.request(
      "http://localhost/api/integrations/feishu/events",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge: "handshake_ok_2026" }),
      },
      env
    );
    expect(await challengeRes.json()).toEqual({ challenge: "handshake_ok_2026" });

    const badTokRes = await app.request(
      "http://localhost/api/integrations/feishu/events",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          header: { token: "wrong_token", event_type: "vc.meeting.ended" },
          transcript: "测试错误 token 必须拒绝",
        }),
      },
      env
    );
    expect(badTokRes.status).toBe(401);

    // 3. 创建项目，并通过会议接入识别出 2 条行动项（1 条通过语音别名“圆圆”自动匹配到郑圆圆，1 条为“待指派”无主任务）
    const pRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          name: "师训平台二期",
          code: "SHIXUN2",
          description: "证书导出与学时核验",
          members: [],
        }),
      },
      env
    );
    const projectId = ((await pRes.json()) as { projectId: string }).projectId;

    const wsToday = (
      (await (
        await app.request("http://localhost/api/reports/workspace", { headers: { Cookie: adminCookie } }, env)
      ).json()) as { today: string }
    ).today;

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      executiveOverview: "明确了证书批量导出性能优化责任人与截止节点。",
                      attendeeNames: ["郑国威", "圆圆"],
                      projectDecisions: [],
                      actionItems: [
                        {
                          projectId,
                          ownerUserId: null,
                          ownerRawName: "圆圆",
                          title: "证书批量导出流式改造",
                          expectedOutcome: "千人证书导出耗时低于 3 秒",
                          priority: "P0",
                          dueDate: wsToday,
                          originalQuote: "圆圆今天下班前把证书批量导出流式改造上线。",
                        },
                        {
                          projectId,
                          ownerUserId: null,
                          ownerRawName: "待指派",
                          title: "历史学时归档脚本核对",
                          expectedOutcome: "零误差",
                          priority: "P1",
                          dueDate: wsToday,
                          originalQuote: "历史学时脚本会后定一下谁来跑。",
                        },
                      ],
                      weeklyMergeDigest: ["拍板证书批量导出改造"],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const ingestRes = await app.request(
      "http://localhost/api/meetings/ingest",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          platform: "wechat_tencent",
          title: "师训二期冲刺评审会",
          meetingDate: wsToday,
          externalUrl: "https://meeting.example.com/rec/99",
          rawTranscript: "会上明确圆圆今天下班前把证书批量导出流式改造上线；历史学时脚本会后定一下谁来跑。",
        }),
      },
      env
    );
    expect(ingestRes.status).toBe(200);
    expect(((await ingestRes.json()) as { extractedActionCount: number }).extractedActionCount).toBe(2);

    const mtgList = (await (
      await app.request("http://localhost/api/meetings", { headers: { Cookie: adminCookie } }, env)
    ).json()) as { pendingActions: Array<{ id: string; title: string; ownerUserId: string | null; hasCompleteThreeElements: boolean }> };
    expect(mtgList.pendingActions).toHaveLength(2);

    const aliasMatchedAction = mtgList.pendingActions.find((a) =>
      a.title.includes("证书批量导出")
    )!;
    const unassignedAction = mtgList.pendingActions.find((a) =>
      a.title.includes("历史学时")
    )!;

    // 语音别名“圆圆”已自动映射到郑圆圆 ID，三要素齐全！而“待指派”任务缺唯一责任人，直接派单必须被 400 拦截！
    expect(aliasMatchedAction.ownerUserId).toBe(devUser.id);
    expect(aliasMatchedAction.hasCompleteThreeElements).toBe(true);
    expect(unassignedAction.ownerUserId).toBeNull();
    expect(unassignedAction.hasCompleteThreeElements).toBe(false);

    const failPromote = await app.request(
      `http://localhost/api/meetings/actions/${unassignedAction.id}/promote`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({}),
      },
      env
    );
    expect(failPromote.status).toBe(400);

    // 4. 将三要素齐全的会议决议正式派单上「人物甘特看板」，验证甘特图带有 sourceMeetingTitle 与原话溯源！
    const okPromote = await app.request(
      `http://localhost/api/meetings/actions/${aliasMatchedAction.id}/promote`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ dueDate: wsToday }),
      },
      env
    );
    expect(okPromote.status).toBe(200);

    const ganttAfterPromote = (await (
      await app.request(
        `http://localhost/api/projects/gantt/overview?projectId=${projectId}`,
        { headers: { Cookie: adminCookie } },
        env
      )
    ).json()) as {
      deliverables: Array<{
        title: string;
        userId: string;
        sourceMeetingTitle: string | null;
        sourceQuote: string | null;
        sourceUrl: string | null;
      }>;
    };
    expect(ganttAfterPromote.deliverables).toHaveLength(1);
    expect(ganttAfterPromote.deliverables[0].userId).toBe(devUser.id);
    expect(ganttAfterPromote.deliverables[0].sourceMeetingTitle).toBe("师训二期冲刺评审会");
    expect(ganttAfterPromote.deliverables[0].sourceQuote).toContain("证书批量导出");
    expect(ganttAfterPromote.deliverables[0].sourceUrl).toBe("https://meeting.example.com/rec/99");

    // 5. 验证日报提交前「会议决议反向盯防」：郑圆圆写日报只写了无关杂事、漏提今日到期的会议交办事项时，无需调大模型即确定性拦截追问！
    const devLogin = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "13800138000", password: "password123" }),
      },
      env
    );
    const devCookie = extractSessionCookie(devLogin);

    const precheckRes = await app.request(
      "http://localhost/api/reports/daily/precheck",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({
          rawContent: "今天上午整理了前端组件目录并修复了登录按钮样式对齐问题。",
        }),
      },
      env
    );
    expect(precheckRes.status).toBe(200);
    const precheckJson = (await precheckRes.json()) as {
      needsClarification: boolean;
      question: string | null;
    };
    expect(precheckJson.needsClarification).toBe(true);
    expect(precheckJson.question).toContain("【会议交办跟进】");
    expect(precheckJson.question).toContain("师训二期冲刺评审会");

    // 6. 验证飞书交互卡片直填回调 & 钉钉机器人对话回调均可直接完成日报入库与 AI 评估！
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      routedItems: [
                        {
                          projectId,
                          milestoneId: null,
                          deliverableId: null,
                          extractedWork: "完成证书批量导出流式改造联调",
                          impactNote: "会议交办兑现",
                          blockerNote: null,
                        },
                      ],
                      employeeFeedback: {
                        alignmentLabel: "符合项目预期",
                        summary: "按期兑现会议拍板任务。",
                        recognizedProgress: ["证书流式导出完成"],
                        nextSteps: ["提请管理员验收"],
                      },
                      managerEval: {
                        signal: "aligned",
                        headline: "会议交办按期推进",
                        riskFlags: [],
                        focusRatioEstimate: 95,
                      },
                      healthStatus: "on_track",
                      executiveSummary: "进展正常",
                      keyAdvances: [],
                      bottlenecksAndRisks: [],
                      recommendedActions: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const feishuCardSub = await app.request(
      "http://localhost/api/integrations/feishu/card-action",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operator: { open_id: "ou_feishu_yuanyuan_01" },
          action: {
            form_value: {
              daily_report_text: "已完成证书批量导出流式改造压测，千人导出耗时 1.8 秒。",
            },
          },
        }),
      },
      env
    );
    expect(feishuCardSub.status).toBe(200);
    const feishuCardJson = (await feishuCardSub.json()) as {
      toast: { type: string; content: string };
    };
    expect(feishuCardJson.toast.type).toBe("success");
    expect(feishuCardJson.toast.content).toContain("郑圆圆");

    const dingtalkSub = await app.request(
      "http://localhost/api/integrations/dingtalk/callback",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          senderStaffId: "dt_staff_yuanyuan_01",
          senderNick: "郑圆圆",
          text: { content: "已完成证书批量导出流式改造压测与线上灰度验证。" },
        }),
      },
      env
    );
    expect(dingtalkSub.status).toBe(200);
    const dingJson = (await dingtalkSub.json()) as {
      msgtype: string;
      markdown: { text: string };
    };
    expect(dingJson.msgtype).toBe("markdown");
    expect(dingJson.markdown.text).toContain("v2");

    // 7. 验证「原始日报台账与项目内原始日报溯源」正常路径及跨员工隐私隔离反例
    const adminAllHistory = (await (
      await app.request(
        "http://localhost/api/reports/history?userId=all&limit=20",
        { headers: { Cookie: adminCookie } },
        env
      )
    ).json()) as {
      dailyReports: Array<{ userId: string; rawContent: string; managerEval?: unknown }>;
    };
    expect(adminAllHistory.dailyReports).toHaveLength(1);
    expect(adminAllHistory.dailyReports[0].userId).toBe(devUser.id);
    expect(adminAllHistory.dailyReports[0].rawContent).toContain("证书批量导出流式改造");
    expect(adminAllHistory.dailyReports[0].managerEval).toBeDefined();

    // 项目详情内管理员可直接看到成员原始日报全文 + 进展流水挂载的 rawReportContent
    const projWithRaw = (await (
      await app.request(
        `http://localhost/api/projects/${projectId}`,
        { headers: { Cookie: adminCookie } },
        env
      )
    ).json()) as {
      memberDailyReports: Array<{ rawContent: string }>;
      progressLogs: Array<{ sourceType: string; rawReportContent?: string | null }>;
    };
    expect(projWithRaw.memberDailyReports).toHaveLength(1);
    expect(projWithRaw.memberDailyReports[0].rawContent).toContain("证书批量导出流式改造");
    const dailyLog = projWithRaw.progressLogs.find((l) => l.sourceType === "daily");
    expect(dailyLog?.rawReportContent).toContain("证书批量导出流式改造");

    // 反例：普通成员尝试传 userId=all 越权读取全员原始日报时，仅返回本人记录且物理剥离 managerEval
    const devTryAll = (await (
      await app.request(
        "http://localhost/api/reports/history?userId=all",
        { headers: { Cookie: devCookie } },
        env
      )
    ).json()) as {
      dailyReports: Array<{ userId: string; managerEval?: unknown }>;
    };
    expect(devTryAll.dailyReports.every((r) => r.userId === devUser.id)).toBe(true);
    expect(devTryAll.dailyReports[0].managerEval).toBeUndefined();

    // 8. 验证全新首页「今日日报总览 (/api/reports/overview)」：准确统计已写/未写人数、返回已写人员原文并隔离私密诊断
    const homeOverviewMember = (await (
      await app.request(
        "http://localhost/api/reports/overview",
        { headers: { Cookie: devCookie } },
        env
      )
    ).json()) as {
      counts: { totalActive: number; submittedCount: number; missingCount: number };
      missingUsers: Array<{ name: string }>;
      submittedReports: Array<{ userName: string; rawContent: string; managerEval?: unknown }>;
    };
    expect(homeOverviewMember.counts.totalActive).toBe(2);
    expect(homeOverviewMember.counts.submittedCount).toBe(1);
    expect(homeOverviewMember.counts.missingCount).toBe(1);
    expect(homeOverviewMember.missingUsers[0].name).toBe("郑国威");
    expect(homeOverviewMember.submittedReports[0].userName).toBe("郑圆圆");
    expect(homeOverviewMember.submittedReports[0].rawContent).toContain("证书批量导出");
    expect(homeOverviewMember.submittedReports[0].managerEval).toBeUndefined();
  });
});
