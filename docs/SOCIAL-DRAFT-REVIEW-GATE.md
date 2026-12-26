# Account-bound social draft review (development checkpoint)

The previous social route treated a successful webhook HTTP response as a confirmed post, including non-JSON responses. A caller-supplied account could bypass platform matching, and the resulting status/mode did not match the current database check constraints. The prototype has been deliberately changed to **manual-draft-only**. Nothing in this increment dispatches a webhook or posts externally.

## Workflow

- Generate a social adaptation using the scoped Brand Brain name.
- In Content → Publish, choose the exact active target account of the same brand and platform. Review the text and save edits before approving.
- A strategist/reviewer or authorized organization administrator may approve the precise database revision and displayed account handle/profile. The database RPC locks the draft and account before recording approval. Replaying the same exact approval is idempotent.
- A text, title or hashtag edit advances the revision and invalidates approval. An account mutation, deletion or deactivation invalidates manual preparation.
- Prepare manual draft reads a coherent, locked snapshot, omits webhook configuration and returns `published:false`. The user can copy the reviewed text or open a validated selected profile separately.
- The former automatic publish API returns HTTP 409 and `published:false`, including in demo mode. Direct status or approval forgery is denied by column-level grants and insertion constraints. Historical manually published/archived records are retained and are not rewritten.

The existing `custom_webhook` links are not verified provider capabilities. They are visibly labeled unverified and not dispatched. This migration intentionally changes legacy generic status PATCH behavior to exact-revision draft editing and separate review operations; it must be deployed together with the matching server/client release.

## Verification

- 402 automated tests passed, 17 existing environment-dependent tests skipped; type check and frontend/server builds passed.
- 15 isolated receipt/revision tests, 5 actual social-route fixture tests, 3 UI render tests.
- Fresh local PostgreSQL 16 temporary Unix-socket-only cluster: exact baseline integration/social table DDL and RLS extracted from repository migrations, synthetic authorization roles, new migration applied. Direct write/forged insert, wrong/cross-tenant/disabled account, stale approval, writer/foreign reviewer/anonymous denial all verified. Exact approval and replay, coherent credential-free snapshot, content edit/reapproval and changed-account invalidation pass. Reproduce via `bash scripts/tests/run-social-draft-review-postgres.sh` on a machine with the indicated local Postgres binaries (or set `PG_BIN`). Never point the fixture SQL at an existing database.
- Ten headless Chrome DOM checks in a temporary independent browser profile: explicit account selection, foreign account suppression, exact approval, manual preparation, unchanged publication state and edit invalidation. The backend was synthetic for this UI test, not authenticated production.

`social-review-safety.ts` includes a **synthetic only** future receipt protocol: stable identity, exact provider/approval capability gate, separate trusted adapter attestation, post-shaped platform URL, and unknown/ambiguous delivery blocks retry. A confirmed record is immutable to repeated reconciliation. This is not a commissioned provider integration or durable dispatch ledger. The production path never calls it.

Remaining acceptance: authenticated private staging with complete real schema/RLS, source-evidence review and draft generation, then a durable atomic dispatch ledger, authenticated provider-specific authoritative receipt, recovery/reconciliation and explicit publication authorization. No production database, provider, existing credentials, billing, or live accounts were changed.
