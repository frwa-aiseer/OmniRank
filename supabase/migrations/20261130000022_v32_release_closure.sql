-- ============================================================================
-- Migration: 20261130000022_v32_release_closure.sql
-- Gate: OR-W01 V3.2 — Acceptance-Test-Driven Release Closure
-- Description:
--   1. Narrowly scoped service_role worker publishing RPCs
--      (claim_due_scheduled_publishing_job, complete_worker_publishing_job,
--      fail_worker_publishing_job) with lease fencing, exact-version approval
--      revalidation, and LATEST server_trusted audit pass checks — without
--      weakening human-authenticated claim_publishing_job.
--   2. Security regression fixes on schedule_article_publication (LATEST
--      server_trusted audits + explicit pass indicators) and
--      cancel_article_schedule (race-locked against in-progress worker jobs).
--   3. Durable generation-run reservation RPC (reserve_generation_run) that
--      validates non-null outline->keyword_set association & relationships
--      BEFORE consuming entitlement, plus full non-partial UNIQUE constraint
--      on content_generation_configs(brand_id, idempotency_key).
--   4. Recurring scheduler enqueue RPC (enqueue_due_scheduled_workflows),
--      worker lease ownership + heartbeat/fencing (lease_token), and
--      workflow_runs client outcome lock-down + cancel_workflow_run RPC.
--   5. Recoverable Stripe webhook event status ('processing' -> 'processed'/'failed').
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. WORKER PUBLISHING LEASE COLUMNS & TRUSTED WORKER PUBLISHING RPCs
-- ============================================================================
ALTER TABLE public.publishing_jobs
  ADD COLUMN IF NOT EXISTS worker_id TEXT;

ALTER TABLE public.publishing_jobs
  ADD COLUMN IF NOT EXISTS lease_token UUID;

