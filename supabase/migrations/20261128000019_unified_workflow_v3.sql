-- ============================================================================
-- Migration: 20261128000019_unified_workflow_v3.sql
-- Gate: OR-W01 V3.0 — Unified Content Growth OS Schema
-- Description:
--   Forward migration extending OmniRank for unified V3.0 lifecycle:
--   1. Articles lifecycle extensions (content_type, opportunity/research links,
--      planned_publish_date, publication_mode, assigned_to)
--   2. Website Knowledge (website_pages)
--   3. Idea Discovery & Feedback (idea_discovery_configs, idea_feedback)
--   4. Keyword Intelligence (keyword_sets, keyword_items)
--   5. Content Outlines (content_outlines)
--   6. Intelligent Link Plans (article_link_plans) & Social Outputs (social_content_outputs)
--   7. Growth Brain OR-P11 (google_oauth_connections, gsc_daily_metrics,
--      ga4_daily_metrics, growth_recommendations)
--   8. Automation Engine OR-P12 (automation_rules, workflow_runs, workflow_steps,
--      in_app_notifications)
--   9. Billing & Entitlements OR-P12 (billing_plans, org_subscriptions,
--      usage_entitlement_ledger, stripe_webhook_events)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. EXTEND ARTICLES FOR UNIFIED V3.0 LIFECYCLE
-- ============================================================================
ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS content_type TEXT NOT NULL DEFAULT 'blog_article'
    CHECK (content_type IN ('blog_article', 'social_post', 'product_description', 'service_description', 'blog_social_package'));

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS opportunity_id UUID REFERENCES public.opportunities(id) ON DELETE SET NULL;

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS research_project_id UUID REFERENCES public.research_projects(id) ON DELETE SET NULL;

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS planned_publish_date TIMESTAMPTZ;

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS publication_mode TEXT NOT NULL DEFAULT 'platform_confirmed'
    CHECK (publication_mode IN ('platform_confirmed', 'manual'));

ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_articles_brand_content_type ON public.articles(brand_id, content_type);
CREATE INDEX IF NOT EXISTS idx_articles_opportunity ON public.articles(opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_articles_planned_publish ON public.articles(brand_id, planned_publish_date) WHERE planned_publish_date IS NOT NULL;

-- ============================================================================
-- 2. WEBSITE KNOWLEDGE (website_pages)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.website_pages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id            UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  website_id          UUID REFERENCES public.websites(id) ON DELETE SET NULL,
  url                 TEXT NOT NULL,
  canonical_url       TEXT,
  title               TEXT NOT NULL DEFAULT '',
  meta_description    TEXT NOT NULL DEFAULT '',
  headings            JSONB NOT NULL DEFAULT '[]'::jsonb,
  topic_summary       TEXT NOT NULL DEFAULT '',
  page_type           TEXT NOT NULL DEFAULT 'article'
    CHECK (page_type IN ('homepage', 'product', 'service', 'article', 'docs', 'case_study', 'pricing', 'landing', 'other')),
  content_fingerprint TEXT NOT NULL DEFAULT '',
  word_count          INT NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  link_eligible       BOOLEAN NOT NULL DEFAULT true,
  excluded_by_user    BOOLEAN NOT NULL DEFAULT false,
  source_method       TEXT NOT NULL DEFAULT 'manual_url'
    CHECK (source_method IN ('sitemap', 'manual_url', 'wordpress_sync', 'crawl')),
  last_synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (brand_id, url)
);

CREATE INDEX IF NOT EXISTS idx_website_pages_brand ON public.website_pages(brand_id, page_type);
CREATE INDEX IF NOT EXISTS idx_website_pages_eligible ON public.website_pages(brand_id, link_eligible, excluded_by_user);

ALTER TABLE public.website_pages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "website_pages_select" ON public.website_pages;
CREATE POLICY "website_pages_select" ON public.website_pages
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "website_pages_write" ON public.website_pages;
CREATE POLICY "website_pages_write" ON public.website_pages
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.website_pages TO authenticated;
GRANT ALL ON public.website_pages TO service_role;

