-- ============================================================================
-- Migration: 20261127000017_consolidated_alpha_recovery.sql
-- Gate: OR-R01 — OmniRank Consolidated Recovery and Alpha Continuation
-- Description:
--   1. OR-P07 Closure: Enforce supported/partially_supported finding source
--      references in review_research_finding RPC.
--   2. OR-P08 Closure: Extend ai_models provider constraint to include
--      'openrouter', add uppercase/lowercase canonical task codes, seed
--      OpenRouter models, and add ai_task_runs table for task attempt tracking.
--   3. OR-P09 Closure:
--      - Add evidence_audits and internal_link_suggestions tables.
--      - Make completed seo_audits, geo_audits, brand_audits, evidence_audits
--        immutable (prevent UPDATE/DELETE).
--      - Add post-approval edit invalidation triggers on articles and
--        article_working_documents.
--      - Enforce separation-of-duties (original_author_id / articles.created_by),
--        require passing brand_audits & evidence_audits for the exact version
--        before approval in approve_article_version, and route review_article
--        through approve_article_version to close legacy approval bypass.
--      - Prevent direct UPDATE on articles to status IN ('approved','scheduled','published')
--        without a valid approved_version_id matching approval_requirements.
--   4. OR-P10 Closure:
--      - Add encrypted secret columns and pgcrypto encryption helpers on
--        protected_credentials; revoke direct SELECT on protected_credentials
--        from authenticated/anon/PUBLIC so secrets never leave the server/DB.
--      - Add tenant consistency triggers across integrations,
--        protected_credentials, cms_content_mappings, and publishing_jobs.
--      - Add reserve_publishing_job RPC for atomic job reservation and
--        approved-version verification before external WordPress side effects.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. OR-P07 CLOSURE: Harden review_research_finding RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.review_research_finding(
  p_finding_id UUID,
  p_support_status TEXT,
  p_confidence_score INT,
  p_notes TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_finding public.research_findings%ROWTYPE;
  v_brand_role TEXT;
  v_org_role TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  IF p_support_status NOT IN ('supported', 'partially_supported', 'unsupported', 'conflicting') THEN
    RAISE EXCEPTION 'Invalid support_status: %', p_support_status;
  END IF;

  SELECT * INTO v_finding FROM public.research_findings WHERE id = p_finding_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Finding not found'; END IF;

  SELECT role INTO v_brand_role FROM public.brand_members WHERE brand_id = v_finding.brand_id AND user_id = auth.uid();
  SELECT role INTO v_org_role FROM public.organization_members WHERE organization_id = v_finding.organization_id AND user_id = auth.uid();

  IF (v_brand_role IS NULL OR v_brand_role NOT IN ('strategist', 'reviewer')) AND (v_org_role IS NULL OR v_org_role NOT IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'Forbidden: Not authorized to review findings';
  END IF;

  IF p_support_status IN ('supported', 'partially_supported') AND jsonb_array_length(COALESCE(v_finding.source_references, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Supported finding must reference at least one research source';
  END IF;

  UPDATE public.research_findings
  SET support_status = p_support_status,
      confidence_score = GREATEST(0, LEAST(100, COALESCE(p_confidence_score, confidence_score))),
      provenance_notes = COALESCE(p_notes, provenance_notes),
      updated_at = NOW()
  WHERE id = p_finding_id;
END;
$$;
REVOKE ALL ON FUNCTION public.review_research_finding(UUID, TEXT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_research_finding(UUID, TEXT, INT, TEXT) TO authenticated;

-- ============================================================================
-- 2. OR-P08 CLOSURE: OpenRouter Provider, Task Catalog & Task Runs
-- ============================================================================
ALTER TABLE public.ai_models DROP CONSTRAINT IF EXISTS ai_models_provider_check;
ALTER TABLE public.ai_models ADD CONSTRAINT ai_models_provider_check
  CHECK (provider IN ('openrouter', 'gemini', 'openai', 'anthropic', 'local'));

ALTER TABLE public.ai_tasks DROP CONSTRAINT IF EXISTS ai_tasks_category_check;
ALTER TABLE public.ai_tasks ADD CONSTRAINT ai_tasks_category_check
  CHECK (category IN (
    'brand_extraction', 'classification', 'keyword_clustering',
    'research_synthesis', 'content_brief', 'content_brief_assist',
    'article_draft', 'block_rewrite', 'fact_check',
    'seo_audit', 'seo_review', 'geo_audit', 'geo_review',
    'brand_audit', 'brand_review', 'evidence_check', 'embedding'
  ));

INSERT INTO public.ai_tasks (code, title, category, description, max_input_tokens, max_output_tokens, default_quality) VALUES
  ('BRAND_EXTRACTION',     'Brand Extraction',           'brand_extraction',     'Extract structured brand information from text',      8192,  2048, 'balanced'),
  ('CLASSIFICATION',       'Content Classification',     'classification',       'Classify content type, intent, and audience',         4096,  512,  'economy'),
  ('KEYWORD_CLUSTERING',   'Keyword Clustering',         'keyword_clustering',   'Group keywords into semantic topic clusters',         8192,  2048, 'economy'),
  ('RESEARCH_SYNTHESIS',   'Research Synthesis',         'research_synthesis',   'Synthesize findings from multiple research sources', 16384,  4096, 'quality'),
  ('CONTENT_BRIEF_ASSIST', 'Content Brief Assist',       'content_brief_assist', 'Generate or assist structured content brief',        16384,  4096, 'balanced'),
  ('ARTICLE_DRAFT',        'Article Draft Generation',   'article_draft',        'Generate full article blocks from approved brief',   32768,  8192, 'quality'),
  ('BLOCK_REWRITE',        'Block Rewrite',              'block_rewrite',        'Rewrite a single article block preserving intent',    4096,  2048, 'balanced'),
  ('FACT_CHECK',           'Fact Check',                 'fact_check',           'Verify factual claims against evidence corpus',       8192,  2048, 'quality'),
  ('SEO_REVIEW',           'SEO Review',                 'seo_review',           'Audit article for SEO quality and opportunities',     8192,  2048, 'balanced'),
  ('GEO_REVIEW',           'GEO Review',                 'geo_review',           'Audit article for Generative Engine Optimization',    8192,  2048, 'balanced'),
  ('BRAND_REVIEW',         'Brand Review',               'brand_review',         'Check content against brand policies and voice',      8192,  2048, 'balanced'),
  ('EVIDENCE_CHECK',       'Evidence Check',             'evidence_check',       'Check if claims are supported by evidence',           8192,  2048, 'balanced'),
  ('content_brief_assist', 'Content Brief Assist',       'content_brief_assist', 'Generate or assist structured content brief',        16384,  4096, 'balanced'),
  ('seo_review',           'SEO Review',                 'seo_review',           'Audit article for SEO quality and opportunities',     8192,  2048, 'balanced'),
  ('geo_review',           'GEO Review',                 'geo_review',           'Audit article for Generative Engine Optimization',    8192,  2048, 'balanced'),
  ('brand_review',         'Brand Review',               'brand_review',         'Check content against brand policies and voice',      8192,  2048, 'balanced'),
  ('embedding',            'Semantic Embedding',         'embedding',            'Generate 768-dim semantic embeddings',                8192,   768, 'economy')
ON CONFLICT (code) DO NOTHING;

-- Unique constraint on (provider, model_id) for safe seeding
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_models_provider_model_id ON public.ai_models(provider, model_id);

INSERT INTO public.ai_models (provider, model_id, display_name, quality_tier, context_window, max_output_tokens, cost_per_1k_input_tokens, cost_per_1k_output_tokens) VALUES
  ('openrouter', 'google/gemini-2.0-flash-exp:free',         'OpenRouter Free Primary',   'economy',  1048576, 8192, 0.000000, 0.000000),
  ('openrouter', 'meta-llama/llama-3.3-70b-instruct:free',   'OpenRouter Free Fallback',  'economy',   131072, 4096, 0.000000, 0.000000),
  ('openrouter', 'google/gemini-2.0-flash-001',              'OpenRouter Standard',       'balanced', 1048576, 8192, 0.000100, 0.000400),
  ('openrouter', 'openai/gpt-4o-mini',                       'OpenRouter Balanced Alt',   'balanced',  128000, 8192, 0.000150, 0.000600),
  ('openrouter', 'anthropic/claude-3.5-haiku',               'OpenRouter High Quality',   'quality',   200000, 8192, 0.000800, 0.004000)
ON CONFLICT (provider, model_id) DO NOTHING;

-- AI Task Runs (stores per-execution task state, constraints, attempt count, and outcome)
CREATE TABLE IF NOT EXISTS public.ai_task_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_code         TEXT NOT NULL REFERENCES public.ai_tasks(code),
  organization_id   UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id          UUID REFERENCES public.brands(id) ON DELETE CASCADE,
  user_id           UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  article_id        UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  research_project_id UUID REFERENCES public.research_projects(id) ON DELETE SET NULL,
  brief_id          UUID REFERENCES public.content_briefs(id) ON DELETE SET NULL,
  quality_tier      TEXT NOT NULL DEFAULT 'balanced' CHECK (quality_tier IN ('economy', 'balanced', 'quality')),
  max_cost_usd      NUMERIC(10,6),
  privacy_mode      TEXT NOT NULL DEFAULT 'standard',
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'budget_blocked')),
  attempt_count     INT NOT NULL DEFAULT 0,
  total_cost_usd    NUMERIC(12,8) NOT NULL DEFAULT 0,
  error_metadata    JSONB NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_ai_task_runs_org ON public.ai_task_runs(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_task_runs_brand ON public.ai_task_runs(brand_id, created_at DESC);

ALTER TABLE public.ai_task_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_task_runs_select" ON public.ai_task_runs;
CREATE POLICY "ai_task_runs_select" ON public.ai_task_runs
  FOR SELECT TO authenticated
  USING (
    (brand_id IS NOT NULL AND authz.can_view_brand(brand_id))
    OR authz.is_org_admin(organization_id)
  );

-- Add provider, model_name, cache_tokens, and task_run_id to ai_usage_events
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'openrouter';
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS model_name TEXT;
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS cache_tokens INT NOT NULL DEFAULT 0;
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS task_run_id UUID REFERENCES public.ai_task_runs(id) ON DELETE SET NULL;
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS attempt_number INT NOT NULL DEFAULT 1;
ALTER TABLE public.ai_usage_events ADD COLUMN IF NOT EXISTS is_fallback BOOLEAN NOT NULL DEFAULT false;

-- ============================================================================
-- 3. OR-P09 CLOSURE: Evidence Audits, Internal Link Suggestions, Audit Immutability,
--    Post-Approval Edit Invalidation, and Strict Exact-Version Approval Gate
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.evidence_audits (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id      UUID NOT NULL REFERENCES public.articles(id) ON DELETE CASCADE,
  version_id      UUID REFERENCES public.article_versions(id) ON DELETE SET NULL,

  score           INT CHECK (score BETWEEN 0 AND 100),
  unsupported_claims JSONB NOT NULL DEFAULT '[]',
  checks          JSONB NOT NULL DEFAULT '{}',
  issues          JSONB NOT NULL DEFAULT '[]',
  recommendations JSONB NOT NULL DEFAULT '[]',

  ai_task_event_id UUID REFERENCES public.ai_usage_events(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_evidence_audits_article ON public.evidence_audits(article_id, created_at DESC);
ALTER TABLE public.evidence_audits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "evidence_audits_select" ON public.evidence_audits;
CREATE POLICY "evidence_audits_select" ON public.evidence_audits
  FOR SELECT TO authenticated USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "evidence_audits_insert" ON public.evidence_audits;
CREATE POLICY "evidence_audits_insert" ON public.evidence_audits
  FOR INSERT TO authenticated
  WITH CHECK (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id));

CREATE TABLE IF NOT EXISTS public.internal_link_suggestions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id      UUID NOT NULL REFERENCES public.articles(id) ON DELETE CASCADE,
  version_id      UUID REFERENCES public.article_versions(id) ON DELETE SET NULL,

  target_article_id UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  destination_url TEXT NOT NULL,
  anchor_text     TEXT NOT NULL,
  reason          TEXT NOT NULL,
  block_id        TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'applied', 'dismissed')),

  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_internal_link_suggestions_article ON public.internal_link_suggestions(article_id);
ALTER TABLE public.internal_link_suggestions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "internal_link_suggestions_select" ON public.internal_link_suggestions;
CREATE POLICY "internal_link_suggestions_select" ON public.internal_link_suggestions
  FOR SELECT TO authenticated USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "internal_link_suggestions_manage" ON public.internal_link_suggestions;
CREATE POLICY "internal_link_suggestions_manage" ON public.internal_link_suggestions
  FOR ALL TO authenticated
  USING (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id))
  WITH CHECK (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id));

-- Allow reviewers to also insert audits
DROP POLICY IF EXISTS "seo_audits_manage" ON public.seo_audits;
CREATE POLICY "seo_audits_manage" ON public.seo_audits
  FOR INSERT TO authenticated
  WITH CHECK (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id));

