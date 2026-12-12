-- Support Buddy Stage 3 initial schema (PostgreSQL 16+)
-- Idempotent so it can be safely re-applied on startup.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'parent')),
  password_hash TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS children (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT,
  kid_memory JSONB NOT NULL DEFAULT '{"interests":[]}'::jsonb,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  deleted_at BIGINT
);

CREATE TABLE IF NOT EXISTS child_members (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role TEXT NOT NULL CHECK (member_role IN ('owner', 'teacher', 'parent')),
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (child_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_child_members_user
  ON child_members (user_id, joined_at DESC);

CREATE TABLE IF NOT EXISTS child_invites (
  code TEXT PRIMARY KEY,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'parent')),
  created_by TEXT NOT NULL REFERENCES users(id),
  expires_at BIGINT NOT NULL,
  max_uses INT NOT NULL DEFAULT 5 CHECK (max_uses >= 1 AND max_uses <= 100),
  used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  revoked_at BIGINT,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_child_invites_child
  ON child_invites (child_id, created_at DESC);

-- M2 cloud sync table: keyed identically to frontend SyncPack (child + module + session.id).
CREATE TABLE IF NOT EXISTS sessions (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  module TEXT NOT NULL CHECK (module IN ('expression', 'cognition', 'life')),
  session_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  session_date TEXT NOT NULL,
  by_subject TEXT NOT NULL CHECK (by_subject IN ('教师', '家长')),
  payload JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id),
  deleted_at BIGINT,
  PRIMARY KEY (child_id, module, session_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_child_updated
  ON sessions (child_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_child_module_date
  ON sessions (child_id, module, session_date DESC);

-- Child-scoped auxiliary JSON docs (custom_tasks, target_tunings, learning_moments).
CREATE TABLE IF NOT EXISTS child_blobs (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('custom_tasks', 'target_tunings', 'learning_moments')),
  payload JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (child_id, kind)
);

-- M3 media metadata referencing private OSS objects in supportbuddy-media-bj.
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  oss_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size_bytes INT NOT NULL CHECK (size_bytes >= 0),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_assets_child
  ON media_assets (child_id, created_at DESC);
