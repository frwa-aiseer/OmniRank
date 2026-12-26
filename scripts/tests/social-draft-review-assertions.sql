-- Fictional fixture records; run on isolated PostgreSQL only.
INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),('00000000-0000-0000-0000-000000000003');
INSERT INTO public.organizations VALUES ('00000000-0000-0000-0000-000000000010'),('00000000-0000-0000-0000-000000000020');
INSERT INTO public.brands VALUES ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000010'),('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000020');
INSERT INTO authz.fixture_roles VALUES
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','reviewer'),
('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000011','writer'),
('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000021','reviewer');
INSERT INTO public.integrations(id,organization_id,brand_id,type,name,status,config) VALUES
('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','custom_webhook','test','active','{"category":"social_account","platform":"linkedin","accountHandle":"A","profileUrl":"https://linkedin.com/company/a","webhookUrl":"https://example.test/secret"}'),
('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','custom_webhook','test','active','{"category":"social_account","platform":"x","accountHandle":"X","profileUrl":""}'),
('00000000-0000-0000-0000-000000000103','00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000021','custom_webhook','test','active','{"category":"social_account","platform":"linkedin","accountHandle":"Foreign","profileUrl":""}'),
('00000000-0000-0000-0000-000000000104','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','custom_webhook','test','disabled','{"category":"social_account","platform":"linkedin","accountHandle":"Disabled","profileUrl":""}');
INSERT INTO public.social_content_outputs(id,organization_id,brand_id,platform,title,body) VALUES
('00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','linkedin','T','B');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
DO $$
DECLARE p public.social_content_outputs; first_at timestamptz; v jsonb;
BEGIN
  -- Existing direct status and receipt forgery replaced by narrow column grants.
  BEGIN
    UPDATE public.social_content_outputs SET status='approved' WHERE id='00000000-0000-0000-0000-000000000201';
    RAISE EXCEPTION 'unexpected direct status write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.social_content_outputs SET approved_revision=1 WHERE id='00000000-0000-0000-0000-000000000201';
    RAISE EXCEPTION 'unexpected direct approval write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.social_content_outputs(organization_id,brand_id,platform,body,status,publication_mode,created_by)
    VALUES('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000011','linkedin','Forged','approved','manual',auth.uid());
    RAISE EXCEPTION 'unexpected forged insert';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Social output must start%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000102',1,'linkedin','X','');
    RAISE EXCEPTION 'unexpected wrong platform';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Account does not match%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000103',1,'linkedin','Foreign','');
    RAISE EXCEPTION 'unexpected foreign account';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Account does not match%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000104',1,'linkedin','Disabled','');
    RAISE EXCEPTION 'unexpected disabled account';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Account does not match%' THEN RAISE; END IF; END;
  p:=jsonb_populate_record(NULL::public.social_content_outputs,public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',1,'linkedin','A','https://linkedin.com/company/a'));
  IF p.approved_revision<>1 OR p.status<>'approved' OR p.approved_by<>auth.uid() OR p.published_at IS NOT NULL THEN RAISE EXCEPTION 'bad exact approval'; END IF;
  first_at:=p.approved_at;
  p:=jsonb_populate_record(NULL::public.social_content_outputs,public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',1,'linkedin','A','https://linkedin.com/company/a'));
  IF p.approved_at IS DISTINCT FROM first_at THEN RAISE EXCEPTION 'idempotency failure'; END IF;
  v:=public.prepare_social_manual('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',1);
  IF v->'post'->>'body'<>'B' OR v::text LIKE '%webhookUrl%' OR v::text LIKE '%example.test/secret%' THEN RAISE EXCEPTION 'wrong prepared snapshot or leaked webhook'; END IF;
  UPDATE public.social_content_outputs SET body='Changed' WHERE id=p.id;
  SELECT * INTO p FROM public.social_content_outputs WHERE id=p.id;
  IF p.review_revision<>2 OR p.status<>'draft' OR p.approved_revision IS NOT NULL OR p.approved_by IS NOT NULL THEN RAISE EXCEPTION 'edit invalidation failure'; END IF;
  BEGIN
    PERFORM public.prepare_social_manual('00000000-0000-0000-0000-000000000011',p.id,'00000000-0000-0000-0000-000000000101',1);
    RAISE EXCEPTION 'unexpected stale manual preparation';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Stale or missing%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011',p.id,'00000000-0000-0000-0000-000000000101',1,'linkedin','A','https://linkedin.com/company/a');
    RAISE EXCEPTION 'unexpected stale approve';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Stale or invalid%' THEN RAISE; END IF; END;
  RAISE NOTICE 'PASS 1: direct write/forged insert denied; wrong, foreign and disabled accounts denied; exact approval, idempotency, credential-free coherent snapshot, edit invalidation and stale denial.';
END;
$$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$ BEGIN
 BEGIN
  PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'linkedin','A','https://linkedin.com/company/a');
  RAISE EXCEPTION 'writer granted approval';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Forbidden:%' THEN RAISE; END IF; END;
 RAISE NOTICE 'PASS 2: writer approval denied.';
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',false);
DO $$ BEGIN
 BEGIN
  PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'linkedin','A','https://linkedin.com/company/a');
  RAISE EXCEPTION 'foreign reviewer granted approval';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Forbidden:%' THEN RAISE; END IF; END;
 RAISE NOTICE 'PASS 3: foreign reviewer approval denied.';
END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
 BEGIN
  PERFORM public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'linkedin','A','https://linkedin.com/company/a');
  RAISE EXCEPTION 'anon granted approval';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'PASS 4: anonymous invocation denied.';
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
SET ROLE authenticated;
SELECT public.approve_social_draft('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2,'linkedin','A','https://linkedin.com/company/a') IS NOT NULL AS reapproved;
RESET ROLE;
UPDATE public.integrations SET config=jsonb_set(config,'{accountHandle}','"Changed account"') WHERE id='00000000-0000-0000-0000-000000000101';
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN
  PERFORM public.prepare_social_manual('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101',2);
  RAISE EXCEPTION 'changed account granted preparation';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Account changed%' THEN RAISE; END IF; END;
 RAISE NOTICE 'PASS 5: changed account cannot reuse approval.';
END $$;
RESET ROLE;