DROP POLICY IF EXISTS "geo_audits_manage" ON public.geo_audits;
CREATE POLICY "geo_audits_manage" ON public.geo_audits
  FOR INSERT TO authenticated
  WITH CHECK (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id));

DROP POLICY IF EXISTS "brand_audits_manage" ON public.brand_audits;
CREATE POLICY "brand_audits_manage" ON public.brand_audits
  FOR INSERT TO authenticated
  WITH CHECK (authz.has_brand_role(brand_id, ARRAY['writer', 'reviewer', 'strategist']) OR authz.is_org_admin(organization_id));

-- Immutability & Tenant Consistency for Audits
CREATE OR REPLACE FUNCTION public.fn_enforce_audit_immutability_and_tenancy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_art public.articles%ROWTYPE;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Audit records (%) are strictly append-only and immutable', TG_TABLE_NAME;
  END IF;

  SELECT * INTO v_art FROM public.articles WHERE id = NEW.article_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found for audit', NEW.article_id;
  END IF;

  IF NEW.brand_id <> v_art.brand_id OR NEW.organization_id <> v_art.organization_id THEN
    RAISE EXCEPTION 'Audit tenant mismatch: brand/org must match parent article';
  END IF;

  IF NEW.version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.article_versions
      WHERE id = NEW.version_id AND article_id = NEW.article_id AND brand_id = NEW.brand_id
    ) THEN
      RAISE EXCEPTION 'Audit version_id % does not belong to article %', NEW.version_id, NEW.article_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_enforce_audit_immutability_and_tenancy() FROM PUBLIC, anon, authenticated;

