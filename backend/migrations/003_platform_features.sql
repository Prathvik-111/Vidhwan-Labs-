-- Password reset, conversations, lessons, uploads, speech and public enquiries.
CREATE TABLE password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_user_idx ON password_reset_tokens(user_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON password_reset_tokens TO vidhwan_app;

CREATE TABLE ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  node_id uuid REFERENCES taxonomy_nodes(id),
  mode text NOT NULL CHECK (mode IN ('interview','role_play')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','abandoned')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);
CREATE TABLE ai_conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('learner','assistant','system')),
  content_encrypted text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_conversation_messages_idx ON ai_conversation_messages(conversation_id, created_at);

CREATE TABLE lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  lesson_key text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','skipped')),
  version integer NOT NULL DEFAULT 1,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id),
  UNIQUE (learner_pack_profile_id, lesson_key)
);

CREATE TABLE learner_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('resume','portfolio','assignment','other')),
  original_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 1000000),
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','reviewed','rejected','deleted')),
  review_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);

CREATE TABLE speech_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL,
  node_id uuid REFERENCES taxonomy_nodes(id),
  duration_seconds integer NOT NULL CHECK (duration_seconds BETWEEN 1 AND 3600),
  cost numeric(12,6) NOT NULL DEFAULT 0,
  transcript_encrypted text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, learner_pack_profile_id) REFERENCES learner_pack_profiles(tenant_id, id)
);

CREATE TABLE corporate_enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name text NOT NULL,
  contact_name text NOT NULL,
  email_normalized text NOT NULL,
  phone text,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed','spam')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX corporate_enquiries_created_idx ON corporate_enquiries(created_at DESC);

ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_profile_tenant
  UNIQUE (tenant_id, id);
ALTER TABLE ai_conversation_messages
  ADD FOREIGN KEY (tenant_id, conversation_id) REFERENCES ai_conversations(tenant_id,id);

-- Tenant/RLS isolation for every learner-owned feature.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ai_conversations','ai_conversation_messages','lessons','learner_files','speech_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ai_conversations, ai_conversation_messages, lessons, learner_files, speech_usage TO vidhwan_app;

-- Downstream learner RLS: profile owner and assigned coach; tenant admins remain aggregate-only.
CREATE OR REPLACE FUNCTION app_may_read_profile(profile_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM learner_pack_profiles p
    WHERE p.id = profile_id AND p.tenant_id = app_tenant() AND (
      app_role() IN ('platform_admin','system')
      OR EXISTS (SELECT 1 FROM memberships m WHERE m.id=p.membership_id AND m.user_id=app_actor())
      OR (app_role()='coach' AND EXISTS (
        SELECT 1 FROM cohort_memberships cl
        JOIN cohort_memberships cc ON cc.cohort_id=cl.cohort_id AND cc.cohort_role='coach'
        JOIN memberships mc ON mc.id=cc.membership_id AND mc.user_id=app_actor()
        WHERE cl.membership_id=p.membership_id))
    ))
$$;
GRANT EXECUTE ON FUNCTION app_may_read_profile(uuid) TO vidhwan_app;

-- Restrictive profile policies prevent tenant peers and tenant admins from seeing raw downstream data.
CREATE POLICY learner_profile_restrict_assessments ON assessments AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
CREATE POLICY learner_profile_restrict_attempts ON attempts AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
CREATE POLICY learner_profile_restrict_mastery ON mastery AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
CREATE POLICY learner_profile_restrict_plans ON plans AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
CREATE POLICY learner_profile_restrict_code ON code_submissions AS RESTRICTIVE
  USING (app_may_read_profile(learner_pack_profile_id))
  WITH CHECK (app_may_read_profile(learner_pack_profile_id));
CREATE POLICY learner_profile_restrict_assessment_items ON assessment_items AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM assessments a
                 WHERE a.id=assessment_items.assessment_id
                   AND app_may_read_profile(a.learner_pack_profile_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM assessments a
                      WHERE a.id=assessment_items.assessment_id
                        AND app_may_read_profile(a.learner_pack_profile_id)));
CREATE POLICY learner_profile_restrict_plan_items ON plan_items AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM plans p
                 WHERE p.id=plan_items.plan_id
                   AND app_may_read_profile(p.learner_pack_profile_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM plans p
                      WHERE p.id=plan_items.plan_id
                        AND app_may_read_profile(p.learner_pack_profile_id)));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['assessments','assessment_items','attempts','mastery','plans','plan_items','code_submissions','learner_pack_profiles'] LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXCEPTION WHEN undefined_table THEN CONTINUE;
    END;
  END LOOP;
END $$;

-- Partition future audit rows. The legacy table is retained briefly for migration safety.
ALTER TABLE audit_events RENAME TO audit_events_legacy;
ALTER INDEX audit_tenant_time_idx RENAME TO audit_tenant_time_legacy_idx;
ALTER INDEX audit_target_idx RENAME TO audit_target_legacy_idx;
CREATE TABLE audit_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid,
  actor_id uuid,
  action text NOT NULL,
  target_type text,
  target_id text,
  metadata_json jsonb NOT NULL DEFAULT '{}',
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE TABLE audit_events_default PARTITION OF audit_events DEFAULT;
INSERT INTO audit_events
SELECT id,tenant_id,actor_id,action,target_type,target_id,metadata_json,ip_hash,created_at
FROM audit_events_legacy;
CREATE INDEX audit_tenant_time_idx ON audit_events(tenant_id, created_at DESC, id DESC);
CREATE INDEX audit_target_idx ON audit_events(target_type, target_id);
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_scope ON audit_events
  USING (tenant_id = app_tenant() OR (tenant_id IS NULL AND app_role() IN ('system','platform_admin')))
  WITH CHECK (tenant_id = app_tenant() OR (tenant_id IS NULL AND app_role() IN ('system','platform_admin')));
GRANT SELECT, INSERT ON audit_events TO vidhwan_app;

CREATE OR REPLACE FUNCTION create_audit_month_partition(d date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s date := date_trunc('month', d)::date;
BEGIN
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF audit_events FOR VALUES FROM (%L) TO (%L)',
                 'audit_events_' || to_char(s, 'YYYY_MM'), s, (s + interval '1 month')::date);
END $$;
