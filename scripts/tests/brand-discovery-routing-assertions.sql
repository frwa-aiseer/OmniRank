-- Apply only in isolated local test DB, after existing config DDL and v3 tenant trigger.
INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-000000000301'),('00000000-0000-0000-0000-000000000302'),('00000000-0000-0000-0000-000000000303');
INSERT INTO public.organizations VALUES ('00000000-0000-0000-0000-000000000310'),('00000000-0000-0000-0000-000000000320');
INSERT INTO public.brands VALUES ('00000000-0000-0000-0000-000000000311','00000000-0000-0000-0000-000000000310'),('00000000-0000-0000-0000-000000000321','00000000-0000-0000-0000-000000000320');
INSERT INTO authz.fixture_roles VALUES
('00000000-0000-0000-0000-000000000301','00000000-0000-0000-0000-000000000311','strategist'),
('00000000-0000-0000-0000-000000000302','00000000-0000-0000-0000-000000000311','writer'),
('00000000-0000-0000-0000-000000000303','00000000-0000-0000-0000-000000000321','strategist');
-- Existing row simulates preconfigured legacy feeds: absent new config is unchanged.
INSERT INTO public.idea_discovery_configs(organization_id,brand_id,feed_urls) VALUES
('00000000-0000-0000-0000-000000000310','00000000-0000-0000-0000-000000000311','["https://legacy.test/feed"]');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000301',false);
DO $$
DECLARE v public.idea_discovery_configs;
BEGIN
 SELECT * INTO v FROM public.idea_discovery_configs WHERE brand_id='00000000-0000-0000-0000-000000000311';
 IF v.routing_config IS NOT NULL OR v.enabled<>false OR v.feed_urls<>'["https://legacy.test/feed"]'::jsonb THEN RAISE EXCEPTION 'Legacy config changed'; END IF;
 UPDATE public.idea_discovery_configs SET routing_config='{"version":1,"niche":"Fixture","topicFilters":["energy"],"excludedTopics":[],"sourceFamilies":[{"label":"Sources","stage":"primary","feedUrls":["https://example.test/feed"]}]}' WHERE id=v.id;
 SELECT * INTO v FROM public.idea_discovery_configs WHERE id=v.id;
 IF v.routing_config->>'niche'<>'Fixture' OR v.enabled<>false OR v.feed_urls<>'["https://legacy.test/feed"]'::jsonb THEN RAISE EXCEPTION 'Scoped config or legacy preservation failed'; END IF;
 BEGIN
  UPDATE public.idea_discovery_configs SET routing_config='{"version":2}' WHERE id=v.id;
  RAISE EXCEPTION 'Unexpected invalid shape';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.idea_discovery_configs SET organization_id='00000000-0000-0000-0000-000000000320' WHERE id=v.id;
  RAISE EXCEPTION 'Unexpected tenant movement';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Tenant boundary violation%' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO public.idea_discovery_configs(organization_id,brand_id)
  VALUES('00000000-0000-0000-0000-000000000310','00000000-0000-0000-0000-000000000321');
  RAISE EXCEPTION 'Unexpected foreign brand insert';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Cross-tenant reference denied%' THEN RAISE; END IF; WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000302',false);
DO $$ BEGIN
 UPDATE public.idea_discovery_configs SET enabled=true WHERE brand_id='00000000-0000-0000-0000-000000000311';
 IF FOUND THEN RAISE EXCEPTION 'Writer changed config'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000303',false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.idea_discovery_configs WHERE brand_id='00000000-0000-0000-0000-000000000311') THEN RAISE EXCEPTION 'Foreign brand config visible'; END IF;
 UPDATE public.idea_discovery_configs SET enabled=true WHERE brand_id='00000000-0000-0000-0000-000000000311';
 IF FOUND THEN RAISE EXCEPTION 'Foreign brand changed config'; END IF;
END $$;
RESET ROLE;
SELECT 'PASS: existing config, legacy preservation, disabled default, scoped update, malformed config, writer and cross-tenant denial' AS assertion;
