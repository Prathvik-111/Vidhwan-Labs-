-- ============================================================================
-- Vidhwan Techno Solution / Vidhwan Labs - Database Role Split & Privileges
-- Contract: Sections 2, 5, 13, 16
-- Roles: migrator (owner), app_restricted, reporting_readonly, breakglass_admin
-- ============================================================================

-- Create non-login or login roles per environment provisioning policy
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_migrator') THEN
        CREATE ROLE vidhwan_migrator LOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_app_role') THEN
        CREATE ROLE vidhwan_app_role LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_reporting_role') THEN
        CREATE ROLE vidhwan_reporting_role LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_breakglass_admin') THEN
        CREATE ROLE vidhwan_breakglass_admin LOGIN BYPASSRLS;
    END IF;
END
$$;

-- Application role privileges: CRUD on application tables, no DDL/owner/BYPASSRLS
GRANT USAGE ON SCHEMA public TO vidhwan_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO vidhwan_app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO vidhwan_app_role;
GRANT EXECUTE ON FUNCTION app_current_tenant() TO vidhwan_app_role;
GRANT EXECUTE ON FUNCTION app_current_actor() TO vidhwan_app_role;
GRANT EXECUTE ON FUNCTION app_current_role() TO vidhwan_app_role;
GRANT EXECUTE ON FUNCTION create_monthly_partitions(date, integer) TO vidhwan_app_role;

-- Reporting role privileges: read-only access to approved reporting views only
GRANT USAGE ON SCHEMA public TO vidhwan_reporting_role;
GRANT SELECT ON v_tenant_daily_ai_usage TO vidhwan_reporting_role;
GRANT SELECT ON v_learner_mastery_summary TO vidhwan_reporting_role;
GRANT SELECT ON v_coach_cohort_learner_progress TO vidhwan_reporting_role;