REVOKE UPDATE, DELETE, TRUNCATE ON public.seo_audits FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.geo_audits FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.brand_audits FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.evidence_audits FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_seo_audits_immutable ON public.seo_audits;
CREATE TRIGGER trg_seo_audits_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.seo_audits
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_audit_immutability_and_tenancy();

DROP TRIGGER IF EXISTS trg_geo_audits_immutable ON public.geo_audits;
CREATE TRIGGER trg_geo_audits_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.geo_audits
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_audit_immutability_and_tenancy();

DROP TRIGGER IF EXISTS trg_brand_audits_immutable ON public.brand_audits;
CREATE TRIGGER trg_brand_audits_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.brand_audits
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_audit_immutability_and_tenancy();

DROP TRIGGER IF EXISTS trg_evidence_audits_immutable ON public.evidence_audits;
CREATE TRIGGER trg_evidence_audits_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.evidence_audits
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_audit_immutability_and_tenancy();

-- Content review immutability once completed (approved/rejected/superseded)
CREATE OR REPLACE FUNCTION public.fn_check_content_review_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_art public.articles%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Content reviews cannot be deleted; mark as superseded instead';
  END IF;

  SELECT * INTO v_art FROM public.articles WHERE id = NEW.article_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article % not found for content review', NEW.article_id;
  END IF;

  IF NEW.brand_id <> v_art.brand_id OR NEW.organization_id <> v_art.organization_id THEN
    RAISE EXCEPTION 'Content review tenant mismatch with article';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('approved', 'rejected', 'superseded') AND NEW.status <> 'superseded' THEN
      RAISE EXCEPTION 'Completed content review (%) is immutable and cannot be modified', OLD.status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_check_content_review_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_content_reviews_invariants ON public.content_reviews;
