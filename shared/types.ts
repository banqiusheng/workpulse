export type SystemRole = "admin" | "member";
export type ProjectRole = "project_lead" | "member";
export type ProjectStatus = "planning" | "active" | "paused" | "completed";
export type HealthStatus = "on_track" | "at_risk" | "delayed";
export type MilestoneStatus = "pending" | "in_progress" | "at_risk" | "verified_done";
export type DeliverableStatus = "pending" | "in_progress" | "ready_for_review" | "verified_done";
export type DeliverablePriority = "P0" | "P1" | "P2";
export type AlignmentSignal = "aligned" | "drifting" | "at_risk" | "low_info";
export type AiProcessStatus = "processing" | "completed" | "failed";
export type AiDecomposeStatus = "idle" | "running" | "draft_ready" | "completed" | "failed";
export type MeetingPlatform = "feishu" | "dingtalk" | "wechat_tencent" | "manual";

export interface UserPublic {
  id: string;
  username: string;
  name: string;
  systemRole: SystemRole;
  jobTitle: string;
  generalResponsibilities: string;
  phone?: string;
  meetingAliases?: string;
  feishuOpenId?: string;
  wecomUserId?: string;
  dingtalkUserId?: string;
  mustChangePassword: boolean;
  isActive: boolean;
  avatarColor?: string;
  checkinToken?: string | null;
  createdAt: string;
}

export interface ProjectAssessment {
  healthStatus: HealthStatus;
  executiveSummary: string;
  keyAdvances: string[];
  bottlenecksAndRisks: string[];
  recommendedActions: string[];
  evaluatedAt: string;
}

export interface DecomposedBaselineDraft {
  milestones: Array<{
    existingId?: string | null;
    title: string;
    acceptanceCriteria: string;
    startDate?: string | null;
    targetDate?: string | null;
  }>;
  memberDeliverables: Array<{
    existingId?: string | null;
    userId: string;
    milestoneIndex?: number;
    title: string;
    expectedOutcome: string;
    priority: DeliverablePriority;
    startDate?: string | null;
    endDate?: string | null;
  }>;
}

export interface ProjectSummary {
  id: string;
  name: string;
  code: string;
  description: string;
  stage: string;
  status: ProjectStatus;
  startDate: string | null;
  targetDate: string | null;
  healthStatus: HealthStatus;
  overallProgress: number;
  aiAssessment: ProjectAssessment | null;
  aiDecomposeStatus: AiDecomposeStatus;
  aiDecomposeStartedAt: string | null;
  aiDecomposeFinishedAt: string | null;
  aiDecomposeError: string | null;
  hasPendingDecomposeDraft: boolean;
  memberCount: number;
  myProjectRole: ProjectRole | null;
  createdAt?: string;
  updatedAt: string;
}

export interface ProjectMemberInfo {
  id: string;
  projectId: string;
  userId: string;
  userName: string;
  jobTitle: string;
  generalResponsibilities: string;
  projectRole: ProjectRole;
  projectResponsibilities: string;
  avatarColor?: string;
  joinedAt: string;
}

export interface ProjectMilestone {
  id: string;
  projectId: string;
  title: string;
  acceptanceCriteria: string;
  startDate: string | null;
  targetDate: string | null;
  sortOrder: number;
  status: MilestoneStatus;
  aiProgress: number;
  manualProgress: number | null;
  effectiveProgress: number;
  calibratedBy: string | null;
  calibratedByName?: string | null;
  calibratedAt: string | null;
  latestSummary: string;
  updatedAt: string;
}

export interface MemberDeliverable {
  id: string;
  projectId: string;
  projectName?: string;
  milestoneId: string | null;
  milestoneTitle?: string | null;
  userId: string;
  userName?: string;
  userJobTitle?: string;
  title: string;
  expectedOutcome: string;
  priority: DeliverablePriority;
  startDate: string | null;
  endDate: string | null;
  status: DeliverableStatus;
  aiProgress: number;
  manualProgress: number | null;
  effectiveProgress: number;
  calibratedBy: string | null;
  calibratedAt: string | null;
  latestProgressNote: string;
  sourceMeetingId?: string | null;
  sourceMeetingTitle?: string | null;
  sourceQuote?: string | null;
  sourceUrl?: string | null;
  sortOrder: number;
  updatedAt: string;
}

export interface ProjectProgressLog {
  id: string;
  sourceType: "daily" | "weekly" | "manual_calibration";
  sourceLabel?: string | null;
  meetingId?: string | null;
  sourceReportId: string | null;
  userId: string;
  userName: string;
  logDate: string;
  projectId: string | null;
  projectName: string | null;
  milestoneId: string | null;
  milestoneTitle: string | null;
  deliverableId: string | null;
  deliverableTitle: string | null;
  extractedWork: string;
  impactNote: string;
  blockerNote: string | null;
  rawReportContent?: string | null;
  reportVersion?: number | null;
  createdAt: string;
}

export interface EmployeeFeedback {
  alignmentLabel:
    | "符合项目预期"
    | "基本符合（含日常/临时支撑）"
    | "偏离当前阶段重点"
    | "信息待细化";
  summary: string;
  workStructuring?: string[];
  recognizedProgress: string[];
  courseCorrection?: string;
  gentleReminder?: string;
  nextSteps: string[];
  growthAdvice?: string;
}

export interface ManagerEvaluation {
  signal: AlignmentSignal;
  headline: string;
  riskFlags: string[];
  focusRatioEstimate: number;
  recommendedManagerAction?: string;
}

