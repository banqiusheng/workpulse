import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Clock,
  Edit3,
  FolderKanban,
  ListChecks,
  Plus,
  RefreshCw,
  Sliders,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { apiFetch, readSwrCache, writeSwrCache } from "../api";
import { AvatarBadge, ProgressRing } from "../components/VisualPrimitives";
import { PersonGanttBoard } from "../components/PersonGanttBoard";
import type {
  DailyReportView,
  DecomposedBaselineDraft,
  MemberDeliverable,
  ProjectMemberInfo,
  ProjectMilestone,
  ProjectProgressLog,
  ProjectSummary,
  UserPublic,
} from "../../shared/types";

interface ProjectsPageProps {
  currentUser: UserPublic;
  initialProjectId?: string | null;
  onClearInitialProject?: () => void;
}

interface ProjectDetailPayload {
  today: string;
  project: ProjectSummary;
  canManage: boolean;
  pendingDraft: DecomposedBaselineDraft | null;
  activeUsers?: UserPublic[];
  members: ProjectMemberInfo[];
  milestones: ProjectMilestone[];
  deliverables: MemberDeliverable[];
  progressLogs: ProjectProgressLog[];
  memberDailyReports?: DailyReportView[];
}

interface GanttOverviewPayload {
  today: string;
  projects: ProjectSummary[];
  allProjects?: ProjectSummary[];
  activeUsers?: UserPublic[];
  deliverables: MemberDeliverable[];
  activityDatesByDeliverable: Record<string, string[]>;
}

interface EditableMilestone {
  id: string | null;
  title: string;
  acceptanceCriteria: string;
  startDate: string;
  targetDate: string;
}

interface EditableDeliverable {
  id: string | null;
  userId: string;
  milestoneIndex: number | null;
  title: string;
  expectedOutcome: string;
  priority: "P0" | "P1" | "P2";
  startDate: string;
  endDate: string;
}

function healthBadge(status: string) {
  if (status === "delayed") return { cls: "badge badge-risk", text: "进度滞后" };
  if (status === "at_risk") return { cls: "badge badge-warn", text: "存在风险" };
  return { cls: "badge badge-ok", text: "正常推进" };
}