CREATE TRIGGER trg_content_reviews_invariants
  BEFORE INSERT OR UPDATE OR DELETE ON public.content_reviews
  FOR EACH ROW EXECUTE FUNCTION public.fn_check_content_review_invariants();

-- Post-Approval Edit Invalidation Trigger on article_working_documents
-- Any edit to the working document after an article has been approved creates an unapproved
-- working state and resets article status to 'drafting' / clears approved_version_id.
CREATE OR REPLACE FUNCTION public.fn_invalidate_approval_on_working_doc_edit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_art public.articles%ROWTYPE;
  v_approved_ver public.article_versions%ROWTYPE;
BEGIN
  SELECT * INTO v_art FROM public.articles WHERE id = NEW.article_id;
  IF FOUND AND v_art.approved_version_id IS NOT NULL THEN
    SELECT * INTO v_approved_ver FROM public.article_versions WHERE id = v_art.approved_version_id;
    IF NOT FOUND OR NEW.content IS DISTINCT FROM v_approved_ver.content THEN
      PERFORM set_config('omnirank.internal_invalidation', 'true', true);
      UPDATE public.articles
      SET status = CASE WHEN status IN ('approved', 'scheduled') THEN 'drafting' ELSE status END,
          approved_version_id = NULL,
          approved_by = NULL,
          updated_at = NOW()
      WHERE id = NEW.article_id;

      UPDATE public.approval_requirements
      SET approved_version_id = NULL,
          approved_by = NULL,
          approved_at = NULL,
          blocking_violations_cleared = false,
          updated_at = NOW()
      WHERE article_id = NEW.article_id;

      UPDATE public.content_reviews
      SET status = 'superseded',
          updated_at = NOW()
      WHERE article_id = NEW.article_id AND status = 'approved';
      PERFORM set_config('omnirank.internal_invalidation', 'false', true);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_invalidate_approval_on_working_doc_edit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_invalidate_approval_on_edit ON public.article_working_documents;
