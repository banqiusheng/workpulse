-- 0003_v3_integrations_and_accountability.sql
-- 三方平台（飞书/企微/钉钉）实名身份映射 + 会议决议三要素落实到人 + 甘特图溯源与日报反向盯防

-- 1. 人员表新增手机号、会议语音别名库与三大办公平台账号标识映射
ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN meeting_aliases TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN feishu_open_id TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN wecom_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN dingtalk_user_id TEXT NOT NULL DEFAULT '';

-- 2. 个人交付基线表新增「会议决议溯源」字段（支持甘特图直接标识 [会议决议] 并一键回溯原话与录制链接）
ALTER TABLE member_deliverables ADD COLUMN source_meeting_id TEXT REFERENCES meeting_records(id) ON DELETE SET NULL;
ALTER TABLE member_deliverables ADD COLUMN source_meeting_title TEXT;
ALTER TABLE member_deliverables ADD COLUMN source_quote TEXT;
ALTER TABLE member_deliverables ADD COLUMN source_url TEXT;

-- 3. 会议待办三要素核验与落实追踪表（防无主任务、防缺截止日、支持一键立项上甘特图）
CREATE TABLE IF NOT EXISTS meeting_action_items (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meeting_records(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  owner_raw_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  expected_outcome TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2')) DEFAULT 'P1',
  start_date TEXT,
  due_date TEXT,
  original_quote TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending_confirm', 'promoted_to_gantt', 'dismissed')) DEFAULT 'pending_confirm',
  linked_deliverable_id TEXT REFERENCES member_deliverables(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_meeting_actions_meeting ON meeting_action_items(meeting_id);
CREATE INDEX IF NOT EXISTS idx_meeting_actions_status ON meeting_action_items(status, due_date);
