# Daily content prompt review (opt-in development checkpoint)

This increment extends the existing **daily idea discovery** worker rather than adding a competing scheduler. Each completed run may retain a bounded, brand-scoped batch of research, visual brief, and social-copy prompts.

## Operation

1. Configure the brand's existing discovery feed URLs and daily limit.
2. Add intended social accounts through existing Content → Social Accounts.
3. A server administrator may set OMNIRANK_DAILY_PROMPTS_ENABLED=true and include the exact brand UUID(s) in OMNIRANK_DAILY_PROMPTS_BRANDS. The default is off; use UTC or Asia/Karachi for OMNIRANK_DAILY_PROMPTS_TIME_ZONE.
4. The existing daily workflow reads available feed leads, rejects undated/stale/future candidates for opted-in brands, ranks and deduplicates them, then uses the same-day persisted opportunities plus active brand profile, tone, products, audiences, and policies.
5. Find the resulting prompt sets in Settings → Automation → Daily content agent · Prompt review. Source dates are feed-reported, not independently verified. Every set remains research-required and manual-review-only.

No provider/model inference, graphics generation, social publishing, new schedule, or paid request is triggered by this increment. No source is treated as verified evidence. A failed context read or stale lease prevents successful prompt completion. Existing workflow and integration configuration is unchanged.

## Test evidence and gates

TypeScript lint, full Vitest suite (379 passed / 17 skipped), Vite frontend plus bundled server build passed on the isolated development worktree. Worker integration tests use schema-validated local fixtures and mocked feed transport: real parser, write-once opportunity persistence, same-day retry deduplication, effective scope, inactive accounts, active policy inclusion, empty configuration, failure handling, lease fencing, and the review-panel selector. The React panel was rendered and verified to escape untrusted titles.

Skipped checks are environment-dependent existing integration suites. No external provider, production database or real account was connected, and no production publishing or deployment is claimed. Next acceptance work: isolated authenticated live database/browser test, configured source verification and evidence review, revision-bound draft/approval, provider capability checks, then receipt-backed publishing only with explicit authorization. Keep current production pipeline enabled until migration/parallel comparison is accepted.
