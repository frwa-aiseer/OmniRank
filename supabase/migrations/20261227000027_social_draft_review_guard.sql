-- Draft-only social review: exact content revision and account binding.
-- No publishing provider, dispatch or external receipt is enabled by this migration.
ALTER TABLE public.social_content_outputs
  ADD COLUMN IF NOT EXISTS review_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS approved_revision INTEGER,
  ADD COLUMN IF NOT EXISTS approved_account_id UUID REFERENCES public.integrations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_account_handle TEXT,
  ADD COLUMN IF NOT EXISTS approved_account_profile_url TEXT,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

-- Keep pre-existing legacy approvals visible but never treat them as bound approvals.
-- Existing manually published/archived documents remain historical, immutable through this workflow.
REVOKE INSERT, UPDATE, DELETE ON public.social_content_outputs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.social_content_outputs TO authenticated;
GRANT INSERT (organization_id, brand_id, article_id, platform, title, body, hashtags, status, publication_mode, created_by)
  ON public.social_content_outputs TO authenticated;
GRANT UPDATE (title, body, hashtags) ON public.social_content_outputs TO authenticated;

CREATE OR REPLACE FUNCTION authz.guard_social_draft_revision()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.publication_mode <> 'manual'
       OR NEW.published_at IS NOT NULL OR NEW.published_by IS NOT NULL OR NEW.external_url IS NOT NULL
       OR NEW.review_revision <> 1 OR NEW.approved_revision IS NOT NULL
       OR NEW.approved_account_id IS NOT NULL OR NEW.approved_account_handle IS NOT NULL
       OR NEW.approved_account_profile_url IS NOT NULL OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'Social output must start as an unapproved manual draft';
    END IF;
    IF auth.uid() IS NOT NULL AND NEW.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Draft creator mismatch';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.organization_id, NEW.brand_id, NEW.platform, NEW.article_id)
     IS DISTINCT FROM (OLD.organization_id, OLD.brand_id, OLD.platform, OLD.article_id) THEN
    RAISE EXCEPTION 'Social draft identity is immutable';
  END IF;
  IF (NEW.title, NEW.body, NEW.hashtags) IS DISTINCT FROM (OLD.title, OLD.body, OLD.hashtags) THEN
    IF OLD.status NOT IN ('draft', 'approved') THEN RAISE EXCEPTION 'Historical social output is immutable'; END IF;
    NEW.review_revision := OLD.review_revision + 1;
    NEW.status := 'draft';
    NEW.approved_revision := NULL;
    NEW.approved_account_id := NULL;
    NEW.approved_account_handle := NULL;
    NEW.approved_account_profile_url := NULL;
    NEW.approved_at := NULL;
    NEW.approved_by := NULL;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION authz.guard_social_draft_revision() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_social_draft_revision ON public.social_content_outputs;
CREATE TRIGGER trg_social_draft_revision BEFORE INSERT OR UPDATE ON public.social_content_outputs
FOR EACH ROW EXECUTE FUNCTION authz.guard_social_draft_revision();

-- Private-schema authorized function; the public wrapper is SECURITY INVOKER.
CREATE OR REPLACE FUNCTION authz.approve_social_draft(
  p_brand_id UUID, p_output_id UUID, p_account_id UUID, p_expected_revision INTEGER,
  p_expected_platform TEXT, p_expected_handle TEXT, p_expected_profile_url TEXT
) RETURNS public.social_content_outputs LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_post public.social_content_outputs%ROWTYPE;
  v_account public.integrations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Forbidden: authentication required'; END IF;
  SELECT * INTO v_post FROM public.social_content_outputs WHERE id = p_output_id AND brand_id = p_brand_id FOR UPDATE;
  IF NOT FOUND OR NOT (authz.has_brand_role(v_post.brand_id, ARRAY['strategist','reviewer']) OR authz.is_org_admin(v_post.organization_id)) THEN
    RAISE EXCEPTION 'Forbidden: social draft approval';
  END IF;
  IF v_post.status NOT IN ('draft','approved') OR p_expected_revision IS DISTINCT FROM v_post.review_revision
     OR p_expected_platform IS DISTINCT FROM v_post.platform OR btrim(v_post.body) = '' THEN
    RAISE EXCEPTION 'Stale or invalid draft revision; refresh and review again';
  END IF;
  SELECT * INTO v_account FROM public.integrations
  WHERE id = p_account_id AND brand_id = v_post.brand_id AND organization_id = v_post.organization_id
    AND type = 'custom_webhook' AND status = 'active' FOR SHARE;
  IF NOT FOUND OR v_account.config->>'category' IS DISTINCT FROM 'social_account'
    OR v_account.config->>'platform' IS DISTINCT FROM v_post.platform
    OR v_account.config->>'accountHandle' IS DISTINCT FROM p_expected_handle
    OR COALESCE(v_account.config->>'profileUrl','') IS DISTINCT FROM COALESCE(p_expected_profile_url,'')
    OR btrim(COALESCE(v_account.config->>'accountHandle','')) = '' THEN
    RAISE EXCEPTION 'Account does not match reviewed platform/identity/scope';
  END IF;
  -- Same exact approval is an idempotent read, not a new external action.
  IF v_post.status = 'approved' AND v_post.approved_revision = v_post.review_revision
    AND v_post.approved_account_id = v_account.id AND v_post.approved_account_handle = p_expected_handle
    AND COALESCE(v_post.approved_account_profile_url,'') = COALESCE(p_expected_profile_url,'')
    AND v_post.approved_by IS NOT NULL AND v_post.approved_at IS NOT NULL THEN
    RETURN v_post;
  END IF;
  UPDATE public.social_content_outputs SET
    status = 'approved', publication_mode = 'manual',
    approved_revision = review_revision, approved_account_id = v_account.id,
    approved_account_handle = p_expected_handle, approved_account_profile_url = COALESCE(p_expected_profile_url,''),
    approved_by = auth.uid(), approved_at = now(), updated_at = now()
  WHERE id = v_post.id RETURNING * INTO v_post;
  RETURN v_post;
