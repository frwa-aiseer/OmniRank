-- Trusted-server-only dispatch ledger: one immutable attempt per output, even across
-- process crashes. No external provider or public send endpoint is enabled here.
ALTER TABLE public.social_content_outputs ADD COLUMN dispatch_state TEXT
  CHECK (dispatch_state IN ('claimed','delivery_unknown','confirmed'));
ALTER TABLE public.social_content_outputs DROP CONSTRAINT IF EXISTS social_content_outputs_status_check;
ALTER TABLE public.social_content_outputs ADD CONSTRAINT social_content_outputs_status_check
  CHECK (status IN ('draft','approved','manually_published','archived','platform_published'));

CREATE TABLE public.social_dispatch_ledger (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  output_id UUID NOT NULL UNIQUE REFERENCES public.social_content_outputs(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE RESTRICT,
  account_id UUID NOT NULL REFERENCES public.integrations(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 100),
  provider_account_id TEXT NOT NULL CHECK (length(provider_account_id) BETWEEN 1 AND 250),
  platform TEXT NOT NULL CHECK (platform IN ('linkedin','x','facebook','instagram')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  content_digest TEXT NOT NULL CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  content_snapshot JSONB NOT NULL,
  approved_by UUID NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed','delivery_unknown','confirmed')),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider_post_id TEXT,
  provider_post_url TEXT,
  confirmed_at TIMESTAMPTZ,
  CHECK ((state='confirmed' AND provider_post_id IS NOT NULL AND provider_post_url IS NOT NULL AND confirmed_at IS NOT NULL)
    OR (state<>'confirmed' AND provider_post_id IS NULL AND provider_post_url IS NULL AND confirmed_at IS NULL)),
  UNIQUE(provider_id,platform,provider_post_id)
);
ALTER TABLE public.social_dispatch_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.social_dispatch_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.social_dispatch_ledger TO service_role;
GRANT SELECT, UPDATE ON public.integrations TO service_role;
CREATE POLICY social_dispatch_trusted_read ON public.social_dispatch_ledger FOR SELECT TO service_role USING (true);
CREATE POLICY social_dispatch_trusted_insert ON public.social_dispatch_ledger FOR INSERT TO service_role WITH CHECK (true);
CREATE POLICY social_dispatch_trusted_update ON public.social_dispatch_ledger FOR UPDATE TO service_role USING (true) WITH CHECK (true);
CREATE INDEX idx_social_dispatch_scope ON public.social_dispatch_ledger(organization_id,brand_id);
CREATE INDEX idx_social_dispatch_account ON public.social_dispatch_ledger(account_id);

-- No user may edit/reapprove after a worker claims a delivery. The worker may
-- advance only the delivery fields. No direct client column grants are widened.
CREATE OR REPLACE FUNCTION authz.freeze_claimed_social_draft()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.dispatch_state IS NOT NULL AND
     (NEW.title,NEW.body,NEW.hashtags,NEW.review_revision,NEW.approved_revision,
      NEW.approved_account_id,NEW.approved_account_handle,NEW.approved_account_profile_url,NEW.approved_by,NEW.approved_at)
     IS DISTINCT FROM
     (OLD.title,OLD.body,OLD.hashtags,OLD.review_revision,OLD.approved_revision,
      OLD.approved_account_id,OLD.approved_account_handle,OLD.approved_account_profile_url,OLD.approved_by,OLD.approved_at)
  THEN RAISE EXCEPTION 'Delivery already claimed; reconcile before any change'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION authz.freeze_claimed_social_draft() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trg_social_dispatch_freeze BEFORE UPDATE ON public.social_content_outputs
FOR EACH ROW EXECUTE FUNCTION authz.freeze_claimed_social_draft();

-- Trusted service is the sole caller. The provider account must first have been
-- independently verified by a code-registered adapter, not generic webhook config.
-- A returned existing row is reconciliation-only, never permission to send again.
CREATE FUNCTION public.claim_social_dispatch(
  p_organization_id UUID,p_brand_id UUID,p_output_id UUID,p_account_id UUID,
  p_expected_revision INTEGER,p_provider_id TEXT,p_provider_account_id TEXT,
  p_platform TEXT,p_handle TEXT,p_profile_url TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_post public.social_content_outputs%ROWTYPE;
  v_account public.integrations%ROWTYPE;
  v_entry public.social_dispatch_ledger%ROWTYPE;
  v_snapshot JSONB;
BEGIN
  SELECT * INTO v_post FROM public.social_content_outputs WHERE id=p_output_id
    AND organization_id=p_organization_id AND brand_id=p_brand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No social output in exact scope'; END IF;
  SELECT * INTO v_entry FROM public.social_dispatch_ledger WHERE output_id=p_output_id FOR UPDATE;
  IF FOUND THEN
    IF (v_entry.organization_id,v_entry.brand_id,v_entry.account_id,v_entry.revision,v_entry.provider_id,
      v_entry.provider_account_id,v_entry.platform) IS DISTINCT FROM
      (p_organization_id,p_brand_id,p_account_id,p_expected_revision,p_provider_id,p_provider_account_id,p_platform)
    THEN RAISE EXCEPTION 'Prior delivery exists; reconciliation required'; END IF;
    RETURN jsonb_build_object('claimed',false,'entry',to_jsonb(v_entry));
  END IF;
  IF v_post.status<>'approved' OR v_post.dispatch_state IS NOT NULL OR
     v_post.approved_revision IS DISTINCT FROM p_expected_revision OR
     v_post.review_revision IS DISTINCT FROM p_expected_revision OR
     v_post.approved_account_id IS DISTINCT FROM p_account_id OR
     v_post.approved_by IS NULL OR v_post.approved_at IS NULL OR
     v_post.platform IS DISTINCT FROM p_platform OR
     v_post.approved_account_handle IS DISTINCT FROM p_handle OR
     COALESCE(v_post.approved_account_profile_url,'') IS DISTINCT FROM COALESCE(p_profile_url,'') OR
     btrim(v_post.body)='' OR btrim(COALESCE(p_provider_id,''))='' OR btrim(COALESCE(p_provider_account_id,''))=''
     OR btrim(COALESCE(p_handle,''))='' OR btrim(COALESCE(p_profile_url,''))='' THEN
     RAISE EXCEPTION 'Exact reviewed revision/account required'; END IF;
  SELECT * INTO v_account FROM public.integrations WHERE id=p_account_id AND
    organization_id=p_organization_id AND brand_id=p_brand_id AND type='custom_webhook' AND status='active' FOR SHARE;
  IF NOT FOUND OR v_account.config->>'category' IS DISTINCT FROM 'social_account' OR
     v_account.config->>'platform' IS DISTINCT FROM p_platform OR
     v_account.config->>'accountHandle' IS DISTINCT FROM p_handle OR
     COALESCE(v_account.config->>'profileUrl','') IS DISTINCT FROM COALESCE(p_profile_url,'') THEN
     RAISE EXCEPTION 'Verified provider account no longer matches reviewed account'; END IF;
  v_snapshot := jsonb_build_object('title',v_post.title,'body',v_post.body,'hashtags',v_post.hashtags,
    'platform',v_post.platform,'accountHandle',p_handle,'profileUrl',COALESCE(p_profile_url,''));
  INSERT INTO public.social_dispatch_ledger(output_id,organization_id,brand_id,account_id,provider_id,
    provider_account_id,platform,revision,content_digest,content_snapshot,approved_by,approved_at)
  VALUES(p_output_id,p_organization_id,p_brand_id,p_account_id,p_provider_id,p_provider_account_id,p_platform,
    p_expected_revision,encode(sha256(convert_to(v_snapshot::text,'UTF8')),'hex'),v_snapshot,v_post.approved_by,v_post.approved_at)
  RETURNING * INTO v_entry;
  UPDATE public.social_content_outputs SET dispatch_state='claimed',updated_at=now() WHERE id=p_output_id;
  RETURN jsonb_build_object('claimed',true,'entry',to_jsonb(v_entry));
END;
$$;
REVOKE ALL ON FUNCTION public.claim_social_dispatch(UUID,UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_social_dispatch(UUID,UUID,UUID,UUID,INTEGER,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;

-- A transport response without an independently verified post remains UNKNOWN.
-- Receipt recording is one atomic update of the ledger and displayed output.
CREATE FUNCTION public.record_social_dispatch_receipt(
  p_organization_id UUID,p_brand_id UUID,p_dispatch_id UUID,p_provider_id TEXT,
  p_provider_account_id TEXT,p_content_digest TEXT,p_post_id TEXT,p_post_url TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_entry public.social_dispatch_ledger%ROWTYPE;
  v_output UUID;
  v_pattern TEXT;
BEGIN
  -- Acquire locks in the same output-then-ledger order as the reservation.
  SELECT output_id INTO v_output FROM public.social_dispatch_ledger WHERE id=p_dispatch_id AND
    organization_id=p_organization_id AND brand_id=p_brand_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No dispatch in exact scope'; END IF;
  PERFORM 1 FROM public.social_content_outputs WHERE id=v_output FOR UPDATE;
  SELECT * INTO v_entry FROM public.social_dispatch_ledger WHERE id=p_dispatch_id FOR UPDATE;
  IF (v_entry.provider_id,v_entry.provider_account_id,v_entry.content_digest) IS DISTINCT FROM
     (p_provider_id,p_provider_account_id,p_content_digest) THEN
    RAISE EXCEPTION 'Receipt identity mismatch';
  END IF;
  IF v_entry.state='confirmed' THEN
    IF p_post_id IS NULL AND p_post_url IS NULL THEN RETURN to_jsonb(v_entry); END IF;
    IF (v_entry.provider_post_id,v_entry.provider_post_url) IS DISTINCT FROM (p_post_id,p_post_url) THEN
      RAISE EXCEPTION 'Conflicting confirmation receipt'; END IF;
    RETURN to_jsonb(v_entry);
  END IF;
  -- Only trusted adapter's validated outputs reach this RPC; this independent DB
  -- allowlist additionally excludes host confusion, profile URLs and HTTP.
  v_pattern := CASE v_entry.platform
    WHEN 'linkedin' THEN '^https://(www\.)?linkedin\.com/(feed/update/|posts/)[^/?#]+'
    WHEN 'x' THEN '^https://(www\.)?(x|twitter)\.com/[^/?#]+/status/[^/?#]+'
    WHEN 'facebook' THEN '^https://(www\.|m\.)?facebook\.com/([^/?#]+/posts/[^/?#]+|permalink\.php\?)'
    WHEN 'instagram' THEN '^https://(www\.)?instagram\.com/(p|reel)/[^/?#]+'
  END;
  IF p_post_id IS NULL AND p_post_url IS NULL THEN
    UPDATE public.social_dispatch_ledger SET state='delivery_unknown',updated_at=now()
      WHERE id=p_dispatch_id RETURNING * INTO v_entry;
    UPDATE public.social_content_outputs SET dispatch_state='delivery_unknown',updated_at=now() WHERE id=v_output;
  ELSE
    IF btrim(COALESCE(p_post_id,''))='' OR length(p_post_id)>250 OR length(p_post_url)>2048 OR
       p_post_url IS NULL OR p_post_url !~ v_pattern THEN RAISE EXCEPTION 'Invalid platform post receipt'; END IF;
    UPDATE public.social_dispatch_ledger SET state='confirmed',provider_post_id=p_post_id,provider_post_url=p_post_url,
      confirmed_at=now(),updated_at=now() WHERE id=p_dispatch_id RETURNING * INTO v_entry;
    UPDATE public.social_content_outputs SET dispatch_state='confirmed',status='platform_published',
      publication_mode='platform_confirmed',external_url=p_post_url,published_at=v_entry.confirmed_at,
      published_by=v_entry.approved_by,updated_at=now() WHERE id=v_output;
  END IF;
  RETURN to_jsonb(v_entry);
END;
$$;
REVOKE ALL ON FUNCTION public.record_social_dispatch_receipt(UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_social_dispatch_receipt(UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;

-- A claimed delivery cannot be copied via the manual preparation RPC.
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
  IF v_post.dispatch_state IS NOT NULL OR v_post.status <> 'approved' OR v_post.approved_revision IS DISTINCT FROM v_post.review_revision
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
