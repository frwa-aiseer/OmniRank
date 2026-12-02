-- ============================================================================
-- Migration: 20261202000023_v33_deployment_readiness.sql
-- Gate: OR-W01 V3.3 — Deployment Readiness and Real User Acceptance
-- Description:
--   1. Accurate 5-field cron expression evaluation (minute, hour, dom, month, dow)
--      in brand timezone + persisted `next_run_at` on `automation_rules` +
--      automatic initialization/recalculation trigger.
--   2. Durable generation lease ownership (`lease_token`) and `input_fingerprint`
--      on `content_generation_configs` + updated `reserve_generation_run`,
--      `complete_generation_run`, and `fail_generation_run` RPCs.
--   3. Safe scheduled publishing recovery for `failed`, `ambiguous`, and
--      abandoned (`in_progress` timed-out) jobs in
--      `claim_due_scheduled_publishing_job` and `enqueue_due_scheduled_workflows`.
-- ============================================================================

-- ============================================================================
-- 1. ACCURATE 5-FIELD CRON EVALUATOR & PERSISTED next_run_at
-- ============================================================================
ALTER TABLE public.automation_rules
  ADD COLUMN IF NOT EXISTS next_run_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.cron_field_matches(
  p_expr TEXT,
  p_val  INT,
  p_min  INT,
  p_max  INT
) RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_part     TEXT;
  v_range    TEXT;
  v_step     INT;
  v_start    INT;
  v_end      INT;
  v_slash    INT;
  v_dash     INT;
BEGIN
  IF p_expr IS NULL OR length(trim(p_expr)) = 0 THEN
    RETURN false;
  END IF;

  FOREACH v_part IN ARRAY string_to_array(trim(p_expr), ',')
  LOOP
    v_part := trim(v_part);
    IF v_part = '*' THEN
      RETURN true;
    END IF;

    v_slash := strpos(v_part, '/');
    IF v_slash > 0 THEN
      v_range := substring(v_part from 1 for v_slash - 1);
      v_step := substring(v_part from v_slash + 1)::INT;
      IF v_step <= 0 THEN
        RETURN false;
      END IF;
    ELSE
      v_range := v_part;
      v_step := 1;
    END IF;

    IF v_range = '*' THEN
      v_start := p_min;
      v_end := p_max;
    ELSE
      v_dash := strpos(v_range, '-');
      IF v_dash > 0 THEN
        v_start := substring(v_range from 1 for v_dash - 1)::INT;
        v_end := substring(v_range from v_dash + 1)::INT;
      ELSE
        v_start := v_range::INT;
        v_end := CASE WHEN v_slash > 0 THEN p_max ELSE v_start END;
      END IF;
    END IF;

    IF p_val >= v_start AND p_val <= v_end AND ((p_val - v_start) % v_step = 0) THEN
      RETURN true;
    END IF;
  END LOOP;

  RETURN false;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_next_cron_run(
  p_cron  TEXT,
  p_tz    TEXT DEFAULT 'UTC',
  p_after TIMESTAMPTZ DEFAULT NOW()
) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_fields   TEXT[];
  v_tz       TEXT := COALESCE(NULLIF(TRIM(p_tz), ''), 'UTC');
  v_cand     TIMESTAMPTZ;
  v_local    TIMESTAMP;
  v_min      INT;
  v_hour     INT;
  v_dom      INT;
  v_month    INT;
  v_dow      INT;
  v_i        INT;