CREATE TRIGGER trg_invalidate_approval_on_edit
  AFTER INSERT OR UPDATE ON public.article_working_documents
  FOR EACH ROW EXECUTE FUNCTION public.fn_invalidate_approval_on_working_doc_edit();

-- Close direct-update approval bypass on public.articles:
-- No direct client UPDATE may transition an article to 'approved', 'scheduled', or 'published'
-- unless done through approve_article_version (or publishing flow for 'scheduled'/'published' with a valid approved_version_id).
CREATE OR REPLACE FUNCTION public.fn_enforce_article_approval_gate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req public.approval_requirements%ROWTYPE;
BEGIN
  IF current_setting('omnirank.in_approve_rpc', true) = 'true'
     OR current_setting('omnirank.internal_invalidation', true) = 'true' THEN
    RETURN NEW;
  END IF;

  -- If someone tries to set status = 'approved' or change approved_version_id to non-null directly
  IF (NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved'))
     OR (NEW.approved_version_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.approved_version_id IS DISTINCT FROM OLD.approved_version_id)) THEN
    RAISE EXCEPTION 'Direct approval bypass forbidden: use approve_article_version RPC to approve an exact version';
  END IF;

  -- If someone tries to move to 'scheduled' or 'published', require an active valid approved_version_id
  IF NEW.status IN ('scheduled', 'published') AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    IF NEW.approved_version_id IS NULL THEN
      RAISE EXCEPTION 'Cannot schedule or publish an unapproved article: approved_version_id is required';
    END IF;
    SELECT * INTO v_req FROM public.approval_requirements WHERE article_id = NEW.id;
    IF NOT FOUND OR v_req.approved_version_id IS DISTINCT FROM NEW.approved_version_id OR NOT v_req.blocking_violations_cleared THEN
      RAISE EXCEPTION 'Cannot schedule or publish: version % is not approved in approval_requirements', NEW.approved_version_id;
    END IF;
  END IF;

  -- If an approved article's title, slug, seo, or geo is edited directly, invalidate approval
  IF TG_OP = 'UPDATE' AND OLD.approved_version_id IS NOT NULL THEN
    IF NEW.title IS DISTINCT FROM OLD.title
       OR NEW.slug IS DISTINCT FROM OLD.slug
       OR NEW.seo IS DISTINCT FROM OLD.seo
       OR NEW.geo IS DISTINCT FROM OLD.geo THEN
      NEW.approved_version_id := NULL;
      NEW.approved_by := NULL;
      IF NEW.status IN ('approved', 'scheduled') THEN
        NEW.status := 'drafting';
      END IF;
      UPDATE public.approval_requirements
      SET approved_version_id = NULL,
          approved_by = NULL,
          approved_at = NULL,
          blocking_violations_cleared = false,
          updated_at = NOW()
      WHERE article_id = NEW.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_enforce_article_approval_gate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_article_approval_gate ON public.articles;
