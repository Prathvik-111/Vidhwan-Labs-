CREATE TABLE code_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  judge0_token text,
  language_id integer NOT NULL,
  source_encrypted text NOT NULL,
  stdin text NOT NULL DEFAULT '',
  expected_output text,
  status text NOT NULL CHECK (status IN ('queued','accepted','wrong_answer','runtime_error','compile_error','timed_out','sandbox_error')),
  result_json jsonb NOT NULL DEFAULT '{}',
  time_taken_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
CREATE INDEX code_submissions_profile_created_idx ON code_submissions(learner_pack_profile_id, created_at DESC);
ALTER TABLE code_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE code_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON code_submissions
  USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT, UPDATE ON code_submissions TO vidhwan_app;
