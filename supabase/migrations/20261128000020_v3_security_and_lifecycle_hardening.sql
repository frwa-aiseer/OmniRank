-- ============================================================================
-- Migration: 20261128000020_v3_security_and_lifecycle_hardening.sql
-- Gate: OR-W01 V3.0 — Final Functional Integration & Security Hardening
-- Description:
--   1. Organization-Brand & Cross-Tenant Integrity Trigger across all V3.0 tables.
--   2. Database-authoritative approval RPCs (approve_keyword_set, approve_content_outline)
--      preventing Writers from self-approving and enforcing immutability & no-delete
--      on approved keyword_sets, keyword_items, and content_outlines.
--   3. Revoke direct client writes on google_oauth_connections, gsc_daily_metrics,
--      ga4_daily_metrics, and workflow_steps (server-authoritative only).
--   4. Add oauth_state_nonces (expiring session-bound OAuth CSRF state).
--   5. Add content_generation_configs (validated generation config & execution trace).
--   6. Add scheduled_timezone to publishing_jobs & articles + atomic claim_workflow_run RPC.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. PERSISTED GENERATION CONFIGURATIONS & EXECUTION TRACES
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.content_generation_configs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id             UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id           UUID NOT NULL REFERENCES public.articles(id) ON DELETE CASCADE,
  keyword_set_id       UUID REFERENCES public.keyword_sets(id) ON DELETE SET NULL,
  outline_id           UUID REFERENCES public.content_outlines(id) ON DELETE SET NULL,
  cost_mode            TEXT NOT NULL DEFAULT 'free_only'
    CHECK (cost_mode IN ('free_only', 'economy_within_budget', 'quality_within_budget')),
  execution_mode       TEXT NOT NULL DEFAULT 'automatic'
    CHECK (execution_mode IN ('automatic', 'single_model', 'multi_agent')),
  preferred_model_id   TEXT,
  orchestration_engine TEXT NOT NULL DEFAULT 'app_managed_pipeline'
    CHECK (orchestration_engine IN ('openrouter_subagent', 'app_managed_pipeline', 'single_model')),
  execution_trace      JSONB NOT NULL DEFAULT '[]'::jsonb,
  models_used          JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_cost_usd       NUMERIC(12,8) NOT NULL DEFAULT 0 CHECK (total_cost_usd >= 0),
  status               TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('running', 'completed', 'failed')),
  created_by           UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gen_configs_article ON public.content_generation_configs(article_id, created_at DESC);

ALTER TABLE public.content_generation_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "content_generation_configs_select" ON public.content_generation_configs;
CREATE POLICY "content_generation_configs_select" ON public.content_generation_configs
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

REVOKE INSERT, UPDATE, DELETE ON public.content_generation_configs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.content_generation_configs TO authenticated;
GRANT ALL ON public.content_generation_configs TO service_role;

