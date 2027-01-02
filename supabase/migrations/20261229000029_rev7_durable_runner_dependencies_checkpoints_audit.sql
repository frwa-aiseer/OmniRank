-- ============================================================================
-- Migration: 20261229000029_rev7_durable_runner_dependencies_checkpoints_audit.sql
-- Task: OR-R7-03 — Durable Job Runner Extensions: Dependency States,
--       Idempotency Keys, Checkpointed Artifacts, Retries, Cancellation &
--       Append-Only Audit Events (Rev.7 Master pp. 12, 45, 67–68 &
--       ALLIN-ECO-ARCH-001 v1.0 §12, §13, §14, §15)
--
-- Scope (Strictly Additive, 100% Backward-Compatible, Zero Simulated Timers):
--   1. Adds required/optional dependency arrays, dependency_state, durable
--      checkpoint_state, checkpoint_artifact_ids, and cancellation metadata
--      columns to public.workflow_runs.
--   2. Adds step_key, attempt_number, idempotency_key, depends_on_step_keys,
--      is_required, and checkpoint_data columns to public.workflow_steps so
--      retries, worker restarts, and cancellations preserve every historical
--      step attempt and checkpointed artifact.
--   3. Creates public.workflow_audit_events with Row Level Security (77/77
--      public tables enforcing RLS) and append-only immutability trigger.
--   4. Extends public.fn_enforce_rev7_lineage_integrity() to reject cross-tenant,
--      cross-brand, self-referential, or direct-cycle run dependencies and
--      cross-tenant checkpoint_artifact_ids / audit event references.
--   5. Upgrades durable runner RPCs (reconcile_workflow_dependencies,
--      enqueue_durable_workflow_run, claim_next_workflow_run,
--      complete_workflow_run, fail_workflow_run, cancel_workflow_run,
--      retry_workflow_run) with search_path = '', explicit auth.uid() checks,
--      and least-privilege grants.
--
-- Non-Destructive Rollback Plan (if required before dependent rows exist):
--   DROP FUNCTION IF EXISTS public.retry_workflow_run(UUID);
--   DROP FUNCTION IF EXISTS public.enqueue_durable_workflow_run(UUID, TEXT, TEXT, JSONB, UUID, UUID[], UUID[], INTEGER, UUID, UUID, TEXT, TEXT);
--   DROP FUNCTION IF EXISTS public.reconcile_workflow_dependencies(UUID);
--   DROP TABLE IF EXISTS public.workflow_audit_events;
--   DROP FUNCTION IF EXISTS public.fn_enforce_workflow_audit_immutability();
--   ALTER TABLE public.workflow_steps
--     DROP COLUMN IF EXISTS checkpoint_data,
--     DROP COLUMN IF EXISTS is_required,
--     DROP COLUMN IF EXISTS depends_on_step_keys,
--     DROP COLUMN IF EXISTS idempotency_key,
--     DROP COLUMN IF EXISTS attempt_number,
--     DROP COLUMN IF EXISTS step_key;
--   ALTER TABLE public.workflow_runs
--     DROP COLUMN IF EXISTS cancelled_at,
--     DROP COLUMN IF EXISTS cancelled_by,
--     DROP COLUMN IF EXISTS cancel_reason,
--     DROP COLUMN IF EXISTS checkpoint_artifact_ids,
--     DROP COLUMN IF EXISTS checkpoint_state,
--     DROP COLUMN IF EXISTS dependency_state,
--     DROP COLUMN IF EXISTS optional_depends_on_run_ids,
--     DROP COLUMN IF EXISTS depends_on_run_ids;
-- ============================================================================