BEGIN
  v_fields := regexp_split_to_array(trim(COALESCE(p_cron, '')), '\s+');
  IF array_length(v_fields, 1) IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'Invalid 5-field cron expression: %', p_cron;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    v_tz := 'UTC';
  END IF;

  -- Start at the next whole minute after p_after
  v_cand := date_trunc('minute', p_after) + INTERVAL '1 minute';

  -- Search up to 35 days (50,400 minutes), skipping full days/hours when possible for speed
  v_i := 0;
  WHILE v_i < 50400 LOOP
    v_local := v_cand AT TIME ZONE v_tz;
    v_month := EXTRACT(MONTH FROM v_local)::INT;
    v_dom   := EXTRACT(DAY FROM v_local)::INT;
    v_dow   := EXTRACT(DOW FROM v_local)::INT;
    v_hour  := EXTRACT(HOUR FROM v_local)::INT;
    v_min   := EXTRACT(MINUTE FROM v_local)::INT;

    IF NOT public.cron_field_matches(v_fields[4], v_month, 1, 12)
       OR NOT public.cron_field_matches(v_fields[3], v_dom, 1, 31)
       OR NOT (
         public.cron_field_matches(v_fields[5], v_dow, 0, 7)
         OR (v_dow = 0 AND public.cron_field_matches(v_fields[5], 7, 0, 7))
       ) THEN
      -- Skip to midnight of the next local day
      v_cand := ((date_trunc('day', v_local) + INTERVAL '1 day') AT TIME ZONE v_tz);
      v_i := v_i + 1440;
      CONTINUE;
    END IF;

    IF NOT public.cron_field_matches(v_fields[2], v_hour, 0, 23) THEN
      v_cand := ((date_trunc('hour', v_local) + INTERVAL '1 hour') AT TIME ZONE v_tz);
      v_i := v_i + 60;
      CONTINUE;
    END IF;

    IF public.cron_field_matches(v_fields[1], v_min, 0, 59) THEN
      RETURN v_cand;
    END IF;

    v_cand := v_cand + INTERVAL '1 minute';
    v_i := v_i + 1;
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_sync_automation_rule_next_run()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tz TEXT;
BEGIN
  v_tz := COALESCE(NULLIF(TRIM(NEW.config->>'timezone'), ''), 'UTC');
  IF TG_OP = 'INSERT' THEN
    IF NEW.enabled AND NEW.next_run_at IS NULL THEN
      NEW.next_run_at := public.compute_next_cron_run(NEW.schedule_cron, v_tz, NOW());
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.enabled AND (
      NEW.schedule_cron IS DISTINCT FROM OLD.schedule_cron
      OR (NEW.config->>'timezone') IS DISTINCT FROM (OLD.config->>'timezone')
      OR (NOT OLD.enabled AND NEW.enabled)
    ) THEN
      NEW.next_run_at := public.compute_next_cron_run(NEW.schedule_cron, v_tz, NOW());
    ELSIF NOT NEW.enabled THEN
      NEW.next_run_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_automation_rules_next_run ON public.automation_rules;
CREATE TRIGGER trg_automation_rules_next_run
  BEFORE INSERT OR UPDATE ON public.automation_rules
  FOR EACH ROW EXECUTE FUNCTION public.fn_sync_automation_rule_next_run();

-- Backfill existing enabled automation_rules
UPDATE public.automation_rules
SET next_run_at = public.compute_next_cron_run(
  schedule_cron,
  COALESCE(NULLIF(TRIM(config->>'timezone'), ''), 'UTC'),
  COALESCE(last_run_at, NOW() - INTERVAL '1 minute')
)
WHERE enabled = true AND next_run_at IS NULL;

-- ============================================================================
-- 2. DURABLE GENERATION LEASE OWNERSHIP & INPUT FINGERPRINT PROTECTION
-- ============================================================================
ALTER TABLE public.content_generation_configs
  ADD COLUMN IF NOT EXISTS lease_token UUID;

ALTER TABLE public.content_generation_configs
  ADD COLUMN IF NOT EXISTS input_fingerprint TEXT;

DROP FUNCTION IF EXISTS public.reserve_generation_run(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT);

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
  p_preferred_model_id TEXT DEFAULT NULL,
  p_input_fingerprint  TEXT DEFAULT NULL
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
  v_lease      UUID := gen_random_uuid();
  v_clean_key  TEXT := NULLIF(TRIM(p_idempotency_key), '');
