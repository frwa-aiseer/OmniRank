-- ============================================================================
-- Migration 00025: OR-W01 V3.5 QA Bugfixes
--   1. Grant EXECUTE on authz.can_view_profile(UUID) to authenticated so
--      GET /api/tenancy/organizations/:id/members and /brands/:id/members
--      succeed for authorized org/brand members instead of returning 403.
--   2. Deactivate legacy free sandbox placeholder plans ('growth_sandbox',
--      'scale_sandbox') so Billing & Usage displays only the clean 4 plans
--      (Alpha Free, Starter, Growth, Scale) without duplicates.
-- ============================================================================

GRANT EXECUTE ON FUNCTION authz.can_view_profile(UUID) TO authenticated;

UPDATE public.billing_plans
SET active = false
WHERE code IN ('growth_sandbox', 'scale_sandbox');
