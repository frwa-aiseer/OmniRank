-- Forward migration 00027: Catchy package names & Workspace Team Invitations table

UPDATE public.billing_plans
SET
  name = 'Spark Free',
  monthly_article_runs_limit = 2,
  max_brands = 1
WHERE code = 'alpha_free';

UPDATE public.billing_plans
SET
  name = 'Launchpad',
  price_usd_cents = 1900,
  monthly_article_runs_limit = 12,
  max_brands = 2
WHERE code = 'starter_sandbox';

UPDATE public.billing_plans
SET
  name = 'Velocity Pro',
  price_usd_cents = 4900,
  monthly_article_runs_limit = 40,
  max_brands = 5
WHERE code = 'growth_sandbox';

UPDATE public.billing_plans
SET
  name = 'Empire Scale',
  price_usd_cents = 12900,
  monthly_article_runs_limit = 150,
  max_brands = 15
WHERE code = 'scale_sandbox';

CREATE TABLE IF NOT EXISTS public.workspace_invitations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_id        UUID REFERENCES public.brands(id) ON DELETE CASCADE,
  email           TEXT NOT NULL,
  org_role        TEXT NOT NULL DEFAULT 'member' CHECK (org_role IN ('owner', 'admin', 'member')),
  brand_role      TEXT CHECK (brand_role IS NULL OR brand_role IN ('strategist', 'writer', 'reviewer', 'viewer')),
  invite_token    TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '14 days'),
  accepted_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workspace_invitations_org ON public.workspace_invitations(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_brand ON public.workspace_invitations(brand_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_email ON public.workspace_invitations(lower(email));

ALTER TABLE public.workspace_invitations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "workspace_invitations_select" ON public.workspace_invitations;
CREATE POLICY "workspace_invitations_select" ON public.workspace_invitations
  FOR SELECT TO authenticated
  USING (
    authz.is_org_member(organization_id)
    OR lower(email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
  );

DROP POLICY IF EXISTS "workspace_invitations_insert" ON public.workspace_invitations;
CREATE POLICY "workspace_invitations_insert" ON public.workspace_invitations
  FOR INSERT TO authenticated
  WITH CHECK (
    authz.is_org_admin(organization_id)
    OR (brand_id IS NOT NULL AND authz.has_brand_role(brand_id, ARRAY['strategist']))
  );

DROP POLICY IF EXISTS "workspace_invitations_update" ON public.workspace_invitations;
CREATE POLICY "workspace_invitations_update" ON public.workspace_invitations
  FOR UPDATE TO authenticated
  USING (
    authz.is_org_admin(organization_id)
    OR (brand_id IS NOT NULL AND authz.has_brand_role(brand_id, ARRAY['strategist']))
  )
  WITH CHECK (
    authz.is_org_admin(organization_id)
    OR (brand_id IS NOT NULL AND authz.has_brand_role(brand_id, ARRAY['strategist']))
  );

DROP POLICY IF EXISTS "workspace_invitations_delete" ON public.workspace_invitations;
CREATE POLICY "workspace_invitations_delete" ON public.workspace_invitations
  FOR DELETE TO authenticated
  USING (
    authz.is_org_admin(organization_id)
    OR (brand_id IS NOT NULL AND authz.has_brand_role(brand_id, ARRAY['strategist']))
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_invitations TO authenticated;
GRANT ALL ON public.workspace_invitations TO service_role;
