ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_completed boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS onboarding_drafts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  draft_json jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE onboarding_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY onboarding_owner ON onboarding_drafts
  USING (user_id=app_actor()) WITH CHECK (user_id=app_actor());
GRANT SELECT,INSERT,UPDATE ON onboarding_drafts TO vidhwan_app;

-- Frontend/runtime consent types. The original baseline restricted this to learner/guardian.
DO $$
DECLARE cname text;
BEGIN
  SELECT c.conname INTO cname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid=c.conrelid
  WHERE t.relname='consents' AND c.contype='c' AND pg_get_constraintdef(c.oid) LIKE '%consent_type%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE consents DROP CONSTRAINT %I', cname);
  END IF;
END $$;
ALTER TABLE consents ADD CONSTRAINT consents_consent_type_check
  CHECK (consent_type IN ('learner','guardian','profile','voice'));

ALTER TABLE activity_sessions ADD COLUMN IF NOT EXISTS plan_item_id uuid;
ALTER TABLE activity_sessions ADD COLUMN IF NOT EXISTS config_snapshot jsonb;
ALTER TABLE activity_sessions ADD COLUMN IF NOT EXISTS result_json jsonb;
UPDATE activity_sessions SET config_snapshot=config_json WHERE config_snapshot IS NULL;
DO $$
DECLARE cname text;
BEGIN
  SELECT c.conname INTO cname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid=c.conrelid
  WHERE t.relname='activity_sessions' AND c.contype='c'
    AND pg_get_constraintdef(c.oid) LIKE '%type%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE activity_sessions DROP CONSTRAINT %I', cname);
  END IF;
END $$;
ALTER TABLE activity_sessions
  ADD CONSTRAINT activity_sessions_type_check
  CHECK (type IN ('quiz','code','conversation','lesson','reflection','speaking','file_review'));

CREATE TABLE IF NOT EXISTS code_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','passed','failed','timed_out','cancelled','unavailable')),
  result_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE code_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE code_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON code_jobs
  USING (tenant_id=app_tenant()) WITH CHECK (tenant_id=app_tenant());
GRANT SELECT,INSERT,UPDATE ON code_jobs TO vidhwan_app;

CREATE TABLE IF NOT EXISTS export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_id uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('csv','pdf')),
  scope_json jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('queued','processing','ready','failed','expired')),
  signed_url text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON export_jobs
  USING (tenant_id=app_tenant()) WITH CHECK (tenant_id=app_tenant());
GRANT SELECT,INSERT,UPDATE ON export_jobs TO vidhwan_app;