CREATE OR REPLACE FUNCTION public.claim_due_scheduled_publishing_job(
  p_job_id    UUID,
  p_worker_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job            public.publishing_jobs%ROWTYPE;
  v_article        public.articles%ROWTYPE;
  v_version        public.article_versions%ROWTYPE;
  v_integration    public.integrations%ROWTYPE;
  v_req            public.approval_requirements%ROWTYPE;
  v_brand_audit    public.brand_audits%ROWTYPE;
  v_evidence_audit public.evidence_audits%ROWTYPE;
  v_mapping        public.cms_content_mappings%ROWTYPE;
  v_lease          UUID := gen_random_uuid();
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

  -- Serialize worker claims and user cancellations on this publishing job
  PERFORM pg_advisory_xact_lock(hashtext('worker_pub:' || p_job_id::text));

  SELECT * INTO v_job FROM public.publishing_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publishing job % not found', p_job_id;
  END IF;

  IF v_job.action <> 'schedule' THEN
    RAISE EXCEPTION 'Worker publishing denied: job % has action=% (expected schedule)', p_job_id, v_job.action;
  END IF;

  IF v_job.status = 'completed' THEN
    SELECT * INTO v_mapping
    FROM public.cms_content_mappings
    WHERE article_id = v_job.article_id AND integration_id = v_job.integration_id;

    RETURN jsonb_build_object(
      'outcome', 'already_completed',
      'job_id', v_job.id,
      'remote_post_id', COALESCE(v_mapping.remote_post_id, v_job.remote_post_id),
      'remote_url', COALESCE(v_mapping.remote_url, v_job.remote_url, '')
    );
  END IF;

  IF v_job.status <> 'pending' THEN
    RAISE EXCEPTION 'JOB_NOT_CLAIMABLE: Publishing job % is in status %', p_job_id, v_job.status;
  END IF;

  IF v_job.scheduled_for IS NULL OR v_job.scheduled_for > NOW() THEN
    RAISE EXCEPTION 'JOB_NOT_DUE: Publishing job % is scheduled for future %', p_job_id, v_job.scheduled_for;
  END IF;

  -- Lock article to prevent concurrent cancellation or direct edits during claim
  SELECT * INTO v_article FROM public.articles WHERE id = v_job.article_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found', v_job.article_id;
  END IF;

  IF v_article.brand_id IS DISTINCT FROM v_job.brand_id
     OR v_article.organization_id IS DISTINCT FROM v_job.organization_id THEN
    RAISE EXCEPTION 'Tenant mismatch on scheduled publishing job %', p_job_id;
  END IF;

  IF v_article.status <> 'scheduled' THEN
    RAISE EXCEPTION 'Worker publishing denied: article % status is % (expected scheduled)', v_article.id, v_article.status;
  END IF;

  IF v_article.approved_version_id IS NULL OR v_article.approved_version_id IS DISTINCT FROM v_job.version_id THEN
    RAISE EXCEPTION 'Worker publishing denied: job version % is no longer the article approved_version_id (%)',
      v_job.version_id, COALESCE(v_article.approved_version_id::text, 'none');
  END IF;

  SELECT * INTO v_version
  FROM public.article_versions
  WHERE id = v_job.version_id
    AND article_id = v_article.id
    AND brand_id = v_article.brand_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Version % not found for article %', v_job.version_id, v_article.id;
  END IF;

  SELECT * INTO v_req FROM public.approval_requirements WHERE article_id = v_article.id;
  IF NOT FOUND OR v_req.approved_version_id IS DISTINCT FROM v_job.version_id OR NOT v_req.blocking_violations_cleared THEN
    RAISE EXCEPTION 'Worker publishing denied: approval_requirements not satisfied for version %', v_job.version_id;
  END IF;

  -- Revalidate LATEST server_trusted Brand & Evidence audits with explicit pass indicators
  SELECT * INTO v_brand_audit
  FROM public.brand_audits
  WHERE article_id = v_article.id
    AND version_id = v_job.version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF NOT FOUND
     OR jsonb_array_length(COALESCE(v_brand_audit.blocking_policy_violations, '[]'::jsonb)) > 0
     OR COALESCE(v_brand_audit.checks->>'blocking_policies', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Worker publishing denied: latest server_trusted Brand Audit has not passed for version %', v_job.version_id;
  END IF;

  SELECT * INTO v_evidence_audit
  FROM public.evidence_audits
  WHERE article_id = v_article.id
    AND version_id = v_job.version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF NOT FOUND
     OR jsonb_array_length(COALESCE(v_evidence_audit.unsupported_claims, '[]'::jsonb)) > 0
     OR COALESCE(v_evidence_audit.checks->>'evidence_verified', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Worker publishing denied: latest server_trusted Evidence Audit has not passed for version %', v_job.version_id;
  END IF;

  SELECT * INTO v_integration
  FROM public.integrations
  WHERE id = v_job.integration_id
    AND brand_id = v_article.brand_id
    AND organization_id = v_article.organization_id
    AND type = 'wordpress'
    AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Worker publishing denied: active WordPress integration % not found for brand', v_job.integration_id;
  END IF;

  SELECT * INTO v_mapping
  FROM public.cms_content_mappings
  WHERE article_id = v_article.id AND integration_id = v_integration.id;

  UPDATE public.publishing_jobs
  SET status = 'in_progress',
      attempts = attempts + 1,
      claimed_at = NOW(),
      worker_id = p_worker_id,
      lease_token = v_lease,
      error_message = NULL,
      updated_at = NOW()
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  RETURN jsonb_build_object(
    'outcome', 'claimed',
    'job_id', v_job.id,
    'lease_token', v_lease,
    'attempts', v_job.attempts,
    'article_id', v_article.id,
    'article_title', v_article.title,
    'article_slug', v_article.slug,
    'version_id', v_version.id,
    'version_content', v_version.content,
    'integration_id', v_integration.id,
    'brand_id', v_article.brand_id,
    'organization_id', v_article.organization_id,
    'existing_remote_post_id', v_mapping.remote_post_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_scheduled_publishing_job(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_scheduled_publishing_job(UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_worker_publishing_job(
  p_job_id         UUID,
  p_lease_token    UUID,
  p_remote_post_id TEXT,
  p_remote_url     TEXT,
  p_metadata       JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.publishing_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.publishing_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publishing job % not found', p_job_id;
  END IF;

  IF v_job.status <> 'in_progress' OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Publishing job % lease_token mismatch or status=%', p_job_id, v_job.status;
  END IF;

  INSERT INTO public.cms_content_mappings (
    organization_id, brand_id, article_id, version_id, integration_id,
    remote_post_id, remote_url, remote_status, last_published_at, metadata
  ) VALUES (
    v_job.organization_id, v_job.brand_id, v_job.article_id, v_job.version_id, v_job.integration_id,
    p_remote_post_id, p_remote_url, 'publish', NOW(), COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (article_id, integration_id) DO UPDATE
  SET version_id = EXCLUDED.version_id,
      remote_post_id = EXCLUDED.remote_post_id,
      remote_url = EXCLUDED.remote_url,
      remote_status = EXCLUDED.remote_status,
      last_published_at = EXCLUDED.last_published_at,
      metadata = EXCLUDED.metadata,
      updated_at = NOW();

  UPDATE public.publishing_jobs
  SET status = 'completed',
      remote_post_id = p_remote_post_id,
      remote_url = p_remote_url,
      lease_token = NULL,
      completed_at = NOW(),
      error_message = NULL,
      updated_at = NOW()
  WHERE id = p_job_id;

  UPDATE public.articles
  SET status = 'published',
      updated_at = NOW()
  WHERE id = v_job.article_id
    AND brand_id = v_job.brand_id;

  RETURN jsonb_build_object(
    'job_id', p_job_id,
    'status', 'completed',
    'remote_post_id', p_remote_post_id,
    'remote_url', p_remote_url
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_worker_publishing_job(UUID, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_worker_publishing_job(UUID, UUID, TEXT, TEXT, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.fail_worker_publishing_job(
  p_job_id        UUID,
  p_lease_token   UUID,
  p_error_message TEXT,
  p_is_ambiguous  BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job        public.publishing_jobs%ROWTYPE;
  v_new_status TEXT;
BEGIN
  SELECT * INTO v_job FROM public.publishing_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publishing job % not found', p_job_id;
  END IF;

  IF v_job.status <> 'in_progress' OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Publishing job % lease_token mismatch or status=%', p_job_id, v_job.status;
  END IF;

  v_new_status := CASE WHEN COALESCE(p_is_ambiguous, false) THEN 'ambiguous' ELSE 'failed' END;

  UPDATE public.publishing_jobs
  SET status = v_new_status,
      lease_token = NULL,
      error_message = left(COALESCE(p_error_message, 'Worker publishing failed'), 500),
      updated_at = NOW()
  WHERE id = p_job_id;

  RETURN jsonb_build_object(
    'job_id', p_job_id,
    'status', v_new_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fail_worker_publishing_job(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_worker_publishing_job(UUID, UUID, TEXT, BOOLEAN) TO service_role;

-- ============================================================================
-- 2. FIX schedule_article_publication & cancel_article_schedule
--    (Require LATEST server_trusted audits + explicit pass indicators & race lock)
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
  v_caller         UUID;
  v_article        public.articles;
  v_integration    public.integrations;
  v_req            public.approval_requirements;
  v_brand_audit    public.brand_audits;
  v_evidence_audit public.evidence_audits;
  v_existing       public.publishing_jobs;
  v_job            public.publishing_jobs;
  v_key            TEXT;
  v_tz             TEXT := COALESCE(NULLIF(TRIM(p_timezone), ''), 'UTC');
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

  SELECT * INTO v_req
  FROM public.approval_requirements
  WHERE article_id = v_article.id;
  IF NOT FOUND
     OR v_req.approved_version_id IS DISTINCT FROM v_article.approved_version_id
     OR NOT v_req.blocking_violations_cleared THEN
    RAISE EXCEPTION 'Scheduling denied: approval_requirements not satisfied for approved_version_id';
  END IF;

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

  -- Check LATEST server_trusted Brand Audit + explicit pass indicator
  SELECT * INTO v_brand_audit
  FROM public.brand_audits
  WHERE article_id = v_article.id
    AND version_id = v_article.approved_version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF NOT FOUND
     OR jsonb_array_length(COALESCE(v_brand_audit.blocking_policy_violations, '[]'::jsonb)) > 0
     OR COALESCE(v_brand_audit.checks->>'blocking_policies', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Scheduling denied: latest exact-version server_trusted Brand Audit has not passed';
  END IF;

  -- Check LATEST server_trusted Evidence Audit + explicit pass indicator
  SELECT * INTO v_evidence_audit
  FROM public.evidence_audits
  WHERE article_id = v_article.id
    AND version_id = v_article.approved_version_id
    AND audit_source = 'server_trusted'
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF NOT FOUND
     OR jsonb_array_length(COALESCE(v_evidence_audit.unsupported_claims, '[]'::jsonb)) > 0
     OR COALESCE(v_evidence_audit.checks->>'evidence_verified', 'fail') <> 'pass' THEN
    RAISE EXCEPTION 'Scheduling denied: latest exact-version server_trusted Evidence Audit has not passed';
  END IF;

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

  IF v_article.status <> 'scheduled' OR v_article.approved_version_id IS NULL THEN
    RAISE EXCEPTION 'Cancellation denied: article is not currently in scheduled state with an approved version';
  END IF;

  -- Prevent race if worker has already claimed or completed the scheduled job
  PERFORM 1
  FROM public.publishing_jobs
  WHERE article_id = v_article.id
    AND brand_id = v_article.brand_id
    AND action = 'schedule'
    AND status IN ('in_progress', 'completed')
  FOR UPDATE;
  IF FOUND THEN
    RAISE EXCEPTION 'Cancellation denied: scheduled publication is already in progress or completed';
  END IF;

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
      lease_token = NULL,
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
-- 3. DURABLE GENERATION RESERVATION & NON-PARTIAL UNIQUE CONSTRAINT
-- ============================================================================
DROP INDEX IF EXISTS public.idx_gen_configs_idempotency;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'uq_gen_configs_brand_idempotency'
      AND conrelid = 'public.content_generation_configs'::regclass
  ) THEN
    ALTER TABLE public.content_generation_configs
      ADD CONSTRAINT uq_gen_configs_brand_idempotency UNIQUE (brand_id, idempotency_key);
  END IF;
END $$;

ALTER TABLE public.content_generation_configs
  ADD COLUMN IF NOT EXISTS error_message TEXT;

CREATE OR REPLACE FUNCTION public.reserve_generation_run(
  p_organization_id    UUID,
  p_brand_id           UUID,
  p_user_id            UUID,
  p_idempotency_key    TEXT,
  p_keyword_set_id     UUID,
  p_outline_id         UUID,
  p_opportunity_id     UUID,
  p_title              TEXT,
  p_slug               TEXT,
  p_content_type       TEXT,
  p_primary_keyword    TEXT,
  p_secondary_keywords JSONB,
  p_cost_mode          TEXT,
  p_execution_mode     TEXT,
  p_preferred_model_id TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kw_set     public.keyword_sets%ROWTYPE;
  v_outline    public.content_outlines%ROWTYPE;
  v_opp        public.opportunities%ROWTYPE;
  v_existing   public.content_generation_configs%ROWTYPE;
  v_article    public.articles%ROWTYPE;
  v_ent        JSONB;
  v_config_id  UUID;
  v_clean_key  TEXT := NULLIF(TRIM(p_idempotency_key), '');
BEGIN
  IF v_clean_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key is required for generation reservation';
  END IF;

  -- Serialize simultaneous identical generation requests per brand + idempotency_key
  PERFORM pg_advisory_xact_lock(hashtext('gen_run:' || p_brand_id::text || ':' || v_clean_key));

  -- 1. Validate approved inputs & relationships BEFORE consuming any entitlement!
  SELECT * INTO v_kw_set
  FROM public.keyword_sets
  WHERE id = p_keyword_set_id
    AND brand_id = p_brand_id
    AND organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_NOT_FOUND: Keyword set not found for brand';
  END IF;
  IF v_kw_set.status <> 'approved' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Keyword set must be approved before AI article generation';
  END IF;

  SELECT * INTO v_outline
  FROM public.content_outlines
  WHERE id = p_outline_id
    AND brand_id = p_brand_id
    AND organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_NOT_FOUND: Content outline not found for brand';
  END IF;
  IF v_outline.status <> 'approved' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Content outline must be approved before AI article generation';
  END IF;

  -- Require exact NON-NULL outline -> keyword_set_id association!
  IF v_outline.keyword_set_id IS NULL OR v_outline.keyword_set_id IS DISTINCT FROM p_keyword_set_id THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Approved outline must explicitly reference the exact approved keyword_set_id';
  END IF;

  IF v_outline.article_id IS NOT NULL AND v_kw_set.article_id IS NOT NULL AND v_outline.article_id IS DISTINCT FROM v_kw_set.article_id THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Outline and keyword set reference conflicting article_id records';
  END IF;

  IF p_opportunity_id IS NOT NULL THEN
    SELECT * INTO v_opp
    FROM public.opportunities
    WHERE id = p_opportunity_id
      AND brand_id = p_brand_id
      AND organization_id = p_organization_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Linked opportunity_id not found in brand';
    END IF;
  END IF;

  -- 2. Check existing durable generation run for this (brand_id, idempotency_key)
  SELECT * INTO v_existing
  FROM public.content_generation_configs
  WHERE brand_id = p_brand_id
    AND idempotency_key = v_clean_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'completed' THEN
      RETURN jsonb_build_object(
        'outcome', 'existing_completed',
        'config_id', v_existing.id,
        'article_id', v_existing.article_id,
        'orchestration_engine', v_existing.orchestration_engine,
        'models_used', v_existing.models_used,
        'total_cost_usd', v_existing.total_cost_usd,
        'execution_trace', v_existing.execution_trace
      );
    END IF;

    IF v_existing.status = 'running' AND v_existing.updated_at > NOW() - INTERVAL '5 minutes' THEN
      RETURN jsonb_build_object(
        'outcome', 'existing_in_progress',
        'config_id', v_existing.id,
        'article_id', v_existing.article_id
      );
    END IF;

    -- Recover from failed or stale partial run: ensure idempotent entitlement & reuse existing article!
    v_ent := public.reserve_entitlement_usage(
      p_organization_id, p_brand_id, p_user_id, 'article_run', 1, v_clean_key
    );
    IF COALESCE((v_ent->>'allowed')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'outcome', 'entitlement_exceeded',
        'entitlement', v_ent
      );
    END IF;

    UPDATE public.content_generation_configs
    SET status = 'running',
        error_message = NULL,
        updated_at = NOW()
    WHERE id = v_existing.id;

    SELECT * INTO v_article FROM public.articles WHERE id = v_existing.article_id;

    RETURN jsonb_build_object(
      'outcome', 'resumed_failed',
      'config_id', v_existing.id,
      'article_id', v_existing.article_id,
      'article_slug', v_article.slug
    );
  END IF;

  -- 3. New generation run: reserve entitlement (ONLY after all inputs validated!)
  v_ent := public.reserve_entitlement_usage(
    p_organization_id, p_brand_id, p_user_id, 'article_run', 1, v_clean_key
  );
  IF COALESCE((v_ent->>'allowed')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'outcome', 'entitlement_exceeded',
      'entitlement', v_ent
    );
  END IF;

  -- 4. Reuse linked article if outline/keyword_set already points to a drafting article, else create 1 logical article
  IF v_outline.article_id IS NOT NULL THEN
    SELECT * INTO v_article
    FROM public.articles
    WHERE id = v_outline.article_id AND brand_id = p_brand_id
    FOR UPDATE;
  END IF;

  IF v_article.id IS NULL THEN
    INSERT INTO public.articles (
      organization_id, brand_id, schema_version, status, title, slug, locale,
      content_type, opportunity_id, seo, geo, metadata, sources, relationships, created_by
    ) VALUES (
      p_organization_id,
      p_brand_id,
      '1.0',
      'drafting',
      COALESCE(NULLIF(TRIM(p_title), ''), v_outline.title),
      p_slug,
      'en',
      COALESCE(NULLIF(TRIM(p_content_type), ''), 'blog_article'),
      p_opportunity_id,
      jsonb_build_object('primaryKeyword', p_primary_keyword, 'secondaryKeywords', COALESCE(p_secondary_keywords, '[]'::jsonb)),
      '{}'::jsonb,
      jsonb_build_object('contentType', COALESCE(p_content_type, 'blog_article'), 'targetKeyword', p_primary_keyword),
      '[]'::jsonb,
      '[]'::jsonb,
      p_user_id
    ) RETURNING * INTO v_article;
  END IF;

  INSERT INTO public.content_generation_configs (
    organization_id, brand_id, article_id, keyword_set_id, outline_id,
    cost_mode, execution_mode, preferred_model_id, orchestration_engine,
    status, idempotency_key, created_by
  ) VALUES (
    p_organization_id, p_brand_id, v_article.id, p_keyword_set_id, p_outline_id,
    p_cost_mode, p_execution_mode, p_preferred_model_id,
    CASE WHEN p_execution_mode = 'single_model' THEN 'single_model' ELSE 'app_managed_pipeline' END,
    'running', v_clean_key, p_user_id
  ) RETURNING id INTO v_config_id;

  RETURN jsonb_build_object(
    'outcome', 'created',
    'config_id', v_config_id,
    'article_id', v_article.id,
    'article_slug', v_article.slug,
    'entitlement', v_ent
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_generation_run(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_generation_run(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 4. WORKFLOW LEASE FENCING, CLIENT LOCK-DOWN & RECURRING SCHEDULER ENQUEUE RPC
-- ============================================================================
ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS lease_token UUID;

ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;

-- Prevent ordinary authenticated clients from forging workflow_runs outcomes!
DROP POLICY IF EXISTS "workflow_runs_write" ON public.workflow_runs;
DROP POLICY IF EXISTS "workflow_runs_insert_queued" ON public.workflow_runs;

REVOKE UPDATE, DELETE ON public.workflow_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.workflow_runs TO authenticated;

CREATE POLICY "workflow_runs_insert_queued" ON public.workflow_runs
  FOR INSERT TO authenticated
  WITH CHECK (
    (authz.has_brand_role(brand_id, ARRAY['strategist']) OR authz.is_org_admin(organization_id))
    AND status = 'queued'
    AND attempts = 0
    AND claimed_by IS NULL
    AND lease_token IS NULL
    AND finished_at IS NULL
    AND result_summary = '{}'::jsonb
  );

-- Narrow authenticated cancellation RPC (only queued/running -> cancelled, clearing lease_token to fence in-flight worker)
CREATE OR REPLACE FUNCTION public.cancel_workflow_run(p_run_id UUID)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller UUID;
  v_run    public.workflow_runs;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run not found';
  END IF;

  IF NOT (
    authz.has_brand_role(v_run.brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(v_run.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: strategist or org admin required to cancel workflow run';
  END IF;

  IF v_run.status NOT IN ('queued', 'running') THEN
    RAISE EXCEPTION 'Cannot cancel workflow run from terminal status %', v_run.status;
  END IF;

  UPDATE public.workflow_runs
  SET status = 'cancelled',
      lease_token = NULL,
      finished_at = NOW()
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_workflow_run(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_workflow_run(UUID) TO authenticated, service_role;

-- Update claim_next_workflow_run to issue lease_token + heartbeat_at and reclaim timed-out heartbeats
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
  -- 1. Reclaim timed-out running jobs (checking heartbeat_at / claimed_at) and invalidate old lease_token!
  UPDATE public.workflow_runs
  SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
      lease_token = NULL,
      error_message = 'Worker lease timed out after ' || GREATEST(30, p_stale_seconds) || 's',
      next_retry_at = CASE WHEN attempts < max_attempts THEN NOW() ELSE NULL END,
      finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE NOW() END
  WHERE status = 'running'
    AND COALESCE(heartbeat_at, claimed_at) IS NOT NULL
    AND COALESCE(heartbeat_at, claimed_at) < NOW() - make_interval(secs => GREATEST(30, p_stale_seconds))
    AND (p_brand_id IS NULL OR brand_id = p_brand_id);

  -- 2. Atomically claim next eligible queued run with a fresh lease_token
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
      heartbeat_at = NOW(),
      lease_token = gen_random_uuid(),
      started_at = COALESCE(started_at, NOW()),
      attempts = attempts + 1
  WHERE id = v_run.id
  RETURNING * INTO v_run;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INT) TO service_role;

CREATE OR REPLACE FUNCTION public.heartbeat_workflow_run(
  p_run_id      UUID,
  p_lease_token UUID
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated INT := 0;
BEGIN
  UPDATE public.workflow_runs
  SET heartbeat_at = NOW()
  WHERE id = p_run_id
    AND status = 'running'
    AND lease_token = p_lease_token;
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated = 0 THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Workflow run % lease is no longer owned by caller', p_run_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.heartbeat_workflow_run(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_workflow_run(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_workflow_run(
  p_run_id      UUID,
  p_lease_token UUID,
  p_summary     JSONB DEFAULT '{}'::jsonb
) RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.workflow_runs;
BEGIN
  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run % not found', p_run_id;
  END IF;

  IF v_run.status <> 'running' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Workflow run % lease_token mismatch or status=%', p_run_id, v_run.status;
  END IF;

  UPDATE public.workflow_runs
  SET status = 'succeeded',
      result_summary = COALESCE(p_summary, '{}'::jsonb),
      lease_token = NULL,
      finished_at = NOW(),
      error_message = NULL
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_workflow_run(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_workflow_run(UUID, UUID, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.fail_workflow_run(
  p_run_id      UUID,
  p_lease_token UUID,
  p_error       TEXT
) RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run       public.workflow_runs;
  v_can_retry BOOLEAN;
BEGIN
  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run % not found', p_run_id;
  END IF;

  IF v_run.status <> 'running' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Workflow run % lease_token mismatch or status=%', p_run_id, v_run.status;
  END IF;

  v_can_retry := v_run.attempts < v_run.max_attempts;

  UPDATE public.workflow_runs
  SET status = CASE WHEN v_can_retry THEN 'queued' ELSE 'failed' END,
      lease_token = NULL,
      error_message = left(COALESCE(p_error, 'Workflow execution failed'), 500),
      next_retry_at = CASE WHEN v_can_retry THEN NOW() + make_interval(secs => 60 * GREATEST(1, v_run.attempts)) ELSE NULL END,
      finished_at = CASE WHEN v_can_retry THEN NULL ELSE NOW() END
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.fail_workflow_run(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_workflow_run(UUID, UUID, TEXT) TO service_role;

-- Durable recurring scheduler enqueue RPC:
-- Enqueues due publication jobs, daily idea discovery, analytics sync, and website knowledge sync
-- respecting brand timezone, enabled state, limits, and configured frequency with deterministic idempotency keys!
CREATE OR REPLACE FUNCTION public.enqueue_due_scheduled_workflows(
  p_brand_id UUID DEFAULT NULL,
  p_now      TIMESTAMPTZ DEFAULT NOW()
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_enqueued    INT := 0;
  v_rows        INT := 0;
  v_job         RECORD;
  v_rule        RECORD;
  v_disc        RECORD;
  v_tz          TEXT;
  v_bucket      TEXT;
  v_min_gap     INTERVAL;
  v_eligible    BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('recurring_scheduler_enqueue'));

  -- A. Automatically enqueue due scheduled publication jobs
  FOR v_job IN
    SELECT id, organization_id, brand_id, attempts
    FROM public.publishing_jobs
    WHERE action = 'schedule'
      AND status = 'pending'
      AND scheduled_for IS NOT NULL
      AND scheduled_for <= p_now
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  LOOP
    INSERT INTO public.workflow_runs (
      organization_id, brand_id, workflow_type, idempotency_key, status, payload
    ) VALUES (
      v_job.organization_id,
      v_job.brand_id,
      'scheduled_publish_dispatch',
      'auto:pub:' || v_job.id::text || ':a' || v_job.attempts::text,
      'queued',
      jsonb_build_object('publishingJobId', v_job.id, 'source', 'recurring_scheduler')
    )
    ON CONFLICT (brand_id, idempotency_key) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_enqueued := v_enqueued + v_rows;
  END LOOP;

  -- B. Automatically enqueue enabled recurring automation_rules (respecting timezone, frequency & resource readiness)
  FOR v_rule IN
    SELECT *
    FROM public.automation_rules
    WHERE enabled = true
      AND template_code IN ('daily_idea_discovery', 'scheduled_publish_dispatch', 'growth_metrics_sync', 'website_knowledge_sync')
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  LOOP
    v_tz := COALESCE(NULLIF(TRIM(v_rule.config->>'timezone'), ''), 'UTC');
    -- Validate timezone fallback safely
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
      v_tz := 'UTC';
    END IF;

    -- Determine schedule window bucket & minimum interval from schedule_cron
    IF v_rule.schedule_cron LIKE '%* * * *' AND v_rule.schedule_cron NOT LIKE '% * * *' THEN
      -- Every minute / sub-hour cron
      v_bucket := TO_CHAR(p_now AT TIME ZONE v_tz, 'YYYY-MM-DD-HH24-MI');
      v_min_gap := INTERVAL '1 minute';
    ELSIF v_rule.schedule_cron ~ '^[0-9]+ \* \* \* \*$' OR v_rule.schedule_cron LIKE '0 */%' THEN
      -- Hourly cron
      v_bucket := TO_CHAR(p_now AT TIME ZONE v_tz, 'YYYY-MM-DD-HH24');
      v_min_gap := INTERVAL '55 minutes';
    ELSIF v_rule.schedule_cron ~ '^[0-9]+ [0-9]+ \* \* [0-6]$' THEN
      -- Weekly cron
      v_bucket := TO_CHAR(p_now AT TIME ZONE v_tz, 'IYYY-IW');
      v_min_gap := INTERVAL '6 days';
    ELSE
      -- Daily cron (default e.g. '0 8 * * *')
      v_bucket := TO_CHAR(p_now AT TIME ZONE v_tz, 'YYYY-MM-DD');
      v_min_gap := INTERVAL '20 hours';
    END IF;

    v_eligible := (v_rule.last_run_at IS NULL OR v_rule.last_run_at <= p_now - v_min_gap);

    -- Check domain-specific preconditions & limits before enqueueing
    IF v_eligible AND v_rule.template_code = 'daily_idea_discovery' THEN
      SELECT enabled, daily_limit INTO v_disc
      FROM public.idea_discovery_configs
      WHERE brand_id = v_rule.brand_id;
      IF FOUND AND (NOT v_disc.enabled OR v_disc.daily_limit <= 0) THEN
        v_eligible := false;
      END IF;
    ELSIF v_eligible AND v_rule.template_code = 'growth_metrics_sync' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.google_oauth_connections
        WHERE brand_id = v_rule.brand_id AND status = 'connected'
      ) THEN
        v_eligible := false;
      END IF;
    ELSIF v_eligible AND v_rule.template_code = 'website_knowledge_sync' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.websites
        WHERE brand_id = v_rule.brand_id AND sitemap_url IS NOT NULL
      ) THEN
        v_eligible := false;
      END IF;
    ELSIF v_eligible AND v_rule.template_code = 'scheduled_publish_dispatch' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.publishing_jobs
        WHERE brand_id = v_rule.brand_id AND action = 'schedule' AND status = 'pending' AND scheduled_for <= p_now
      ) THEN
        v_eligible := false;
      END IF;
    END IF;

    IF v_eligible THEN
      INSERT INTO public.workflow_runs (
        organization_id, brand_id, rule_id, workflow_type, idempotency_key, status, payload
      ) VALUES (
        v_rule.organization_id,
        v_rule.brand_id,
        v_rule.id,
        v_rule.template_code,
        'auto:rule:' || v_rule.id::text || ':' || v_bucket,
        'queued',
        COALESCE(v_rule.config, '{}'::jsonb) || jsonb_build_object('scheduledBucket', v_bucket, 'timezone', v_tz)
      )
      ON CONFLICT (brand_id, idempotency_key) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

      IF v_rows > 0 THEN
        v_enqueued := v_enqueued + v_rows;
        UPDATE public.automation_rules
        SET last_run_at = p_now,
            updated_at = p_now
        WHERE id = v_rule.id;

        IF v_rule.template_code = 'daily_idea_discovery' THEN
          UPDATE public.idea_discovery_configs
          SET last_run_at = p_now,
              updated_at = p_now
          WHERE brand_id = v_rule.brand_id;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- C. Also enqueue daily_idea_discovery for enabled idea_discovery_configs that have no explicit automation_rule row yet
  FOR v_disc IN
    SELECT id, organization_id, brand_id, daily_limit, last_run_at
    FROM public.idea_discovery_configs
    WHERE enabled = true
      AND daily_limit > 0
      AND (last_run_at IS NULL OR last_run_at <= p_now - INTERVAL '20 hours')
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.automation_rules ar
        WHERE ar.brand_id = public.idea_discovery_configs.brand_id
          AND ar.template_code = 'daily_idea_discovery'
          AND ar.enabled = true
      )
  LOOP
    v_bucket := TO_CHAR(p_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
    INSERT INTO public.workflow_runs (
      organization_id, brand_id, workflow_type, idempotency_key, status, payload
    ) VALUES (
      v_disc.organization_id,
      v_disc.brand_id,
      'daily_idea_discovery',
      'auto:idea_cfg:' || v_disc.brand_id::text || ':' || v_bucket,
      'queued',
      jsonb_build_object('scheduledBucket', v_bucket, 'dailyLimit', v_disc.daily_limit)
    )
    ON CONFLICT (brand_id, idempotency_key) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows > 0 THEN
      v_enqueued := v_enqueued + v_rows;
      UPDATE public.idea_discovery_configs SET last_run_at = p_now, updated_at = p_now WHERE id = v_disc.id;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'enqueued', v_enqueued,
    'checkedAt', p_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_due_scheduled_workflows(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_due_scheduled_workflows(UUID, TIMESTAMPTZ) TO service_role;

-- Register Supabase pg_cron job automatically when pg_cron extension is available
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'omnirank_recurring_workflow_enqueue',
      '* * * * *',
      $cron$SELECT public.enqueue_due_scheduled_workflows();$cron$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  -- Non-fatal in local/CI PostgreSQL instances without pg_cron shared_preload_libraries
  NULL;
END $$;

-- ============================================================================
-- 5. STRIPE WEBHOOK RECOVERABLE EVENT PROCESSING STATES
-- ============================================================================
ALTER TABLE public.stripe_webhook_events
  DROP CONSTRAINT IF EXISTS stripe_webhook_events_status_check;

ALTER TABLE public.stripe_webhook_events
  ADD CONSTRAINT stripe_webhook_events_status_check
  CHECK (status IN ('processing', 'processed', 'ignored', 'failed'));

ALTER TABLE public.stripe_webhook_events
  ADD COLUMN IF NOT EXISTS error_message TEXT;

ALTER TABLE public.stripe_webhook_events
  ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 1;

ALTER TABLE public.stripe_webhook_events
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