export interface DailyReportView {
  id: string;
  userId: string;
  userName?: string;
  userJobTitle?: string;
  reportDate: string;
  rawContent: string;
  clarificationQuestion: string | null;
  clarificationAnswer: string | null;
  isBackfill: boolean;
  version: number;
  aiStatus: AiProcessStatus;
  aiError: string | null;
  employeeFeedback: EmployeeFeedback | null;
  managerEval?: ManagerEvaluation | null;
  routedItems: ProjectProgressLog[];
  submittedAt: string;
  updatedAt: string;
}

export interface WeeklyReportView {
  id: string;
  userId: string;
  userName?: string;
  userJobTitle?: string;
  weekKey: string;
  weekStartDate: string;
  weekEndDate: string;
  summaryContent: string;
  reflectionAndBlockers: string;
  nextWeekPlan: string;
  version: number;
  aiStatus: AiProcessStatus;
  aiError: string | null;
  employeeFeedback: EmployeeFeedback | null;
  managerEval?: ManagerEvaluation | null;
  submittedAt: string;
  updatedAt: string;
}

export interface DayAttendanceChip {
  date: string;
  weekdayLabel: string;
  isWorkday: boolean;
  status: "submitted" | "missing" | "exempt" | "future" | "rest";
  exemptReason?: string;
  version?: number;
}

export interface GrowthDimensions {
  focus: number;
  delivery: number;
  problemSolving: number;
  collaboration: number;
  growth: number;
}

export interface MemberGrowthSnapshot {
  id: string;
  userId: string;
  periodLabel: string;
  stagePositioning: string;
  dimensions: GrowthDimensions;
  strengths: string[];
  corrections: string[];
  nextGrowthGoals: string[];
  keyMilestones: string[];
  reportCountBasis: number;
  createdAt: string;
}

export interface TeamMemberGrowthCard {
  user: UserPublic;
  projects: Array<{ id: string; name: string; role: string; progress: number }>;
  totalReportsCount: number;
  completedDeliverablesCount: number;
  totalDeliverablesCount: number;
  latestSnapshot: MemberGrowthSnapshot | null;
  historySnapshots: MemberGrowthSnapshot[];
}

export interface MeetingActionItemView {
  id: string;
  meetingId: string;
  meetingTitle?: string;
  meetingDate?: string;
  meetingUrl?: string | null;
  projectId: string | null;
  projectName?: string | null;
  ownerUserId: string | null;
  ownerUserName?: string | null;
  ownerRawName: string;
  title: string;
  expectedOutcome: string;
  priority: DeliverablePriority;
  startDate: string | null;
  dueDate: string | null;
  originalQuote: string;
  status: "pending_confirm" | "promoted_to_gantt" | "dismissed";
  linkedDeliverableId: string | null;
  hasCompleteThreeElements: boolean;
  createdAt: string;
}

export interface MeetingParsedSummary {
  executiveOverview: string;
  attendeeNames: string[];
  projectDecisions: Array<{
    projectId: string | null;
    projectName: string;
    deliverableId?: string | null;
    ownerUserId?: string | null;
    ownerName: string;
    decisionAndProgress: string;
    nextAction: string;
  }>;
  weeklyMergeDigest: string[];
}

export interface MeetingRecordView {
  id: string;
  platform: MeetingPlatform;
  title: string;
  meetingDate: string;
  externalUrl: string | null;
  rawTranscript: string;
  aiSummary: MeetingParsedSummary | null;
  actionItems?: MeetingActionItemView[];
  syncedProjectCount: number;
  createdByName?: string | null;
  createdAt: string;
}

export interface LlmSettingsPublic {
  provider: "gemini" | "openai_compatible";
  baseUrl: string;
  fastModel: string;
  reasoningModel: string;
  hasApiKey: boolean;
  apiKeySource: "database" | "env_secret" | "none";
  apiKeyMasked: string;
}

export interface WebhookSettings {
  enabled: boolean;
  platform: "wecom" | "feishu" | "dingtalk";
  webhookUrl: string;
  remindMissingAt18: boolean;
  pushDigestAt2130: boolean;
  meetingIngestToken?: string;
}

// 三大办公平台（飞书 / 企业微信 / 钉钉 + 腾讯会议）统一可配置接入模型
export interface FeishuIntegrationPublic {
  enabled: boolean;
  appId: string;
  hasAppSecret: boolean;
  verificationTokenMasked: string;
  botWebhookUrl: string;
  enableInteractiveCardCheckin: boolean;
  enableMeetingAutoSync: boolean;
}

export interface WecomIntegrationPublic {
  enabled: boolean;
  corpId: string;
  agentId: string;
  hasCorpSecret: boolean;
  hasCallbackToken: boolean;
  botWebhookUrl: string;
  enableChatCheckin: boolean;
  enableTencentMeetingWebhook: boolean;
  hasTencentMeetingSecret: boolean;
}

export interface DingtalkIntegrationPublic {
  enabled: boolean;
  appKey: string;
  hasAppSecret: boolean;
  robotCode: string;
  botWebhookUrl: string;
  hasWebhookSignSecret: boolean;
  enableCardCheckin: boolean;
  enableFlashMeetingSync: boolean;
}

export interface WorkspaceBrandSettings {
  brandName: string;
  brandSubtitle: string;
  publicBaseUrl: string;
}

export interface AllIntegrationsPublic {
  brand: WorkspaceBrandSettings;
  feishu: FeishuIntegrationPublic;
  wecom: WecomIntegrationPublic;
  dingtalk: DingtalkIntegrationPublic;
}
