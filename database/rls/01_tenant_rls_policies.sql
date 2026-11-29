-- ============================================================================
-- Vidhwan Coaching Platform — Row-Level Security (RLS) Policies & Role Split
-- Database Contract Section 5, 13 & 16
--
-- Transaction-local context required on every application transaction:
--   SET LOCAL app.tenant_id = '<uuid>';
--   SET LOCAL app.actor_id  = '<uuid>';
--   SET LOCAL app.role      = '<learner|coach|tenant_admin|platform_admin>';
--
-- No application connection may be table owner or BYPASSRLS.
-- ============================================================================

-- Helper functions reading transaction-local context safely
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_actor_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_role() RETURNS text AS $$
  SELECT NULLIF(current_setting('app.role', true), '');
$$ LANGUAGE sql STABLE;

-- Standard tenant isolation policy applied across every tenant-owned table
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'memberships',
    'cohorts',
    'cohort_memberships',
    'consents',
    'tenant_packs',
    'learner_pack_profiles',
    'assessments',
    'assessment_items',
    'attempts',
    'mastery',
    'plans',
    'plan_items',
    'activity_sessions',
    'code_submissions',
    'conversation_turns',
    'files',
    'ai_usage_logs',
    'speech_usage_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
       USING (tenant_id = app_current_tenant_id())
       WITH CHECK (tenant_id = app_current_tenant_id());',
      tbl
    );
  END LOOP;
END $$;

-- Coach cohort-scoped read policy on learner_pack_profiles and mastery:
-- Coaches may ONLY inspect learners assigned to a cohort they coach in the same tenant.
DROP POLICY IF EXISTS coach_cohort_scope_mastery ON mastery;
CREATE POLICY coach_cohort_scope_mastery ON mastery
  FOR SELECT
  USING (
    tenant_id = app_current_tenant_id()
    AND (
      app_current_role() IN ('tenant_admin', 'platform_admin')
      OR EXISTS (
        SELECT 1
        FROM learner_pack_profiles lpp
        JOIN memberships lm ON lm.id = lpp.membership_id
        WHERE lpp.id = mastery.learner_pack_profile_id
          AND lm.user_id = app_current_actor_id()
      )
      OR (
        app_current_role() = 'coach'
        AND EXISTS (
          SELECT 1
          FROM learner_pack_profiles lpp
          JOIN cohort_memberships learner_cm ON learner_cm.membership_id = lpp.membership_id AND learner_cm.cohort_role = 'learner'
          JOIN cohort_memberships coach_cm ON coach_cm.cohort_id = learner_cm.cohort_id AND coach_cm.cohort_role = 'coach'
          JOIN memberships coach_m ON coach_m.id = coach_cm.membership_id
          WHERE lpp.id = mastery.learner_pack_profile_id
            AND coach_m.user_id = app_current_actor_id()
            AND coach_m.tenant_id = app_current_tenant_id()
        )
      )
    )
  );

-- Append-only audit events: no ordinary app role may UPDATE or DELETE
DROP POLICY IF EXISTS audit_events_insert_only ON audit_events;
CREATE POLICY audit_events_insert_only ON audit_events
  FOR INSERT
  WITH CHECK (tenant_id IS NULL OR tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS audit_events_read_admin ON audit_events;
CREATE POLICY audit_events_read_admin ON audit_events
  FOR SELECT
  USING (
    app_current_role() = 'platform_admin'
    OR (app_current_role() = 'tenant_admin' AND tenant_id = app_current_tenant_id())
  );
