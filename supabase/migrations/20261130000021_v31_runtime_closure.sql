-- ============================================================================
-- Migration: 20261130000021_v31_runtime_closure.sql
-- Gate: OR-W01 V3.1 — Runtime Closure & Genuine Acceptance
-- Description:
--   1. Reconcile Growth Brain DB constraints:
--      - integrations.type allows 'google_analytics'
--      - protected_credentials.auth_type allows 'oauth2_refresh_token'
--      - growth_recommendations deduplication fingerprint + unique index
--      - atomic one-time consume_oauth_state_nonce RPC
--   2. Database-authoritative atomic scheduling & cancellation RPCs:
--      - schedule_article_publication (checks approved version, server_trusted audits,
--        authorized WordPress integration, prevents rescheduling completed/in-progress jobs)
--      - cancel_article_schedule (requires status='scheduled' & approved_version_id,
--        never grants approval to unapproved articles)
--   3. Atomic concurrency-safe entitlement reservation RPC (reserve_entitlement_usage)
--      with per-org advisory lock and reference_id idempotency.
--   4. Stale-claim recovery + optional brand scoping in claim_next_workflow_run RPC.
--   5. Ensure content_generation_configs tracks idempotency_key cleanly.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. GROWTH BRAIN DB COMPATIBILITY & DEDUPLICATION
-- ============================================================================
ALTER TABLE public.integrations
  DROP CONSTRAINT IF EXISTS integrations_type_check;
