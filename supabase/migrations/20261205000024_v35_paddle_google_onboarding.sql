-- ============================================================================
-- Migration 00024: OR-W01 V3.5 — Provider-Neutral Paddle Billing, Multi-Tenant
-- Google OAuth & Property Selection, and Resumable Customer Onboarding
-- ============================================================================
-- Forward-only additive migration. Preserves all historical rows and tables.

-- ----------------------------------------------------------------------------
-- 1. PROVIDER-NEUTRAL BILLING PLANS & PADDLE SUBSCRIPTION FIELDS
-- ----------------------------------------------------------------------------
ALTER TABLE public.billing_plans
  ADD COLUMN IF NOT EXISTS billing_interval TEXT NOT NULL DEFAULT 'month'
    CHECK (billing_interval IN ('month', 'year', 'free')),
  ADD COLUMN IF NOT EXISTS price_usd_cents INTEGER NOT NULL DEFAULT 0
    CHECK (price_usd_cents >= 0),
  ADD COLUMN IF NOT EXISTS provider_product_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_price_id TEXT,
  ADD COLUMN IF NOT EXISTS is_test_pricing BOOLEAN NOT NULL DEFAULT true;

UPDATE public.billing_plans
SET billing_interval = 'free', price_usd_cents = 0, is_test_pricing = true
WHERE code = 'alpha_free';

INSERT INTO public.billing_plans (
  code, name, monthly_article_runs_limit, monthly_ai_budget_usd, max_brands,
  features, active, billing_interval, price_usd_cents, is_test_pricing
) VALUES
  (
    'alpha_free', 'Alpha Free', 25, 5.00, 3,
    '{"wordpress": true, "gsc_ga4": true, "paddle_checkout_required": false, "label": "Free Alpha Plan"}'::jsonb,
    true, 'free', 0, true
  ),
  (
    'starter_monthly', 'Starter (Test Pricing)', 60, 15.00, 3,
    '{"wordpress": true, "gsc_ga4": true, "automation": true, "label": "Sandbox Test Pricing Only"}'::jsonb,
    true, 'month', 2900, true
  ),
  (
    'growth_monthly', 'Growth (Test Pricing)', 200, 50.00, 10,
    '{"wordpress": true, "gsc_ga4": true, "automation": true, "priority_routing": true, "label": "Sandbox Test Pricing Only"}'::jsonb,
    true, 'month', 7900, true
  ),
  (
    'scale_monthly', 'Scale (Test Pricing)', 500, 150.00, 25,
    '{"wordpress": true, "gsc_ga4": true, "automation": true, "priority_routing": true, "multi_brand": true, "label": "Sandbox Test Pricing Only"}'::jsonb,
    true, 'month', 19900, true
  )
ON CONFLICT (code) DO UPDATE SET
  billing_interval = EXCLUDED.billing_interval,
  price_usd_cents = EXCLUDED.price_usd_cents,
  is_test_pricing = EXCLUDED.is_test_pricing;

ALTER TABLE public.org_subscriptions
  ADD COLUMN IF NOT EXISTS billing_provider TEXT NOT NULL DEFAULT 'free'
    CHECK (billing_provider IN ('free', 'paddle', 'legacy_stripe')),
  ADD COLUMN IF NOT EXISTS provider_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_product_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_price_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS billing_interval TEXT NOT NULL DEFAULT 'free'
    CHECK (billing_interval IN ('month', 'year', 'free')),
  ADD COLUMN IF NOT EXISTS cancellation_state TEXT NOT NULL DEFAULT 'none'
    CHECK (cancellation_state IN ('none', 'scheduled_cancel', 'canceled', 'paused')),
  ADD COLUMN IF NOT EXISTS entitlement_state TEXT NOT NULL DEFAULT 'active'
    CHECK (entitlement_state IN ('active', 'grace_period', 'suspended', 'free_fallback')),
  ADD COLUMN IF NOT EXISTS last_provider_event_at TIMESTAMPTZ;

ALTER TABLE public.org_subscriptions
  DROP CONSTRAINT IF EXISTS org_subscriptions_status_check;

