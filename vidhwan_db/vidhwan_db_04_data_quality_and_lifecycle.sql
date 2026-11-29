-- ============================================================================
-- Vidhwan Techno Solution / Vidhwan Labs - Data Quality & Lifecycle Procedures
-- Contract: Sections 6, 8, 17
-- ============================================================================

-- Daily data quality check query returning metric name and violation/exception count
CREATE OR REPLACE VIEW v_daily_data_quality_checks AS
SELECT 'orphan_memberships_tenant' AS check_name,
       count(*)::bigint AS issue_count
FROM memberships m
LEFT JOIN tenants t ON t.id = m.tenant_id
WHERE t.id IS NULL

UNION ALL
SELECT 'tenant_mismatch_cohort_memberships' AS check_name,
       count(*)::bigint AS issue_count
FROM cohort_memberships cm
JOIN cohorts c ON c.id = cm.cohort_id
JOIN memberships m ON m.id = cm.membership_id
WHERE cm.tenant_id <> c.tenant_id OR cm.tenant_id <> m.tenant_id

UNION ALL
SELECT 'tenant_mismatch_learner_pack_profiles' AS check_name,
       count(*)::bigint AS issue_count
FROM learner_pack_profiles lpp
JOIN memberships m ON m.id = lpp.membership_id
WHERE lpp.tenant_id <> m.tenant_id

UNION ALL
SELECT 'tenant_mismatch_assessments' AS check_name,
       count(*)::bigint AS issue_count
FROM assessments a
JOIN learner_pack_profiles lpp ON lpp.id = a.learner_pack_profile_id
WHERE a.tenant_id <> lpp.tenant_id

UNION ALL
SELECT 'tenant_mismatch_attempts' AS check_name,
       count(*)::bigint AS issue_count
FROM attempts att
JOIN learner_pack_profiles lpp ON lpp.id = att.learner_pack_profile_id
WHERE att.tenant_id <> lpp.tenant_id

UNION ALL
SELECT 'plan_daily_minutes_exceeded' AS check_name,
       count(*)::bigint AS issue_count
FROM plans p
JOIN learner_pack_profiles lpp ON lpp.id = p.learner_pack_profile_id
JOIN (
    SELECT plan_id, sum(estimate_minutes) AS planned_minutes
    FROM plan_items
    WHERE status <> 'superseded'
    GROUP BY plan_id
) pi ON pi.plan_id = p.id
WHERE pi.planned_minutes > lpp.daily_minutes

UNION ALL
SELECT 'expired_idempotency_keys' AS check_name,
       count(*)::bigint AS issue_count
FROM idempotency_keys
WHERE expires_at < now();

-- Batched, tenant-scoped file deletion / anonymization helper
CREATE OR REPLACE FUNCTION purge_soft_deleted_files_batch(p_tenant_id uuid, p_batch_size integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
    v_deleted_count integer;
BEGIN
    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'TENANT_REQUIRED: p_tenant_id must be specified';
    END IF;

    WITH batch AS (
        SELECT id
        FROM files
        WHERE tenant_id = p_tenant_id
          AND deleted_at IS NOT NULL
          AND scan_status <> 'deleted'
        ORDER BY deleted_at ASC, id ASC
        LIMIT p_batch_size
    )
    UPDATE files f
    SET scan_status = 'deleted',
        storage_key = 'purged/' || f.id::text,
        updated_at = now()
    FROM batch
    WHERE f.id = batch.id
      AND f.tenant_id = p_tenant_id;

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
    RETURN v_deleted_count;
END;
$$;
