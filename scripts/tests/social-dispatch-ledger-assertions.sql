-- Run after prior draft-review fixture/assertions, in isolated DB only.
UPDATE public.integrations SET config=jsonb_set(config,'{accountHandle}','"A"') WHERE id='00000000-0000-0000-0000-000000000101';
-- Fixture RLS service role emulates Supabase's trusted role only in this local DB.
ALTER ROLE service_role BYPASSRLS;
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_social_dispatch('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'fixture','remote-a','linkedin','A','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected user dispatch';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM COUNT(*) FROM public.social_dispatch_ledger;
    RAISE EXCEPTION 'unexpected user ledger read';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.social_content_outputs SET dispatch_state='confirmed' WHERE id='00000000-0000-0000-0000-000000000201';
    RAISE EXCEPTION 'unexpected user forged state';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM public.record_social_dispatch_receipt(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'unexpected anon receipt permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$
DECLARE r JSONB; e JSONB; previous JSONB; v public.social_content_outputs;
BEGIN
  BEGIN
    PERFORM public.claim_social_dispatch('00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'fixture','remote-a','linkedin','A','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected foreign dispatch';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'No social output%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.claim_social_dispatch('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',1,'fixture','remote-a','linkedin','A','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected stale dispatch';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Exact reviewed%' THEN RAISE; END IF; END;
  r:=public.claim_social_dispatch('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'fixture','remote-a','linkedin','A','https://linkedin.com/company/a');
  e:=r->'entry';
  IF r->>'claimed'<>'true' OR e->>'state'<>'claimed' OR e->'content_snapshot'->>'body'<>'Changed' OR
     length(e->>'content_digest')<>64 OR e::text LIKE '%webhookUrl%' THEN RAISE EXCEPTION 'bad immutable claim'; END IF;
  previous:=public.claim_social_dispatch('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'fixture','remote-a','linkedin','A','https://linkedin.com/company/a');
  IF previous->>'claimed'<>'false' OR previous->'entry'->>'id'<>e->>'id' THEN RAISE EXCEPTION 'duplicate claim'; END IF;
  BEGIN
    PERFORM public.claim_social_dispatch('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'other-provider','remote-a','linkedin','A','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected alternate dispatch';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Prior delivery%' THEN RAISE; END IF; END;
  r:=public.record_social_dispatch_receipt((e->>'organization_id')::uuid,(e->>'brand_id')::uuid,(e->>'id')::uuid,'fixture','remote-a',e->>'content_digest',NULL,NULL);
  SELECT * INTO v FROM public.social_content_outputs WHERE id=(e->>'output_id')::uuid;
  IF r->>'state'<>'delivery_unknown' OR v.status<>'approved' OR v.published_at IS NOT NULL OR v.dispatch_state<>'delivery_unknown'
    THEN RAISE EXCEPTION 'ambiguous delivery misrepresented'; END IF;
  BEGIN
    PERFORM public.record_social_dispatch_receipt((e->>'organization_id')::uuid,(e->>'brand_id')::uuid,(e->>'id')::uuid,'fixture','wrong',e->>'content_digest','p1','https://linkedin.com/posts/a');
    RAISE EXCEPTION 'unexpected wrong-account receipt';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Receipt identity%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.record_social_dispatch_receipt((e->>'organization_id')::uuid,(e->>'brand_id')::uuid,(e->>'id')::uuid,'fixture','remote-a',e->>'content_digest','p1','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected profile URL receipt';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Invalid platform%' THEN RAISE; END IF; END;
END $$;
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    UPDATE public.social_content_outputs SET body='Unsafe edit' WHERE id='00000000-0000-0000-0000-000000000201';
    RAISE EXCEPTION 'unexpected changed claimed content';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Delivery already claimed%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.prepare_social_manual('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2);
    RAISE EXCEPTION 'unexpected manual duplicate';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Stale or missing%' THEN RAISE; END IF; END;
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$
DECLARE e public.social_dispatch_ledger; r JSONB; v public.social_content_outputs;
BEGIN
  SELECT * INTO e FROM public.social_dispatch_ledger;
  r:=public.record_social_dispatch_receipt(e.organization_id,e.brand_id,e.id,e.provider_id,e.provider_account_id,e.content_digest,'p1','https://linkedin.com/posts/fixture');
  SELECT * INTO v FROM public.social_content_outputs WHERE id=e.output_id;
  IF r->>'state'<>'confirmed' OR v.status<>'platform_published' OR v.publication_mode<>'platform_confirmed' OR
    v.dispatch_state<>'confirmed' OR v.external_url<>'https://linkedin.com/posts/fixture' OR v.published_at IS NULL THEN RAISE EXCEPTION 'receipt not committed atomically'; END IF;
  IF public.record_social_dispatch_receipt(e.organization_id,e.brand_id,e.id,e.provider_id,e.provider_account_id,e.content_digest,NULL,NULL)->>'state'<>'confirmed' THEN RAISE EXCEPTION 'known confirmed downgraded'; END IF;
  IF public.record_social_dispatch_receipt(e.organization_id,e.brand_id,e.id,e.provider_id,e.provider_account_id,e.content_digest,'p1','https://linkedin.com/posts/fixture')->>'state'<>'confirmed' THEN RAISE EXCEPTION 'receipt duplicate'; END IF;
  BEGIN
    PERFORM public.record_social_dispatch_receipt(e.organization_id,e.brand_id,e.id,e.provider_id,e.provider_account_id,e.content_digest,'p2','https://linkedin.com/posts/other');
    RAISE EXCEPTION 'unexpected conflicting receipt';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Conflicting confirmation%' THEN RAISE; END IF; END;
  IF (SELECT COUNT(*) FROM public.social_dispatch_ledger)<>1 THEN RAISE EXCEPTION 'duplicate ledger'; END IF;
END $$;
RESET ROLE;
SELECT 'PASS: trusted-only ledger, foreign/stale rejection, durable claim/replay, uncertainty lock, exact receipt, atomic confirmation and no downgrade' AS assertion;
