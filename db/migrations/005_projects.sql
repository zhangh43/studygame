-- Platform metadata stays in PostgreSQL. School SaaS data lives in a
-- separate server-local SQLite database for each project.
ALTER TABLE games ADD COLUMN kind text NOT NULL DEFAULT 'game'
  CHECK (kind IN ('game', 'project'));
CREATE UNIQUE INDEX one_project_per_creator ON games(creator_user_id)
  WHERE kind = 'project';
CREATE INDEX games_kind_published_idx ON games(kind, status, updated_at DESC);
