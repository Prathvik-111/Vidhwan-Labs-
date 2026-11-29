-- ============================================================================
-- Seed Data: Reference Tenants & Published Pack Versions
-- Placement Engineering (P0), School STEM (minor_safe), Adult English (A1-B1)
-- ============================================================================

INSERT INTO tenants (id, name, name_normalized, type, status, settings_json)
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    'Vidhwan Partner College — Pilot',
    'vidhwan partner college — pilot',
    'college',
    'active',
    '{"defaultTimezone":"Asia/Kolkata","allowedLocales":["en","hi","kn"]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'Vidhwan Learning Academy — School Pilot',
    'vidhwan learning academy — school pilot',
    'school',
    'active',
    '{"defaultTimezone":"Asia/Kolkata","allowedLocales":["en","hi","kn"]}'::jsonb
  )
ON CONFLICT DO NOTHING;

INSERT INTO cohorts (id, tenant_id, name, name_normalized, status)
VALUES
  (
    '33333333-3333-4333-8333-333333333333',
    '11111111-1111-4111-8111-111111111111',
    '2026 Engineering Placement Batch A',
    '2026 engineering placement batch a',
    'active'
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    '22222222-2222-4222-8222-222222222222',
    'Grade 9 STEM Foundation Cohort',
    'grade 9 stem foundation cohort',
    'active'
  )
ON CONFLICT DO NOTHING;
