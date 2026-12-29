-- 0001_init.sql: 小团队 AI 日报、周报与项目进展评估系统核心表结构

-- 1. 人员与公司级常态职责表
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  system_role TEXT NOT NULL CHECK (system_role IN ('admin', 'member')),
  job_title TEXT NOT NULL DEFAULT '',
  general_responsibilities TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_active_role ON users(is_active, system_role);

-- 2. 长效登录会话表（30 天滑动有效期）
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- 3. 项目主表
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '进行中',
  status TEXT NOT NULL CHECK (status IN ('planning', 'active', 'paused', 'completed')) DEFAULT 'active',
  start_date TEXT,
  target_date TEXT,
  health_status TEXT NOT NULL CHECK (health_status IN ('on_track', 'at_risk', 'delayed')) DEFAULT 'on_track',
  overall_progress INTEGER NOT NULL DEFAULT 0,
  ai_project_assessment_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

-- 4. 项目内成员与专项职责表
CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role TEXT NOT NULL CHECK (project_role IN ('project_lead', 'member')) DEFAULT 'member',
  project_responsibilities TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  UNIQUE(project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);
CREATE INDEX IF NOT EXISTS idx_project_members_project ON project_members(project_id);

-- 5. 项目阶段里程碑表（含 AI 推算进度与人工校准锚点）
CREATE TABLE IF NOT EXISTS project_milestones (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  target_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'at_risk', 'verified_done')) DEFAULT 'pending',
  ai_progress INTEGER NOT NULL DEFAULT 0,
  manual_progress INTEGER,
  calibrated_by TEXT REFERENCES users(id),
  calibrated_at TEXT,
  latest_summary TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_milestones_project ON project_milestones(project_id, sort_order);

-- 6. 每人核心交付基线表（评估日报的“标尺”）
CREATE TABLE IF NOT EXISTS member_deliverables (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  expected_outcome TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2')) DEFAULT 'P1',
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'ready_for_review', 'verified_done')) DEFAULT 'pending',
  ai_progress INTEGER NOT NULL DEFAULT 0,
  manual_progress INTEGER,
  calibrated_by TEXT REFERENCES users(id),
  calibrated_at TEXT,
  latest_progress_note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_deliverables_project_user ON member_deliverables(project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_deliverables_user ON member_deliverables(user_id);

-- 7. 请假与免交登记表
CREATE TABLE IF NOT EXISTS attendance_exemptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exempt_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '请假/免交',
  marked_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, exempt_date)
);

CREATE INDEX IF NOT EXISTS idx_exemptions_date ON attendance_exemptions(exempt_date);

-- 8. 个人日报表（含双视角评估 JSON）
CREATE TABLE IF NOT EXISTS daily_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_date TEXT NOT NULL,
  raw_content TEXT NOT NULL,
  clarification_question TEXT,
  clarification_answer TEXT,
  is_backfill INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  ai_status TEXT NOT NULL CHECK (ai_status IN ('processing', 'completed', 'failed')) DEFAULT 'processing',
  ai_error TEXT,
  employee_feedback_json TEXT,
  manager_eval_json TEXT,
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, report_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_reports_date ON daily_reports(report_date);
CREATE INDEX IF NOT EXISTS idx_daily_reports_user_date ON daily_reports(user_id, report_date DESC);

-- 9. 个人周报表
CREATE TABLE IF NOT EXISTS weekly_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_key TEXT NOT NULL,
  week_start_date TEXT NOT NULL,
  week_end_date TEXT NOT NULL,
  summary_content TEXT NOT NULL,
  reflection_and_blockers TEXT NOT NULL DEFAULT '',
  next_week_plan TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  ai_status TEXT NOT NULL CHECK (ai_status IN ('processing', 'completed', 'failed')) DEFAULT 'processing',
  ai_error TEXT,
  employee_feedback_json TEXT,
  manager_eval_json TEXT,
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, week_key)
);

CREATE INDEX IF NOT EXISTS idx_weekly_reports_week ON weekly_reports(week_key);
CREATE INDEX IF NOT EXISTS idx_weekly_reports_user_week ON weekly_reports(user_id, week_key DESC);

-- 10. AI 分拣后的项目进展流水表（project_id 为空表示日常非项目事务）
CREATE TABLE IF NOT EXISTS project_progress_logs (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (source_type IN ('daily', 'weekly', 'manual_calibration')),
  source_report_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  log_date TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
  deliverable_id TEXT REFERENCES member_deliverables(id) ON DELETE SET NULL,
  extracted_work TEXT NOT NULL,
  impact_note TEXT NOT NULL DEFAULT '',
  blocker_note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_progress_logs_project ON project_progress_logs(project_id, log_date DESC);
CREATE INDEX IF NOT EXISTS idx_progress_logs_source ON project_progress_logs(source_type, source_report_id);

-- 11. 系统配置表
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