-- ============================================================================
-- 3. IDEA DISCOVERY CONFIGS & HUMAN FEEDBACK LEARNING
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.idea_discovery_configs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id             UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE UNIQUE,
  enabled              BOOLEAN NOT NULL DEFAULT false,
  daily_limit          INT NOT NULL DEFAULT 2 CHECK (daily_limit >= 1 AND daily_limit <= 10),
  feed_urls            JSONB NOT NULL DEFAULT '[]'::jsonb,
  topic_filters        JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_topics      JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_run_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.idea_discovery_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "idea_discovery_configs_select" ON public.idea_discovery_configs;
CREATE POLICY "idea_discovery_configs_select" ON public.idea_discovery_configs
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "idea_discovery_configs_write" ON public.idea_discovery_configs;
CREATE POLICY "idea_discovery_configs_write" ON public.idea_discovery_configs
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.idea_discovery_configs TO authenticated;
GRANT ALL ON public.idea_discovery_configs TO service_role;

CREATE TABLE IF NOT EXISTS public.idea_feedback (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  opportunity_id  UUID REFERENCES public.opportunities(id) ON DELETE SET NULL,
  user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decision        TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected', 'edited', 'promoted')),
  reason          TEXT NOT NULL DEFAULT '',
  topic_tags      JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_idea_feedback_brand ON public.idea_feedback(brand_id, created_at DESC);

ALTER TABLE public.idea_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "idea_feedback_select" ON public.idea_feedback;
CREATE POLICY "idea_feedback_select" ON public.idea_feedback
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "idea_feedback_insert" ON public.idea_feedback;
CREATE POLICY "idea_feedback_insert" ON public.idea_feedback
  FOR INSERT TO authenticated
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT ON public.idea_feedback TO authenticated;
GRANT ALL ON public.idea_feedback TO service_role;

-- ============================================================================
-- 4. KEYWORD INTELLIGENCE ENGINE (keyword_sets, keyword_items)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.keyword_sets (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id             UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id           UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  opportunity_id       UUID REFERENCES public.opportunities(id) ON DELETE SET NULL,
  version_number       INT NOT NULL DEFAULT 1 CHECK (version_number >= 1),
  topic                TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  competitor_urls      JSONB NOT NULL DEFAULT '[]'::jsonb,
  competitor_gap_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by           UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_keyword_sets_brand ON public.keyword_sets(brand_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_keyword_sets_article ON public.keyword_sets(article_id) WHERE article_id IS NOT NULL;

ALTER TABLE public.keyword_sets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "keyword_sets_select" ON public.keyword_sets;
CREATE POLICY "keyword_sets_select" ON public.keyword_sets
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "keyword_sets_write" ON public.keyword_sets;
CREATE POLICY "keyword_sets_write" ON public.keyword_sets
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.keyword_sets TO authenticated;
GRANT ALL ON public.keyword_sets TO service_role;

CREATE TABLE IF NOT EXISTS public.keyword_items (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id                UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  keyword_set_id          UUID NOT NULL REFERENCES public.keyword_sets(id) ON DELETE CASCADE,
  keyword                 TEXT NOT NULL,
  keyword_role            TEXT NOT NULL DEFAULT 'secondary'
    CHECK (keyword_role IN ('primary', 'secondary', 'long_tail', 'question', 'entity')),
  search_intent           TEXT NOT NULL DEFAULT 'informational'
    CHECK (search_intent IN ('informational', 'commercial', 'transactional', 'navigational', 'comparison')),
  opportunity_score       INT NOT NULL DEFAULT 0 CHECK (opportunity_score >= 0 AND opportunity_score <= 100),
  score_breakdown         JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_provenance       JSONB NOT NULL DEFAULT '[]'::jsonb,
  external_metrics_status TEXT NOT NULL DEFAULT 'not_available'
    CHECK (external_metrics_status IN ('not_available', 'gsc_live')),
  gsc_impressions         INT,
  gsc_clicks              INT,
  gsc_ctr                 NUMERIC(8,4),
  gsc_position            NUMERIC(8,2),
  selected                BOOLEAN NOT NULL DEFAULT true,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_keyword_items_set ON public.keyword_items(keyword_set_id, opportunity_score DESC);

ALTER TABLE public.keyword_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "keyword_items_select" ON public.keyword_items;
CREATE POLICY "keyword_items_select" ON public.keyword_items
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "keyword_items_write" ON public.keyword_items;
CREATE POLICY "keyword_items_write" ON public.keyword_items
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.keyword_items TO authenticated;
GRANT ALL ON public.keyword_items TO service_role;

-- ============================================================================
-- 5. CONTENT OUTLINES (content_outlines — immutable once approved)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.content_outlines (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id             UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id           UUID REFERENCES public.articles(id) ON DELETE CASCADE,
  keyword_set_id       UUID REFERENCES public.keyword_sets(id) ON DELETE SET NULL,
  version_number       INT NOT NULL DEFAULT 1 CHECK (version_number >= 1),
  title                TEXT NOT NULL,
  seo_title            TEXT NOT NULL DEFAULT '',
  meta_description     TEXT NOT NULL DEFAULT '',
  target_audience      TEXT NOT NULL DEFAULT '',
  search_intent        TEXT NOT NULL DEFAULT 'informational',
  sections             JSONB NOT NULL DEFAULT '[]'::jsonb,
  faq_items            JSONB NOT NULL DEFAULT '[]'::jsonb,
  key_takeaways        JSONB NOT NULL DEFAULT '[]'::jsonb,
  internal_link_targets JSONB NOT NULL DEFAULT '[]'::jsonb,
  visual_plan          JSONB NOT NULL DEFAULT '[]'::jsonb,
  status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  created_by           UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_outlines_article ON public.content_outlines(article_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_content_outlines_brand ON public.content_outlines(brand_id, created_at DESC);

ALTER TABLE public.content_outlines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "content_outlines_select" ON public.content_outlines;
CREATE POLICY "content_outlines_select" ON public.content_outlines
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "content_outlines_write" ON public.content_outlines;
CREATE POLICY "content_outlines_write" ON public.content_outlines
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_outlines TO authenticated;
GRANT ALL ON public.content_outlines TO service_role;

-- Prevent mutating an already-approved outline (must create a new version)
CREATE OR REPLACE FUNCTION public.fn_protect_approved_outline()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'approved' AND NEW.status != 'superseded' THEN
    IF NEW.sections IS DISTINCT FROM OLD.sections
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.seo_title IS DISTINCT FROM OLD.seo_title
      OR NEW.faq_items IS DISTINCT FROM OLD.faq_items THEN
      RAISE EXCEPTION 'Approved content outlines are immutable; create a new version instead.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_approved_outline ON public.content_outlines;
CREATE TRIGGER trg_protect_approved_outline
  BEFORE UPDATE ON public.content_outlines
  FOR EACH ROW EXECUTE FUNCTION public.fn_protect_approved_outline();

-- ============================================================================
-- 6. INTELLIGENT LINK PLANS & SOCIAL CONTENT OUTPUTS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.article_link_plans (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id          UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id        UUID NOT NULL REFERENCES public.articles(id) ON DELETE CASCADE,
  website_page_id   UUID REFERENCES public.website_pages(id) ON DELETE SET NULL,
  link_type         TEXT NOT NULL DEFAULT 'internal' CHECK (link_type IN ('internal', 'external')),
  target_url        TEXT NOT NULL,
  anchor_text       TEXT NOT NULL,
  placement_section TEXT NOT NULL DEFAULT '',
  rationale         TEXT NOT NULL DEFAULT '',
  relevance_score   INT NOT NULL DEFAULT 0 CHECK (relevance_score >= 0 AND relevance_score <= 100),
  status            TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'accepted', 'rejected')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_article_link_plans_article ON public.article_link_plans(article_id, status);

ALTER TABLE public.article_link_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "article_link_plans_select" ON public.article_link_plans;
CREATE POLICY "article_link_plans_select" ON public.article_link_plans
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "article_link_plans_write" ON public.article_link_plans;
CREATE POLICY "article_link_plans_write" ON public.article_link_plans
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.article_link_plans TO authenticated;
GRANT ALL ON public.article_link_plans TO service_role;

CREATE TABLE IF NOT EXISTS public.social_content_outputs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id          UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id        UUID REFERENCES public.articles(id) ON DELETE CASCADE,
  platform          TEXT NOT NULL CHECK (platform IN ('linkedin', 'x', 'facebook', 'instagram')),
  title             TEXT NOT NULL DEFAULT '',
  body              TEXT NOT NULL,
  hashtags          JSONB NOT NULL DEFAULT '[]'::jsonb,
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'manually_published', 'archived')),
  publication_mode  TEXT NOT NULL DEFAULT 'manual' CHECK (publication_mode IN ('manual', 'platform_confirmed')),
  external_url      TEXT,
  published_at      TIMESTAMPTZ,
  published_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_social_outputs_brand ON public.social_content_outputs(brand_id, platform);
CREATE INDEX IF NOT EXISTS idx_social_outputs_article ON public.social_content_outputs(article_id) WHERE article_id IS NOT NULL;

ALTER TABLE public.social_content_outputs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "social_content_outputs_select" ON public.social_content_outputs;
CREATE POLICY "social_content_outputs_select" ON public.social_content_outputs
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "social_content_outputs_write" ON public.social_content_outputs;
CREATE POLICY "social_content_outputs_write" ON public.social_content_outputs
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer', 'reviewer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_content_outputs TO authenticated;
GRANT ALL ON public.social_content_outputs TO service_role;

-- ============================================================================
-- 7. GROWTH BRAIN OR-P11 (GSC + GA4 + RECOMMENDATIONS)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.google_oauth_connections (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id             UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE UNIQUE,
  gsc_site_url         TEXT,
  ga4_property_id      TEXT,
  account_email        TEXT,
  status               TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected', 'connected', 'token_expired', 'error')),
  scopes               JSONB NOT NULL DEFAULT '[]'::jsonb,
  credential_ref       UUID REFERENCES public.protected_credentials(id) ON DELETE SET NULL,
  last_synced_at       TIMESTAMPTZ,
  last_error           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.google_oauth_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "google_oauth_connections_select" ON public.google_oauth_connections;
CREATE POLICY "google_oauth_connections_select" ON public.google_oauth_connections
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "google_oauth_connections_write" ON public.google_oauth_connections;
CREATE POLICY "google_oauth_connections_write" ON public.google_oauth_connections
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_oauth_connections TO authenticated;
GRANT ALL ON public.google_oauth_connections TO service_role;

CREATE TABLE IF NOT EXISTS public.gsc_daily_metrics (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  metric_date     DATE NOT NULL,
  query           TEXT NOT NULL DEFAULT '',
  page_url        TEXT NOT NULL DEFAULT '',
  impressions     INT NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks          INT NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  ctr             NUMERIC(8,4) NOT NULL DEFAULT 0,
  avg_position    NUMERIC(8,2) NOT NULL DEFAULT 0,
  synced_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (brand_id, metric_date, query, page_url)
);

CREATE INDEX IF NOT EXISTS idx_gsc_daily_metrics_brand_date ON public.gsc_daily_metrics(brand_id, metric_date DESC);

ALTER TABLE public.gsc_daily_metrics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "gsc_daily_metrics_select" ON public.gsc_daily_metrics;
CREATE POLICY "gsc_daily_metrics_select" ON public.gsc_daily_metrics
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

GRANT SELECT ON public.gsc_daily_metrics TO authenticated;
GRANT ALL ON public.gsc_daily_metrics TO service_role;

CREATE TABLE IF NOT EXISTS public.ga4_daily_metrics (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id               UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  metric_date            DATE NOT NULL,
  page_path              TEXT NOT NULL DEFAULT '',
  sessions               INT NOT NULL DEFAULT 0 CHECK (sessions >= 0),
  engaged_sessions       INT NOT NULL DEFAULT 0 CHECK (engaged_sessions >= 0),
  conversions            INT NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  avg_engagement_seconds NUMERIC(10,2) NOT NULL DEFAULT 0,
  synced_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (brand_id, metric_date, page_path)
);

CREATE INDEX IF NOT EXISTS idx_ga4_daily_metrics_brand_date ON public.ga4_daily_metrics(brand_id, metric_date DESC);

ALTER TABLE public.ga4_daily_metrics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ga4_daily_metrics_select" ON public.ga4_daily_metrics;
CREATE POLICY "ga4_daily_metrics_select" ON public.ga4_daily_metrics
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

GRANT SELECT ON public.ga4_daily_metrics TO authenticated;
GRANT ALL ON public.ga4_daily_metrics TO service_role;

CREATE TABLE IF NOT EXISTS public.growth_recommendations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id              UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  article_id            UUID REFERENCES public.articles(id) ON DELETE SET NULL,
  recommendation_type   TEXT NOT NULL
    CHECK (recommendation_type IN ('ctr_optimization', 'content_refresh', 'striking_distance', 'decay_alert', 'new_query_cluster', 'conversion_gap')),
  title                 TEXT NOT NULL,
  rationale             TEXT NOT NULL,
  evidence_metrics      JSONB NOT NULL DEFAULT '{}'::jsonb,
  priority_score        INT NOT NULL DEFAULT 50 CHECK (priority_score >= 0 AND priority_score <= 100),
  status                TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'converted_to_idea', 'dismissed')),
  linked_opportunity_id UUID REFERENCES public.opportunities(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_growth_recs_brand_status ON public.growth_recommendations(brand_id, status, priority_score DESC);

ALTER TABLE public.growth_recommendations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "growth_recommendations_select" ON public.growth_recommendations;
CREATE POLICY "growth_recommendations_select" ON public.growth_recommendations
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "growth_recommendations_write" ON public.growth_recommendations;
CREATE POLICY "growth_recommendations_write" ON public.growth_recommendations
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist', 'writer'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.growth_recommendations TO authenticated;
GRANT ALL ON public.growth_recommendations TO service_role;

-- ============================================================================
-- 8. AUTOMATION ENGINE & IN-APP NOTIFICATIONS (OR-P12)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.automation_rules (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  template_code   TEXT NOT NULL
    CHECK (template_code IN ('daily_idea_discovery', 'website_knowledge_sync', 'scheduled_publish_dispatch', 'growth_metrics_sync', 'content_refresh_scan')),
  schedule_cron   TEXT NOT NULL DEFAULT '0 8 * * *',
  config          JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled         BOOLEAN NOT NULL DEFAULT false,
  last_run_at     TIMESTAMPTZ,
  created_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automation_rules_brand ON public.automation_rules(brand_id, enabled);

ALTER TABLE public.automation_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "automation_rules_select" ON public.automation_rules;
CREATE POLICY "automation_rules_select" ON public.automation_rules
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "automation_rules_write" ON public.automation_rules;
CREATE POLICY "automation_rules_write" ON public.automation_rules
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.automation_rules TO authenticated;
GRANT ALL ON public.automation_rules TO service_role;

CREATE TABLE IF NOT EXISTS public.workflow_runs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  rule_id         UUID REFERENCES public.automation_rules(id) ON DELETE SET NULL,
  workflow_type   TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempts        INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts    INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_summary  JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message   TEXT,
  triggered_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at      TIMESTAMPTZ,
  finished_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (brand_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_brand_status ON public.workflow_runs(brand_id, status, created_at DESC);

ALTER TABLE public.workflow_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "workflow_runs_select" ON public.workflow_runs;
CREATE POLICY "workflow_runs_select" ON public.workflow_runs
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

DROP POLICY IF EXISTS "workflow_runs_write" ON public.workflow_runs;
CREATE POLICY "workflow_runs_write" ON public.workflow_runs
  FOR ALL TO authenticated
  USING (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  )
  WITH CHECK (
    authz.has_brand_role(brand_id, ARRAY['strategist'])
    OR authz.is_org_admin(organization_id)
  );

GRANT SELECT, INSERT, UPDATE ON public.workflow_runs TO authenticated;
GRANT ALL ON public.workflow_runs TO service_role;

CREATE TABLE IF NOT EXISTS public.workflow_steps (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  run_id          UUID NOT NULL REFERENCES public.workflow_runs(id) ON DELETE CASCADE,
  step_name       TEXT NOT NULL,
  step_order      INT NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped')),
  input_summary   JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_summary  JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message   TEXT,
  started_at      TIMESTAMPTZ,
  finished_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_steps_run ON public.workflow_steps(run_id, step_order);

ALTER TABLE public.workflow_steps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "workflow_steps_select" ON public.workflow_steps;
CREATE POLICY "workflow_steps_select" ON public.workflow_steps
  FOR SELECT TO authenticated
  USING (authz.can_view_brand(brand_id));

GRANT SELECT ON public.workflow_steps TO authenticated;
GRANT ALL ON public.workflow_steps TO service_role;

CREATE TABLE IF NOT EXISTS public.in_app_notifications (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID REFERENCES public.brands(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category        TEXT NOT NULL DEFAULT 'workflow'
    CHECK (category IN ('workflow', 'approval', 'publishing', 'growth', 'billing', 'system')),
  title           TEXT NOT NULL,
  message         TEXT NOT NULL,
  link_path       TEXT,
  read_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.in_app_notifications(user_id, read_at, created_at DESC);

ALTER TABLE public.in_app_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "in_app_notifications_self" ON public.in_app_notifications;
CREATE POLICY "in_app_notifications_self" ON public.in_app_notifications
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, UPDATE ON public.in_app_notifications TO authenticated;
GRANT ALL ON public.in_app_notifications TO service_role;

-- ============================================================================
-- 9. BILLING & ENTITLEMENTS (OR-P12 — SERVER-AUTHORITATIVE)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.billing_plans (
  code                       TEXT PRIMARY KEY,
  name                       TEXT NOT NULL,
  monthly_article_runs_limit INT NOT NULL CHECK (monthly_article_runs_limit >= 0),
  monthly_ai_budget_usd      NUMERIC(10,2) NOT NULL DEFAULT 5.00 CHECK (monthly_ai_budget_usd >= 0),
  max_brands                 INT NOT NULL DEFAULT 3 CHECK (max_brands >= 1),
  features                   JSONB NOT NULL DEFAULT '{}'::jsonb,
  active                     BOOLEAN NOT NULL DEFAULT true,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.billing_plans (code, name, monthly_article_runs_limit, monthly_ai_budget_usd, max_brands, features)
VALUES
  ('alpha_free', 'Alpha Free', 25, 5.00, 3, '{"multiAgent": true, "wordpress": true, "socialOutputs": true}'::jsonb),
  ('growth_sandbox', 'Growth (Sandbox)', 100, 25.00, 10, '{"multiAgent": true, "wordpress": true, "socialOutputs": true, "priorityQueue": true}'::jsonb),
  ('scale_sandbox', 'Scale (Sandbox)', 500, 100.00, 50, '{"multiAgent": true, "wordpress": true, "socialOutputs": true, "priorityQueue": true, "customAutomation": true}'::jsonb)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.billing_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "billing_plans_read" ON public.billing_plans;
CREATE POLICY "billing_plans_read" ON public.billing_plans
  FOR SELECT TO authenticated
  USING (true);

GRANT SELECT ON public.billing_plans TO authenticated;
GRANT ALL ON public.billing_plans TO service_role;

CREATE TABLE IF NOT EXISTS public.org_subscriptions (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE UNIQUE,
  plan_code              TEXT NOT NULL REFERENCES public.billing_plans(code) DEFAULT 'alpha_free',
  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  status                 TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'incomplete')),
  current_period_start   TIMESTAMPTZ NOT NULL DEFAULT DATE_TRUNC('month', NOW()),
  current_period_end     TIMESTAMPTZ NOT NULL DEFAULT (DATE_TRUNC('month', NOW()) + INTERVAL '1 month'),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.org_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_subscriptions_select" ON public.org_subscriptions;
CREATE POLICY "org_subscriptions_select" ON public.org_subscriptions
  FOR SELECT TO authenticated
  USING (authz.is_org_admin(organization_id));

REVOKE INSERT, UPDATE, DELETE ON public.org_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.org_subscriptions TO authenticated;
GRANT ALL ON public.org_subscriptions TO service_role;

CREATE TABLE IF NOT EXISTS public.usage_entitlement_ledger (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID REFERENCES public.brands(id) ON DELETE SET NULL,
  user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  metric_code     TEXT NOT NULL CHECK (metric_code IN ('article_run', 'outline_generation', 'keyword_research', 'social_pack')),
  quantity        INT NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  reference_id    TEXT,
  period_key      TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM'),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_usage_entitlement_org_period
  ON public.usage_entitlement_ledger(organization_id, metric_code, period_key);

ALTER TABLE public.usage_entitlement_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "usage_entitlement_select" ON public.usage_entitlement_ledger;
CREATE POLICY "usage_entitlement_select" ON public.usage_entitlement_ledger
  FOR SELECT TO authenticated
  USING (authz.is_org_admin(organization_id));

REVOKE INSERT, UPDATE, DELETE ON public.usage_entitlement_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.usage_entitlement_ledger TO authenticated;
GRANT ALL ON public.usage_entitlement_ledger TO service_role;

CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_event_id TEXT NOT NULL UNIQUE,
  event_type      TEXT NOT NULL,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  status          TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'failed')),
  processed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.stripe_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.stripe_webhook_events TO service_role;