export function ProjectsPage({
  currentUser,
  initialProjectId,
  onClearInitialProject,
}: ProjectsPageProps) {
  const ovCacheKey = `gantt_ov_${currentUser.id}`;
  const cachedOv = readSwrCache<GanttOverviewPayload>(ovCacheKey);

  const [listMode, setListMode] = useState<"gantt_all" | "cards">("gantt_all");
  const [projects, setProjects] = useState<ProjectSummary[]>(
    cachedOv?.allProjects ?? cachedOv?.projects ?? []
  );
  const [overviewGantt, setOverviewGantt] = useState<GanttOverviewPayload | null>(cachedOv);
  const [allUsers, setAllUsers] = useState<UserPublic[]>(cachedOv?.activeUsers ?? []);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(initialProjectId ?? null);
  const [detail, setDetail] = useState<ProjectDetailPayload | null>(() =>
    initialProjectId ? readSwrCache<ProjectDetailPayload>(`proj_det_${initialProjectId}`) : null
  );
  const [detailTab, setDetailTab] = useState<"gantt" | "list" | "timeline">("gantt");
  const [loading, setLoading] = useState(!cachedOv && !initialProjectId);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 后台异步拆解实时读秒
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const pollTimerRef = useRef<number | null>(null);

  // 新建 / 编辑项目弹窗
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [editingProjectMode, setEditingProjectMode] = useState<"create" | "edit">("create");
  const [projName, setProjName] = useState("");
  const [projCode, setProjCode] = useState("");
  const [projStage, setProjStage] = useState("第一阶段 · 核心研发");
  const [projStatus, setProjStatus] = useState<ProjectSummary["status"]>("active");
  const [projStartDate, setProjStartDate] = useState("");
  const [projTargetDate, setProjTargetDate] = useState("");
  const [projDesc, setProjDesc] = useState("");
  const [projMembersDraft, setProjMembersDraft] = useState<
    Array<{ userId: string; projectRole: "project_lead" | "member"; projectResponsibilities: string }>
  >([]);
  const [savingProject, setSavingProject] = useState(false);

  // 基线编辑器状态
  const [editingBaseline, setEditingBaseline] = useState(false);
  const [triggeringDecompose, setTriggeringDecompose] = useState(false);
  const [savingBaseline, setSavingBaseline] = useState(false);
  const [msDraft, setMsDraft] = useState<EditableMilestone[]>([]);
  const [delDraft, setDelDraft] = useState<EditableDeliverable[]>([]);

  // 甘特条点击校准排期与进度弹窗
  const [calibrateTarget, setCalibrateTarget] = useState<{
    targetType: "milestone" | "deliverable";
    projectId: string;
    id: string;
    title: string;
    currentProgress: number;
    currentStatus: string;
    startDate: string;
    endDate: string;
    latestNote?: string;
    sourceMeetingTitle?: string | null;
    sourceQuote?: string | null;
    sourceUrl?: string | null;
    hasManual: boolean;
  } | null>(null);
  const [calProgress, setCalProgress] = useState(50);
  const [calStatus, setCalStatus] = useState("in_progress");
  const [calStartDate, setCalStartDate] = useState("");
  const [calEndDate, setCalEndDate] = useState("");
  const [calNote, setCalNote] = useState("");
  const [savingCal, setSavingCal] = useState(false);
  const [refreshingAssess, setRefreshingAssess] = useState(false);

  async function loadList() {
    if (!overviewGantt) setLoading(true);
    setError(null);
    try {
      // 3 合 1 极速接口：单次请求同时返回项目列表、全景甘特与在职人员名册！
      const ganttRes = await apiFetch<GanttOverviewPayload>("/api/projects/gantt/overview");
      setOverviewGantt(ganttRes);
      setProjects(ganttRes.allProjects ?? ganttRes.projects);
      if (ganttRes.activeUsers) setAllUsers(ganttRes.activeUsers);
      writeSwrCache(ovCacheKey, ganttRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载项目看板失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadProjectDetail(pid: string, silent = false) {
    const cachedDet = readSwrCache<ProjectDetailPayload>(`proj_det_${pid}`);
    if (cachedDet && !silent) {
      setDetail(cachedDet);
      if (cachedDet.activeUsers) setAllUsers(cachedDet.activeUsers);
    } else if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await apiFetch<ProjectDetailPayload>(`/api/projects/${pid}`);
      setDetail(res);
      if (res.activeUsers) setAllUsers(res.activeUsers);
      writeSwrCache(`proj_det_${pid}`, res);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "加载项目详情失败");
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    if (initialProjectId) {
      setActiveProjectId(initialProjectId);
      void loadProjectDetail(initialProjectId);
      onClearInitialProject?.();
    } else if (activeProjectId) {
      void loadProjectDetail(activeProjectId);
    } else {
      void loadList();
    }
  }, [initialProjectId]);

  // 后台拆解状态自动轮询 + 实时耗时读秒（离开页面再回来也会自动接上进度！）
  useEffect(() => {
    const isRunning = detail?.project.aiDecomposeStatus === "running";
    if (!isRunning || !detail) {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    const updateTimer = () => {
      const started = detail.project.aiDecomposeStartedAt
        ? Date.parse(detail.project.aiDecomposeStartedAt)
        : Date.now();
      setElapsedSec(Math.max(1, Math.round((Date.now() - started) / 1000)));
    };
    updateTimer();

    const secInterval = window.setInterval(updateTimer, 1000);
    const pollInterval = window.setInterval(async () => {
      try {
        const st = await apiFetch<{
          status: string;
          error: string | null;
        }>(`/api/projects/${detail.project.id}/decompose-status`);
        if (st.status !== "running") {
          window.clearInterval(pollInterval);
          window.clearInterval(secInterval);
          if (st.status === "completed") {
            setToast("AI 已在后台完成工作拆解并自动生成人物甘特排期！");
          } else if (st.status === "draft_ready") {
            setToast("AI 后台拆解草案已生成就绪，请点击预览确认保存");
          }
          await loadProjectDetail(detail.project.id, true);
        }
      } catch {
        // 忽略单次网络波动
      }
    }, 2500);
    pollTimerRef.current = pollInterval;

    return () => {
      window.clearInterval(secInterval);
      window.clearInterval(pollInterval);
    };
  }, [detail?.project.id, detail?.project.aiDecomposeStatus, detail?.project.aiDecomposeStartedAt]);

  function openCreateModal() {
    const todayStr = overviewGantt?.today || new Date().toISOString().slice(0, 10);
    setEditingProjectMode("create");
    setProjName("");
    setProjCode("");
    setProjStage("第一阶段 · 核心研发");
    setProjStatus("active");
    setProjStartDate(todayStr);
    setProjTargetDate("");
    setProjDesc("");
    setProjMembersDraft([
      {
        userId: currentUser.id,
        projectRole: "project_lead",
        projectResponsibilities: currentUser.generalResponsibilities || "项目整体统筹与需求把控",
      },
    ]);
    setShowProjectModal(true);
  }

  function openEditModal() {
    if (!detail) return;
    setEditingProjectMode("edit");
    setProjName(detail.project.name);
    setProjCode(detail.project.code);
    setProjStage(detail.project.stage);
    setProjStatus(detail.project.status);
    setProjStartDate(detail.project.startDate ?? detail.today);
    setProjTargetDate(detail.project.targetDate ?? "");
    setProjDesc(detail.project.description);
    setProjMembersDraft(
      detail.members.map((m) => ({
        userId: m.userId,
        projectRole: m.projectRole,
        projectResponsibilities: m.projectResponsibilities,
      }))
    );
    setShowProjectModal(true);
  }

  async function handleSaveProjectModal(e: React.FormEvent) {
    e.preventDefault();
    setSavingProject(true);
    setError(null);
    try {
      if (editingProjectMode === "create") {
        const res = await apiFetch<{ projectId: string }>("/api/projects", {
          method: "POST",
          body: JSON.stringify({
            name: projName,
            code: projCode,
            stage: projStage,
            status: projStatus,
            startDate: projStartDate || null,
            targetDate: projTargetDate || null,
            description: projDesc,
            members: projMembersDraft,
          }),
        });
        setShowProjectModal(false);
        setToast("项目已创建，点击「AI 后台自动拆解排期」即可生成人物甘特图");
        setActiveProjectId(res.projectId);
        await loadProjectDetail(res.projectId);
      } else if (detail) {
        await apiFetch(`/api/projects/${detail.project.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: projName,
            stage: projStage,
            status: projStatus,
            startDate: projStartDate || null,
            targetDate: projTargetDate || null,
            description: projDesc,
          }),
        });
        await apiFetch(`/api/projects/${detail.project.id}/members`, {
          method: "PUT",
          body: JSON.stringify({ members: projMembersDraft }),
        });
        setShowProjectModal(false);
        setToast("项目信息与成员职责已保存");
        await loadProjectDetail(detail.project.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存项目失败");
    } finally {
      setSavingProject(false);
    }
  }

  function enterManualBaselineEdit() {
    if (!detail) return;
    const msList: EditableMilestone[] = detail.milestones.map((m) => ({
      id: m.id,
      title: m.title,
      acceptanceCriteria: m.acceptanceCriteria,
      startDate: m.startDate ?? detail.today,
      targetDate: m.targetDate ?? "",
    }));
    const msIndexMap = new Map(detail.milestones.map((m, idx) => [m.id, idx]));
    const delList: EditableDeliverable[] = detail.deliverables.map((d) => ({
      id: d.id,
      userId: d.userId,
      milestoneIndex: d.milestoneId ? (msIndexMap.get(d.milestoneId) ?? null) : null,
      title: d.title,
      expectedOutcome: d.expectedOutcome,
      priority: d.priority,
      startDate: d.startDate ?? detail.today,
      endDate: d.endDate ?? detail.today,
    }));
    setMsDraft(
      msList.length > 0
        ? msList
        : [
            {
              id: null,
              title: "阶段一：核心交付",
              acceptanceCriteria: "",
              startDate: detail.today,
              targetDate: "",
            },
          ]
    );
    setDelDraft(delList);
    setEditingBaseline(true);
  }

  function openPendingAiDraftInEditor(draft: DecomposedBaselineDraft) {
    if (!detail) return;
    setMsDraft(
      draft.milestones.map((m) => ({
        id: m.existingId ?? null,
        title: m.title,
        acceptanceCriteria: m.acceptanceCriteria ?? "",
        startDate: m.startDate ?? detail.today,
        targetDate: m.targetDate ?? "",
      }))
    );
    setDelDraft(
      draft.memberDeliverables.map((d) => ({
        id: d.existingId ?? null,
        userId: d.userId,
        milestoneIndex: d.milestoneIndex ?? 0,
        title: d.title,
        expectedOutcome: d.expectedOutcome ?? "",
        priority: d.priority ?? "P1",
        startDate: d.startDate ?? detail.today,
        endDate: d.endDate ?? detail.today,
      }))
    );
    setEditingBaseline(true);
  }

  async function handleStartAsyncDecompose() {
    if (!detail) return;
    setTriggeringDecompose(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/projects/${detail.project.id}/ai-decompose`, { method: "POST" });
      await loadProjectDetail(detail.project.id, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动后台拆解失败");
    } finally {
      setTriggeringDecompose(false);
    }
  }

  async function handleDismissDraft() {
    if (!detail) return;
    await apiFetch(`/api/projects/${detail.project.id}/dismiss-draft`, { method: "POST" }).catch(
      () => {}
    );
    await loadProjectDetail(detail.project.id, true);
  }

  async function handleSaveBaseline() {
    if (!detail) return;
    setSavingBaseline(true);
    setError(null);
    try {
      await apiFetch(`/api/projects/${detail.project.id}/baseline`, {
        method: "PUT",
        body: JSON.stringify({
          milestones: msDraft.map((m) => ({
            id: m.id,
            title: m.title,
            acceptanceCriteria: m.acceptanceCriteria,
            startDate: m.startDate || null,
            targetDate: m.targetDate || null,
          })),
          deliverables: delDraft.map((d) => ({
            id: d.id,
            userId: d.userId,
            milestoneIndex: d.milestoneIndex,
            title: d.title,
            expectedOutcome: d.expectedOutcome,
            priority: d.priority,
            startDate: d.startDate || null,
            endDate: d.endDate || null,
          })),
        }),
      });
      setEditingBaseline(false);
      setToast("项目甘特排期与成员交付基线已生效");
      await loadProjectDetail(detail.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存基线失败");
    } finally {
      setSavingBaseline(false);
    }
  }

  function openDeliverableCalibration(item: MemberDeliverable) {
    setCalibrateTarget({
      targetType: "deliverable",
      projectId: item.projectId,
      id: item.id,
      title: `${item.userName ? `${item.userName} · ` : ""}${item.title}`,
      currentProgress: item.effectiveProgress,
      currentStatus: item.status,
      startDate: item.startDate ?? "",
      endDate: item.endDate ?? "",
      latestNote: item.latestProgressNote,
      sourceMeetingTitle: item.sourceMeetingTitle,
      sourceQuote: item.sourceQuote,
      sourceUrl: item.sourceUrl,
      hasManual: item.manualProgress !== null,
    });
    setCalProgress(item.effectiveProgress);
    setCalStatus(item.status);
    setCalStartDate(item.startDate ?? "");
    setCalEndDate(item.endDate ?? "");
    setCalNote("");
  }

  async function handleSubmitCalibration(useAiAuto = false) {
    if (!calibrateTarget) return;
    setSavingCal(true);
    setError(null);
    try {
      await apiFetch(`/api/projects/${calibrateTarget.projectId}/calibrate`, {
        method: "PATCH",
        body: JSON.stringify({
          targetType: calibrateTarget.targetType,
          targetId: calibrateTarget.id,
          manualProgress: useAiAuto ? null : calStatus === "verified_done" ? 100 : calProgress,
          status: useAiAuto ? "in_progress" : calStatus,
          startDate: calStartDate || null,
          endDate: calEndDate || null,
          note: calNote,
        }),
      });
      const pid = calibrateTarget.projectId;
      setCalibrateTarget(null);
      setToast("排期与进度校准已更新");
      if (activeProjectId === pid) {
        await loadProjectDetail(pid, true);
      } else {
        await loadList();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存校准失败");
    } finally {
      setSavingCal(false);
    }
  }

  async function handleRefreshAssessment() {
    if (!detail) return;
    setRefreshingAssess(true);
    setError(null);
    try {
      await apiFetch(`/api/projects/${detail.project.id}/refresh-assessment`, { method: "POST" });
      setToast("项目整体 AI 评估已刷新");
      await loadProjectDetail(detail.project.id, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新评估失败");
    } finally {
      setRefreshingAssess(false);
    }
  }

  function renderProjectFormModal() {
    const toggleMemberInDraft = (u: UserPublic) => {
      const exists = projMembersDraft.some((m) => m.userId === u.id);
      if (exists) {
        setProjMembersDraft(projMembersDraft.filter((m) => m.userId !== u.id));
      } else {
        setProjMembersDraft([
          ...projMembersDraft,
          {
            userId: u.id,
            projectRole: "member",
            projectResponsibilities:
              u.generalResponsibilities || `${u.jobTitle}相关模块研发与交付`,
          },
        ]);
      }
    };

    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="项目与成员职责配置">
        <div className="modal-card">
          <h2 style={{ margin: "0 0 16px", fontSize: 20, fontWeight: 800 }}>
            {editingProjectMode === "create" ? "新建项目并配置成员职责" : "编辑项目排期与成员分工"}
          </h2>

          <form onSubmit={handleSaveProjectModal} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="two-col-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="pf-name">项目名称</label>
                <input
                  id="pf-name"
                  className="input-control"
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  placeholder="例如：教师档案系统二期"
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="pf-code">项目代号</label>
                <input
                  id="pf-code"
                  className="input-control"
                  value={projCode}
                  onChange={(e) => setProjCode(e.target.value.toUpperCase())}
                  placeholder="例如：ARCHIVE-V2"
                  disabled={editingProjectMode === "edit"}
                  required
                />
              </div>
            </div>

            <div className="three-col-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="pf-stage">当前阶段</label>
                <input
                  id="pf-stage"
                  className="input-control"
                  value={projStage}
                  onChange={(e) => setProjStage(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="pf-start">启动日期</label>
                <input
                  id="pf-start"
                  type="date"
                  className="input-control"
                  value={projStartDate}
                  onChange={(e) => setProjStartDate(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="pf-target">目标完成日</label>
                <input
                  id="pf-target"
                  type="date"
                  className="input-control"
                  value={projTargetDate}
                  onChange={(e) => setProjTargetDate(e.target.value)}
                />
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pf-desc">项目目标与核心业务内容（AI 拆解依据）</label>
              <textarea
                id="pf-desc"
                className="textarea-control"
                style={{ minHeight: 96 }}
                placeholder="描述本项目要解决什么问题、包含哪些核心功能模块与验收目标..."
                value={projDesc}
                onChange={(e) => setProjDesc(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <span className="field-label">参与人员与本项目专项职责</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "4px 0 8px" }}>
                {allUsers.map((u) => {
                  const active = projMembersDraft.some((m) => m.userId === u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      className={active ? "badge badge-charcoal" : "badge badge-neutral"}
                      style={{ padding: "6px 12px", cursor: "pointer", border: "none" }}
                      onClick={() => toggleMemberInDraft(u)}
                    >
                      {active ? "已加入 · " : "+ "}
                      {u.name}（{u.jobTitle || "成员"}）
                    </button>
                  );
                })}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {projMembersDraft.map((m, idx) => {
                  const u = allUsers.find((x) => x.id === m.userId);
                  return (
                    <div key={m.userId} className="sand-well" style={{ padding: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <AvatarBadge name={u?.name ?? "员"} size={28} />
                          <strong>{u?.name ?? "成员"}</strong>
                        </div>
                        <select
                          className="select-control"
                          style={{ width: "auto", padding: "4px 10px" }}
                          value={m.projectRole}
                          onChange={(e) => {
                            const next = [...projMembersDraft];
                            next[idx] = {
                              ...next[idx],
                              projectRole: e.target.value as "project_lead" | "member",
                            };
                            setProjMembersDraft(next);
                          }}
                        >
                          <option value="member">项目成员</option>
                          <option value="project_lead">项目负责人（可维护基线与校准排期）</option>
                        </select>
                      </div>
                      <input
                        className="input-control"
                        placeholder="填写该成员在本项目内的具体负责模块..."
                        value={m.projectResponsibilities}
                        onChange={(e) => {
                          const next = [...projMembersDraft];
                          next[idx] = { ...next[idx], projectResponsibilities: e.target.value };
                          setProjMembersDraft(next);
                        }}
                        required
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 6 }}>
              <button type="button" className="btn-secondary" onClick={() => setShowProjectModal(false)}>
                取消
              </button>
              <button type="submit" className="btn-primary" disabled={savingProject}>
                {savingProject ? "正在保存..." : "保存项目与成员分工"}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  function renderCalibrationModal() {
    if (!calibrateTarget) return null;
    const targetProj = projects.find((x) => x.id === calibrateTarget.projectId);
    const allowEdit =
      detail?.canManage ||
      currentUser.systemRole === "admin" ||
      targetProj?.myProjectRole === "project_lead";

    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="排期与进度详情校准">
        <div className="modal-card" style={{ maxWidth: 500 }}>
          <h3 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 800 }}>
            {allowEdit ? "工作项排期与真实进度校准" : "工作项详情"}
          </h3>
          <p className="field-hint" style={{ marginBottom: 14 }}>
            {calibrateTarget.title}
          </p>

          {calibrateTarget.sourceMeetingTitle && (
            <div className="warm-well" style={{ marginBottom: 14, fontSize: 13.5 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong>会议决议溯源：《{calibrateTarget.sourceMeetingTitle}》</strong>
                {calibrateTarget.sourceUrl && (
                  <a
                    href={calibrateTarget.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: 12.5, color: "var(--terra)", fontWeight: 700 }}
                  >
                    查看原会议纪要 ↗
                  </a>
                )}
              </div>
              {calibrateTarget.sourceQuote && (
                <div style={{ marginTop: 6, color: "var(--ink-secondary)" }}>
                  拍板原话：“{calibrateTarget.sourceQuote}”
                </div>
              )}
            </div>
          )}

          {calibrateTarget.latestNote && (
            <div className="sand-well" style={{ marginBottom: 14, fontSize: 13.5 }}>
              <strong>最近推进记录：</strong>
              <div style={{ marginTop: 4 }}>{calibrateTarget.latestNote}</div>
            </div>
          )}

          {detail &&
            detail.progressLogs.some(
              (l) => l.deliverableId === calibrateTarget.id && l.rawReportContent
            ) && (
              <details className="sand-well" style={{ marginBottom: 14, fontSize: 13.5 }}>
                <summary style={{ cursor: "pointer", fontWeight: 700, color: "var(--terra)" }}>
                  查看关联的员工原始日报全文
                </summary>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                  {detail.progressLogs
                    .filter((l) => l.deliverableId === calibrateTarget.id && l.rawReportContent)
                    .slice(0, 5)
                    .map((l) => (
                      <div
                        key={l.id}
                        style={{
                          background: "var(--surface)",
                          borderRadius: 10,
                          padding: "8px 11px",
                          border: "1px solid var(--hairline)",
                        }}
                      >
                        <div className="num" style={{ fontSize: 12, color: "var(--ink-muted)", marginBottom: 4 }}>
                          {l.logDate} · {l.userName}
                          {l.reportVersion ? ` · v${l.reportVersion}` : ""}
                        </div>
                        <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
                          {l.rawReportContent}
                        </div>
                      </div>
                    ))}
                </div>
              </details>
            )}

          {allowEdit ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="two-col-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="cal-sdate">计划开始日</label>
                  <input
                    id="cal-sdate"
                    type="date"
                    className="input-control num"
                    value={calStartDate}
                    onChange={(e) => setCalStartDate(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="cal-edate">计划截止日</label>
                  <input
                    id="cal-edate"
                    type="date"
                    className="input-control num"
                    value={calEndDate}
                    onChange={(e) => setCalEndDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="cal-status">当前核定状态</label>
                <select
                  id="cal-status"
                  className="select-control"
                  value={calStatus}
                  onChange={(e) => {
                    setCalStatus(e.target.value);
                    if (e.target.value === "verified_done") setCalProgress(100);
                  }}
                >
                  <option value="pending">待启动</option>
                  <option value="in_progress">推进中</option>
                  {calibrateTarget.targetType === "deliverable" ? (
                    <option value="ready_for_review">待联调验收</option>
                  ) : (
                    <option value="at_risk">存在风险</option>
                  )}
                  <option value="verified_done">已验收完结 (100%)</option>
                </select>
              </div>

              <div className="field-group">
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <label className="field-label" htmlFor="cal-range">核定完成百分比</label>
                  <strong className="num">{calStatus === "verified_done" ? 100 : calProgress}%</strong>
                </div>
                <input
                  id="cal-range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={calStatus === "verified_done"}
                  value={calStatus === "verified_done" ? 100 : calProgress}
                  onChange={(e) => setCalProgress(Number(e.target.value))}
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="cal-note">校准备注（选填）</label>
                <input
                  id="cal-note"
                  className="input-control"
                  placeholder="例如：排期顺延 2 天，完成度核定为 60%"
                  value={calNote}
                  onChange={(e) => setCalNote(e.target.value)}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, marginTop: 6, flexWrap: "wrap" }}>
                {calibrateTarget.hasManual ? (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={savingCal}
                    onClick={() => void handleSubmitCalibration(true)}
                  >
                    解除锁定，恢复 AI 推算
                  </button>
                ) : (
                  <span />
                )}

                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn-secondary" onClick={() => setCalibrateTarget(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={savingCal}
                    onClick={() => void handleSubmitCalibration(false)}
                  >
                    {savingCal ? "保存中..." : "保存排期与校准"}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="btn-secondary" onClick={() => setCalibrateTarget(null)}>
                关闭
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 视图 A：全局项目看板（默认展示「跨项目人物 × 工作内容甘特全景图」+「项目卡片切换」）
  // =========================================================================
  if (!activeProjectId) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <header className="page-header">
          <h1 className="page-title">项目甘特看板</h1>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            {projects.length > 1 && (
              <div className="seg-bar">
                <button
                  type="button"
                  className={`seg-btn ${listMode === "gantt_all" ? "active" : ""}`}
                  onClick={() => setListMode("gantt_all")}
                >
                  <BarChart3 size={14} />
                  <span>跨项目甘特全景</span>
                </button>
                <button
                  type="button"
                  className={`seg-btn ${listMode === "cards" ? "active" : ""}`}
                  onClick={() => setListMode("cards")}
                >
                  <FolderKanban size={14} />
                  <span className="num">项目卡片 ({projects.length})</span>
                </button>
              </div>
            )}

            {currentUser.systemRole === "admin" && (
              <button type="button" className="btn-primary" onClick={openCreateModal}>
                <Plus size={16} />
                <span>新建项目</span>
              </button>
            )}
          </div>
        </header>

        {error && <div className="banner-error">{error}</div>}
        {toast && <div className="banner-ok">{toast}</div>}

        {loading ? (
          <div className="bento-card">正在加载项目甘特看板...</div>
        ) : projects.length === 0 ? (
          <div className="bento-card" style={{ textAlign: "center", padding: "46px 20px" }}>
            <FolderKanban size={34} strokeWidth={1.6} color="var(--ink-muted)" />
            <h2 style={{ fontSize: 18, margin: "12px 0 6px" }}>暂未创建任何项目</h2>
            <p style={{ color: "var(--ink-secondary)", margin: "0 0 18px", fontSize: 13.5 }}>
              创建项目并勾选成员职责后，AI 将自动生成人物甘特排期看板。
            </p>
            {currentUser.systemRole === "admin" && (
              <button type="button" className="btn-primary" onClick={openCreateModal}>
                <Plus size={15} />
                <span>创建首个项目</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* 紧凑单行项目直达胶囊条（不挤占首屏甘特图高度） */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 12.5, color: "var(--ink-muted)", fontWeight: 600 }}>
                进入单项目管理：
              </span>
              {projects.map((p) => {
                const hb = healthBadge(p.healthStatus);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="btn-secondary"
                    style={{ minHeight: 34, padding: "0 12px", borderRadius: 999 }}
                    onClick={() => {
                      setActiveProjectId(p.id);
                      void loadProjectDetail(p.id);
                    }}
                  >
                    <strong>{p.name}</strong>
                    <span className="num" style={{ color: "var(--terra)", fontWeight: 700 }}>
                      {p.overallProgress}%
                    </span>
                    {p.healthStatus !== "on_track" && (
                      <span className={hb.cls} style={{ padding: "1px 6px", fontSize: 11 }}>
                        {hb.text}
                      </span>
                    )}
                    {p.aiDecomposeStatus === "running" && (
                      <span className="live-pulse-dot" title="AI 后台拆解中" />
                    )}
                  </button>
                );
              })}
            </div>

            {listMode === "cards" ? (
              <div className="two-col-grid">
                {projects.map((p) => {
                  const hb = healthBadge(p.healthStatus);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="bento-card"
                      onClick={() => {
                        setActiveProjectId(p.id);
                        void loadProjectDetail(p.id);
                      }}
                      style={{
                        padding: "16px 18px",
                        cursor: "pointer",
                        textAlign: "left",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 14,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span className="badge badge-neutral num">{p.code}</span>
                          <span className={hb.cls}>{hb.text}</span>
                        </div>
                        <strong style={{ fontSize: 16, display: "block" }}>{p.name}</strong>
                        <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                          {p.stage} · {p.memberCount} 人
                        </span>
                      </div>
                      <ProgressRing value={p.overallProgress} size={48} />
                    </button>
                  );
                })}
              </div>
            ) : (
              overviewGantt && (
                <PersonGanttBoard
                  today={overviewGantt.today}
                  deliverables={overviewGantt.deliverables}
                  activityDatesByDeliverable={overviewGantt.activityDatesByDeliverable}
                  showProjectTag={projects.length > 1}
                  onSelectDeliverable={openDeliverableCalibration}
                />
              )
            )}
          </>
        )}

        {showProjectModal && renderProjectFormModal()}
        {renderCalibrationModal()}
      </div>
    );
  }

  // =========================================================================
  // 视图 B：单项目深度工作台（后台拆解状态横幅 + 人物甘特图 + 基线微调 + 进展时间线）
  // =========================================================================
  const p = detail?.project;
  const hb = healthBadge(p?.healthStatus ?? "on_track");

  const activityDatesMap: Record<string, string[]> = {};
  for (const log of detail?.progressLogs ?? []) {
    if (log.deliverableId) {
      const arr = activityDatesMap[log.deliverableId] ?? [];
      if (!arr.includes(log.logDate)) arr.push(log.logDate);
      activityDatesMap[log.deliverableId] = arr;
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setActiveProjectId(null);
            setDetail(null);
            void loadList();
          }}
        >
          <ArrowLeft size={16} />
          <span>返回全景看板</span>
        </button>

        {detail?.canManage && (
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="btn-secondary" onClick={openEditModal}>
              <Users size={15} />
              <span>编辑项目与成员职责</span>
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={refreshingAssess}
              onClick={() => void handleRefreshAssessment()}
            >
              <RefreshCw size={15} />
              <span>{refreshingAssess ? "评估中..." : "刷新 AI 项目健康度"}</span>
            </button>
          </div>
        )}
      </div>

      {error && <div className="banner-error">{error}</div>}
      {toast && <div className="banner-ok">{toast}</div>}

      {loading || !detail || !p ? (
        <div className="bento-card">正在加载项目甘特图与基线数据...</div>
      ) : (
        <>
          {/* 后台异步 AI 拆解实时状态横幅（离开页面也不中断） */}
          {p.aiDecomposeStatus === "running" && (
            <section className="async-running-banner" role="status">
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <span className="live-pulse-dot" />
                <div>
                  <strong style={{ fontSize: 15, display: "block" }}>
                    AI 正在云端后台拆解项目里程碑、甘特排期与每人工作内容...
                  </strong>
                  <span className="num" style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                    已运行 {elapsedSec} 秒 · 您可以随时切换去其他页面维护信息，后台任务绝不会中断
                  </span>
                </div>
              </div>
              <span className="badge badge-charcoal">后台持续执行中</span>
            </section>
          )}

          {p.aiDecomposeStatus === "draft_ready" && detail.pendingDraft && !editingBaseline && (
            <section className="async-running-banner">
              <div>
                <strong style={{ fontSize: 15, display: "block", color: "var(--ok-fg)" }}>
                  AI 已在后台完成最新工作拆解与甘特排期草案！
                </strong>
                <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                  共规划 {detail.pendingDraft.milestones.length} 个阶段节点、
                  {detail.pendingDraft.memberDeliverables.length} 项具体人员交付工作（保留既有进度）。
                </span>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => openPendingAiDraftInEditor(detail.pendingDraft!)}
                >
                  <CheckCircle2 size={15} />
                  <span>预览并保存生效</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleDismissDraft()}
                >
                  忽略此次草案
                </button>
              </div>
            </section>
          )}

          {p.aiDecomposeStatus === "failed" && p.aiDecomposeError && (
            <section className="banner-error">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <AlertCircle size={17} />
                <span>上次 AI 后台拆解未成功：{p.aiDecomposeError}</span>
              </div>
              {detail.canManage && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleStartAsyncDecompose()}
                >
                  重新触发拆解
                </button>
              )}
            </section>
          )}

          {/* 项目头部健康度总览卡 */}
          <section className="bento-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 480px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                  <span className="badge badge-charcoal num">{p.code}</span>
                  <span className="badge badge-neutral">{p.stage}</span>
                  <span className={hb.cls}>{hb.text}</span>
                  {p.targetDate && (
                    <span className="badge badge-neutral num">目标节点：{p.targetDate}</span>
                  )}
                </div>
                <h1 className="page-title" style={{ marginBottom: 6 }}>{p.name}</h1>
                <p style={{ margin: 0, fontSize: 14, color: "var(--ink-secondary)" }}>{p.description}</p>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <div style={{ display: "flex", marginLeft: 4 }}>
                  {detail.members.slice(0, 5).map((m) => (
                    <div key={m.id} style={{ marginLeft: -6 }} title={`${m.userName} (${m.projectResponsibilities})`}>
                      <AvatarBadge name={m.userName} size={36} />
                    </div>
                  ))}
                </div>
                <ProgressRing value={p.overallProgress} size={68} strokeWidth={6} />
              </div>
            </div>

            {p.aiAssessment && (
              <details
                style={{
                  marginTop: 14,
                  paddingTop: 12,
                  borderTop: "1px solid var(--hairline)",
                  fontSize: 13.5,
                }}
              >
                <summary style={{ cursor: "pointer", fontWeight: 600, color: "var(--ink-secondary)" }}>
                  <strong style={{ color: "var(--ink)" }}>AI 进展评估：</strong>
                  {p.aiAssessment.executiveSummary}
                </summary>
                {(p.aiAssessment.bottlenecksAndRisks.length > 0 ||
                  p.aiAssessment.recommendedActions.length > 0) && (
                  <div className="two-col-grid" style={{ marginTop: 10 }}>
                    {p.aiAssessment.bottlenecksAndRisks.length > 0 && (
                      <div>
                        <strong style={{ fontSize: 12.5, color: "var(--warn-fg)" }}>风险与卡点：</strong>
                        <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                          {p.aiAssessment.bottlenecksAndRisks.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {p.aiAssessment.recommendedActions.length > 0 && (
                      <div>
                        <strong style={{ fontSize: 12.5, color: "var(--ok-fg)" }}>推进建议：</strong>
                        <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                          {p.aiAssessment.recommendedActions.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </details>
            )}
          </section>

          {/* 视图切换工具栏 */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div className="seg-bar">
              <button
                type="button"
                className={`seg-btn ${detailTab === "gantt" ? "active" : ""}`}
                onClick={() => {
                  setDetailTab("gantt");
                  setEditingBaseline(false);
                }}
              >
                <BarChart3 size={15} />
                <span>人物 × 工作内容甘特图</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${detailTab === "list" ? "active" : ""}`}
                onClick={() => setDetailTab("list")}
              >
                <ListChecks size={15} />
                <span>交付清单明细</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${detailTab === "timeline" ? "active" : ""}`}
                onClick={() => {
                  setDetailTab("timeline");
                  setEditingBaseline(false);
                }}
              >
                <Clock size={15} />
                <span className="num">
                  进展流水与原始日报 ({detail.progressLogs.length + (detail.memberDailyReports?.length ?? 0)})
                </span>
              </button>
            </div>

            {detail.canManage && !editingBaseline && (
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={triggeringDecompose || p.aiDecomposeStatus === "running"}
                  onClick={() => void handleStartAsyncDecompose()}
                >
                  <Sparkles size={16} />
                  <span>
                    {p.aiDecomposeStatus === "running"
                      ? `AI 后台拆解中 (${elapsedSec}s)...`
                      : "AI 后台自动拆解排期"}
                  </span>
                </button>
                <button type="button" className="btn-secondary" onClick={enterManualBaselineEdit}>
                  <Edit3 size={15} />
                  <span>批量编辑基线与排期</span>
                </button>
              </div>
            )}
          </div>

          {editingBaseline ? (
            /* 批量基线与甘特起止日期编辑器 */
            <section className="bento-card" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <div className="section-head" style={{ marginBottom: 0 }}>
                <h2 className="section-title">核对并调整阶段里程碑、人员分工与甘特排期</h2>
                <div style={{ display: "flex", gap: 10 }}>
                  <button type="button" className="btn-secondary" onClick={() => setEditingBaseline(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={savingBaseline}
                    onClick={() => void handleSaveBaseline()}
                  >
                    <CheckCircle2 size={16} />
                    <span>{savingBaseline ? "保存中..." : "保存生效至甘特图"}</span>
                  </button>
                </div>
              </div>

              <div className="sand-well" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>1. 阶段里程碑节点</strong>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      setMsDraft([
                        ...msDraft,
                        {
                          id: null,
                          title: "",
                          acceptanceCriteria: "",
                          startDate: detail.today,
                          targetDate: "",
                        },
                      ])
                    }
                  >
                    <Plus size={14} />
                    <span>新增阶段</span>
                  </button>
                </div>
                {msDraft.map((ms, idx) => (
                  <div
                    key={idx}
                    style={{
                      background: "var(--surface)",
                      borderRadius: 12,
                      padding: 12,
                      display: "grid",
                      gridTemplateColumns: "1.1fr 1.3fr 140px 140px auto",
                      gap: 8,
                      alignItems: "center",
                    }}
                  >
                    <input
                      className="input-control"
                      placeholder="阶段名称"
                      value={ms.title}
                      onChange={(e) => {
                        const next = [...msDraft];
                        next[idx] = { ...next[idx], title: e.target.value };
                        setMsDraft(next);
                      }}
                    />
                    <input
                      className="input-control"
                      placeholder="阶段验收标准"
                      value={ms.acceptanceCriteria}
                      onChange={(e) => {
                        const next = [...msDraft];
                        next[idx] = { ...next[idx], acceptanceCriteria: e.target.value };
                        setMsDraft(next);
                      }}
                    />
                    <input
                      type="date"
                      className="input-control num"
                      value={ms.startDate}
                      onChange={(e) => {
                        const next = [...msDraft];
                        next[idx] = { ...next[idx], startDate: e.target.value };
                        setMsDraft(next);
                      }}
                    />
                    <input
                      type="date"
                      className="input-control num"
                      value={ms.targetDate}
                      onChange={(e) => {
                        const next = [...msDraft];
                        next[idx] = { ...next[idx], targetDate: e.target.value };
                        setMsDraft(next);
                      }}
                    />
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => setMsDraft(msDraft.filter((_, i) => i !== idx))}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>

              <div className="sand-well" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>2. 每人具体交付工作内容与甘特起止日期</strong>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      setDelDraft([
                        ...delDraft,
                        {
                          id: null,
                          userId: detail.members[0]?.userId ?? currentUser.id,
                          milestoneIndex: 0,
                          title: "",
                          expectedOutcome: "",
                          priority: "P1",
                          startDate: detail.today,
                          endDate: detail.today,
                        },
                      ])
                    }
                  >
                    <Plus size={14} />
                    <span>新增工作项</span>
                  </button>
                </div>

                {delDraft.map((del, idx) => (
                  <div
                    key={idx}
                    style={{
                      background: "var(--surface)",
                      borderRadius: 12,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <select
                        className="select-control"
                        style={{ width: 145 }}
                        value={del.userId}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = { ...next[idx], userId: e.target.value };
                          setDelDraft(next);
                        }}
                      >
                        {detail.members.map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.userName}
                          </option>
                        ))}
                      </select>

                      <select
                        className="select-control"
                        style={{ width: 95 }}
                        value={del.priority}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = {
                            ...next[idx],
                            priority: e.target.value as "P0" | "P1" | "P2",
                          };
                          setDelDraft(next);
                        }}
                      >
                        <option value="P0">P0 核心</option>
                        <option value="P1">P1 重要</option>
                        <option value="P2">P2 常规</option>
                      </select>

                      <input
                        type="date"
                        aria-label="开始日期"
                        className="input-control num"
                        style={{ width: 146 }}
                        value={del.startDate}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = { ...next[idx], startDate: e.target.value };
                          setDelDraft(next);
                        }}
                      />
                      <span style={{ color: "var(--ink-muted)" }}>至</span>
                      <input
                        type="date"
                        aria-label="截止日期"
                        className="input-control num"
                        style={{ width: 146 }}
                        value={del.endDate}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = { ...next[idx], endDate: e.target.value };
                          setDelDraft(next);
                        }}
                      />

                      <select
                        className="select-control"
                        style={{ flex: 1, minWidth: 150 }}
                        value={del.milestoneIndex ?? ""}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = {
                            ...next[idx],
                            milestoneIndex: e.target.value === "" ? null : Number(e.target.value),
                          };
                          setDelDraft(next);
                        }}
                      >
                        <option value="">不绑定阶段</option>
                        {msDraft.map((m, mi) => (
                          <option key={mi} value={mi}>
                            {m.title || `阶段 ${mi + 1}`}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => setDelDraft(delDraft.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>

                    <div className="two-col-grid">
                      <input
                        className="input-control"
                        placeholder="具体工作交付内容名称"
                        value={del.title}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = { ...next[idx], title: e.target.value };
                          setDelDraft(next);
                        }}
                      />
                      <input
                        className="input-control"
                        placeholder="预期交付标准与判断依据"
                        value={del.expectedOutcome}
                        onChange={(e) => {
                          const next = [...delDraft];
                          next[idx] = { ...next[idx], expectedOutcome: e.target.value };
                          setDelDraft(next);
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : detailTab === "gantt" ? (
            /* 主视图：人物 × 工作内容交互式甘特图 */
            <PersonGanttBoard
              today={detail.today}
              milestones={detail.milestones}
              members={detail.members}
              deliverables={detail.deliverables}
              activityDatesByDeliverable={activityDatesMap}
              onSelectDeliverable={openDeliverableCalibration}
            />
          ) : detailTab === "list" ? (
            /* 辅助明细视图 */
            <section className="bento-card">
              <h2 className="section-title" style={{ marginBottom: 14 }}>
                成员职责与交付标准明细
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {detail.members.map((mem) => {
                  const memberDels = detail.deliverables.filter((d) => d.userId === mem.userId);
                  return (
                    <div key={mem.id} className="sand-well">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <AvatarBadge name={mem.userName} size={34} />
                          <div>
                            <strong style={{ fontSize: 15.5 }}>{mem.userName}</strong>{" "}
                            <span className="badge badge-neutral">{mem.jobTitle || "成员"}</span>
                          </div>
                        </div>
                        <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                          职责：{mem.projectResponsibilities}
                        </span>
                      </div>

                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {memberDels.map((d) => (
                          <div
                            key={d.id}
                            style={{
                              background: "var(--surface)",
                              borderRadius: 12,
                              padding: "12px 14px",
                              border: "1px solid var(--hairline)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span className={d.priority === "P0" ? "badge badge-warn" : "badge badge-neutral"}>
                                  {d.priority}
                                </span>
                                <strong>{d.title}</strong>
                                <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                                  ({d.startDate} ~ {d.endDate})
                                </span>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span className="badge badge-neutral num">{d.effectiveProgress}%</span>
                                {detail.canManage && (
                                  <button
                                    type="button"
                                    className="btn-ghost"
                                    onClick={() => openDeliverableCalibration(d)}
                                  >
                                    <Sliders size={13} />
                                    <span>排期/校准</span>
                                  </button>
                                )}
                              </div>
                            </div>
                            {d.expectedOutcome && (
                              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                                交付标准：{d.expectedOutcome}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : (
            /* 项目每日进展归集流水 + 项目成员原始日报全文 */
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <section className="bento-card">
                <h2 className="section-title" style={{ marginBottom: 12 }}>
                  <Clock size={18} />
                  <span>
                    {currentUser.systemRole === "admin"
                      ? "本项目成员近期提交的原始日报全文"
                      : "我提交的近期原始日报全文"}
                  </span>
                </h2>
                {!detail.memberDailyReports || detail.memberDailyReports.length === 0 ? (
                  <div className="sand-well" style={{ color: "var(--ink-secondary)", fontSize: 14 }}>
                    暂无项目成员提交的原始日报记录。
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {detail.memberDailyReports.map((rep) => (
                      <div key={rep.id} className="sand-well" style={{ padding: "12px 15px" }}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                            marginBottom: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <AvatarBadge name={rep.userName || "员"} size={26} />
                            <strong style={{ fontSize: 14 }}>{rep.userName}</strong>
                            <span className="badge badge-charcoal num">{rep.reportDate}</span>
                            <span className="badge badge-neutral num">原始日报 v{rep.version}</span>
                            {rep.aiStatus === "failed" && (
                              <span className="badge badge-warn">待重新触发 AI 归集</span>
                            )}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className="num" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                              {rep.submittedAt.replace("T", " ").slice(0, 16)}
                            </span>
                            {rep.aiStatus === "failed" && (
                              <button
                                type="button"
                                className="btn-secondary"
                                style={{ minHeight: 28, padding: "2px 10px", fontSize: 12 }}
                                onClick={async () => {
                                  await apiFetch(`/api/reports/daily/${rep.id}/retry-ai`, {
                                    method: "POST",
                                  });
                                  setToast("已完成 AI 重新梳理并写入甘特看板流水");
                                  await loadProjectDetail(detail.project.id, true);
                                }}
                              >
                                <RefreshCw size={12} />
                                <span>重新梳理归集</span>
                              </button>
                            )}
                          </div>
                        </div>
                        <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 14, lineHeight: 1.65 }}>
                          {rep.rawContent}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="bento-card">
                <h2 className="section-title" style={{ marginBottom: 14 }}>
                  <Sparkles size={18} color="var(--terra)" />
                  <span>AI 分拣项目进展时间线（自动汇聚日报、周报与会议决议）</span>
                </h2>
                {detail.progressLogs.length === 0 ? (
                  <div className="sand-well" style={{ color: "var(--ink-secondary)", fontSize: 14 }}>
                    暂无已归集到本项目的结构化进展流水。
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {detail.progressLogs.map((log) => (
                      <div key={log.id} className="sand-well" style={{ padding: "12px 15px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <AvatarBadge name={log.userName} size={26} />
                            <strong style={{ fontSize: 14 }}>{log.userName}</strong>
                            <span className="badge badge-neutral">
                              {log.sourceLabel ||
                                (log.sourceType === "daily"
                                  ? "日报归集"
                                  : log.sourceType === "weekly"
                                    ? "周报归集"
                                    : "人工校准")}
                            </span>
                            {log.deliverableTitle && (
                              <span className="badge badge-charcoal">{log.deliverableTitle}</span>
                            )}
                          </div>
                          <span className="num" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                            {log.logDate}
                          </span>
                        </div>
                        <div style={{ fontSize: 14.5, fontWeight: 600 }}>{log.extractedWork}</div>
                        {log.impactNote && (
                          <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginTop: 2 }}>
                            {log.impactNote}
                          </div>
                        )}
                        {log.rawReportContent && (
                          <details style={{ marginTop: 8, fontSize: 13 }}>
                            <summary
                              style={{
                                cursor: "pointer",
                                fontWeight: 700,
                                color: "var(--terra)",
                              }}
                            >
                              展开查看关联原始汇报全文{log.reportVersion ? ` (v${log.reportVersion})` : ""}
                            </summary>
                            <div
                              style={{
                                marginTop: 6,
                                background: "var(--surface)",
                                borderRadius: 10,
                                padding: "9px 12px",
                                whiteSpace: "pre-wrap",
                                lineHeight: 1.6,
                                border: "1px solid var(--hairline)",
                              }}
                            >
                              {log.rawReportContent}
                            </div>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}

      {showProjectModal && renderProjectFormModal()}
      {renderCalibrationModal()}
    </div>
  );
}