ALTER TABLE public.org_subscriptions
  ADD CONSTRAINT org_subscriptions_status_check
  CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'incomplete', 'paused', 'expired'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_org_subscriptions_provider_sub
  ON public.org_subscriptions (billing_provider, provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL;

-- Provider-neutral durable billing webhook events table (service_role only)
CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_provider TEXT NOT NULL CHECK (billing_provider IN ('paddle')),
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  occurred_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'processed', 'failed', 'ignored_out_of_order')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (billing_provider, provider_event_id)
);

ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;

-- Server-bound checkout sessions (prevents client price/org/entitlement forgery)
CREATE TABLE IF NOT EXISTS public.billing_checkout_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  initiated_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  billing_provider TEXT NOT NULL DEFAULT 'paddle' CHECK (billing_provider IN ('paddle')),
  plan_code TEXT NOT NULL REFERENCES public.billing_plans(code),
  provider_price_id TEXT NOT NULL,
  provider_transaction_id TEXT,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'completed', 'abandoned', 'failed')),
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, idempotency_key)
);

ALTER TABLE public.billing_checkout_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS billing_checkout_sessions_select ON public.billing_checkout_sessions;
CREATE POLICY billing_checkout_sessions_select
  ON public.billing_checkout_sessions FOR SELECT
  TO authenticated
  USING (authz.is_org_admin(organization_id));

-- ----------------------------------------------------------------------------
-- 2. MULTI-TENANT GOOGLE OAUTH HARDENING (PKCE, SCOPES, WEBSITE BINDING)
-- ----------------------------------------------------------------------------
ALTER TABLE public.oauth_state_nonces
  ADD COLUMN IF NOT EXISTS code_verifier TEXT,
  ADD COLUMN IF NOT EXISTS requested_services JSONB NOT NULL DEFAULT '["gsc","ga4"]'::jsonb,
  ADD COLUMN IF NOT EXISTS redirect_uri TEXT;

ALTER TABLE public.google_oauth_connections
  ADD COLUMN IF NOT EXISTS website_id UUID REFERENCES public.websites(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ga4_web_stream_url TEXT,
  ADD COLUMN IF NOT EXISTS gsc_connected BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ga4_connected BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS granted_scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS last_gsc_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_ga4_synced_at TIMESTAMPTZ;

ALTER TABLE public.google_oauth_connections
  DROP CONSTRAINT IF EXISTS google_oauth_connections_status_check;

ALTER TABLE public.google_oauth_connections
  ADD CONSTRAINT google_oauth_connections_status_check
  CHECK (status IN (
    'disconnected',
    'connected',
    'property_selection_required',
    'token_expired',
    'reconnection_required',
    'error'
  ));

-- ----------------------------------------------------------------------------
-- 3. RESUMABLE FIRST-TIME CUSTOMER ONBOARDING PERSISTENCE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  brand_id UUID REFERENCES public.brands(id) ON DELETE SET NULL,
  website_id UUID REFERENCES public.websites(id) ON DELETE SET NULL,
  current_step TEXT NOT NULL DEFAULT 'organization'
    CHECK (current_step IN ('organization', 'brand', 'website', 'brand_brain', 'integrations', 'completed')),
  draft_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.onboarding_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS onboarding_sessions_select_own ON public.onboarding_sessions;
CREATE POLICY onboarding_sessions_select_own
  ON public.onboarding_sessions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS onboarding_sessions_insert_own ON public.onboarding_sessions;
CREATE POLICY onboarding_sessions_insert_own
  ON public.onboarding_sessions FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS onboarding_sessions_update_own ON public.onboarding_sessions;
CREATE POLICY onboarding_sessions_update_own
  ON public.onboarding_sessions FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Fix PostgreSQL INSERT ... RETURNING * snapshot visibility for org owners/admins creating a brand:
-- authz.is_org_admin(organization_id) checks organization_members directly instead of re-querying brands
DROP POLICY IF EXISTS brands_select_canonical ON public.brands;
CREATE POLICY brands_select_canonical
  ON public.brands FOR SELECT
  TO authenticated
  USING (authz.is_org_admin(organization_id) OR authz.can_view_brand(id));
