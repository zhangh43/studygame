-- Only platform orchestration metadata. School schemas stay in project volumes.
CREATE TABLE project_deployments (
  project_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK(environment IN ('preview','published')),
  revision integer NOT NULL,
  source_hash text NOT NULL,
  status text NOT NULL CHECK(status IN ('building','ready','failed','stopped')),
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,environment)
);
-- The old Codex threads used an incompatible single-file/shared-backend policy.
-- Conversation messages and original workspace files remain intact.
UPDATE games SET harness_thread_id=NULL WHERE kind='project';
