-- ============================================================================
-- Vidhwan Techno Solution / Vidhwan Labs - Database Contract Verification Script
-- Contract: Sections 4, 5, 9, 10, 16
-- ============================================================================

BEGIN;

-- 1. Setup two tenants and users
INSERT INTO tenants (id, name, type, status, settings_json)
VALUES
    ('11111111-1111-4111-8111-111111111111', 'Tenant Alpha', 'college', 'active', '{"locale":"en"}'::jsonb),
    ('22222222-2222-4222-8222-222222222222', 'Tenant Beta', 'company', 'active', '{"locale":"en"}'::jsonb);

INSERT INTO users (id, email_normalized, password_hash, display_name, status, preferred_language, timezone)
VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'learner1@example.com', '$2b$12$examplehash1', 'Learner One', 'active', 'en', 'UTC'),
    ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'learner2@example.com', '$2b$12$examplehash2', 'Learner Two', 'active', 'en', 'UTC');

INSERT INTO memberships (id, tenant_id, user_id, role, status)
VALUES
    ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'learner', 'active'),
    ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'learner', 'active');

-- 2. Verify RLS isolation under restricted role
SET LOCAL ROLE vidhwan_app_role;
SELECT set_config('app.tenant_id', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('app.actor_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.role', 'learner', true);

-- Should only return Tenant Alpha membership
SELECT count(*) AS visible_alpha_memberships FROM memberships;

-- Cross-tenant insert into Tenant Beta should fail with RLS violation
DO $$
BEGIN
    BEGIN
        INSERT INTO memberships (tenant_id, user_id, role, status)
        VALUES ('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'learner', 'active');
        RAISE EXCEPTION 'TEST_FAILED: cross-tenant insert succeeded';
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN
        NULL; -- Expected
    END;
END
$$;

RESET ROLE;
ROLLBACK;