-- ============================================================================
-- 2. EXPIRING SESSION-BOUND OAUTH STATE NONCES (Server-Only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.oauth_state_nonces (
  state_token     TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider        TEXT NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  expires_at      TIMESTAMPTZ NOT NULL,
  consumed_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.oauth_state_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.oauth_state_nonces FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.oauth_state_nonces TO service_role;

-- ============================================================================
-- 3. SCHEDULING TIMEZONE & WORKFLOW WORKER CLAIM COLUMNS
-- ============================================================================
ALTER TABLE public.publishing_jobs
  ADD COLUMN IF NOT EXISTS scheduled_timezone TEXT NOT NULL DEFAULT 'UTC';

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS scheduled_timezone TEXT NOT NULL DEFAULT 'UTC';

ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS claimed_by TEXT;

ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

-- ============================================================================
-- 4. REVOKE CLIENT FABRICATION ON OAUTH, ANALYTICS & WORKFLOW OUTCOMES
-- ============================================================================
DROP POLICY IF EXISTS "google_oauth_connections_write" ON public.google_oauth_connections;
REVOKE INSERT, UPDATE, DELETE ON public.google_oauth_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.google_oauth_connections TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.gsc_daily_metrics FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.gsc_daily_metrics TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.ga4_daily_metrics FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga4_daily_metrics TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.workflow_steps FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.workflow_steps TO authenticated;

-- ============================================================================
-- 5. ORGANIZATION-BRAND & CROSS-TENANT INTEGRITY TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_enforce_v3_tenant_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row JSONB;
  v_article_id UUID;
  v_opp_id UUID;
  v_kw_set_id UUID;
  v_page_id UUID;
  v_rule_id UUID;
  v_run_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Tenant boundary violation: organization_id is immutable';
    END IF;
    IF NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
      RAISE EXCEPTION 'Tenant boundary violation: brand_id is immutable';
    END IF;
  END IF;

  IF NEW.brand_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.brands
      WHERE id = NEW.brand_id AND organization_id = NEW.organization_id
    ) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: brand does not belong to organization';
    END IF;
  END IF;

  v_row := to_jsonb(NEW);

  IF (v_row ? 'article_id') AND (v_row->>'article_id') IS NOT NULL THEN
    v_article_id := (v_row->>'article_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.articles WHERE id = v_article_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: article_id does not belong to brand';
    END IF;
  END IF;

  IF (v_row ? 'opportunity_id') AND (v_row->>'opportunity_id') IS NOT NULL THEN
    v_opp_id := (v_row->>'opportunity_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.opportunities WHERE id = v_opp_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: opportunity_id does not belong to brand';
    END IF;
  END IF;

  IF (v_row ? 'keyword_set_id') AND (v_row->>'keyword_set_id') IS NOT NULL THEN
    v_kw_set_id := (v_row->>'keyword_set_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.keyword_sets WHERE id = v_kw_set_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: keyword_set_id does not belong to brand';
    END IF;
  END IF;

  IF (v_row ? 'website_page_id') AND (v_row->>'website_page_id') IS NOT NULL THEN
    v_page_id := (v_row->>'website_page_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.website_pages WHERE id = v_page_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: website_page_id does not belong to brand';
    END IF;
  END IF;

  IF (v_row ? 'rule_id') AND (v_row->>'rule_id') IS NOT NULL THEN
    v_rule_id := (v_row->>'rule_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.automation_rules WHERE id = v_rule_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: rule_id does not belong to brand';
    END IF;
  END IF;

  IF (v_row ? 'run_id') AND (v_row->>'run_id') IS NOT NULL THEN
    v_run_id := (v_row->>'run_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM public.workflow_runs WHERE id = v_run_id AND brand_id = NEW.brand_id) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: run_id does not belong to brand';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'website_pages',
    'idea_discovery_configs',
    'idea_feedback',
    'keyword_sets',
    'keyword_items',
    'content_outlines',
    'article_link_plans',
    'social_content_outputs',
    'google_oauth_connections',
    'gsc_daily_metrics',
    'ga4_daily_metrics',
    'growth_recommendations',
    'automation_rules',
    'workflow_runs',
    'workflow_steps',
    'content_generation_configs'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_v3_tenant_integrity ON public.%I;', tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_v3_tenant_integrity BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_v3_tenant_integrity();',
      tbl
    );
  END LOOP;
END;
$$;

-- ============================================================================
-- 6. APPROVAL PROTECTION & IMMUTABILITY FOR KEYWORD SETS & CONTENT OUTLINES
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_guard_approval_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Trusted RPCs set local flag `omnirank.allow_approval_transition = 'true'`
  IF current_setting('omnirank.allow_approval_transition', true) = 'true'
     OR current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'approved' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'Approval denied: records must be approved through the authorized approval RPC';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'approved' THEN
      RAISE EXCEPTION 'Immutability violation: approved records cannot be modified directly; create a new version';
    END IF;
    IF NEW.status = 'approved' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
      RAISE EXCEPTION 'Approval denied: direct status=approved mutation is forbidden; use approval RPC';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_prevent_delete_approved()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'approved' AND current_setting('role', true) != 'service_role' THEN
    RAISE EXCEPTION 'Immutability violation: approved records cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_keyword_sets_approval ON public.keyword_sets;
CREATE TRIGGER trg_guard_keyword_sets_approval
  BEFORE INSERT OR UPDATE ON public.keyword_sets
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_approval_columns();

DROP TRIGGER IF EXISTS trg_prevent_delete_approved_keyword_sets ON public.keyword_sets;
CREATE TRIGGER trg_prevent_delete_approved_keyword_sets
  BEFORE DELETE ON public.keyword_sets
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_delete_approved();

DROP TRIGGER IF EXISTS trg_guard_content_outlines_approval ON public.content_outlines;
CREATE TRIGGER trg_guard_content_outlines_approval
  BEFORE INSERT OR UPDATE ON public.content_outlines
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_approval_columns();

DROP TRIGGER IF EXISTS trg_prevent_delete_approved_outlines ON public.content_outlines;
CREATE TRIGGER trg_prevent_delete_approved_outlines
  BEFORE DELETE ON public.content_outlines
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_delete_approved();

-- Prevent mutating or deleting keyword_items belonging to an approved keyword_set
CREATE OR REPLACE FUNCTION public.fn_guard_approved_keyword_items()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_set_id UUID;
  v_status TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  v_set_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.keyword_set_id ELSE NEW.keyword_set_id END;
  SELECT status INTO v_status FROM public.keyword_sets WHERE id = v_set_id;
  IF v_status = 'approved' THEN
    RAISE EXCEPTION 'Immutability violation: cannot modify items of an approved keyword set';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_approved_keyword_items ON public.keyword_items;
CREATE TRIGGER trg_guard_approved_keyword_items
  BEFORE INSERT OR UPDATE OR DELETE ON public.keyword_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_approved_keyword_items();

-- ============================================================================
-- 7. DB-AUTHORITATIVE APPROVAL RPCs (Strategist / Reviewer / Org Admin ONLY)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.approve_keyword_set(p_keyword_set_id UUID)
RETURNS public.keyword_sets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller UUID;
  v_set    public.keyword_sets;
  v_primary_count INT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  SELECT * INTO v_set FROM public.keyword_sets WHERE id = p_keyword_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Keyword set not found';
  END IF;

  IF NOT (
    authz.has_brand_role(v_set.brand_id, ARRAY['strategist', 'reviewer'])
    OR authz.is_org_admin(v_set.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: only strategist, reviewer, or org admin may approve keyword sets';
  END IF;

  SELECT COUNT(*) INTO v_primary_count
  FROM public.keyword_items
  WHERE keyword_set_id = v_set.id AND selected = true AND keyword_role = 'primary';

  IF v_primary_count < 1 THEN
    RAISE EXCEPTION 'Validation error: keyword set must have at least one selected primary keyword before approval';
  END IF;

  PERFORM set_config('omnirank.allow_approval_transition', 'true', true);

  UPDATE public.keyword_sets
  SET status = 'approved',
      approved_by = v_caller,
      approved_at = NOW(),
      updated_at = NOW()
  WHERE id = v_set.id
  RETURNING * INTO v_set;

  RETURN v_set;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_keyword_set(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_keyword_set(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.approve_content_outline(p_outline_id UUID)
RETURNS public.content_outlines
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller  UUID;
  v_outline public.content_outlines;
  v_kw_status TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  SELECT * INTO v_outline FROM public.content_outlines WHERE id = p_outline_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Content outline not found';
  END IF;

  IF NOT (
    authz.has_brand_role(v_outline.brand_id, ARRAY['strategist', 'reviewer'])
    OR authz.is_org_admin(v_outline.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: only strategist, reviewer, or org admin may approve content outlines';
  END IF;

  IF jsonb_typeof(v_outline.sections) != 'array' OR jsonb_array_length(v_outline.sections) < 1 THEN
    RAISE EXCEPTION 'Validation error: content outline must contain at least one section before approval';
  END IF;

  IF v_outline.keyword_set_id IS NOT NULL THEN
    SELECT status INTO v_kw_status FROM public.keyword_sets WHERE id = v_outline.keyword_set_id;
    IF v_kw_status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'Validation error: linked keyword set must be approved before approving the outline';
    END IF;
  END IF;

  PERFORM set_config('omnirank.allow_approval_transition', 'true', true);

  UPDATE public.content_outlines
  SET status = 'approved',
      approved_by = v_caller,
      approved_at = NOW(),
      updated_at = NOW()
  WHERE id = v_outline.id
  RETURNING * INTO v_outline;

  RETURN v_outline;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_content_outline(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_content_outline(UUID) TO authenticated, service_role;

-- ============================================================================
-- 8. ATOMIC SUPABASE WORKFLOW WORKER CLAIM RPC (service_role only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.claim_next_workflow_run(p_worker_id TEXT)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.workflow_runs;
BEGIN
  SELECT * INTO v_run
  FROM public.workflow_runs
  WHERE status = 'queued'
    AND (next_retry_at IS NULL OR next_retry_at <= NOW())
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

REVOKE ALL ON FUNCTION public.claim_next_workflow_run(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_workflow_run(TEXT) TO service_role;