END;
$$;
REVOKE ALL ON FUNCTION authz.approve_social_draft(UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION authz.approve_social_draft(UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_social_draft(
  p_brand_id UUID, p_output_id UUID, p_account_id UUID, p_expected_revision INTEGER,
  p_expected_platform TEXT, p_expected_handle TEXT, p_expected_profile_url TEXT
) RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT to_jsonb(authz.approve_social_draft(p_brand_id,p_output_id,p_account_id,p_expected_revision,p_expected_platform,p_expected_handle,p_expected_profile_url));
$$;
REVOKE ALL ON FUNCTION public.approve_social_draft(UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_social_draft(UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT) TO authenticated;

-- Read one coherent checked snapshot with no dispatch and no webhook credentials.
CREATE OR REPLACE FUNCTION authz.prepare_social_manual(
  p_brand_id UUID, p_output_id UUID, p_account_id UUID, p_expected_revision INTEGER
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_post public.social_content_outputs%ROWTYPE;
  v_account public.integrations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Forbidden: authentication required'; END IF;
  SELECT * INTO v_post FROM public.social_content_outputs WHERE id = p_output_id AND brand_id = p_brand_id FOR SHARE;
  IF NOT FOUND OR NOT (authz.has_brand_role(v_post.brand_id, ARRAY['strategist','reviewer']) OR authz.is_org_admin(v_post.organization_id)) THEN
    RAISE EXCEPTION 'Forbidden: social draft preparation';
  END IF;
  IF v_post.status <> 'approved' OR v_post.approved_revision IS DISTINCT FROM v_post.review_revision
    OR p_expected_revision IS DISTINCT FROM v_post.review_revision OR v_post.approved_by IS NULL OR v_post.approved_at IS NULL
    OR v_post.approved_account_id IS DISTINCT FROM p_account_id THEN
    RAISE EXCEPTION 'Stale or missing exact draft approval';
  END IF;
  SELECT * INTO v_account FROM public.integrations
  WHERE id = p_account_id AND organization_id = v_post.organization_id AND brand_id = v_post.brand_id
    AND type = 'custom_webhook' AND status = 'active' FOR SHARE;
  IF NOT FOUND OR v_account.config->>'category' IS DISTINCT FROM 'social_account'
    OR v_account.config->>'platform' IS DISTINCT FROM v_post.platform
    OR v_account.config->>'accountHandle' IS DISTINCT FROM v_post.approved_account_handle
    OR COALESCE(v_account.config->>'profileUrl','') IS DISTINCT FROM COALESCE(v_post.approved_account_profile_url,'') THEN
    RAISE EXCEPTION 'Account changed; approve this revision again';
  END IF;
  RETURN jsonb_build_object('post',to_jsonb(v_post),
    'account',jsonb_build_object('id',v_account.id,'type',v_account.type,'status',v_account.status,
    'organization_id',v_account.organization_id,'brand_id',v_account.brand_id,'config',jsonb_build_object(
      'category',v_account.config->>'category','platform',v_account.config->>'platform',
      'accountHandle',v_account.config->>'accountHandle','profileUrl',COALESCE(v_account.config->>'profileUrl',''))));
END;
$$;
REVOKE ALL ON FUNCTION authz.prepare_social_manual(UUID,UUID,UUID,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION authz.prepare_social_manual(UUID,UUID,UUID,INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.prepare_social_manual(
  p_brand_id UUID, p_output_id UUID, p_account_id UUID, p_expected_revision INTEGER
) RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT authz.prepare_social_manual(p_brand_id,p_output_id,p_account_id,p_expected_revision);
$$;
REVOKE ALL ON FUNCTION public.prepare_social_manual(UUID,UUID,UUID,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_social_manual(UUID,UUID,UUID,INTEGER) TO authenticated;
