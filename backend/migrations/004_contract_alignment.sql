CREATE TABLE activity_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('quiz','code','conversation','lesson','reflection','speaking','file_review')),
  node_id uuid REFERENCES taxonomy_nodes(id),
  config_json jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','queued','active','closed','limit_reached','blocked','failed')),
  result_json jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id,id)
);
CREATE INDEX activity_sessions_profile_idx ON activity_sessions(learner_pack_profile_id,started_at DESC);
ALTER TABLE activity_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON activity_sessions
  USING (tenant_id=app_tenant()) WITH CHECK (tenant_id=app_tenant());
CREATE POLICY learner_profile_restrict_activity_sessions ON activity_sessions AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
GRANT SELECT,INSERT,UPDATE ON activity_sessions TO vidhwan_app;

ALTER TABLE learner_files
  ADD COLUMN IF NOT EXISTS scan_status text NOT NULL DEFAULT 'pending'
    CHECK (scan_status IN ('pending','uploading','processing','clean','rejected','deleted')),
  ADD COLUMN IF NOT EXISTS checksum text,
  ADD COLUMN IF NOT EXISTS upload_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS signed_key text;
CREATE INDEX IF NOT EXISTS learner_files_scan_idx ON learner_files(scan_status,created_at);

GRANT INSERT ON corporate_enquiries TO vidhwan_app;
