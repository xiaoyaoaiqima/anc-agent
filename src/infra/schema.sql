-- Novel Studio Production Schema (PostgreSQL 16 + pgvector)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS writing_works (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  title TEXT NOT NULL,
  premise TEXT NOT NULL DEFAULT '',
  bible_md TEXT NOT NULL DEFAULT '',
  outline_md TEXT NOT NULL DEFAULT '',
  dirty_from_chapter INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_writing_works_ws ON writing_works (workspace, updated_at DESC);

CREATE TABLE IF NOT EXISTS writing_chapters (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES writing_works(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned',
  summary TEXT NOT NULL DEFAULT '',
  active_version_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (work_id, ordinal)
);

CREATE TABLE IF NOT EXISTS writing_chapter_versions (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES writing_chapters(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  version_no INTEGER NOT NULL,
  body TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  review_json JSONB,
  status TEXT NOT NULL DEFAULT 'draft',
  model_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS writing_ideation_sessions (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  title TEXT NOT NULL,
  messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  prompt_json JSONB,
  pitch_json JSONB,
  bible_md TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ideation_ws ON writing_ideation_sessions (workspace, updated_at DESC);

CREATE TABLE IF NOT EXISTS novel_ref_works (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  raw_blob_key TEXT,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_novel_ref_works_ws ON novel_ref_works (workspace, updated_at DESC);

CREATE TABLE IF NOT EXISTS novel_ref_chunks (
  id BIGSERIAL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES novel_ref_works(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL,
  chapter_ordinal INTEGER NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  line_start INTEGER NOT NULL DEFAULT 1,
  line_end INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  embedding vector(512)
);
CREATE INDEX IF NOT EXISTS idx_novel_ref_chunks_ws_work ON novel_ref_chunks (workspace, work_id, chapter_ordinal);
CREATE INDEX IF NOT EXISTS idx_novel_ref_chunks_vec ON novel_ref_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS model_usage_logs (
  id BIGSERIAL PRIMARY KEY,
  workspace TEXT NOT NULL,
  action TEXT NOT NULL,
  model_key TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_model_usage_ws ON model_usage_logs (workspace, created_at DESC);
