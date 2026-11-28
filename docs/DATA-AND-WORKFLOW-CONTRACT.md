# OmniRank Data & Workflow Contract (V3.0)

## Database Migrations (`00001`–`00019`)
- Forward migrations only; migrations `00001`–`00018` are preserved intact.
- Migration `20261128000019_unified_workflow_v3.sql` extends `public.articles` (`content_type`, `opportunity_id`, `research_project_id`, `planned_publish_date`, `publication_mode`, `assigned_to`) and adds RLS-protected tables:
  - `website_pages`
  - `idea_discovery_configs`, `idea_feedback`
  - `keyword_sets`, `keyword_items`
  - `content_outlines` (with `trg_protect_approved_outline` immutability trigger)
  - `article_link_plans`, `social_content_outputs`
  - `google_oauth_connections`, `gsc_daily_metrics`, `ga4_daily_metrics`, `growth_recommendations`
  - `automation_rules`, `workflow_runs`, `workflow_steps`, `in_app_notifications`
  - `billing_plans`, `org_subscriptions`, `usage_entitlement_ledger`, `stripe_webhook_events`

## Integrity & Anti-Fabrication Invariants
- **No fabricated SEO metrics**: `keyword_items.external_metrics_status` is explicitly `'not_available'` unless backed by real `gsc_daily_metrics` rows.
- **No fabricated social publication**: `social_content_outputs.publication_mode` defaults to `'manual'` unless confirmed by a live platform API.
- **Trusted Audits Only**: Direct client INSERTs to `brand_audits` and `evidence_audits` are revoked; `approve_article_version` requires exact-version `server_trusted` audits.
- **SSRF Protection**: Website Knowledge, Idea Discovery URLs, Competitor URLs, RSS feeds, and WordPress endpoints are validated against private/loopback/metadata IPs.
- **Stripe Webhook Security**: HMAC-SHA256 signature verification + 300s replay window + `stripe_webhook_events.stripe_event_id` deduplication.
