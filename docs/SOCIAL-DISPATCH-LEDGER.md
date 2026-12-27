# Social delivery ledger (development candidate, default off)

The manual approval workflow is unchanged until an authorized reviewer has
approved the exact account and revision. A generic webhook, a returned HTTP
success code, or a pasted URL is never evidence that a post was published.

The new trusted-server-only reservation is one row per output, locked in the
same database transaction as the exact approval and account. A durable UUID
is used as the external idempotency key. It remains reserved across process
failure or an ambiguous transport result; a subsequent worker performs
read-only receipt lookup, never a second submission. The UI freezes the
claimed revision and warns against manual reposting. The receipt must
independently identify the registered provider, actual provider account,
immutable key and content digest, and the verified platform post ID/link.
Receipt persistence and the platform-confirmed state are atomic. A new
revision cannot bypass an earlier unresolved external effect. Disconnecting
an account disables it without deleting its historical dispatch evidence.
This does not guarantee cancellation of a delivery already claimed.

## Tests and release boundary

- Application callers cannot claim or confirm a dispatch; both RPCs and the
  ledger itself are restricted to the trusted server role. The public
  publish endpoint still rejects automatic posting. No live adapter,
  credential, worker schedule, or service is enabled.
- Run the review/receipt route, service and React tests in Vitest; the
  PostgreSQL fixture is `scripts/tests/run-social-draft-review-postgres.sh`
  (requires local PostgreSQL binaries; isolated ephemeral Unix socket).
- The synthetic browser fixture is `scripts/tests/run-social-dispatch-browser.sh`
  (requires isolated pinned Chromium and Playwright; install with
  `npm install --prefix /tmp/omnirank-browser-qa --no-save @sparticuz/chromium@143.0.4 playwright-core@1.58.2`
  and set `QA_BROWSER_MODULE_DIR=/tmp/omnirank-browser-qa/node_modules`).
  It exercises actual React view transitions, not a live provider or
  authenticated hosted environment.
- Before activating a provider, approve its specific data/recipient scope
  and costs; register only a concrete independently verified adapter, obtain
  provider authorization for the precise external account, implement verified
  receipt lookup, reconcile ambiguous failures and test authenticated private
  staging, cross-tenant rejection, worker concurrency/restarts and rollback.
  A live provider's undocumented idempotency/receipt behavior must not be
  guessed. Do not activate dispatch with generic webhooks.
- The normal reader sees only the social output's state; provider account
  identifiers, content snapshots, keys and receipt ledger stay server-side.

This candidate is not proof of a commissioned publishing service or of live
platform publication.


## Candidate verification (2026-12-27)

Full TypeScript and client/server build passed. All 45 focused tests passed.
The complete test run had 419 passed, 17 existing skipped, and 5 failures.
The two Kanban HTTP timeouts passed on isolated 60-second retry (6/6 tests).
The other 3 are missing standalone `psql` in this cloud environment,
independently reproduced on the untouched base commit fb5648b. No full-suite
green or hosted production claim is made. The exact forward migration and
prior review guards passed an embedded PostgreSQL fixture; 10 actual
Chromium 143.0.7499.0 synthetic React UI assertions passed. The full prior
PostgreSQL service suite, named-account hosted acceptance and real provider
commissioning remain outstanding.
