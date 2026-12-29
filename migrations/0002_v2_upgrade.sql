-- 0002_v2_upgrade.sql: 异步拆解状态、人物甘特图排期字段、独立打卡令牌、全员阶段成长画像与会议归并表

-- 1. 项目表新增后台异步 AI 拆解状态与草案暂存字段（离开页面不中断）
ALTER TABLE projects ADD COLUMN ai_decompose_status TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE projects ADD COLUMN ai_decompose_started_at TEXT;
ALTER TABLE projects ADD COLUMN ai_decompose_finished_at TEXT;
ALTER TABLE projects ADD COLUMN ai_decompose_error TEXT;
ALTER TABLE projects ADD COLUMN ai_decompose_draft_json TEXT;

-- 2. 里程碑与个人交付项新增甘特图起止日期字段
ALTER TABLE project_milestones ADD COLUMN start_date TEXT;
ALTER TABLE member_deliverables ADD COLUMN start_date TEXT;
ALTER TABLE member_deliverables ADD COLUMN end_date TEXT;

-- 3. 用户表新增专属扫码/卡片快捷填报令牌与头像色号
ALTER TABLE users ADD COLUMN checkin_token TEXT;
ALTER TABLE users ADD COLUMN avatar_color TEXT NOT NULL DEFAULT '';

-- 4. 项目进展流水新增会议关联标识（兼容既有 CHECK 约束）
ALTER TABLE project_progress_logs ADD COLUMN meeting_id TEXT;
ALTER TABLE project_progress_logs ADD COLUMN source_label TEXT;

-- 5. 日报个人反馈强化“今日梳理 + 动作纠偏 + 下一步成长”字段（兼容存于 employee_feedback_json）

-- 6. 面向全员的阶段性成长画像快照表
CREATE TABLE IF NOT EXISTS member_growth_snapshots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_label TEXT NOT NULL,
  stage_positioning TEXT NOT NULL,
  dimensions_json TEXT NOT NULL,
  strengths_json TEXT NOT NULL,
  corrections_json TEXT NOT NULL,
  next_growth_goals_json TEXT NOT NULL,
  key_milestones_json TEXT NOT NULL,
  report_count_basis INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_growth_user_created ON member_growth_snapshots(user_id, created_at DESC);

-- 7. 飞书 / 钉钉 / 微信（腾讯会议）会议内容识别与归并记录表
CREATE TABLE IF NOT EXISTS meeting_records (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('feishu', 'dingtalk', 'wechat_tencent', 'manual')),
  title TEXT NOT NULL,
  meeting_date TEXT NOT NULL,
  external_url TEXT,
  raw_transcript TEXT NOT NULL,
  ai_summary_json TEXT,
  synced_project_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_meetings_date ON meeting_records(meeting_date DESC, created_at DESC);