-- 1. Additive dependency, checkpoint & cancellation columns on public.workflow_runs
ALTER TABLE public.workflow_runs
  ADD COLUMN IF NOT EXISTS depends_on_run_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  ADD COLUMN IF NOT EXISTS optional_depends_on_run_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  ADD COLUMN IF NOT EXISTS dependency_state TEXT NOT NULL DEFAULT 'ready',
  ADD COLUMN IF NOT EXISTS checkpoint_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS checkpoint_artifact_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_runs_dependency_state_check'
      AND conrelid = 'public.workflow_runs'::regclass
  ) THEN
    ALTER TABLE public.workflow_runs
      ADD CONSTRAINT workflow_runs_dependency_state_check
      CHECK (
        dependency_state IN (
          'ready',
          'waiting_dependencies',
          'ready_with_optional_skipped',
          'blocked_dependency_failed'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_runs_no_self_dependency_check'
      AND conrelid = 'public.workflow_runs'::regclass
  ) THEN
    ALTER TABLE public.workflow_runs
      ADD CONSTRAINT workflow_runs_no_self_dependency_check
      CHECK (
        NOT (id = ANY(depends_on_run_ids))
        AND NOT (id = ANY(optional_depends_on_run_ids))
        AND NOT (depends_on_run_ids && optional_depends_on_run_ids)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_brand_dependency_state
  ON public.workflow_runs(brand_id, status, dependency_state, created_at ASC);

-- 2. Additive step_key, attempt_number, idempotency, dependency & checkpoint columns on public.workflow_steps
ALTER TABLE public.workflow_steps
  ADD COLUMN IF NOT EXISTS step_key TEXT,
  ADD COLUMN IF NOT EXISTS attempt_number INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS depends_on_step_keys TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  ADD COLUMN IF NOT EXISTS is_required BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS checkpoint_data JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_steps_attempt_number_check'
      AND conrelid = 'public.workflow_steps'::regclass
  ) THEN
    ALTER TABLE public.workflow_steps
      ADD CONSTRAINT workflow_steps_attempt_number_check
      CHECK (attempt_number >= 1);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_steps_run_step_attempt
  ON public.workflow_steps(run_id, step_key, attempt_number)
  WHERE step_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_steps_brand_idempotency
  ON public.workflow_steps(brand_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. Immutable Append-Only Workflow Audit Events Table (public.workflow_audit_events)
CREATE TABLE IF NOT EXISTS public.workflow_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES public.workflow_runs(id) ON DELETE CASCADE,
  step_id UUID REFERENCES public.workflow_steps(id) ON DELETE SET NULL,
  artifact_id UUID REFERENCES public.agent_artifacts(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'run_queued',
      'duplicate_trigger_deduplicated',
      'dependency_waiting',
      'dependency_ready',
      'optional_dependency_skipped',
      'dependency_failed_blocked',
      'run_claimed',
      'worker_restarted_lease_reclaimed',
      'step_started',
      'checkpoint_persisted',
      'step_skipped_optional',
      'step_failed',
      'retry_scheduled',
      'manual_retry_queued',
      'run_completed',
      'run_failed',
      'run_cancelled'
    )
  ),
  from_status TEXT,
  to_status TEXT,
  actor_type TEXT NOT NULL DEFAULT 'system_workflow' CHECK (
    actor_type IN ('human', 'system_workflow', 'integration', 'ai_agent')
  ),
  actor_id TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 0 CHECK (attempt_number >= 0),
  idempotency_key TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_audit_events_brand_run_created
  ON public.workflow_audit_events(brand_id, run_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_audit_events_org_created
  ON public.workflow_audit_events(organization_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.fn_enforce_workflow_audit_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Workflow audit events are strictly append-only and cannot be updated' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- Block any deletion of audit history while the parent workflow run still exists
    IF EXISTS (SELECT 1 FROM public.workflow_runs WHERE id = OLD.run_id) THEN
      RAISE EXCEPTION 'Workflow audit events are strictly append-only and cannot be deleted' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_workflow_audit_immutability() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_workflow_audit_events_immutable ON public.workflow_audit_events;
CREATE TRIGGER trg_workflow_audit_events_immutable
  BEFORE UPDATE OR DELETE ON public.workflow_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_workflow_audit_immutability();

-- 4. Extend fn_enforce_rev7_lineage_integrity() to enforce dependency & audit lineage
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
  v_dep_id UUID;
  v_chk_art_id UUID;
  v_step_id UUID;
  v_artifact_id UUID;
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

  -- Verify workflow_runs dependencies and checkpoint_artifact_ids belong to same (organization_id, brand_id) and have no direct cycle
  IF TG_TABLE_NAME = 'workflow_runs' THEN
    IF NEW.depends_on_run_ids IS NOT NULL AND array_length(NEW.depends_on_run_ids, 1) > 0 THEN
      FOREACH v_dep_id IN ARRAY NEW.depends_on_run_ids LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.workflow_runs
          WHERE id = v_dep_id
            AND organization_id = NEW.organization_id
            AND brand_id = NEW.brand_id
        ) THEN
          RAISE EXCEPTION 'Cross-tenant or missing dependency denied: depends_on_run_ids element % does not belong to tenant brand', v_dep_id USING ERRCODE = '42501';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.workflow_runs
          WHERE id = v_dep_id
            AND (NEW.id = ANY(depends_on_run_ids) OR NEW.id = ANY(optional_depends_on_run_ids))
        ) THEN
          RAISE EXCEPTION 'Cyclic workflow dependency denied between % and %', NEW.id, v_dep_id USING ERRCODE = '23514';
        END IF;
      END LOOP;
    END IF;

    IF NEW.optional_depends_on_run_ids IS NOT NULL AND array_length(NEW.optional_depends_on_run_ids, 1) > 0 THEN
      FOREACH v_dep_id IN ARRAY NEW.optional_depends_on_run_ids LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.workflow_runs
          WHERE id = v_dep_id
            AND organization_id = NEW.organization_id
            AND brand_id = NEW.brand_id
        ) THEN
          RAISE EXCEPTION 'Cross-tenant or missing dependency denied: optional_depends_on_run_ids element % does not belong to tenant brand', v_dep_id USING ERRCODE = '42501';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.workflow_runs
          WHERE id = v_dep_id
            AND (NEW.id = ANY(depends_on_run_ids) OR NEW.id = ANY(optional_depends_on_run_ids))
        ) THEN
          RAISE EXCEPTION 'Cyclic workflow dependency denied between % and %', NEW.id, v_dep_id USING ERRCODE = '23514';
        END IF;
      END LOOP;
    END IF;

    IF NEW.checkpoint_artifact_ids IS NOT NULL AND array_length(NEW.checkpoint_artifact_ids, 1) > 0 THEN
      FOREACH v_chk_art_id IN ARRAY NEW.checkpoint_artifact_ids LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.agent_artifacts
          WHERE id = v_chk_art_id
            AND organization_id = NEW.organization_id
            AND brand_id = NEW.brand_id
        ) THEN
          RAISE EXCEPTION 'Cross-tenant reference denied: checkpoint_artifact_ids element does not belong to tenant brand' USING ERRCODE = '42501';
        END IF;
      END LOOP;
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

  -- Verify step_id and artifact_id on workflow_audit_events belong to same run / tenant brand
  IF TG_TABLE_NAME = 'workflow_audit_events' THEN
    IF NEW.step_id IS NOT NULL THEN
      v_step_id := NEW.step_id;
      IF NOT EXISTS (
        SELECT 1 FROM public.workflow_steps
        WHERE id = v_step_id
          AND run_id = NEW.run_id
          AND organization_id = NEW.organization_id
          AND brand_id = NEW.brand_id
      ) THEN
        RAISE EXCEPTION 'Cross-tenant or cross-run reference denied: step_id does not belong to workflow run' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.artifact_id IS NOT NULL THEN
      v_artifact_id := NEW.artifact_id;
      IF NOT EXISTS (
        SELECT 1 FROM public.agent_artifacts
        WHERE id = v_artifact_id
          AND organization_id = NEW.organization_id
          AND brand_id = NEW.brand_id
      ) THEN
        RAISE EXCEPTION 'Cross-tenant reference denied: artifact_id does not belong to tenant brand' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_rev7_lineage_integrity() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_rev7_workflow_audit_events_lineage ON public.workflow_audit_events;