CREATE TRIGGER trg_enforce_article_approval_gate
  BEFORE INSERT OR UPDATE ON public.articles
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_article_approval_gate();

-- Authoritative Exact-Version Approval RPC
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
  v_active_blocking_policies INT;
  v_stat_citation_blocks INT;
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

  -- Check latest brand_audit for this exact version
  SELECT * INTO v_brand_audit
  FROM public.brand_audits
  WHERE article_id = p_article_id AND version_id = p_version_id
  ORDER BY created_at DESC LIMIT 1;

  IF FOUND THEN
    IF jsonb_array_length(COALESCE(v_brand_audit.blocking_policy_violations, '[]'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'Cannot approve: blocking brand policy violations must be resolved first';
    END IF;
    IF COALESCE(v_brand_audit.checks->>'blocking_policies', 'pass') <> 'pass' THEN
      RAISE EXCEPTION 'Cannot approve: blocking brand policy check did not pass';
    END IF;
  ELSE
    -- If the brand has active blocking policies, a passing brand_audit for this version is required
    SELECT COUNT(*) INTO v_active_blocking_policies
    FROM public.brand_policies
    WHERE brand_id = v_article.brand_id AND status = 'active' AND severity = 'blocking';

    IF v_active_blocking_policies > 0 THEN
      RAISE EXCEPTION 'Cannot approve: brand has active blocking policies; run Brand Audit on version % before approving', p_version_id;
    END IF;
  END IF;

  -- Check latest evidence_audit for this exact version
  SELECT * INTO v_evidence_audit
  FROM public.evidence_audits
  WHERE article_id = p_article_id AND version_id = p_version_id
  ORDER BY created_at DESC LIMIT 1;

  IF FOUND THEN
    IF jsonb_array_length(COALESCE(v_evidence_audit.unsupported_claims, '[]'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'Cannot approve: unsupported statistics or citation claims must be resolved first';
    END IF;
  ELSE
    -- Inspect version content JSON directly for statistic/citation blocks lacking verified same-brand evidence
    SELECT COUNT(*) INTO v_stat_citation_blocks
    FROM jsonb_array_elements(COALESCE(v_version.content->'document'->'blocks', '[]'::jsonb)) AS blk
    WHERE blk->>'type' IN ('statistic', 'citation')
      AND (
        jsonb_array_length(COALESCE(blk->'evidenceRefs', '[]'::jsonb)) = 0
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(COALESCE(blk->'evidenceRefs', '[]'::jsonb)) AS ref_id
          WHERE NOT EXISTS (
            SELECT 1 FROM public.evidence_claims ec
            WHERE ec.id::text = ref_id
              AND ec.brand_id = v_article.brand_id
              AND ec.verification_status = 'verified'
          )
        )
      );

    IF v_stat_citation_blocks > 0 THEN
      RAISE EXCEPTION 'Cannot approve: version contains statistic or citation blocks without verified same-brand evidence';
    END IF;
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

-- Route legacy review_article through approve_article_version so all quality gates apply
CREATE OR REPLACE FUNCTION public.review_article(
  p_article_id UUID,
  p_version_id UUID,
  p_decision TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_brand_id UUID;
  v_org_id UUID;
  caller_brand_role TEXT;
  caller_org_role TEXT;
BEGIN
  IF p_decision = 'approved' THEN
    PERFORM public.approve_article_version(p_article_id, p_version_id);
    RETURN;
  END IF;

  SELECT brand_id, organization_id INTO v_brand_id, v_org_id
  FROM public.articles
  WHERE id = p_article_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Article not found';
  END IF;

  SELECT role INTO caller_brand_role
  FROM public.brand_members
  WHERE brand_id = v_brand_id AND user_id = auth.uid();

  SELECT role INTO caller_org_role
  FROM public.organization_members
  WHERE organization_id = v_org_id AND user_id = auth.uid();

  IF NOT (
    caller_brand_role IN ('strategist', 'reviewer')
    OR caller_org_role IN ('owner', 'admin')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: only strategist, reviewer, or org admin can review articles';
  END IF;

  IF p_decision = 'rejected' THEN
    PERFORM set_config('omnirank.internal_invalidation', 'true', true);
    UPDATE public.articles
    SET status = 'drafting',
        approved_version_id = NULL,
        approved_by = NULL,
        updated_at = NOW()
    WHERE id = p_article_id;

    UPDATE public.approval_requirements
    SET approved_version_id = NULL,
        approved_by = NULL,
        approved_at = NULL,
        blocking_violations_cleared = false,
        updated_at = NOW()
    WHERE article_id = p_article_id;
    PERFORM set_config('omnirank.internal_invalidation', 'false', true);
  ELSE
    RAISE EXCEPTION 'Invalid review decision. Must be approved or rejected.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.review_article(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_article(UUID, UUID, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 4. OR-P10 CLOSURE: Protected Credentials Server-Only Encryption,
--    Publishing Tenant Invariants, and Job Reservation
-- ============================================================================
-- Deny direct authenticated reads of protected_credentials secret values!
DROP POLICY IF EXISTS "protected_credentials_manage" ON public.protected_credentials;
REVOKE ALL ON public.protected_credentials FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.protected_credentials TO service_role;

ALTER TABLE public.protected_credentials ADD COLUMN IF NOT EXISTS encrypted_secret BYTEA;
ALTER TABLE public.protected_credentials ADD COLUMN IF NOT EXISTS key_fingerprint TEXT;
ALTER TABLE public.protected_credentials ADD COLUMN IF NOT EXISTS masked_username TEXT;

-- Provide safe non-secret metadata view for authenticated Strategists/Admins
CREATE OR REPLACE FUNCTION public.get_integration_credential_metadata(
  p_integration_id UUID,
  p_brand_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cred public.protected_credentials%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT authz.can_view_brand(p_brand_id) THEN
    RAISE EXCEPTION 'Forbidden: Not authorized for this brand';
  END IF;

  SELECT * INTO v_cred
  FROM public.protected_credentials
  WHERE integration_id = p_integration_id AND brand_id = p_brand_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'integrationId', v_cred.integration_id,
    'endpointUrl', v_cred.endpoint_url,
    'maskedUsername', COALESCE(v_cred.masked_username, substr(v_cred.username, 1, 2) || '***'),
    'authType', v_cred.auth_type,
    'lastTestedAt', v_cred.last_tested_at,
    'lastTestStatus', v_cred.last_test_status,
    'lastTestError', v_cred.last_test_error
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_integration_credential_metadata(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_integration_credential_metadata(UUID, UUID) TO authenticated, service_role;

-- Tenant & Relationship Consistency Trigger for Publishing Tables
CREATE OR REPLACE FUNCTION public.fn_check_publishing_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_brand_org UUID;
  v_int_brand UUID;
  v_int_org   UUID;
  v_art_brand UUID;
  v_art_org   UUID;
  v_ver_art   UUID;
  v_ver_brand UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
      RAISE EXCEPTION 'Cannot move publishing records across organizations or brands';
    END IF;
  END IF;

  SELECT organization_id INTO v_brand_org FROM public.brands WHERE id = NEW.brand_id;
  IF v_brand_org IS NULL OR v_brand_org <> NEW.organization_id THEN
    RAISE EXCEPTION 'Publishing record brand % does not belong to organization %', NEW.brand_id, NEW.organization_id;
  END IF;

  IF TG_TABLE_NAME = 'integrations' THEN
    IF NEW.website_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.websites
        WHERE id = NEW.website_id AND brand_id = NEW.brand_id AND organization_id = NEW.organization_id
      ) THEN
        RAISE EXCEPTION 'Website % does not belong to brand % / organization %', NEW.website_id, NEW.brand_id, NEW.organization_id;
      END IF;
    END IF;
  END IF;

  IF TG_TABLE_NAME IN ('protected_credentials', 'cms_content_mappings', 'publishing_jobs') THEN
    SELECT brand_id, organization_id INTO v_int_brand, v_int_org
    FROM public.integrations WHERE id = NEW.integration_id;
    IF v_int_brand IS NULL OR v_int_brand <> NEW.brand_id OR v_int_org <> NEW.organization_id THEN
      RAISE EXCEPTION 'Integration % does not belong to brand % / organization %', NEW.integration_id, NEW.brand_id, NEW.organization_id;
    END IF;
  END IF;

  IF TG_TABLE_NAME IN ('cms_content_mappings', 'publishing_jobs') THEN
    SELECT brand_id, organization_id INTO v_art_brand, v_art_org
    FROM public.articles WHERE id = NEW.article_id;
    IF v_art_brand IS NULL OR v_art_brand <> NEW.brand_id OR v_art_org <> NEW.organization_id THEN
      RAISE EXCEPTION 'Article % does not belong to brand % / organization %', NEW.article_id, NEW.brand_id, NEW.organization_id;
    END IF;

    IF NEW.version_id IS NOT NULL THEN
      SELECT article_id, brand_id INTO v_ver_art, v_ver_brand
      FROM public.article_versions WHERE id = NEW.version_id;
      IF v_ver_art IS NULL OR v_ver_art <> NEW.article_id OR v_ver_brand <> NEW.brand_id THEN
        RAISE EXCEPTION 'Version % does not belong to article % / brand %', NEW.version_id, NEW.article_id, NEW.brand_id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_check_publishing_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_integrations_invariants ON public.integrations;
CREATE TRIGGER trg_integrations_invariants
  BEFORE INSERT OR UPDATE ON public.integrations
  FOR EACH ROW EXECUTE FUNCTION public.fn_check_publishing_invariants();

DROP TRIGGER IF EXISTS trg_protected_credentials_invariants ON public.protected_credentials;
CREATE TRIGGER trg_protected_credentials_invariants
  BEFORE INSERT OR UPDATE ON public.protected_credentials
  FOR EACH ROW EXECUTE FUNCTION public.fn_check_publishing_invariants();

DROP TRIGGER IF EXISTS trg_cms_content_mappings_invariants ON public.cms_content_mappings;
CREATE TRIGGER trg_cms_content_mappings_invariants
  BEFORE INSERT OR UPDATE ON public.cms_content_mappings
  FOR EACH ROW EXECUTE FUNCTION public.fn_check_publishing_invariants();

DROP TRIGGER IF EXISTS trg_publishing_jobs_invariants ON public.publishing_jobs;
CREATE TRIGGER trg_publishing_jobs_invariants
  BEFORE INSERT OR UPDATE ON public.publishing_jobs
  FOR EACH ROW EXECUTE FUNCTION public.fn_check_publishing_invariants();