ALTER TABLE public.integrations
  ADD CONSTRAINT integrations_type_check
  CHECK (type IN ('wordpress', 'webflow', 'ghost', 'custom_webhook', 'google_analytics'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_integrations_brand_google_analytics
  ON public.integrations(brand_id)
  WHERE type = 'google_analytics';

ALTER TABLE public.protected_credentials
  DROP CONSTRAINT IF EXISTS protected_credentials_auth_type_check;
ALTER TABLE public.protected_credentials
  ADD CONSTRAINT protected_credentials_auth_type_check
  CHECK (auth_type IN ('application_password', 'bearer_token', 'basic', 'oauth2_refresh_token'));

ALTER TABLE public.growth_recommendations
  ADD COLUMN IF NOT EXISTS fingerprint TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_recs_brand_fingerprint
  ON public.growth_recommendations(brand_id, fingerprint)
  WHERE fingerprint IS NOT NULL;

CREATE OR REPLACE FUNCTION public.consume_oauth_state_nonce(p_state_token TEXT)
RETURNS public.oauth_state_nonces
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_nonce public.oauth_state_nonces;
BEGIN
  UPDATE public.oauth_state_nonces
  SET consumed_at = NOW()
  WHERE state_token = p_state_token
    AND consumed_at IS NULL
    AND expires_at > NOW()
  RETURNING * INTO v_nonce;

  RETURN v_nonce;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_oauth_state_nonce(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_oauth_state_nonce(TEXT) TO service_role;

-- ============================================================================
-- 2. ATOMIC DATABASE-AUTHORITATIVE SCHEDULING & CANCELLATION RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.schedule_article_publication(
  p_article_id     UUID,
  p_integration_id UUID,
  p_scheduled_for  TIMESTAMPTZ,
  p_timezone       TEXT DEFAULT 'UTC'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller      UUID;
  v_article     public.articles;
  v_integration public.integrations;
  v_brand_ok    BOOLEAN := false;
  v_evidence_ok BOOLEAN := false;
  v_existing    public.publishing_jobs;
  v_job         public.publishing_jobs;
  v_key         TEXT;
  v_tz          TEXT := COALESCE(NULLIF(TRIM(p_timezone), ''), 'UTC');
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  IF p_scheduled_for IS NULL OR p_scheduled_for <= NOW() THEN
    RAISE EXCEPTION 'Validation error: scheduled_for must be a valid future timestamp';
  END IF;

  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article not found';
  END IF;

  IF NOT (
    authz.has_brand_role(v_article.brand_id, ARRAY['strategist', 'reviewer'])
    OR authz.is_org_admin(v_article.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: only strategist, reviewer, or org admin may schedule publication';
  END IF;

  IF v_article.approved_version_id IS NULL OR v_article.status NOT IN ('approved', 'scheduled') THEN
    RAISE EXCEPTION 'Scheduling denied: article must be approved with an immutable approved_version_id';
  END IF;

  -- Verify authorized active WordPress integration in the SAME brand
  SELECT * INTO v_integration
  FROM public.integrations
  WHERE id = p_integration_id
    AND brand_id = v_article.brand_id
    AND organization_id = v_article.organization_id
    AND type = 'wordpress'
    AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Scheduling denied: active WordPress integration not found for this brand';
  END IF;

  -- Verify exact-version server_trusted Brand & Evidence audits passed
  SELECT EXISTS (
    SELECT 1 FROM public.brand_audits
    WHERE article_id = v_article.id
      AND version_id = v_article.approved_version_id
      AND audit_source = 'server_trusted'
      AND jsonb_array_length(COALESCE(blocking_policy_violations, '[]'::jsonb)) = 0
  ) INTO v_brand_ok;

  IF NOT v_brand_ok THEN
    RAISE EXCEPTION 'Scheduling denied: exact-version server_trusted Brand Audit has not passed';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.evidence_audits
    WHERE article_id = v_article.id
      AND version_id = v_article.approved_version_id
      AND audit_source = 'server_trusted'
      AND jsonb_array_length(COALESCE(unsupported_claims, '[]'::jsonb)) = 0
  ) INTO v_evidence_ok;

  IF NOT v_evidence_ok THEN
    RAISE EXCEPTION 'Scheduling denied: exact-version server_trusted Evidence Audit has not passed';
  END IF;

  -- Prevent rescheduling completed or in-progress jobs for this version
  v_key := 'sched:' || v_article.id::text || ':' || v_article.approved_version_id::text || ':' || v_integration.id::text;
  SELECT * INTO v_existing FROM public.publishing_jobs WHERE idempotency_key = v_key FOR UPDATE;
  IF FOUND AND v_existing.status IN ('completed', 'in_progress') THEN
    RAISE EXCEPTION 'Scheduling denied: publishing job is already % and cannot be rescheduled', v_existing.status;
  END IF;

  IF FOUND THEN
    UPDATE public.publishing_jobs
    SET status = 'pending',
        scheduled_for = p_scheduled_for,
        scheduled_timezone = v_tz,
        error_message = NULL,
        updated_at = NOW()
    WHERE id = v_existing.id
    RETURNING * INTO v_job;
  ELSE
    INSERT INTO public.publishing_jobs (
      organization_id, brand_id, article_id, version_id, integration_id,
      action, status, scheduled_for, scheduled_timezone, idempotency_key
    ) VALUES (
      v_article.organization_id, v_article.brand_id, v_article.id, v_article.approved_version_id, v_integration.id,
      'schedule', 'pending', p_scheduled_for, v_tz, v_key
    ) RETURNING * INTO v_job;
  END IF;

  UPDATE public.articles
  SET status = 'scheduled',
      planned_publish_date = p_scheduled_for,
      scheduled_timezone = v_tz,
      updated_at = NOW()
  WHERE id = v_article.id
  RETURNING * INTO v_article;

  RETURN jsonb_build_object(
    'scheduled', true,
    'article', to_jsonb(v_article),
    'job', to_jsonb(v_job)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.schedule_article_publication(UUID, UUID, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.schedule_article_publication(UUID, UUID, TIMESTAMPTZ, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_article_schedule(p_article_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller    UUID;
  v_article   public.articles;
  v_cancelled INT := 0;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  SELECT * INTO v_article FROM public.articles WHERE id = p_article_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article not found';
  END IF;

  IF NOT (
    authz.has_brand_role(v_article.brand_id, ARRAY['strategist', 'reviewer'])
    OR authz.is_org_admin(v_article.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: only strategist, reviewer, or org admin may cancel scheduled publication';
  END IF;

  -- Never allow cancellation to grant approval to an unapproved or non-scheduled article!
  IF v_article.status != 'scheduled' OR v_article.approved_version_id IS NULL THEN
    RAISE EXCEPTION 'Cancellation denied: article is not currently in scheduled state with an approved version';
  END IF;

  -- Confirm exact version is still validly approved in approval_requirements before returning to approved
  IF NOT EXISTS (
    SELECT 1 FROM public.approval_requirements
    WHERE article_id = v_article.id
      AND approved_version_id = v_article.approved_version_id
      AND blocking_violations_cleared = true
  ) THEN
    RAISE EXCEPTION 'Cancellation denied: approval_requirements no longer valid for approved_version_id';
  END IF;

  UPDATE public.publishing_jobs
  SET status = 'failed',
      error_message = 'Cancelled by authorized user',
      updated_at = NOW()
  WHERE article_id = v_article.id
    AND brand_id = v_article.brand_id
    AND action = 'schedule'
    AND status = 'pending';
  GET DIAGNOSTICS v_cancelled = ROW_COUNT;

  PERFORM set_config('omnirank.in_approve_rpc', 'true', true);
  UPDATE public.articles
  SET status = 'approved',
      planned_publish_date = NULL,
      updated_at = NOW()
  WHERE id = v_article.id
  RETURNING * INTO v_article;

  RETURN jsonb_build_object(
    'cancelled', true,
    'cancelledJobs', v_cancelled,
    'article', to_jsonb(v_article)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_article_schedule(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_article_schedule(UUID) TO authenticated, service_role;

-- ============================================================================
-- 3. ATOMIC CONCURRENCY-SAFE ENTITLEMENT RESERVATION RPC (service_role only)
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_entitlement_idempotency
  ON public.usage_entitlement_ledger(organization_id, metric_code, reference_id)
  WHERE reference_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.reserve_entitlement_usage(
  p_organization_id UUID,
  p_brand_id        UUID,
  p_user_id         UUID,
  p_metric_code     TEXT,
  p_quantity        INT DEFAULT 1,
  p_reference_id    TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_period     TEXT := TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_limit      INT := 25;
  v_used       INT := 0;
  v_existing   public.usage_entitlement_ledger;
  v_inserted   public.usage_entitlement_ledger;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'Invalid entitlement quantity';
  END IF;

  -- Serialize concurrent entitlement reservations per organization + metric
  PERFORM pg_advisory_xact_lock(hashtext('entitlement:' || p_organization_id::text || ':' || p_metric_code));

  -- Idempotent retry check
  IF p_reference_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.usage_entitlement_ledger
    WHERE organization_id = p_organization_id
      AND metric_code = p_metric_code
      AND reference_id = p_reference_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'allowed', true,
        'deduplicated', true,
        'ledgerId', v_existing.id,
        'periodKey', v_existing.period_key
      );
    END IF;
  END IF;

  SELECT COALESCE(bp.monthly_article_runs_limit, 25)
  INTO v_limit
  FROM public.org_subscriptions os
  JOIN public.billing_plans bp ON bp.code = os.plan_code
  WHERE os.organization_id = p_organization_id
    AND os.status IN ('active', 'trialing')
  LIMIT 1;
  IF v_limit IS NULL THEN
    v_limit := 25;
  END IF;

  SELECT COALESCE(SUM(quantity), 0)
  INTO v_used
  FROM public.usage_entitlement_ledger
  WHERE organization_id = p_organization_id
    AND metric_code = p_metric_code
    AND period_key = v_period;

  IF (v_used + p_quantity) > v_limit THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'deduplicated', false,
      'used', v_used,
      'limit', v_limit,
      'periodKey', v_period
    );
  END IF;

  INSERT INTO public.usage_entitlement_ledger (
    organization_id, brand_id, user_id, metric_code, quantity, reference_id, period_key
  ) VALUES (
    p_organization_id, p_brand_id, p_user_id, p_metric_code, p_quantity, p_reference_id, v_period
  ) RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'allowed', true,
    'deduplicated', false,
    'ledgerId', v_inserted.id,
    'used', v_used + p_quantity,
    'limit', v_limit,
    'periodKey', v_period
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_entitlement_usage(UUID, UUID, UUID, TEXT, INT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_entitlement_usage(UUID, UUID, UUID, TEXT, INT, TEXT) TO service_role;

-- ============================================================================
-- 4. STALE-CLAIM RECOVERY & TENANT-SCOPED WORKFLOW CLAIM RPC
-- ============================================================================
DROP FUNCTION IF EXISTS public.claim_next_workflow_run(TEXT);

CREATE OR REPLACE FUNCTION public.claim_next_workflow_run(
  p_worker_id     TEXT,
  p_brand_id      UUID DEFAULT NULL,
  p_stale_seconds INT DEFAULT 300
) RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.workflow_runs;
BEGIN
  -- 1. Stale-claim recovery: requeue or fail timed-out running jobs
  UPDATE public.workflow_runs
  SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
      error_message = 'Worker claim timed out after ' || p_stale_seconds || 's',
      next_retry_at = CASE WHEN attempts < max_attempts THEN NOW() ELSE NULL END,
      finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE NOW() END
  WHERE status = 'running'
    AND claimed_at IS NOT NULL
    AND claimed_at < NOW() - make_interval(secs => GREATEST(30, p_stale_seconds))
    AND (p_brand_id IS NULL OR brand_id = p_brand_id);

  -- 2. Atomically claim next eligible queued run
  SELECT * INTO v_run
  FROM public.workflow_runs
  WHERE status = 'queued'
    AND (next_retry_at IS NULL OR next_retry_at <= NOW())
    AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  ORDER BY created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.workflow_runs
  SET status = 'running',
      claimed_by = p_worker_id,
      claimed_at = NOW(),
      started_at = COALESCE(started_at, NOW()),
      attempts = attempts + 1
  WHERE id = v_run.id
  RETURNING * INTO v_run;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INT) TO service_role;

-- ============================================================================
-- 5. GENERATION CONFIG IDEMPOTENCY KEY
-- ============================================================================
ALTER TABLE public.content_generation_configs
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_gen_configs_idempotency
  ON public.content_generation_configs(brand_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
