# OmniRank Multi-Tenant Google Search Console & GA4 Integration (OR-W01 V3.5)

## Architecture
- **OmniRank Auth vs. Google Analytics Auth**: Supabase Auth handles OmniRank user sign-in. Google OAuth is strictly an optional, per-brand analytics authorization managed centrally by the OmniRank operator (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL`). Customers never create Google Cloud projects.
- **No Global Customer Property Defaults**: `process.env.GSC_SITE_URL` and `process.env.GA4_PROPERTY_ID` are never used as customer fallbacks. After OAuth, each customer discovers and selects their own authorized properties.

## Required Google Cloud APIs (OmniRank Project)
1. **Google Search Console API** (`searchconsole.googleapis.com`)
2. **Google Analytics Data API** (`analyticsdata.googleapis.com`)
3. **Google Analytics Admin API** (`analyticsadmin.googleapis.com`)

## OAuth 2.0 Configuration
- **Audience**: External (Testing mode during Alpha; add owner + authorized testers as test users).
- **Callback URL**: `${APP_URL}/api/growth/oauth/callback` (local: `http://localhost:3000/api/growth/oauth/callback`).
- **Minimum Read-Only Scopes**:
  - GSC: `https://www.googleapis.com/auth/webmasters.readonly`
  - GA4: `https://www.googleapis.com/auth/analytics.readonly`
- **Security**:
  - Cryptographically random expiring single-use state nonce (`public.oauth_state_nonces` + `consume_oauth_state_nonce` RPC).
  - PKCE S256 (`code_challenge` / `code_verifier`) and exact `redirect_uri` binding.
  - AES-256-GCM encryption via dedicated server-only `CREDENTIAL_ENCRYPTION_KEY` stored in `public.protected_credentials`.
  - Preserves valid `refresh_token` when Google omits it on reconnect.
  - Best-effort token revocation (`https://oauth2.googleapis.com/revoke`) + local credential purge on disconnect.
- **Testing Mode Limitation**: In Google OAuth Testing mode, refresh tokens expire after 7 days and only listed test users can authorize. Moving to Production requires Google OAuth verification.

## Independent Service Connections & Property Selection
- Supports **GSC-only**, **GA4-only**, or **combined GSC + GA4** via `POST /api/growth/:brandId/oauth/start` (`{ services: ["gsc"] | ["ga4"] | ["gsc", "ga4"] }`).
- Property discovery (`GET /api/growth/:brandId/properties`) returns authorized GSC sites and GA4 properties enriched with `webStreamUrl`.
- Property persistence (`POST /api/growth/:brandId/properties`) validates submitted properties against the connected Google account (`403` on unauthorized properties) and binds optional `websiteId` to the brand.
