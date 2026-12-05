# OR-W01 V3.5 Execution Report

**Baseline Commit**: `62a7f05af546a32394122358e59ca82399c933af`  
**Branch**: `main`  
**Database Verification**: Isolated PostgreSQL 17 + pgvector (`25` migrations `00001..00024`, `74/74` public tables RLS enabled)  
**Test Suite**: `27/27` test files passed, `351/351` tests passed, `0` failures  
**TypeScript & Build**: `bun run lint` (`tsc --noEmit`) clean; `NODE_ENV=production bun run build` clean

---

## Acceptance Test Matrix (V35-T01 .. V35-T50)

| ID | Acceptance Test | Status | Verification Level |
|---|---|---|---|
| V35-T01 | Register independent Customer A | PASS | PostgreSQL 17 + Express HTTP |
| V35-T02 | Create organization, brand and website | PASS | PostgreSQL 17 + Express HTTP (fixed `brands_select_canonical` RLS bug) |
| V35-T03 | Resume onboarding after interruption | PASS | PostgreSQL 17 + Express HTTP (`onboarding_sessions`) |
| V35-T04 | Enter Content Studio without external integrations | PASS | PostgreSQL 17 + Express HTTP + UI (`OnboardingWizard.tsx`) |
| V35-T05 | Verify free-plan usage enforcement | PASS | PostgreSQL 17 + Express HTTP (`alpha_free`, no checkout required) |
| V35-T06 | Complete actual Google OAuth | BLOCKED | Blocked on owner login (`accounts.google.com`) |
| V35-T07 | Verify encrypted token persistence | PASS | PostgreSQL 17 + AES-256-GCM (`CREDENTIAL_ENCRYPTION_KEY`) |
| V35-T08 | Discover actual authorized GSC properties | PARTIAL | HTTP contract + mocked Google API verified; live blocked on owner login |
| V35-T09 | Discover actual authorized GA4 properties (+ webStreamUrl) | PARTIAL | HTTP contract + mocked Google API verified; live blocked on owner login |
| V35-T10 | Select and persist authorized properties | PASS | PostgreSQL 17 + Express HTTP (with `website_id` binding) |
| V35-T11 | Reject unauthorized property selection | PASS | PostgreSQL 17 + Express HTTP (`403`) |
| V35-T12 | Verify GSC-only connection | PASS | Express HTTP (`webmasters.readonly` only + PKCE S256) |
| V35-T13 | Verify GA4-only connection | PASS | Express HTTP (`analytics.readonly` only + PKCE S256) |
| V35-T14 | Verify combined connection | PASS | PostgreSQL 17 + Express HTTP (`property_selection_required` -> `connected`) |
| V35-T15 | Synchronize genuine GSC metrics | BLOCKED | Code + DB verified; live sync blocked on Google OAuth credentials |
| V35-T16 | Synchronize genuine GA4 metrics | BLOCKED | Code + DB verified; live sync blocked on Google OAuth credentials |
| V35-T17 | Verify token refresh and expired authorization handling | PASS | PostgreSQL 17 + HTTP contract (`refresh_token` preservation & `token_expired`) |
| V35-T18 | Disconnect and reconnect Google | PASS | PostgreSQL 17 + Express HTTP (revoke + credential purge) |
| V35-T19 | Generate Growth recommendations from real data | PASS | Unit + PostgreSQL 17 (`deriveGrowthRecommendationsFromMetrics`) |
| V35-T20 | Convert recommendation into an opportunity | PASS | PostgreSQL 17 + Express HTTP |
| V35-T21 | Verify genuine WordPress authentication | PASS | Actual local WordPress 6.x (`@wp-playground/cli`, V3.3 verified) |
| V35-T22 | Create, update and publish approved content | PASS | Actual local WordPress 6.x + Browser E2E (V3.3 verified) |
| V35-T23 | Verify scheduled publishing and safe retry | PASS | Actual local WordPress 6.x + PostgreSQL 17 (`REMOTE_SLUG_CONFLICT` guard) |
| V35-T24 | Verify Paddle Sandbox API access | BLOCKED | Blocked on owner login (`sandbox-login.paddle.com`) |
| V35-T25 | Create actual sandbox checkout | PARTIAL | Server-bound checkout & anti-forgery verified; live API blocked on Paddle keys |
| V35-T26 | Complete genuine sandbox test payment | BLOCKED | Blocked on Paddle Sandbox account & keys |
| V35-T27 | Receive and verify actual Paddle webhook | PARTIAL | Cryptographic raw-body `Paddle-Signature` HTTP + PG17 verified; live delivery pending keys |
| V35-T28 | Persist subscription and activate entitlement | PASS | PostgreSQL 17 + Express HTTP (`org_subscriptions`, `billing_checkout_sessions`) |
| V35-T29 | Verify plan upgrade | PASS | PostgreSQL 17 + Express HTTP (`starter_monthly` -> `growth_monthly`) |
| V35-T30 | Verify plan downgrade | PASS | PostgreSQL 17 + Express HTTP + `PaddleBillingAdapter.changePlan` |
| V35-T31 | Verify cancellation | PASS | PostgreSQL 17 + Express HTTP (`canceled` -> `alpha_free` / `free_fallback`) |
| V35-T32 | Verify renewal using supported sandbox mechanisms | PARTIAL | Webhook handler verified in PG17; live sandbox simulator pending Paddle keys |
| V35-T33 | Verify failed payment handling | PASS | PostgreSQL 17 + Express HTTP (`past_due` / `grace_period`) |
| V35-T34 | Verify duplicate webhook idempotency | PASS | PostgreSQL 17 + Express HTTP (`deduplicated: true`) |
| V35-T35 | Reject invalid webhook signature | PASS | Express HTTP (`400`, tampered & replay timestamps rejected) |
| V35-T36 | Verify out-of-order event recovery | PASS | PostgreSQL 17 + Express HTTP (`ignored_out_of_order`, zero state regression) |
| V35-T37 | Reject forged checkout price or customer identifiers | PASS | Express HTTP (`400`/`403`) |
| V35-T38 | Register independent Customer B | PASS | PostgreSQL 17 + Express HTTP (manual Brand Brain without website) |
| V35-T39 | Verify cross-tenant database isolation | PASS | PostgreSQL 17 RLS (`74/74` tables, Customer A vs B) |
| V35-T40 | Verify cross-tenant API isolation | PASS | Express HTTP (`403` / RLS-empty across tenancy, growth, billing) |
| V35-T41 | Verify private storage isolation | PASS | PostgreSQL 17 + storage policy tests (`tenancy_rls.test.ts`, `or_r01`) |
| V35-T42 | Verify Google property and token isolation | PASS | PostgreSQL 17 + Express HTTP (`403` cross-brand) |
| V35-T43 | Verify WordPress credential isolation | PASS | PostgreSQL 17 + `protected_credentials` RLS |
| V35-T44 | Verify billing and entitlement isolation | PASS | PostgreSQL 17 + Express HTTP (`403` on cross-tenant checkout & webhook hijack) |
| V35-T45 | Verify independent operation during external service failure | PASS | Express HTTP (`alpha_free` + Content Studio independent of Google/Paddle) |
| V35-T46 | Verify cumulative AI expenditure controls | PASS | PostgreSQL 17 + OmniRouter budget reservations (`$5.00` cap) |
| V35-T47 | Verify V3.3 regression suite | PASS | `or_w01_v33_deployment_readiness.test.ts` (`5/5` passed) |
| V35-T48 | Verify production build and TypeScript checks | PASS | `bun run lint` + `NODE_ENV=production bun run build` |
| V35-T49 | Verify isolated database migration sequence | PASS | `25` migrations (`00001..00024`), `74/74` public tables RLS |
| V35-T50 | Complete actual authenticated end-to-end customer journey | PARTIAL | Core Content + OpenRouter + Real WordPress Playground browser-verified; live Google & Paddle Sandbox steps pending owner login |

---

## Consolidated Unavoidable Owner Actions
1. **Google Cloud Console & OAuth Credentials** (`https://console.cloud.google.com/`): Sign in, create/select project `OmniRank`, enable Search Console API + GA4 Data API + GA4 Admin API, configure External Testing OAuth + test users, create Web OAuth client with `${APP_URL}/api/growth/oauth/callback`, and set `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` in `.env` / server secrets.
2. **Paddle Billing Sandbox Account & Keys** (`https://sandbox-login.paddle.com/`): Sign up / sign in, create Starter/Growth/Scale test products & recurring prices, generate Sandbox API Key (`PADDLE_API_KEY`), Client-Side Token (`PADDLE_CLIENT_SIDE_TOKEN`), and Webhook Destination Secret (`PADDLE_WEBHOOK_SECRET`) pointing to `${APP_URL}/api/ops/billing/paddle/webhook`.
3. **Hosted Supabase Migration Push Authorization** (`dmtmlrzrfztmcdqfixgw`): Explicitly authorize running `supabase db push` for pending migrations `00013..00024`.