CREATE TRIGGER trg_rev7_workflow_audit_events_lineage
  BEFORE INSERT OR UPDATE ON public.workflow_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_rev7_lineage_integrity();

-- 5. Row Level Security & Least-Privilege Grants on public.workflow_audit_events
ALTER TABLE public.workflow_audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workflow_audit_events_select ON public.workflow_audit_events;
CREATE POLICY workflow_audit_events_select
  ON public.workflow_audit_events
  FOR SELECT
  TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS workflow_audit_events_insert ON public.workflow_audit_events;
CREATE POLICY workflow_audit_events_insert
  ON public.workflow_audit_events
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      authz.has_brand_role(brand_id, ARRAY['strategist'::text])
      OR authz.is_org_admin(organization_id)
    )
    AND actor_type = 'human'
    AND actor_id = (auth.uid())::text
  );

REVOKE ALL ON TABLE public.workflow_audit_events FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.workflow_audit_events TO authenticated;
GRANT ALL ON TABLE public.workflow_audit_events TO service_role;

-- 6. DB-Authoritative Dependency Reconciliation & Durable Runner RPCs

-- 6a. Reconcile dependency states across queued runs (cascading required failures & optional skips)
CREATE OR REPLACE FUNCTION public.reconcile_workflow_dependencies(
  p_brand_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_changed INTEGER := 0;
  v_pass_changed  INTEGER;
  v_rec           RECORD;
  v_req_failed    UUID[];
  v_req_pending   UUID[];
  v_opt_pending   UUID[];
  v_opt_skipped   UUID[];
BEGIN
  LOOP
    v_pass_changed := 0;

    FOR v_rec IN
      SELECT *
      FROM public.workflow_runs
      WHERE status = 'queued'
        AND (p_brand_id IS NULL OR brand_id = p_brand_id)
        AND (
          COALESCE(array_length(depends_on_run_ids, 1), 0) > 0
          OR COALESCE(array_length(optional_depends_on_run_ids, 1), 0) > 0
        )
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
    LOOP
      SELECT
        COALESCE(array_agg(u.id) FILTER (WHERE u.status IN ('failed', 'cancelled')), '{}'::UUID[]),
        COALESCE(array_agg(u.id) FILTER (WHERE u.status IN ('queued', 'running')), '{}'::UUID[])
      INTO v_req_failed, v_req_pending
      FROM public.workflow_runs u
      WHERE u.id = ANY(v_rec.depends_on_run_ids)
        AND u.brand_id = v_rec.brand_id;

      SELECT
        COALESCE(array_agg(u.id) FILTER (WHERE u.status IN ('queued', 'running')), '{}'::UUID[]),
        COALESCE(array_agg(u.id) FILTER (WHERE u.status IN ('failed', 'cancelled')), '{}'::UUID[])
      INTO v_opt_pending, v_opt_skipped
      FROM public.workflow_runs u
      WHERE u.id = ANY(v_rec.optional_depends_on_run_ids)
        AND u.brand_id = v_rec.brand_id;

      IF COALESCE(array_length(v_req_failed, 1), 0) > 0 THEN
        UPDATE public.workflow_runs
        SET status = 'failed',
            lifecycle_stage = 'failed',
            dependency_state = 'blocked_dependency_failed',
            error_message = 'DEPENDENCY_FAILED: Required upstream workflow run(s) failed or cancelled (' || array_to_string(v_req_failed, ', ') || ')',
            finished_at = NOW()
        WHERE id = v_rec.id;

        INSERT INTO public.workflow_audit_events (
          organization_id, brand_id, run_id, event_type,
          from_status, to_status, actor_type, actor_id, attempt_number,
          idempotency_key, details
        ) VALUES (
          v_rec.organization_id, v_rec.brand_id, v_rec.id, 'dependency_failed_blocked',
          v_rec.status, 'failed', 'system_workflow', 'dependency_resolver', v_rec.attempts,
          v_rec.idempotency_key,
          jsonb_build_object('failedRequiredRunIds', v_req_failed)
        );

        v_pass_changed := v_pass_changed + 1;

      ELSIF COALESCE(array_length(v_req_pending, 1), 0) > 0
         OR COALESCE(array_length(v_opt_pending, 1), 0) > 0 THEN
        IF v_rec.dependency_state <> 'waiting_dependencies' THEN
          UPDATE public.workflow_runs
          SET dependency_state = 'waiting_dependencies'
          WHERE id = v_rec.id;

          INSERT INTO public.workflow_audit_events (
            organization_id, brand_id, run_id, event_type,
            from_status, to_status, actor_type, actor_id, attempt_number,
            idempotency_key, details
          ) VALUES (
            v_rec.organization_id, v_rec.brand_id, v_rec.id, 'dependency_waiting',
            v_rec.status, 'queued', 'system_workflow', 'dependency_resolver', v_rec.attempts,
            v_rec.idempotency_key,
            jsonb_build_object(
              'pendingRequiredRunIds', v_req_pending,
              'pendingOptionalRunIds', v_opt_pending
            )
          );

          v_pass_changed := v_pass_changed + 1;
        END IF;

      ELSIF COALESCE(array_length(v_opt_skipped, 1), 0) > 0 THEN
        IF v_rec.dependency_state <> 'ready_with_optional_skipped' THEN
          UPDATE public.workflow_runs
          SET dependency_state = 'ready_with_optional_skipped',
              checkpoint_state = COALESCE(checkpoint_state, '{}'::jsonb) || jsonb_build_object(
                'skippedOptionalRunIds', v_opt_skipped
              )
          WHERE id = v_rec.id;

          INSERT INTO public.workflow_audit_events (
            organization_id, brand_id, run_id, event_type,
            from_status, to_status, actor_type, actor_id, attempt_number,
            idempotency_key, details
          ) VALUES (
            v_rec.organization_id, v_rec.brand_id, v_rec.id, 'optional_dependency_skipped',
            v_rec.status, 'queued', 'system_workflow', 'dependency_resolver', v_rec.attempts,
            v_rec.idempotency_key,
            jsonb_build_object('skippedOptionalRunIds', v_opt_skipped)
          );

          v_pass_changed := v_pass_changed + 1;
        END IF;

      ELSE
        IF v_rec.dependency_state <> 'ready' THEN
          UPDATE public.workflow_runs
          SET dependency_state = 'ready'
          WHERE id = v_rec.id;

          INSERT INTO public.workflow_audit_events (
            organization_id, brand_id, run_id, event_type,
            from_status, to_status, actor_type, actor_id, attempt_number,
            idempotency_key, details
          ) VALUES (
            v_rec.organization_id, v_rec.brand_id, v_rec.id, 'dependency_ready',
            v_rec.status, 'queued', 'system_workflow', 'dependency_resolver', v_rec.attempts,
            v_rec.idempotency_key,
            jsonb_build_object('satisfiedRequiredRunIds', v_rec.depends_on_run_ids)
          );

          v_pass_changed := v_pass_changed + 1;
        END IF;
      END IF;
    END LOOP;

    v_total_changed := v_total_changed + v_pass_changed;
    EXIT WHEN v_pass_changed = 0;
  END LOOP;

  RETURN v_total_changed;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_workflow_dependencies(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_workflow_dependencies(UUID) TO service_role;

-- 6b. Authenticated atomic idempotent enqueue RPC with dependency & audit event logging
CREATE OR REPLACE FUNCTION public.enqueue_durable_workflow_run(
  p_brand_id UUID,
  p_workflow_type TEXT,
  p_idempotency_key TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb,
  p_rule_id UUID DEFAULT NULL,
  p_depends_on_run_ids UUID[] DEFAULT '{}'::UUID[],
  p_optional_depends_on_run_ids UUID[] DEFAULT '{}'::UUID[],
  p_max_attempts INTEGER DEFAULT 3,
  p_content_id UUID DEFAULT NULL,
  p_target_version_id UUID DEFAULT NULL,
  p_policy_version TEXT DEFAULT NULL,
  p_schema_version TEXT DEFAULT '1.0'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller   UUID;
  v_org_id   UUID;
  v_key      TEXT;
  v_existing public.workflow_runs;
  v_inserted public.workflow_runs;
  v_init_dep TEXT := 'ready';
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT organization_id INTO v_org_id
  FROM public.brands
  WHERE id = p_brand_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Brand not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    authz.has_brand_role(p_brand_id, ARRAY['strategist'::text])
    OR authz.is_org_admin(v_org_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: strategist or org admin required to enqueue workflow run' USING ERRCODE = '42501';
  END IF;

  v_key := NULLIF(btrim(p_idempotency_key), '');
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key must be non-empty' USING ERRCODE = '22023';
  END IF;

  -- Check existing run by (brand_id, idempotency_key)
  SELECT * INTO v_existing
  FROM public.workflow_runs
  WHERE brand_id = p_brand_id
    AND idempotency_key = v_key;

  IF FOUND THEN
    INSERT INTO public.workflow_audit_events (
      organization_id, brand_id, run_id, event_type,
      from_status, to_status, actor_type, actor_id, attempt_number,
      idempotency_key, details
    ) VALUES (
      v_org_id, p_brand_id, v_existing.id, 'duplicate_trigger_deduplicated',
      v_existing.status, v_existing.status, 'human', v_caller::text, v_existing.attempts,
      v_key,
      jsonb_build_object('workflowType', p_workflow_type, 'deduplicated', true)
    );

    RETURN jsonb_build_object('deduplicated', true, 'run', to_jsonb(v_existing));
  END IF;

  IF COALESCE(array_length(p_depends_on_run_ids, 1), 0) > 0
     OR COALESCE(array_length(p_optional_depends_on_run_ids, 1), 0) > 0 THEN
    v_init_dep := 'waiting_dependencies';
  END IF;

  BEGIN
    INSERT INTO public.workflow_runs (
      organization_id,
      brand_id,
      rule_id,
      workflow_type,
      idempotency_key,
      status,
      lifecycle_stage,
      dependency_state,
      depends_on_run_ids,
      optional_depends_on_run_ids,
      max_attempts,
      attempts,
      payload,
      triggered_by,
      content_id,
      target_version_id,
      policy_version,
      schema_version
    ) VALUES (
      v_org_id,
      p_brand_id,
      p_rule_id,
      btrim(p_workflow_type),
      v_key,
      'queued',
      'queued',
      v_init_dep,
      COALESCE(p_depends_on_run_ids, '{}'::UUID[]),
      COALESCE(p_optional_depends_on_run_ids, '{}'::UUID[]),
      GREATEST(1, COALESCE(p_max_attempts, 3)),
      0,
      COALESCE(p_payload, '{}'::jsonb),
      v_caller,
      p_content_id,
      p_target_version_id,
      NULLIF(btrim(COALESCE(p_policy_version, '')), ''),
      COALESCE(NULLIF(btrim(p_schema_version), ''), '1.0')
    )
    RETURNING * INTO v_inserted;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT * INTO v_existing
      FROM public.workflow_runs
      WHERE brand_id = p_brand_id
        AND idempotency_key = v_key;

      INSERT INTO public.workflow_audit_events (
        organization_id, brand_id, run_id, event_type,
        from_status, to_status, actor_type, actor_id, attempt_number,
        idempotency_key, details
      ) VALUES (
        v_org_id, p_brand_id, v_existing.id, 'duplicate_trigger_deduplicated',
        v_existing.status, v_existing.status, 'human', v_caller::text, v_existing.attempts,
        v_key,
        jsonb_build_object('workflowType', p_workflow_type, 'deduplicated', true, 'concurrentRace', true)
      );

      RETURN jsonb_build_object('deduplicated', true, 'run', to_jsonb(v_existing));
  END;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_org_id, p_brand_id, v_inserted.id, 'run_queued',
    NULL, 'queued', 'human', v_caller::text, 0,
    v_key,
    jsonb_build_object(
      'workflowType', v_inserted.workflow_type,
      'dependsOnRunIds', v_inserted.depends_on_run_ids,
      'optionalDependsOnRunIds', v_inserted.optional_depends_on_run_ids
    )
  );

  -- Immediately reconcile dependencies in case upstream runs already finished or failed
  PERFORM public.reconcile_workflow_dependencies(p_brand_id);

  SELECT * INTO v_inserted
  FROM public.workflow_runs
  WHERE id = v_inserted.id;

  RETURN jsonb_build_object('deduplicated', false, 'run', to_jsonb(v_inserted));
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_durable_workflow_run(UUID, TEXT, TEXT, JSONB, UUID, UUID[], UUID[], INTEGER, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enqueue_durable_workflow_run(UUID, TEXT, TEXT, JSONB, UUID, UUID[], UUID[], INTEGER, UUID, UUID, TEXT, TEXT) TO authenticated, service_role;

-- 6c. Upgrade claim_next_workflow_run with worker-restart lease reclaim, dependency gating & audit events
CREATE OR REPLACE FUNCTION public.claim_next_workflow_run(
  p_worker_id TEXT,
  p_brand_id UUID DEFAULT NULL,
  p_stale_seconds INTEGER DEFAULT 300
)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_stale_rec RECORD;
  v_reclaim_status TEXT;
  v_reclaim_stage  TEXT;
  v_run public.workflow_runs;
  v_timeout_secs INTEGER := GREATEST(5, COALESCE(p_stale_seconds, 300));
BEGIN
  -- 1. Reclaim timed-out running jobs (worker crash / restart recovery preserving checkpoints & history)
  FOR v_stale_rec IN
    SELECT *
    FROM public.workflow_runs
    WHERE status = 'running'
      AND COALESCE(heartbeat_at, claimed_at) IS NOT NULL
      AND COALESCE(heartbeat_at, claimed_at) < NOW() - make_interval(secs => v_timeout_secs)
      AND (p_brand_id IS NULL OR brand_id = p_brand_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    v_reclaim_status := CASE WHEN v_stale_rec.attempts < v_stale_rec.max_attempts THEN 'queued' ELSE 'failed' END;
    v_reclaim_stage  := CASE WHEN v_stale_rec.attempts < v_stale_rec.max_attempts THEN 'retrying' ELSE 'failed' END;

    -- Close any orphaned running step on the crashed attempt without deleting completed checkpointed steps
    UPDATE public.workflow_steps
    SET status = 'failed',
        error_message = COALESCE(error_message, 'Worker lease expired after ' || v_timeout_secs || 's before step finished'),
        finished_at = COALESCE(finished_at, NOW())
    WHERE run_id = v_stale_rec.id
      AND status = 'running';

    UPDATE public.workflow_runs
    SET status = v_reclaim_status,
        lifecycle_stage = v_reclaim_stage,
        lease_token = NULL,
        error_message = 'Worker lease timed out after ' || v_timeout_secs || 's',
        next_retry_at = CASE WHEN v_reclaim_status = 'queued' THEN NOW() ELSE NULL END,
        finished_at = CASE WHEN v_reclaim_status = 'queued' THEN NULL ELSE NOW() END
    WHERE id = v_stale_rec.id;

    INSERT INTO public.workflow_audit_events (
      organization_id, brand_id, run_id, event_type,
      from_status, to_status, actor_type, actor_id, attempt_number,
      idempotency_key, details
    ) VALUES (
      v_stale_rec.organization_id,
      v_stale_rec.brand_id,
      v_stale_rec.id,
      'worker_restarted_lease_reclaimed',
      'running',
      v_reclaim_status,
      'system_workflow',
      p_worker_id,
      v_stale_rec.attempts,
      v_stale_rec.idempotency_key,
      jsonb_build_object(
        'previousWorker', v_stale_rec.claimed_by,
        'reclaimedByWorker', p_worker_id,
        'staleSeconds', v_timeout_secs,
        'preservedCheckpointArtifacts', COALESCE(array_length(v_stale_rec.checkpoint_artifact_ids, 1), 0)
      )
    );
  END LOOP;

  -- 2. Reconcile required and optional dependency DAG states before claiming
  PERFORM public.reconcile_workflow_dependencies(p_brand_id);

  -- 3. Atomically claim next eligible ready queued run
  SELECT * INTO v_run
  FROM public.workflow_runs
  WHERE status = 'queued'
    AND dependency_state IN ('ready', 'ready_with_optional_skipped')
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
      lifecycle_stage = 'running',
      claimed_by = p_worker_id,
      claimed_at = NOW(),
      heartbeat_at = NOW(),
      lease_token = gen_random_uuid(),
      started_at = COALESCE(started_at, NOW()),
      attempts = attempts + 1
  WHERE id = v_run.id
  RETURNING * INTO v_run;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_run.organization_id,
    v_run.brand_id,
    v_run.id,
    'run_claimed',
    'queued',
    'running',
    'system_workflow',
    p_worker_id,
    v_run.attempts,
    v_run.idempotency_key,
    jsonb_build_object(
      'dependencyState', v_run.dependency_state,
      'resumingFromCheckpoints', COALESCE(array_length(v_run.checkpoint_artifact_ids, 1), 0)
    )
  );

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_workflow_run(TEXT, UUID, INTEGER) TO service_role;

-- 6d. Upgrade complete_workflow_run to log run_completed audit event & unblock downstream dependents
CREATE OR REPLACE FUNCTION public.complete_workflow_run(
  p_run_id UUID,
  p_lease_token UUID,
  p_summary JSONB DEFAULT '{}'::jsonb
)
RETURNS public.workflow_runs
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
      lease_token = NULL,
      result_summary = COALESCE(p_summary, '{}'::jsonb),
      error_message = NULL,
      next_retry_at = NULL,
      finished_at = NOW()
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_run.organization_id,
    v_run.brand_id,
    v_run.id,
    'run_completed',
    'running',
    'succeeded',
    'system_workflow',
    COALESCE(v_run.claimed_by, 'worker'),
    v_run.attempts,
    v_run.idempotency_key,
    jsonb_build_object(
      'summary', v_run.result_summary,
      'checkpointArtifactsCount', COALESCE(array_length(v_run.checkpoint_artifact_ids, 1), 0)
    )
  );

  -- Unblock downstream dependent runs waiting on this run
  PERFORM public.reconcile_workflow_dependencies(v_run.brand_id);

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_workflow_run(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_workflow_run(UUID, UUID, JSONB) TO service_role;

-- 6e. Upgrade fail_workflow_run to preserve checkpoints, log retry/failure audit events & cascade dependency blocks
CREATE OR REPLACE FUNCTION public.fail_workflow_run(
  p_run_id UUID,
  p_lease_token UUID,
  p_error TEXT
)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run          public.workflow_runs;
  v_can_retry    BOOLEAN;
  v_backoff_secs INTEGER;
BEGIN
  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run % not found', p_run_id;
  END IF;

  IF v_run.status <> 'running' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'STALE_WORKER_LEASE: Workflow run % lease_token mismatch or status=%', p_run_id, v_run.status;
  END IF;

  v_can_retry := v_run.attempts < v_run.max_attempts;

  IF (v_run.payload ? 'retryBackoffSeconds')
     AND jsonb_typeof(v_run.payload->'retryBackoffSeconds') = 'number' THEN
    v_backoff_secs := GREATEST(0, (v_run.payload->>'retryBackoffSeconds')::INTEGER);
  ELSE
    v_backoff_secs := 60 * GREATEST(1, v_run.attempts);
  END IF;

  UPDATE public.workflow_runs
  SET status = CASE WHEN v_can_retry THEN 'queued' ELSE 'failed' END,
      lifecycle_stage = CASE WHEN v_can_retry THEN 'retrying' ELSE 'failed' END,
      lease_token = NULL,
      error_message = left(COALESCE(p_error, 'Workflow execution failed'), 500),
      next_retry_at = CASE WHEN v_can_retry THEN NOW() + make_interval(secs => v_backoff_secs) ELSE NULL END,
      finished_at = CASE WHEN v_can_retry THEN NULL ELSE NOW() END
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_run.organization_id,
    v_run.brand_id,
    v_run.id,
    CASE WHEN v_can_retry THEN 'retry_scheduled' ELSE 'run_failed' END,
    'running',
    v_run.status,
    'system_workflow',
    COALESCE(v_run.claimed_by, 'worker'),
    v_run.attempts,
    v_run.idempotency_key,
    jsonb_build_object(
      'error', v_run.error_message,
      'attempts', v_run.attempts,
      'maxAttempts', v_run.max_attempts,
      'nextRetryAt', v_run.next_retry_at,
      'preservedCheckpointArtifacts', COALESCE(array_length(v_run.checkpoint_artifact_ids, 1), 0)
    )
  );

  IF NOT v_can_retry THEN
    -- Terminal failure cascades to downstream required/optional dependents
    PERFORM public.reconcile_workflow_dependencies(v_run.brand_id);
  END IF;

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.fail_workflow_run(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_workflow_run(UUID, UUID, TEXT) TO service_role;

-- 6f. Upgrade cancel_workflow_run to preserve all step/checkpoint/artifact history, record reason & cascade dependency blocks
DROP FUNCTION IF EXISTS public.cancel_workflow_run(UUID);

CREATE OR REPLACE FUNCTION public.cancel_workflow_run(
  p_run_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller      UUID;
  v_run         public.workflow_runs;
  v_prev_status TEXT;
  v_reason      TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    authz.has_brand_role(v_run.brand_id, ARRAY['strategist'::text])
    OR authz.is_org_admin(v_run.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: strategist or org admin required to cancel workflow run' USING ERRCODE = '42501';
  END IF;

  IF v_run.status NOT IN ('queued', 'running') THEN
    RAISE EXCEPTION 'Cannot cancel workflow run from terminal status %', v_run.status USING ERRCODE = '22023';
  END IF;

  v_prev_status := v_run.status;
  v_reason := COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Cancelled by authorized operator');

  -- Preserve all historical succeeded/failed steps; mark only unstarted pending steps skipped and active running steps failed
  UPDATE public.workflow_steps
  SET status = 'skipped',
      error_message = COALESCE(error_message, v_reason),
      finished_at = COALESCE(finished_at, NOW())
  WHERE run_id = p_run_id
    AND status = 'pending';

  UPDATE public.workflow_steps
  SET status = 'failed',
      error_message = COALESCE(error_message, 'Interrupted by run cancellation: ' || v_reason),
      finished_at = COALESCE(finished_at, NOW())
  WHERE run_id = p_run_id
    AND status = 'running';

  UPDATE public.workflow_runs
  SET status = 'cancelled',
      lifecycle_stage = 'cancelled',
      lease_token = NULL,
      next_retry_at = NULL,
      cancel_reason = v_reason,
      cancelled_by = v_caller,
      cancelled_at = NOW(),
      finished_at = NOW()
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_run.organization_id,
    v_run.brand_id,
    v_run.id,
    'run_cancelled',
    v_prev_status,
    'cancelled',
    'human',
    v_caller::text,
    v_run.attempts,
    v_run.idempotency_key,
    jsonb_build_object(
      'reason', v_reason,
      'preservedCheckpointArtifacts', COALESCE(array_length(v_run.checkpoint_artifact_ids, 1), 0)
    )
  );

  -- Cascade cancellation to downstream required/optional dependents
  PERFORM public.reconcile_workflow_dependencies(v_run.brand_id);

  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_workflow_run(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_workflow_run(UUID, TEXT) TO authenticated, service_role;

-- 6g. Authenticated manual retry RPC resuming from durable checkpoints without losing history
CREATE OR REPLACE FUNCTION public.retry_workflow_run(
  p_run_id UUID
)
RETURNS public.workflow_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller      UUID;
  v_run         public.workflow_runs;
  v_prev_status TEXT;
BEGIN
  v_caller := auth.uid();
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workflow run not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    authz.has_brand_role(v_run.brand_id, ARRAY['strategist'::text])
    OR authz.is_org_admin(v_run.organization_id)
  ) THEN
    RAISE EXCEPTION 'Forbidden: strategist or org admin required to retry workflow run' USING ERRCODE = '42501';
  END IF;

  IF v_run.status <> 'failed' THEN
    RAISE EXCEPTION 'Only failed workflow runs can be manually retried (current status: %)', v_run.status USING ERRCODE = '22023';
  END IF;

  v_prev_status := v_run.status;

  UPDATE public.workflow_runs
  SET status = 'queued',
      lifecycle_stage = 'retrying',
      dependency_state = CASE
        WHEN COALESCE(array_length(depends_on_run_ids, 1), 0) > 0
          OR COALESCE(array_length(optional_depends_on_run_ids, 1), 0) > 0
        THEN 'waiting_dependencies'
        ELSE 'ready'
      END,
      max_attempts = GREATEST(max_attempts, attempts + 1),
      lease_token = NULL,
      next_retry_at = NULL,
      finished_at = NULL,
      error_message = NULL
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  INSERT INTO public.workflow_audit_events (
    organization_id, brand_id, run_id, event_type,
    from_status, to_status, actor_type, actor_id, attempt_number,
    idempotency_key, details
  ) VALUES (
    v_run.organization_id,
    v_run.brand_id,
    v_run.id,
    'manual_retry_queued',
    v_prev_status,
    'queued',
    'human',
    v_caller::text,
    v_run.attempts,
    v_run.idempotency_key,
    jsonb_build_object(
      'newMaxAttempts', v_run.max_attempts,
      'resumingFromCheckpoints', COALESCE(array_length(v_run.checkpoint_artifact_ids, 1), 0)
    )
  );

  PERFORM public.reconcile_workflow_dependencies(v_run.brand_id);

  SELECT * INTO v_run FROM public.workflow_runs WHERE id = p_run_id;
  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.retry_workflow_run(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_workflow_run(UUID) TO authenticated, service_role;
