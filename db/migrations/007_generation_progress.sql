-- Transport connections can end before an accepted generation does.
-- Keep progress with the existing durable job, independently of its SSE client.
ALTER TABLE generation_jobs ADD COLUMN progress_message text;
ALTER TABLE generation_jobs ADD COLUMN heartbeat_at timestamptz;
