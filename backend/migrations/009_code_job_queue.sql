ALTER TABLE code_jobs
  ADD COLUMN kind text NOT NULL DEFAULT 'submit' CHECK (kind IN ('run','submit')),
  ADD COLUMN private_payload_encrypted text,
  ADD COLUMN submission_id uuid REFERENCES code_submissions(id);

CREATE INDEX code_jobs_status_created_idx ON code_jobs(status, created_at);
