-- ============================================================================
-- Migration: 20261228000028_rev7_agent_contracts_and_artifacts.sql
-- Task: OR-R7-02 — Stable Tenant/Brand/Content/Run/Version IDs & 24-Agent
--       Typed Artifact Contracts (Rev.7 Master Architecture pp. 9–12 &
--       ALLIN-ECO-ARCH-001 v1.0 §5, §8, §9, §15)
--
-- Scope (Strictly Additive, 100% Old-Record Compatible):
--   1. Adds nullable/defaulted Rev.7 lineage & lifecycle columns to
--      public.workflow_runs and public.workflow_steps without altering existing
--      status check constraints, RLS WITH CHECK invariants, or RPC signatures.
--   2. Creates public.agent_artifacts for immutable, versioned, tenant/brand/
--      run/content/version-scoped structured artifacts across all 24 canonical
--      English-only agent roles.
--   3. Enforces cross-tenant, cross-brand, cross-run, cross-content, and
--      cross-version fail-closed integrity triggers plus full RLS.
--
-- Non-Destructive Rollback Plan (if ever required before dependent rows exist):
--   DROP TRIGGER IF EXISTS trg_rev7_workflow_steps_lineage ON public.workflow_steps;
--   DROP TRIGGER IF EXISTS trg_rev7_workflow_runs_lineage ON public.workflow_runs;
--   ALTER TABLE public.workflow_steps
--     DROP CONSTRAINT IF EXISTS workflow_steps_output_artifact_id_fkey,
--     DROP COLUMN IF EXISTS output_artifact_id,
--     DROP COLUMN IF EXISTS input_artifact_ids,
--     DROP COLUMN IF EXISTS agent_role,
--     DROP COLUMN IF EXISTS schema_version;
--   DROP TABLE IF EXISTS public.agent_artifacts;
--   ALTER TABLE public.workflow_runs
--     DROP COLUMN IF EXISTS content_id,
--     DROP COLUMN IF EXISTS target_version_id,
--     DROP COLUMN IF EXISTS lifecycle_stage,
--     DROP COLUMN IF EXISTS policy_version,
--     DROP COLUMN IF EXISTS schema_version;
--   DROP FUNCTION IF EXISTS public.fn_enforce_rev7_lineage_integrity();
-- ============================================================================