BEGIN
  IF v_clean_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key is required for generation reservation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gen_run:' || p_brand_id::text || ':' || v_clean_key));

  -- 1. Validate approved inputs & relationships BEFORE consuming entitlement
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
    IF p_input_fingerprint IS NOT NULL
       AND v_existing.input_fingerprint IS NOT NULL
       AND v_existing.input_fingerprint IS DISTINCT FROM p_input_fingerprint THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: idempotency_key reused with mismatched generation inputs';
    END IF;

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

    -- Recover failed or stale timed-out run with a fresh lease_token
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
        lease_token = v_lease,
        input_fingerprint = COALESCE(v_existing.input_fingerprint, p_input_fingerprint),
        error_message = NULL,
        updated_at = NOW()
    WHERE id = v_existing.id;

    SELECT * INTO v_article FROM public.articles WHERE id = v_existing.article_id;

    RETURN jsonb_build_object(
      'outcome', 'resumed_failed',
      'config_id', v_existing.id,
      'lease_token', v_lease,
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

  -- 4. Reuse linked article if outline already points to a drafting article, else create 1 logical article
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
    status, idempotency_key, lease_token, input_fingerprint, created_by
  ) VALUES (
    p_organization_id, p_brand_id, v_article.id, p_keyword_set_id, p_outline_id,
    p_cost_mode, p_execution_mode, p_preferred_model_id,
    CASE WHEN p_execution_mode = 'single_model' THEN 'single_model' ELSE 'app_managed_pipeline' END,
    'running', v_clean_key, v_lease, p_input_fingerprint, p_user_id
  ) RETURNING id INTO v_config_id;

  RETURN jsonb_build_object(
    'outcome', 'created',
    'config_id', v_config_id,
    'lease_token', v_lease,
    'article_id', v_article.id,
    'article_slug', v_article.slug,
    'entitlement', v_ent
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_generation_run(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_generation_run(UUID, UUID, UUID, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_generation_run(
  p_config_id            UUID,
  p_lease_token          UUID,
  p_orchestration_engine TEXT,
  p_execution_trace      JSONB,
  p_models_used          JSONB,
  p_total_cost_usd       NUMERIC
) RETURNS public.content_generation_configs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cfg public.content_generation_configs;
BEGIN
  SELECT * INTO v_cfg FROM public.content_generation_configs WHERE id = p_config_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generation config % not found', p_config_id;
  END IF;
  IF v_cfg.status <> 'running' OR v_cfg.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_GENERATION_LEASE: Generation config % lease_token mismatch or status=%', p_config_id, v_cfg.status;
  END IF;

  UPDATE public.content_generation_configs
  SET orchestration_engine = p_orchestration_engine,
      execution_trace = COALESCE(p_execution_trace, '[]'::jsonb),
      models_used = COALESCE(p_models_used, '[]'::jsonb),
      total_cost_usd = GREATEST(0, COALESCE(p_total_cost_usd, 0)),
      status = 'completed',
      lease_token = NULL,
      error_message = NULL,
      updated_at = NOW()
  WHERE id = p_config_id
  RETURNING * INTO v_cfg;

  RETURN v_cfg;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_generation_run(UUID, UUID, TEXT, JSONB, JSONB, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_generation_run(UUID, UUID, TEXT, JSONB, JSONB, NUMERIC) TO service_role;

CREATE OR REPLACE FUNCTION public.fail_generation_run(
  p_config_id   UUID,
  p_lease_token UUID,
  p_error       TEXT
) RETURNS public.content_generation_configs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cfg public.content_generation_configs;
BEGIN
  SELECT * INTO v_cfg FROM public.content_generation_configs WHERE id = p_config_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generation config % not found', p_config_id;
  END IF;
  IF v_cfg.status <> 'running' OR v_cfg.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_GENERATION_LEASE: Generation config % lease_token mismatch or status=%', p_config_id, v_cfg.status;
  END IF;

  UPDATE public.content_generation_configs
  SET status = 'failed',
      lease_token = NULL,
      error_message = left(COALESCE(p_error, 'Generation failed'), 500),
      updated_at = NOW()
  WHERE id = p_config_id
  RETURNING * INTO v_cfg;

  RETURN v_cfg;
END;
$$;

REVOKE ALL ON FUNCTION public.fail_generation_run(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_generation_run(UUID, UUID, TEXT) TO service_role;

-- ============================================================================
-- 3. SAFE SCHEDULED PUBLISHING RECOVERY (failed, ambiguous, abandoned claims)
--    AND ACCURATE CRON-BASED enqueue_due_scheduled_workflows
-- ============================================================================
DROP FUNCTION IF EXISTS public.claim_due_scheduled_publishing_job(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.claim_due_scheduled_publishing_job(
  p_job_id        UUID,
  p_worker_id     TEXT,
  p_stale_seconds INT DEFAULT 300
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
  v_prev_status    TEXT;
  v_is_abandoned   BOOLEAN;
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'worker_id is required';
  END IF;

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

  v_prev_status := v_job.status;
  v_is_abandoned := (
    v_job.status = 'in_progress'
    AND v_job.claimed_at IS NOT NULL
    AND v_job.claimed_at < NOW() - make_interval(secs => GREATEST(30, p_stale_seconds))
  );

  IF NOT (
    v_job.status = 'pending'
    OR (v_job.status = 'failed' AND v_job.attempts < 3 AND COALESCE(v_job.error_message, '') NOT LIKE 'Cancelled by%')
    OR v_job.status = 'ambiguous'
    OR v_is_abandoned
  ) THEN
    RAISE EXCEPTION 'JOB_NOT_CLAIMABLE: Publishing job % is in status % (attempts=%)', p_job_id, v_job.status, v_job.attempts;
  END IF;

  IF v_job.scheduled_for IS NULL OR v_job.scheduled_for > NOW() THEN
    RAISE EXCEPTION 'JOB_NOT_DUE: Publishing job % is scheduled for future %', p_job_id, v_job.scheduled_for;
  END IF;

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
    'previous_status', v_prev_status,
    'requires_reconciliation', (v_prev_status IN ('ambiguous', 'in_progress') OR v_job.attempts > 1),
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

REVOKE ALL ON FUNCTION public.claim_due_scheduled_publishing_job(UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_scheduled_publishing_job(UUID, TEXT, INT) TO service_role;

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
  v_due_at      TIMESTAMPTZ;
  v_next_at     TIMESTAMPTZ;
  v_eligible    BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('recurring_scheduler_enqueue'));

  -- A. Automatically enqueue due scheduled publication jobs (pending, recoverable failed, ambiguous, or stale abandoned claims)
  FOR v_job IN
    SELECT id, organization_id, brand_id, attempts
    FROM public.publishing_jobs
    WHERE action = 'schedule'
      AND scheduled_for IS NOT NULL
      AND scheduled_for <= p_now
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
      AND (
        status = 'pending'
        OR (status = 'failed' AND attempts < 3 AND COALESCE(error_message, '') NOT LIKE 'Cancelled by%')
        OR status = 'ambiguous'
        OR (status = 'in_progress' AND claimed_at IS NOT NULL AND claimed_at < p_now - INTERVAL '5 minutes')
      )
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

  -- B. Automatically enqueue enabled recurring automation_rules using accurate 5-field cron + persisted next_run_at
  FOR v_rule IN
    SELECT *
    FROM public.automation_rules
    WHERE enabled = true
      AND template_code IN ('daily_idea_discovery', 'scheduled_publish_dispatch', 'growth_metrics_sync', 'website_knowledge_sync')
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
  LOOP
    v_tz := COALESCE(NULLIF(TRIM(v_rule.config->>'timezone'), ''), 'UTC');
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
      v_tz := 'UTC';
    END IF;

    v_due_at := v_rule.next_run_at;
    IF v_due_at IS NULL THEN
      v_due_at := public.compute_next_cron_run(v_rule.schedule_cron, v_tz, COALESCE(v_rule.last_run_at, p_now - INTERVAL '1 minute'));
    END IF;

    v_eligible := (v_due_at IS NOT NULL AND v_due_at <= p_now);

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
        WHERE brand_id = v_rule.brand_id
          AND action = 'schedule'
          AND scheduled_for <= p_now
          AND (status = 'pending' OR status = 'ambiguous' OR (status = 'failed' AND attempts < 3 AND COALESCE(error_message, '') NOT LIKE 'Cancelled by%'))
      ) THEN
        v_eligible := false;
      END IF;
    END IF;

    IF v_eligible THEN
      v_bucket := TO_CHAR(v_due_at AT TIME ZONE v_tz, 'YYYY-MM-DD-HH24-MI');
      v_next_at := public.compute_next_cron_run(v_rule.schedule_cron, v_tz, p_now);

      INSERT INTO public.workflow_runs (
        organization_id, brand_id, rule_id, workflow_type, idempotency_key, status, payload
      ) VALUES (
        v_rule.organization_id,
        v_rule.brand_id,
        v_rule.id,
        v_rule.template_code,
        'auto:rule:' || v_rule.id::text || ':' || v_bucket,
        'queued',
        COALESCE(v_rule.config, '{}'::jsonb) || jsonb_build_object('scheduledBucket', v_bucket, 'timezone', v_tz, 'scheduledFor', v_due_at)
      )
      ON CONFLICT (brand_id, idempotency_key) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

      UPDATE public.automation_rules
      SET last_run_at = CASE WHEN v_rows > 0 THEN p_now ELSE last_run_at END,
          next_run_at = v_next_at,
          updated_at = p_now
      WHERE id = v_rule.id;

      IF v_rows > 0 THEN
        v_enqueued := v_enqueued + v_rows;
        IF v_rule.template_code = 'daily_idea_discovery' THEN
          UPDATE public.idea_discovery_configs
          SET last_run_at = p_now,
              updated_at = p_now
          WHERE brand_id = v_rule.brand_id;
        END IF;
      END IF;
    ELSIF v_rule.next_run_at IS NULL AND v_due_at IS NOT NULL THEN
      UPDATE public.automation_rules
      SET next_run_at = v_due_at
      WHERE id = v_rule.id;
    END IF;
  END LOOP;

  -- C. Enqueue daily_idea_discovery for enabled idea_discovery_configs without an active automation_rule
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
