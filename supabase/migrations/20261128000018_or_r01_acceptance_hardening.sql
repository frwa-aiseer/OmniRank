-- ============================================================================
-- Migration: 20261128000018_or_r01_acceptance_hardening.sql
-- Gate: OR-R01-ACCEPTANCE — Final Alpha Recovery & Hardening
-- Description:
--   1. OpenRouter Budget Ledger:
--      - Add public.ai_budget_reservations with RLS and atomic advisory-locked
--        reserve_ai_budget / reconcile_ai_budget RPCs (service_role only).
--      - Add zdr_enforced and budget_reservation_id columns to ai_usage_events.
--   2. Trusted Quality Audits:
--      - Revoke direct authenticated INSERT on brand_audits and evidence_audits.
--      - Add audit_source ('server_trusted' | 'legacy_client') and executed_by
--        provenance columns, plus evidence_audits.verified_claim_ids JSONB.
--      - Add narrow service_role RPCs record_trusted_brand_audit and
--        record_trusted_evidence_audit with explicit caller role checks.
--      - Tighten approve_article_version to require exact-version server_trusted
--        brand_audits and evidence_audits with zero unresolved blocking checks.
--   3. WordPress Publishing Integrity:
--      - Extend publishing_jobs with 'ambiguous' status, claimed_at, claimed_by,
--        remote_post_id, and remote_url for cross-process retry recovery.
--      - Add atomic DB-authoritative claim_publishing_job, complete_publishing_job,
--        and fail_publishing_job RPCs with advisory locking, tenant/role checks,
--        exact approved-version checks, and exact-version trusted audit checks.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. PERSISTENT CONCURRENCY-SAFE AI BUDGET LEDGER (OpenRouter Chat & Embeddings)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ai_budget_reservations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id            UUID REFERENCES public.brands(id) ON DELETE CASCADE,
  user_id             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  task_code           TEXT NOT NULL,
  request_type        TEXT NOT NULL DEFAULT 'generation' CHECK (request_type IN ('generation', 'embedding')),
  provider            TEXT NOT NULL DEFAULT 'openrouter',
  model_id            TEXT NOT NULL,
  zdr_enforced        BOOLEAN NOT NULL DEFAULT true,
  status              TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'reconciled', 'released', 'failed')),
  reserved_cost_usd   NUMERIC(12,8) NOT NULL CHECK (reserved_cost_usd >= 0),
  actual_cost_usd     NUMERIC(12,8) CHECK (actual_cost_usd IS NULL OR actual_cost_usd >= 0),
  provider_request_id TEXT,
  error_message       TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reconciled_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_budget_reservations_status
  ON public.ai_budget_reservations(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_budget_reservations_org
  ON public.ai_budget_reservations(organization_id, created_at DESC);

ALTER TABLE public.ai_budget_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_budget_reservations_select_admin" ON public.ai_budget_reservations;
CREATE POLICY "ai_budget_reservations_select_admin" ON public.ai_budget_reservations
  FOR SELECT TO authenticated
  USING (organization_id IS NOT NULL AND authz.is_org_admin(organization_id));

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ai_budget_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_budget_reservations TO authenticated;
GRANT ALL ON public.ai_budget_reservations TO service_role;

-- Link ai_usage_events to budget reservations and record ZDR enforcement
ALTER TABLE public.ai_usage_events
  ADD COLUMN IF NOT EXISTS zdr_enforced BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.ai_usage_events
  ADD COLUMN IF NOT EXISTS budget_reservation_id UUID REFERENCES public.ai_budget_reservations(id) ON DELETE SET NULL;

-- Atomic pre-flight budget reservation (service_role only)
CREATE OR REPLACE FUNCTION public.reserve_ai_budget(
  p_organization_id     UUID,
  p_brand_id            UUID,
  p_user_id             UUID,
  p_task_code           TEXT,
  p_request_type        TEXT,
  p_model_id            TEXT,
  p_estimated_cost_usd  NUMERIC,
  p_budget_cap_usd      NUMERIC,
  p_zdr_enforced        BOOLEAN DEFAULT true
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reserved_or_reconciled NUMERIC(14,8);
  v_unlinked_usage         NUMERIC(14,8);
  v_total_committed        NUMERIC(14,8);
  v_est                    NUMERIC(12,8);
  v_cap                    NUMERIC(12,8);
  v_reservation_id         UUID;
BEGIN
  IF p_request_type NOT IN ('generation', 'embedding') THEN
    RAISE EXCEPTION 'Invalid request_type: %', p_request_type;
  END IF;

  v_est := GREATEST(0, COALESCE(p_estimated_cost_usd, 0));
  v_cap := GREATEST(0, COALESCE(p_budget_cap_usd, 5));

  -- Serialize concurrent budget reservations across all server workers/processes
  PERFORM pg_advisory_xact_lock(7823419021);

  SELECT COALESCE(SUM(
    CASE
      WHEN status = 'reserved' THEN reserved_cost_usd
      WHEN status = 'reconciled' THEN COALESCE(actual_cost_usd, reserved_cost_usd)
      ELSE 0
    END
  ), 0)
  INTO v_reserved_or_reconciled
  FROM public.ai_budget_reservations;

  SELECT COALESCE(SUM(cost_usd), 0)
  INTO v_unlinked_usage
  FROM public.ai_usage_events
  WHERE budget_reservation_id IS NULL;

  v_total_committed := v_reserved_or_reconciled + v_unlinked_usage;

  IF v_est > 0 AND (v_total_committed + v_est) > v_cap THEN
    RAISE EXCEPTION 'BUDGET_EXCEEDED: Committed spend ($%) plus reservation ($%) exceeds cap ($%)',
      ROUND(v_total_committed, 6), ROUND(v_est, 6), ROUND(v_cap, 2);
  END IF;

  IF v_total_committed >= v_cap AND v_est > 0 THEN
    RAISE EXCEPTION 'BUDGET_EXCEEDED: Committed spend ($%) has reached cap ($%)',
      ROUND(v_total_committed, 6), ROUND(v_cap, 2);
  END IF;

  INSERT INTO public.ai_budget_reservations (
    organization_id, brand_id, user_id, task_code, request_type,
    provider, model_id, zdr_enforced, status, reserved_cost_usd
  ) VALUES (
    p_organization_id, p_brand_id, p_user_id, COALESCE(p_task_code, 'unknown'),
    p_request_type, 'openrouter', COALESCE(p_model_id, 'unknown'),
    COALESCE(p_zdr_enforced, true), 'reserved', v_est
  )
  RETURNING id INTO v_reservation_id;

  RETURN jsonb_build_object(
    'reservation_id', v_reservation_id,
    'reserved_cost_usd', v_est,
    'committed_usd', v_total_committed + v_est,
    'remaining_usd', GREATEST(0, v_cap - (v_total_committed + v_est)),
    'budget_cap_usd', v_cap
  );
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_ai_budget(UUID, UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_ai_budget(UUID, UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, BOOLEAN) TO service_role;

-- Atomic post-call budget reconciliation / release (service_role only)
CREATE OR REPLACE FUNCTION public.reconcile_ai_budget(
  p_reservation_id      UUID,
  p_status              TEXT,
  p_actual_cost_usd     NUMERIC,
  p_provider_request_id TEXT DEFAULT NULL,
  p_error_message       TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.ai_budget_reservations%ROWTYPE;
  v_final_cost NUMERIC(12,8);
BEGIN
  IF p_status NOT IN ('reconciled', 'released', 'failed') THEN
    RAISE EXCEPTION 'Invalid reconciliation status: %', p_status;
  END IF;

  PERFORM pg_advisory_xact_lock(7823419021);

  SELECT * INTO v_row
  FROM public.ai_budget_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Budget reservation % not found', p_reservation_id;
  END IF;

  IF v_row.status <> 'reserved' THEN
    RAISE EXCEPTION 'Budget reservation % is already finalized with status %', p_reservation_id, v_row.status;
  END IF;

  v_final_cost := CASE
    WHEN p_status = 'reconciled' THEN GREATEST(0, COALESCE(p_actual_cost_usd, 0))
    ELSE 0
  END;

  UPDATE public.ai_budget_reservations
  SET status = p_status,
      actual_cost_usd = v_final_cost,
      provider_request_id = COALESCE(p_provider_request_id, provider_request_id),
      error_message = COALESCE(p_error_message, error_message),
      reconciled_at = NOW()
  WHERE id = p_reservation_id;

  RETURN jsonb_build_object(
    'reservation_id', p_reservation_id,
    'status', p_status,
    'reserved_cost_usd', v_row.reserved_cost_usd,
    'actual_cost_usd', v_final_cost
  );
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_ai_budget(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_ai_budget(UUID, TEXT, NUMERIC, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 2. TRUSTED QUALITY AUDITS (Prevent Client Fabrication of Brand/Evidence Audits)
-- ============================================================================
ALTER TABLE public.brand_audits
  ADD COLUMN IF NOT EXISTS audit_source TEXT NOT NULL DEFAULT 'legacy_client'
    CHECK (audit_source IN ('server_trusted', 'legacy_client'));
ALTER TABLE public.brand_audits
  ADD COLUMN IF NOT EXISTS executed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.evidence_audits
  ADD COLUMN IF NOT EXISTS audit_source TEXT NOT NULL DEFAULT 'legacy_client'
    CHECK (audit_source IN ('server_trusted', 'legacy_client'));
ALTER TABLE public.evidence_audits
  ADD COLUMN IF NOT EXISTS executed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.evidence_audits
  ADD COLUMN IF NOT EXISTS verified_claim_ids JSONB NOT NULL DEFAULT '[]';

-- Revoke direct INSERT on authoritative quality audit tables from authenticated clients
DROP POLICY IF EXISTS "brand_audits_manage" ON public.brand_audits;
DROP POLICY IF EXISTS "evidence_audits_insert" ON public.evidence_audits;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.brand_audits FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.evidence_audits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.brand_audits TO authenticated;
GRANT SELECT ON public.evidence_audits TO authenticated;
GRANT ALL ON public.brand_audits TO service_role;
GRANT ALL ON public.evidence_audits TO service_role;

-- Narrow trusted server persistence RPC for Brand Audits (service_role only, role-checked)
CREATE OR REPLACE FUNCTION public.record_trusted_brand_audit(
  p_article_id                 UUID,
  p_brand_id                   UUID,
  p_organization_id            UUID,
  p_version_id                 UUID,
  p_executed_by                UUID,
  p_score                      INT,
  p_blocking_policy_violations JSONB,
  p_checks                     JSONB,
  p_issues                     JSONB,
  p_recommendations            JSONB
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_article    public.articles%ROWTYPE;
  v_brand_role TEXT;
  v_org_role   TEXT;
  v_audit_id   UUID;
BEGIN
  IF p_executed_by IS NULL THEN
    RAISE EXCEPTION 'p_executed_by is required for trusted brand audit';
  END IF;

  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found', p_article_id;
  END IF;

  IF v_article.brand_id <> p_brand_id OR v_article.organization_id <> p_organization_id THEN
    RAISE EXCEPTION 'Tenant mismatch: article does not belong to specified brand/organization';
  END IF;

  IF p_version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.article_versions
      WHERE id = p_version_id AND article_id = p_article_id AND brand_id = p_brand_id
    ) THEN
      RAISE EXCEPTION 'Version % does not belong to article %', p_version_id, p_article_id;
    END IF;
  END IF;

  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_article.brand_id AND user_id = p_executed_by;
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_article.organization_id AND user_id = p_executed_by;

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('writer', 'reviewer', 'strategist'))
     AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: User % is not authorized to run brand audits for brand %', p_executed_by, p_brand_id;
  END IF;

  INSERT INTO public.brand_audits (
    organization_id, brand_id, article_id, version_id,
    score, blocking_policy_violations, checks, issues, recommendations,
    audit_source, executed_by
  ) VALUES (
    v_article.organization_id, v_article.brand_id, p_article_id, p_version_id,
    GREATEST(0, LEAST(100, COALESCE(p_score, 0))),
    COALESCE(p_blocking_policy_violations, '[]'::jsonb),
    COALESCE(p_checks, '{}'::jsonb),
    COALESCE(p_issues, '[]'::jsonb),
    COALESCE(p_recommendations, '[]'::jsonb),
    'server_trusted',
    p_executed_by
  )
  RETURNING id INTO v_audit_id;

  RETURN v_audit_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_trusted_brand_audit(UUID, UUID, UUID, UUID, UUID, INT, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_trusted_brand_audit(UUID, UUID, UUID, UUID, UUID, INT, JSONB, JSONB, JSONB, JSONB) TO service_role;

-- Narrow trusted server persistence RPC for Evidence Audits (service_role only, role-checked)
CREATE OR REPLACE FUNCTION public.record_trusted_evidence_audit(
  p_article_id         UUID,
  p_brand_id           UUID,
  p_organization_id    UUID,
  p_version_id         UUID,
  p_executed_by        UUID,
  p_score              INT,
  p_unsupported_claims JSONB,
  p_verified_claim_ids JSONB,
  p_checks             JSONB,
  p_issues             JSONB,
  p_recommendations    JSONB
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_article    public.articles%ROWTYPE;
  v_brand_role TEXT;
  v_org_role   TEXT;
  v_audit_id   UUID;
BEGIN
  IF p_executed_by IS NULL THEN
    RAISE EXCEPTION 'p_executed_by is required for trusted evidence audit';
  END IF;

  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found', p_article_id;
  END IF;

  IF v_article.brand_id <> p_brand_id OR v_article.organization_id <> p_organization_id THEN
    RAISE EXCEPTION 'Tenant mismatch: article does not belong to specified brand/organization';
  END IF;

  IF p_version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.article_versions
      WHERE id = p_version_id AND article_id = p_article_id AND brand_id = p_brand_id
    ) THEN
      RAISE EXCEPTION 'Version % does not belong to article %', p_version_id, p_article_id;
    END IF;
  END IF;

  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_article.brand_id AND user_id = p_executed_by;
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_article.organization_id AND user_id = p_executed_by;

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('writer', 'reviewer', 'strategist'))
     AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: User % is not authorized to run evidence audits for brand %', p_executed_by, p_brand_id;
  END IF;

  INSERT INTO public.evidence_audits (
    organization_id, brand_id, article_id, version_id,
    score, unsupported_claims, verified_claim_ids, checks, issues, recommendations,
    audit_source, executed_by
  ) VALUES (
    v_article.organization_id, v_article.brand_id, p_article_id, p_version_id,
    GREATEST(0, LEAST(100, COALESCE(p_score, 0))),
    COALESCE(p_unsupported_claims, '[]'::jsonb),
    COALESCE(p_verified_claim_ids, '[]'::jsonb),
    COALESCE(p_checks, '{}'::jsonb),
    COALESCE(p_issues, '[]'::jsonb),
    COALESCE(p_recommendations, '[]'::jsonb),
    'server_trusted',
    p_executed_by
  )
  RETURNING id INTO v_audit_id;

  RETURN v_audit_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_trusted_evidence_audit(UUID, UUID, UUID, UUID, UUID, INT, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_trusted_evidence_audit(UUID, UUID, UUID, UUID, UUID, INT, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;

-- Harden approve_article_version to strictly require exact-version server_trusted audits
CREATE OR REPLACE FUNCTION public.approve_article_version(
  p_article_id UUID,
  p_version_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_article        public.articles%ROWTYPE;
  v_version        public.article_versions%ROWTYPE;
  v_brand_role     TEXT;
  v_org_role       TEXT;
  v_req            public.approval_requirements%ROWTYPE;
  v_brand_audit    public.brand_audits%ROWTYPE;
  v_evidence_audit public.evidence_audits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_version_id IS NULL THEN RAISE EXCEPTION 'p_version_id is required for approval'; END IF;

  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Article not found'; END IF;

  SELECT * INTO v_version FROM public.article_versions WHERE id = p_version_id AND article_id = p_article_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version does not belong to article'; END IF;

  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_article.brand_id AND user_id = auth.uid();
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_article.organization_id AND user_id = auth.uid();

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('reviewer', 'strategist'))
     AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: Only Reviewer, Strategist, or Org Owner/Admin may approve';
  END IF;

  -- Check separation of duties
  SELECT * INTO v_req FROM public.approval_requirements WHERE article_id = p_article_id;
  IF FOUND AND v_req.require_different_approver THEN
    IF COALESCE(v_req.original_author_id, v_article.created_by) = auth.uid()
       OR v_version.created_by = auth.uid() THEN
      RAISE EXCEPTION 'Separation of duties: cannot approve your own article';
    END IF;
  END IF;

  -- Require a server-trusted Brand Audit for this exact version (fail closed if missing)
  SELECT * INTO v_brand_audit
  FROM public.brand_audits
  WHERE article_id = p_article_id
    AND version_id = p_version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot approve: missing server-trusted Brand Audit for exact version %', p_version_id;
  END IF;

  IF jsonb_array_length(COALESCE(v_brand_audit.blocking_policy_violations, '[]'::jsonb)) > 0 THEN
    RAISE EXCEPTION 'Cannot approve: blocking brand policy violations must be resolved first';
  END IF;

  IF COALESCE(v_brand_audit.checks->>'blocking_policies', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Cannot approve: blocking brand policy check did not pass';
  END IF;

  -- Require a server-trusted Evidence Audit for this exact version (fail closed if missing)
  SELECT * INTO v_evidence_audit
  FROM public.evidence_audits
  WHERE article_id = p_article_id
    AND version_id = p_version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot approve: missing server-trusted Evidence Audit for exact version %', p_version_id;
  END IF;

  IF jsonb_array_length(COALESCE(v_evidence_audit.unsupported_claims, '[]'::jsonb)) > 0 THEN
    RAISE EXCEPTION 'Cannot approve: unsupported statistics or citation claims must be resolved first';
  END IF;

  IF COALESCE(v_evidence_audit.checks->>'evidence_verified', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Cannot approve: evidence verification check did not pass';
  END IF;

  PERFORM set_config('omnirank.in_approve_rpc', 'true', true);

  UPDATE public.articles
    SET status = 'approved',
        approved_by = auth.uid(),
        approved_version_id = p_version_id,
        updated_at = NOW()
    WHERE id = p_article_id;

  INSERT INTO public.approval_requirements (
    organization_id, brand_id, article_id,
    approved_version_id, approved_by, approved_at,
    original_author_id,
    blocking_violations_cleared
  ) VALUES (
    v_article.organization_id, v_article.brand_id, p_article_id,
    p_version_id, auth.uid(), NOW(),
    v_article.created_by,
    true
  )
  ON CONFLICT (article_id) DO UPDATE
    SET approved_version_id = EXCLUDED.approved_version_id,
        approved_by = EXCLUDED.approved_by,
        approved_at = EXCLUDED.approved_at,
        original_author_id = COALESCE(public.approval_requirements.original_author_id, EXCLUDED.original_author_id),
        blocking_violations_cleared = true,
        updated_at = NOW();

  PERFORM set_config('omnirank.in_approve_rpc', 'false', true);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_article_version(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_article_version(UUID, UUID) TO authenticated, service_role;

-- ============================================================================
-- 3. ATOMIC DATABASE-AUTHORITATIVE PUBLISHING JOB CLAIMING & LIFECYCLE
-- ============================================================================
ALTER TABLE public.publishing_jobs DROP CONSTRAINT IF EXISTS publishing_jobs_status_check;
ALTER TABLE public.publishing_jobs ADD CONSTRAINT publishing_jobs_status_check
  CHECK (status IN ('pending', 'in_progress', 'completed', 'failed', 'ambiguous'));

ALTER TABLE public.publishing_jobs ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE public.publishing_jobs ADD COLUMN IF NOT EXISTS claimed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.publishing_jobs ADD COLUMN IF NOT EXISTS remote_post_id TEXT;
ALTER TABLE public.publishing_jobs ADD COLUMN IF NOT EXISTS remote_url TEXT;

CREATE OR REPLACE FUNCTION public.claim_publishing_job(
  p_article_id      UUID,
  p_version_id      UUID,
  p_integration_id  UUID,
  p_action          TEXT,
  p_idempotency_key TEXT,
  p_scheduled_for   TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller         UUID;
  v_article        public.articles%ROWTYPE;
  v_version        public.article_versions%ROWTYPE;
  v_integration    public.integrations%ROWTYPE;
  v_req            public.approval_requirements%ROWTYPE;
  v_brand_audit    public.brand_audits%ROWTYPE;
  v_evidence_audit public.evidence_audits%ROWTYPE;
  v_existing_job   public.publishing_jobs%ROWTYPE;
  v_mapping        public.cms_content_mappings%ROWTYPE;
  v_brand_role     TEXT;
  v_org_role       TEXT;
  v_job_id         UUID;
  v_next_attempts  INT;
  v_prev_status    TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_action NOT IN ('create_draft', 'publish', 'update', 'schedule') THEN
    RAISE EXCEPTION 'Invalid publishing action: %', p_action;
  END IF;

  IF p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'idempotency_key is required';
  END IF;

  -- Load and verify article, version, and integration (fail closed on any mismatch)
  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found', p_article_id;
  END IF;

  SELECT * INTO v_version FROM public.article_versions
    WHERE id = p_version_id AND article_id = p_article_id AND brand_id = v_article.brand_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Version % does not belong to article %', p_version_id, p_article_id;
  END IF;

  SELECT * INTO v_integration FROM public.integrations
    WHERE id = p_integration_id AND brand_id = v_article.brand_id AND organization_id = v_article.organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Integration % not found for article brand/organization', p_integration_id;
  END IF;

  IF v_integration.status <> 'active' THEN
    RAISE EXCEPTION 'Integration % is not active (status=%)', p_integration_id, v_integration.status;
  END IF;

  -- Role authorization check
  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_article.brand_id AND user_id = v_caller;
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_article.organization_id AND user_id = v_caller;

  IF p_action IN ('publish', 'schedule') THEN
    IF (v_brand_role IS NULL OR v_brand_role <> 'strategist')
       AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
      RAISE EXCEPTION 'Forbidden: Only Strategist or Org Owner/Admin may publish or schedule';
    END IF;

    -- Verify exact approved version + approval_requirements
    IF v_article.approved_version_id IS DISTINCT FROM p_version_id THEN
      RAISE EXCEPTION 'Publishing denied: Version % is not the article approved version (%)',
        p_version_id, COALESCE(v_article.approved_version_id::text, 'none');
    END IF;

    SELECT * INTO v_req FROM public.approval_requirements WHERE article_id = p_article_id;
    IF NOT FOUND OR v_req.approved_version_id IS DISTINCT FROM p_version_id OR NOT v_req.blocking_violations_cleared THEN
      RAISE EXCEPTION 'Publishing denied: Approval requirements not satisfied for version %', p_version_id;
    END IF;

    -- Verify server-trusted exact-version brand & evidence audits
    SELECT * INTO v_brand_audit FROM public.brand_audits
      WHERE article_id = p_article_id AND version_id = p_version_id AND audit_source = 'server_trusted'
      ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND
       OR jsonb_array_length(COALESCE(v_brand_audit.blocking_policy_violations, '[]'::jsonb)) > 0
       OR COALESCE(v_brand_audit.checks->>'blocking_policies', 'fail') <> 'pass' THEN
      RAISE EXCEPTION 'Publishing denied: Server-trusted passing Brand Audit required for version %', p_version_id;
    END IF;

    SELECT * INTO v_evidence_audit FROM public.evidence_audits
      WHERE article_id = p_article_id AND version_id = p_version_id AND audit_source = 'server_trusted'
      ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND
       OR jsonb_array_length(COALESCE(v_evidence_audit.unsupported_claims, '[]'::jsonb)) > 0
       OR COALESCE(v_evidence_audit.checks->>'evidence_verified', 'fail') <> 'pass' THEN
      RAISE EXCEPTION 'Publishing denied: Server-trusted passing Evidence Audit required for version %', p_version_id;
    END IF;
  ELSE
    IF (v_brand_role IS NULL OR v_brand_role NOT IN ('writer', 'strategist'))
       AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
      RAISE EXCEPTION 'Forbidden: Only Writer, Strategist, or Org Owner/Admin may create/update drafts';
    END IF;
  END IF;

  -- Serialize concurrent claims for the exact same idempotency key across all processes
  PERFORM pg_advisory_xact_lock(hashtext(p_idempotency_key));

  SELECT * INTO v_existing_job
  FROM public.publishing_jobs
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_job.status = 'completed' THEN
      SELECT * INTO v_mapping
      FROM public.cms_content_mappings
      WHERE article_id = p_article_id AND integration_id = p_integration_id;

      RETURN jsonb_build_object(
        'outcome', 'already_completed',
        'job_id', v_existing_job.id,
        'attempts', v_existing_job.attempts,
        'remote_post_id', COALESCE(v_mapping.remote_post_id, v_existing_job.remote_post_id),
        'remote_url', COALESCE(v_mapping.remote_url, v_existing_job.remote_url, ''),
        'remote_status', COALESCE(v_mapping.remote_status, p_action)
      );
    END IF;

    IF v_existing_job.status = 'in_progress' THEN
      RAISE EXCEPTION 'CONCURRENT_JOB_IN_PROGRESS: Publishing job already claimed and in progress for idempotency key %', p_idempotency_key;
    END IF;

    v_prev_status := v_existing_job.status;
    v_next_attempts := v_existing_job.attempts + 1;

    UPDATE public.publishing_jobs
    SET status = 'in_progress',
        attempts = v_next_attempts,
        claimed_at = NOW(),
        claimed_by = v_caller,
        scheduled_for = COALESCE(p_scheduled_for, scheduled_for),
        error_message = NULL,
        updated_at = NOW()
    WHERE id = v_existing_job.id
    RETURNING id INTO v_job_id;

    RETURN jsonb_build_object(
      'outcome', 'claimed',
      'job_id', v_job_id,
      'attempts', v_next_attempts,
      'previous_status', v_prev_status,
      'requires_remote_reconciliation', (v_prev_status = 'ambiguous' OR v_next_attempts > 1)
    );
  END IF;

  INSERT INTO public.publishing_jobs (
    organization_id, brand_id, article_id, version_id, integration_id,
    action, status, idempotency_key, attempts, scheduled_for, claimed_at, claimed_by
  ) VALUES (
    v_article.organization_id, v_article.brand_id, p_article_id, p_version_id, p_integration_id,
    p_action, 'in_progress', p_idempotency_key, 1, p_scheduled_for, NOW(), v_caller
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'outcome', 'claimed',
    'job_id', v_job_id,
    'attempts', 1,
    'previous_status', NULL,
    'requires_remote_reconciliation', false
  );
END;
$$;
REVOKE ALL ON FUNCTION public.claim_publishing_job(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_publishing_job(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.complete_publishing_job(
  p_job_id         UUID,
  p_remote_post_id TEXT,
  p_remote_url     TEXT,
  p_remote_status  TEXT,
  p_metadata       JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller     UUID;
  v_job        public.publishing_jobs%ROWTYPE;
  v_brand_role TEXT;
  v_org_role   TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_job FROM public.publishing_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publishing job % not found', p_job_id; END IF;

  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_job.brand_id AND user_id = v_caller;
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_job.organization_id AND user_id = v_caller;

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('writer', 'strategist'))
     AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: Not authorized to complete publishing job';
  END IF;

  IF v_job.status <> 'in_progress' THEN
    RAISE EXCEPTION 'Publishing job % cannot be completed from status %', p_job_id, v_job.status;
  END IF;

  INSERT INTO public.cms_content_mappings (
    organization_id, brand_id, article_id, version_id, integration_id,
    remote_post_id, remote_url, remote_status, last_published_at, metadata
  ) VALUES (
    v_job.organization_id, v_job.brand_id, v_job.article_id, v_job.version_id, v_job.integration_id,
    p_remote_post_id, p_remote_url, p_remote_status,
    CASE WHEN p_remote_status = 'publish' THEN NOW() ELSE NULL END,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (article_id, integration_id) DO UPDATE
  SET version_id = EXCLUDED.version_id,
      remote_post_id = EXCLUDED.remote_post_id,
      remote_url = EXCLUDED.remote_url,
      remote_status = EXCLUDED.remote_status,
      last_published_at = COALESCE(EXCLUDED.last_published_at, public.cms_content_mappings.last_published_at),
      metadata = EXCLUDED.metadata,
      updated_at = NOW();

  UPDATE public.publishing_jobs
  SET status = 'completed',
      remote_post_id = p_remote_post_id,
      remote_url = p_remote_url,
      completed_at = NOW(),
      error_message = NULL,
      updated_at = NOW()
  WHERE id = p_job_id;

  IF p_remote_status IN ('publish', 'future') THEN
    UPDATE public.articles
    SET status = CASE WHEN p_remote_status = 'publish' THEN 'published' ELSE 'scheduled' END,
        updated_at = NOW()
    WHERE id = v_job.article_id AND brand_id = v_job.brand_id;
  END IF;

  RETURN jsonb_build_object(
    'job_id', p_job_id,
    'status', 'completed',
    'remote_post_id', p_remote_post_id,
    'remote_url', p_remote_url
  );
END;
$$;
REVOKE ALL ON FUNCTION public.complete_publishing_job(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_publishing_job(UUID, TEXT, TEXT, TEXT, JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fail_publishing_job(
  p_job_id        UUID,
  p_error_message TEXT,
  p_is_ambiguous  BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller     UUID;
  v_job        public.publishing_jobs%ROWTYPE;
  v_brand_role TEXT;
  v_org_role   TEXT;
  v_new_status TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_job FROM public.publishing_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publishing job % not found', p_job_id; END IF;

  SELECT role INTO v_brand_role FROM public.brand_members
    WHERE brand_id = v_job.brand_id AND user_id = v_caller;
  SELECT role INTO v_org_role FROM public.organization_members
    WHERE organization_id = v_job.organization_id AND user_id = v_caller;

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('writer', 'strategist'))
     AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: Not authorized to update publishing job failure state';
  END IF;

  v_new_status := CASE WHEN COALESCE(p_is_ambiguous, false) THEN 'ambiguous' ELSE 'failed' END;

  UPDATE public.publishing_jobs
  SET status = v_new_status,
      error_message = left(COALESCE(p_error_message, 'Unknown publishing failure'), 500),
      updated_at = NOW()
  WHERE id = p_job_id;

  RETURN jsonb_build_object(
    'job_id', p_job_id,
    'status', v_new_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fail_publishing_job(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fail_publishing_job(UUID, TEXT, BOOLEAN) TO authenticated, service_role;