-- 1. Additive lineage & lifecycle columns on public.workflow_runs
ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS content_id UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS target_version_id UUID REFERENCES public.article_versions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lifecycle_stage TEXT,
  ADD COLUMN IF NOT EXISTS policy_version TEXT,
  ADD COLUMN IF NOT EXISTS schema_version TEXT NOT NULL DEFAULT '1.0';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_runs_lifecycle_stage_check'
      AND conrelid = 'public.workflow_runs'::regclass
  ) THEN
    ALTER TABLE public.workflow_runs
      ADD CONSTRAINT workflow_runs_lifecycle_stage_check
      CHECK (
        lifecycle_stage IS NULL OR lifecycle_stage IN (
          'queued',
          'running',
          'needs_review',
          'approved',
          'publishing',
          'verified',
          'measuring',
          'failed',
          'retrying',
          'cancelled'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_runs_schema_version_nonempty_check'
      AND conrelid = 'public.workflow_runs'::regclass
  ) THEN
    ALTER TABLE public.workflow_runs
      ADD CONSTRAINT workflow_runs_schema_version_nonempty_check
      CHECK (length(btrim(schema_version)) > 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_brand_content
  ON public.workflow_runs(brand_id, content_id)
  WHERE content_id IS NOT NULL;

-- 2. Canonical typed artifact table for the 24 Rev.7 agent roles
CREATE TABLE IF NOT EXISTS public.agent_artifacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  run_id UUID REFERENCES public.workflow_runs(id) ON DELETE CASCADE,
  content_id UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  content_version_id UUID REFERENCES public.article_versions(id) ON DELETE SET NULL,
  parent_artifact_id UUID REFERENCES public.agent_artifacts(id) ON DELETE SET NULL,
  stage TEXT NOT NULL DEFAULT 'running' CHECK (
    stage IN (
      'queued',
      'running',
      'needs_review',
      'approved',
      'publishing',
      'verified',
      'measuring',
      'failed',
      'retrying',
      'cancelled'
    )
  ),
  agent_role TEXT NOT NULL CHECK (
    agent_role IN (
      'pilot',
      'omnirouter',
      'brand_atlas',
      'radar',
      'policy_watch',
      'audience',
      'strategist',
      'keyword_finder',
      'source_scout',
      'researcher',
      'linker',
      'writer',
      'image_maker',
      'video_maker',
      'data_analyst',
      'diagram_maker',
      'commerce',
      'inspector',
      'judge',
      'publisher',
      'outreach',
      'revenue',
      'growth',
      'coach'
    )
  ),
  artifact_type TEXT NOT NULL CHECK (
    artifact_type IN (
      'WorkflowRunEvent',
      'ModelRouteReceipt',
      'BrandPack',
      'OpportunityPack',
      'PolicyPack',
      'AudiencePack',
      'StrategyPack',
      'ContentBrief',
      'KeywordPack',
      'SourcePack',
      'ResearchPack',
      'LinkPlan',
      'DraftVersion',
      'AssetPlan',
      'VideoVersion',
      'Dataset',
      'DiagramSpec',
      'RevenuePlan',
      'AuditReport',
      'JudgeDecision',
      'Scorecard',
      'ApprovalReceipt',
      'PublicationReceipt',
      'CampaignLeadEvent',
      'RevenuePack',
      'PerformancePack',
      'CoachEvaluation'
    )
  ),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (
    status IN ('completed', 'needs_review', 'blocked', 'failed')
  ),
  version INTEGER NOT NULL CHECK (version >= 1),
  schema_version TEXT NOT NULL CHECK (length(btrim(schema_version)) > 0),
  policy_version TEXT CHECK (policy_version IS NULL OR length(btrim(policy_version)) > 0),
  input_artifact_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload JSONB NOT NULL,
  provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_receipt JSONB,
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(btrim(idempotency_key)) > 0),
  actor_type TEXT NOT NULL DEFAULT 'ai_agent' CHECK (
    actor_type IN ('human', 'system_workflow', 'integration', 'ai_agent')
  ),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Exact-version gate: content version cannot exist without its parent content_id
  CONSTRAINT agent_artifacts_version_requires_content_check CHECK (
    content_version_id IS NULL OR content_id IS NOT NULL
  ),
  -- Review, approval, and publication artifacts MUST bind to exact content + version + policy versions
  CONSTRAINT agent_artifacts_exact_version_gate_check CHECK (
    artifact_type NOT IN (
      'AuditReport',
      'JudgeDecision',
      'Scorecard',
      'ApprovalReceipt',
      'PublicationReceipt'
    )
    OR (
      content_id IS NOT NULL
      AND content_version_id IS NOT NULL
      AND policy_version IS NOT NULL
      AND length(btrim(policy_version)) > 0
    )
  ),
  -- Policy-defining / strategy artifacts MUST carry an explicit policy_version
  CONSTRAINT agent_artifacts_policy_version_required_check CHECK (
    artifact_type NOT IN ('PolicyPack', 'StrategyPack', 'ContentBrief')
    OR (policy_version IS NOT NULL AND length(btrim(policy_version)) > 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_agent_artifacts_org_brand_created
  ON public.agent_artifacts(organization_id, brand_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_artifacts_brand_run
  ON public.agent_artifacts(brand_id, run_id, created_at ASC)
  WHERE run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_artifacts_brand_content_version
  ON public.agent_artifacts(brand_id, content_id, content_version_id, artifact_type)
  WHERE content_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_artifacts_brand_idempotency
  ON public.agent_artifacts(brand_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. Additive role & artifact linkage columns on public.workflow_steps
ALTER TABLE public.workflow_steps
  ADD COLUMN IF NOT EXISTS agent_role TEXT,
  ADD COLUMN IF NOT EXISTS input_artifact_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  ADD COLUMN IF NOT EXISTS output_artifact_id UUID REFERENCES public.agent_artifacts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS schema_version TEXT NOT NULL DEFAULT '1.0';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_steps_agent_role_check'
      AND conrelid = 'public.workflow_steps'::regclass
  ) THEN
    ALTER TABLE public.workflow_steps
      ADD CONSTRAINT workflow_steps_agent_role_check
      CHECK (
        agent_role IS NULL OR agent_role IN (
          'pilot',
          'omnirouter',
          'brand_atlas',
          'radar',
          'policy_watch',
          'audience',
          'strategist',
          'keyword_finder',
          'source_scout',
          'researcher',
          'linker',
          'writer',
          'image_maker',
          'video_maker',
          'data_analyst',
          'diagram_maker',
          'commerce',
          'inspector',
          'judge',
          'publisher',
          'outreach',
          'revenue',
          'growth',
          'coach'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_steps_schema_version_nonempty_check'
      AND conrelid = 'public.workflow_steps'::regclass
  ) THEN
    ALTER TABLE public.workflow_steps
      ADD CONSTRAINT workflow_steps_schema_version_nonempty_check
      CHECK (length(btrim(schema_version)) > 0);
  END IF;
END $$;

-- 4. Strict Cross-Tenant / Cross-Brand / Cross-Content / Cross-Version Integrity Trigger
CREATE OR REPLACE FUNCTION public.fn_enforce_rev7_lineage_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row JSONB;
  v_content_id UUID;
  v_version_id UUID;
  v_run_id UUID;
  v_parent_artifact_id UUID;
  v_output_artifact_id UUID;
  v_input_id UUID;
BEGIN
  -- Prevent tenant/brand movement on UPDATE
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Tenant boundary violation: organization_id is immutable' USING ERRCODE = '42501';
    END IF;
    IF NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
      RAISE EXCEPTION 'Tenant boundary violation: brand_id is immutable' USING ERRCODE = '42501';
    END IF;

    -- Persisted agent_artifacts are immutable versioned records
    IF TG_TABLE_NAME = 'agent_artifacts' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.run_id IS DISTINCT FROM OLD.run_id
         OR NEW.content_id IS DISTINCT FROM OLD.content_id
         OR NEW.content_version_id IS DISTINCT FROM OLD.content_version_id
         OR NEW.parent_artifact_id IS DISTINCT FROM OLD.parent_artifact_id
         OR NEW.agent_role IS DISTINCT FROM OLD.agent_role
         OR NEW.artifact_type IS DISTINCT FROM OLD.artifact_type
         OR NEW.version IS DISTINCT FROM OLD.version
         OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
         OR NEW.policy_version IS DISTINCT FROM OLD.policy_version
         OR NEW.payload IS DISTINCT FROM OLD.payload THEN
        RAISE EXCEPTION 'Artifact immutability violation: create a new version instead of mutating a persisted artifact' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- Verify brand belongs to organization
  IF NOT EXISTS (
    SELECT 1 FROM public.brands
    WHERE id = NEW.brand_id
      AND organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'Cross-tenant reference denied: brand_id does not belong to organization_id' USING ERRCODE = '42501';
  END IF;

  v_row := to_jsonb(NEW);

  -- Verify run_id belongs to exact same (organization_id, brand_id)
  IF (v_row ? 'run_id') AND (v_row->>'run_id') IS NOT NULL THEN
    v_run_id := (v_row->>'run_id')::UUID;
    IF NOT EXISTS (
      SELECT 1 FROM public.workflow_runs
      WHERE id = v_run_id
        AND organization_id = NEW.organization_id
        AND brand_id = NEW.brand_id
    ) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: run_id does not belong to tenant brand' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify content_id belongs to exact same (organization_id, brand_id)
  IF (v_row ? 'content_id') AND (v_row->>'content_id') IS NOT NULL THEN
    v_content_id := (v_row->>'content_id')::UUID;
    IF NOT EXISTS (
      SELECT 1 FROM public.articles
      WHERE id = v_content_id
        AND organization_id = NEW.organization_id
        AND brand_id = NEW.brand_id
    ) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: content_id does not belong to tenant brand' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify content_version_id / target_version_id belongs to exact same (organization_id, brand_id) and content_id
  IF (v_row ? 'content_version_id') AND (v_row->>'content_version_id') IS NOT NULL THEN
    v_version_id := (v_row->>'content_version_id')::UUID;
  ELSIF (v_row ? 'target_version_id') AND (v_row->>'target_version_id') IS NOT NULL THEN
    v_version_id := (v_row->>'target_version_id')::UUID;
  END IF;

  IF v_version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.article_versions
      WHERE id = v_version_id
        AND organization_id = NEW.organization_id
        AND brand_id = NEW.brand_id
        AND (v_content_id IS NULL OR article_id = v_content_id)
    ) THEN
      RAISE EXCEPTION 'Cross-tenant or cross-article reference denied: version does not belong to tenant brand/content' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify parent_artifact_id belongs to exact same (organization_id, brand_id)
  IF (v_row ? 'parent_artifact_id') AND (v_row->>'parent_artifact_id') IS NOT NULL THEN
    v_parent_artifact_id := (v_row->>'parent_artifact_id')::UUID;
    IF NOT EXISTS (
      SELECT 1 FROM public.agent_artifacts
      WHERE id = v_parent_artifact_id
        AND organization_id = NEW.organization_id
        AND brand_id = NEW.brand_id
    ) THEN
      RAISE EXCEPTION 'Cross-tenant reference denied: parent_artifact_id does not belong to tenant brand' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify output_artifact_id and input_artifact_ids on workflow_steps belong to same (organization_id, brand_id)
  IF TG_TABLE_NAME = 'workflow_steps' THEN
    IF NEW.output_artifact_id IS NOT NULL THEN
      v_output_artifact_id := NEW.output_artifact_id;
      IF NOT EXISTS (
        SELECT 1 FROM public.agent_artifacts
        WHERE id = v_output_artifact_id
          AND organization_id = NEW.organization_id
          AND brand_id = NEW.brand_id
      ) THEN
        RAISE EXCEPTION 'Cross-tenant reference denied: output_artifact_id does not belong to tenant brand' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.input_artifact_ids IS NOT NULL AND array_length(NEW.input_artifact_ids, 1) > 0 THEN
      FOREACH v_input_id IN ARRAY NEW.input_artifact_ids LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.agent_artifacts
          WHERE id = v_input_id
            AND organization_id = NEW.organization_id
            AND brand_id = NEW.brand_id
        ) THEN
          RAISE EXCEPTION 'Cross-tenant reference denied: input_artifact_ids element does not belong to tenant brand' USING ERRCODE = '42501';
        END IF;
      END LOOP;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_rev7_lineage_integrity() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_rev7_agent_artifacts_lineage ON public.agent_artifacts;
CREATE TRIGGER trg_rev7_agent_artifacts_lineage
  BEFORE INSERT OR UPDATE ON public.agent_artifacts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_rev7_lineage_integrity();

DROP TRIGGER IF EXISTS trg_rev7_workflow_runs_lineage ON public.workflow_runs;
CREATE TRIGGER trg_rev7_workflow_runs_lineage
  BEFORE INSERT OR UPDATE ON public.workflow_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_rev7_lineage_integrity();

DROP TRIGGER IF EXISTS trg_rev7_workflow_steps_lineage ON public.workflow_steps;
CREATE TRIGGER trg_rev7_workflow_steps_lineage
  BEFORE INSERT OR UPDATE ON public.workflow_steps
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_rev7_lineage_integrity();

-- 5. Row Level Security & Least-Privilege Grants on public.agent_artifacts
ALTER TABLE public.agent_artifacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agent_artifacts_select ON public.agent_artifacts;
CREATE POLICY agent_artifacts_select
  ON public.agent_artifacts
  FOR SELECT
  TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS agent_artifacts_insert ON public.agent_artifacts;
CREATE POLICY agent_artifacts_insert
  ON public.agent_artifacts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      authz.has_brand_role(brand_id, ARRAY['strategist'::text, 'writer'::text, 'reviewer'::text])
      OR authz.is_org_admin(organization_id)
    )
    AND (created_by IS NULL OR created_by = auth.uid())
  );

REVOKE ALL ON TABLE public.agent_artifacts FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.agent_artifacts TO authenticated;
GRANT ALL ON TABLE public.agent_artifacts TO service_role;
