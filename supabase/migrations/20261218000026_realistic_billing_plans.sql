-- Forward migration 00025: Sustainable SaaS billing plan limits
-- Free Starter: 2 AI articles/mo, 1 brand (replaces overly generous 25 articles / 3 brands)

UPDATE public.billing_plans
SET
  name = 'Free Starter',
  monthly_article_runs_limit = 2,
  max_brands = 1
WHERE code = 'alpha_free';

UPDATE public.billing_plans
SET
  name = 'Creator',
  price_usd_cents = 1900,
  monthly_article_runs_limit = 10,
  max_brands = 2
WHERE code = 'starter_sandbox';

UPDATE public.billing_plans
SET
  name = 'Growth',
  price_usd_cents = 4900,
  monthly_article_runs_limit = 35,
  max_brands = 5
WHERE code = 'growth_sandbox';

UPDATE public.billing_plans
SET
  name = 'Agency Scale',
  price_usd_cents = 12900,
  monthly_article_runs_limit = 120,
  max_brands = 15
WHERE code = 'scale_sandbox';
