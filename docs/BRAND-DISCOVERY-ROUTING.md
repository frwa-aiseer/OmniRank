# Brand-aware daily discovery (development candidate)

The brand registry and Brand Brain already exist. Create a brand through the
existing organization/brand settings, fill the profile, mission, products,
audiences, policies and voice in Brand Brain, then connect its genuine social
accounts in Content / connected channels. New accounts remain bound to that
brand. Existing subscription entitlements still apply. No brand or account
names are hard-coded, created or impersonated by this change.

Under **Settings → Automations → Brand discovery routing**, configure:

- a niche and 1–12 explicit relevant topic terms, plus up to 12 exclusion terms;
- up to six source families, containing at most ten distinct public HTTPS
  RSS/Atom URLs in total; primary families run first, and fallback-only
  families are consulted only when there are no eligible new primary leads;
- maximum candidate count per run (1–10) and optional use of the existing
  recurring scheduler. New configuration defaults disabled; saving enabled
  explicitly allows the existing scheduler to run. This does not create a
  second automation rule or schedule, new paid provider, published post or
  model request.

All configured stages use the same 30-day dated freshness cutoff, topic
filters, exclusions, safe URL rules, normalized duplicate fingerprint and
Brand Brain ranking. No source family is automatically invented or broadened.
An empty result is valid, with source retrieval/error/fallback diagnostics.
Feed redirects are not followed; responses are bounded. An explicit fallback
does not bypass any criteria. Discovery metadata is a lead, not evidence.
Prior-niche or legacy opportunities are not reused to generate prompts with a
new configured routing revision. Account variants retain their existing
exact-brand review/approval and draft-only publication behavior.

The existing unique `idea_discovery_configs` table receives one optional
forward-migration column. Legacy config remains unchanged if this column is
absent; the old source URLs are retained when new families are configured.
Both the existing manual and recurring discovery entry points use this
same shared routing. Saving configuration changes only that scoped row,
never a new workflow. The existing scheduler owns run cadence/idempotency;
the candidate limit is per execution, not a new cross-rule daily billing
quota. For a single daily pipeline, use the existing one rule or configuration
scheduler instead of creating duplicate rules.

Daily prompt generation still requires the existing explicit server enable and
exact brand allowlist. Model calls, external posting, and actual provider setup
are not commissioned by discovery configuration.

## Test and deploy boundary

- Scoped config routes, feed parsing, configured fallback, empty results,
  unsafe/stale/excluded sources, legacy compatibility, exact revision prompt
  selection, worker leases and account scope are tested with fictional fixtures.
- SQL fixture: `scripts/tests/run-brand-discovery-postgres.sh` (requires isolated PostgreSQL binaries), using the
  exact prior config DDL and v3 tenant-integrity trigger in an isolated
  local PostgreSQL-compatible runtime; do not run against a live database.
- UI fixture: `scripts/tests/run-brand-discovery-browser.sh` with
  the same isolated pinned Chromium/Playwright module directory documented in
  SOCIAL-DISPATCH-LEDGER.md.
- Actual named-user hosted migration/read/write/reload, approved real feed
  configuration and scheduled dry-run remain separate commissioning gates.
  No real tenant records or source feeds were changed.

Candidate checks 2026-12-27: 443 passed in full suite, 17 existing skipped,
3 baseline `psql` infrastructure failures (reproduced on the previous clean
branch). Final focused suite: 42 passed including additional exact-revision
and manual-route assertions. Actual embedded PostgreSQL config/RLS fixture,
10 actual pinned Chromium browser checks, TypeScript and client/server build
passed. This remains a tested development candidate, not hosted acceptance.
