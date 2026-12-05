# OmniRank First-Time Customer Onboarding (OR-W01 V3.5)

## Customer Journey
1. **Create Account / Sign In** (`AuthView.tsx`): Supabase Auth email/password sign-up, login, password recovery (`resetPasswordForEmail`), session restore, and logout.
2. **Resumable Workspace Setup** (`OnboardingWizard.tsx` + `GET/POST /api/tenancy/onboarding`):
   - Essential questions only: Brand/business name, optional Website URL, Industry/description, Intended audience, Content objective.
   - Customers without a website can proceed directly with manual Brand Brain initialization.
   - Persisted per-user in `public.onboarding_sessions` (RLS: `auth.uid() = user_id`), resumable after refresh or interruption, and idempotent (repeated submissions never duplicate organizations or brands).
   - Initializes `organizations`, `organization_members` (owner), `brands`, optional `websites`, and `brand_profiles` without auto-promoting unverified evidence claims.
3. **Optional Integrations (Skippable)**:
   - Contextual cards for **WordPress**, **Google Search Console**, and **Google Analytics** (Paddle is never presented as an integration to configure).
   - Clicking **Skip & Enter Content Studio** marks onboarding complete and navigates directly to `/content?section=pipeline` on the **Alpha Free** plan.
