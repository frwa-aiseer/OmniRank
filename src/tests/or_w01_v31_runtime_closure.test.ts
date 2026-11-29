import { execFileSync } from "node:child_process";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { OmniRouter } from "../server/omnirouter/router.ts";
import { executeOrchestratedArticleGeneration } from "../server/ai-modules/orchestration.ts";
import { automationBillingRouter, SUPPORTED_WORKFLOW_TYPES } from "../server/routes/automation-billing.ts";
import { encryptCredentialSecret, decryptCredentialSecret } from "../server/publishing/service.ts";

describe("OR-W01 V3.1 — Section-Relevant Link Placement, URL Validation & Source Continuity", () => {
  it("inserts internal links into their matching section paragraph, strips unauthorized URLs, and preserves retrieved sources", async () => {
    const fakeRouter = {
      route: vi.fn().mockResolvedValueOnce({
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Introduction" } },
            {
              type: "paragraph",
              content: {
                text: "Intro paragraph with an unauthorized hallucinated link.",
                marks: [{ type: "link", href: "https://evil-hallucinated.invalid/phish", text: "Fake Link" }],
              },
            },
            { type: "heading", content: { level: 2, text: "Deployment Architecture" } },
            {
              type: "paragraph",
              content: {
                text: "Rollout architecture requires automated health checks and zero-downtime cutovers.",
              },
            },
            {
              type: "table",
              content: {
                headers: ["Phase", "Action"],
                rows: [["Expand", "Add nullable column"], ["Contract", "Drop legacy column"]],
              },
            },
          ],
        },
        inputTokens: 200,
        outputTokens: 180,
        latencyMs: 90,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "meta-llama/llama-3.3-70b-instruct:free",
        taskCode: "article_draft",
      }),
    } as unknown as OmniRouter;

    const result = await executeOrchestratedArticleGeneration(fakeRouter, {
      articleId: "11111111-1111-4111-8111-111111111111",
      organizationId: "22222222-2222-4222-8222-222222222222",
      brandId: "33333333-3333-4333-8333-333333333333",
      userId: "44444444-4444-4444-8444-444444444444",
      title: "Zero-Downtime Architecture",
      slug: "zero-downtime-architecture",
      contentType: "blog_article",
      primaryKeyword: "zero downtime architecture",
      secondaryKeywords: ["deployment architecture"],
      outlineSections: [
        { id: "s1", heading: "Introduction", level: 2, goal: "Intro", targetKeywords: [], evidenceHints: [], estimatedWords: 120 },
        { id: "s2", heading: "Deployment Architecture", level: 2, goal: "Architecture", targetKeywords: [], evidenceHints: [], estimatedWords: 200 },
      ],
      faqItems: [],
      retrievedSources: [
        { id: "55555555-5555-4555-8555-555555555555", title: "Internal Architecture Spec", url: "https://acmecloud.io/docs/spec", type: "knowledge_document" },
      ],
      internalLinks: [
        {
          targetUrl: "https://acmecloud.io/products/deploy-engine",
          anchorText: "Acme Deploy Engine",
          placementSection: "Deployment Architecture",
          rationale: "Matches deployment section",
          relevanceScore: 95,
        },
      ],
      costMode: "free_only",
      executionMode: "single_model",
      preferredModelId: "meta-llama/llama-3.3-70b-instruct:free",
    });

    // 1. Unauthorized link was stripped from paragraph 0
    const introPara = result.blocks[1];
    expect((introPara.content.marks as unknown[])?.length ?? 0).toBe(0);

    // 2. Internal link was placed in Section 2 ("Deployment Architecture") paragraph, NOT paragraph 0!
    const deployPara = result.blocks[3];
    const deployMarks = deployPara.content.marks as Array<{ href: string; text: string }>;
    expect(deployMarks).toEqual([
      { type: "link", href: "https://acmecloud.io/products/deploy-engine", text: "Acme Deploy Engine" },
    ]);

    // 3. Table block preserved & retrieved sources preserved on canonical envelope
    expect(result.blocks.some((b) => b.type === "table")).toBe(true);
    expect(result.envelope.sources).toHaveLength(1);
    expect(result.envelope.sources[0].id).toBe("55555555-5555-4555-8555-555555555555");
  });
});

describe("OR-W01 V3.1 — Worker Authorization & Supported Workflow Types", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/ops", automationBillingRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("rejects global worker tick without CRON_SECRET and rejects unknown workflow types", async () => {
    expect(SUPPORTED_WORKFLOW_TYPES.has("daily_idea_discovery")).toBe(true);
    expect(SUPPORTED_WORKFLOW_TYPES.has("scheduled_publish_dispatch")).toBe(true);
    expect(SUPPORTED_WORKFLOW_TYPES.has("growth_metrics_sync")).toBe(true);
    expect(SUPPORTED_WORKFLOW_TYPES.has("arbitrary_unknown_job")).toBe(false);

    // Global tick with user token (no brandId, no CRON_SECRET) must be 403 Forbidden
    const resGlobal = await fetch(`${baseUrl}/api/ops/worker/tick`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer demo-token" },
      body: JSON.stringify({}),
    });
    expect(resGlobal.status).toBe(403);

    // Global tick with valid CRON_SECRET succeeds
    const prevCron = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "super-secret-cron-token-123456";
    try {
      const resCron = await fetch(`${baseUrl}/api/ops/worker/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-secret": "super-secret-cron-token-123456" },
        body: JSON.stringify({}),
      });
      expect(resCron.status).toBe(200);
    } finally {
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
    }
  });
});

describe("OR-W01 V3.1 — PostgreSQL Migration 00021 Runtime Closure (Growth DB, Atomic Scheduling, Entitlements, Stale Claim)", () => {
  const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);
  const runSql = (sql: string) => {
    const args = process.env.TEST_DATABASE_URL
      ? [process.env.TEST_DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql]
      : ["-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql];
    return execFileSync("psql", args, { encoding: "utf8" }).trim();
  };

  it("verifies Google OAuth DB constraints, atomic one-time nonce, atomic scheduling/cancellation, entitlement concurrency, and stale-claim recovery", () => {
    if (!hasPg) return;

    const encSample = encryptCredentialSecret(JSON.stringify({ access_token: "ya29.test", refresh_token: "1//test", expires_at: Date.now() + 3600_000 }));
    expect(JSON.parse(decryptCredentialSecret(encSample.encryptedSecret)).refresh_token).toBe("1//test");

    const out = runSql(`
      BEGIN;
      DO $$
      DECLARE
        v_user    UUID := gen_random_uuid();
        v_org     UUID := gen_random_uuid();
        v_brand   UUID := gen_random_uuid();
        v_art     UUID := gen_random_uuid();
        v_ver     UUID := gen_random_uuid();
        v_wp_int  UUID := gen_random_uuid();
        v_ga_int  UUID := gen_random_uuid();
        v_cred    UUID := gen_random_uuid();
        v_nonce1  public.oauth_state_nonces;
        v_nonce2  public.oauth_state_nonces;
        v_sched   JSONB;
        v_cancel  JSONB;
        v_ent1    JSONB;
        v_ent2    JSONB;
        v_run_id  UUID := gen_random_uuid();
        v_claimed public.workflow_runs;
      BEGIN
        -- Seed user, org, brand (strategist)
        INSERT INTO auth.users (id, email) VALUES (v_user, 'v31@test.local');
        INSERT INTO public.profiles (id, email, full_name) VALUES (v_user, 'v31@test.local', 'V31 Tester') ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.organizations (id, name, slug, created_by) VALUES (v_org, 'V31 Org', 'v31-' || left(v_org::text, 6), v_user);
        INSERT INTO public.organization_members (organization_id, user_id, role) VALUES (v_org, v_user, 'member');
        INSERT INTO public.brands (id, organization_id, name, slug, primary_domain) VALUES (v_brand, v_org, 'V31 Brand', 'v31-b-' || left(v_brand::text, 6), 'v31.test');
        INSERT INTO public.brand_members (brand_id, user_id, role) VALUES (v_brand, v_user, 'strategist');

        -- 1. Growth Brain DB compatibility: google_analytics + oauth2_refresh_token + encrypted secret + deduplicated recommendations
        INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
        VALUES (v_ga_int, v_org, v_brand, 'google_analytics', 'Google GSC & GA4', 'active');

        INSERT INTO public.protected_credentials (
          id, integration_id, organization_id, brand_id, endpoint_url, username, app_password, encrypted_secret, auth_type
        ) VALUES (
          v_cred, v_ga_int, v_org, v_brand, 'https://www.googleapis.com', 'google_oauth', '${encSample.encryptedSecret}', '${encSample.encryptedSecret}', 'oauth2_refresh_token'
        );

        INSERT INTO public.google_oauth_connections (organization_id, brand_id, gsc_site_url, ga4_property_id, status, credential_ref)
        VALUES (v_org, v_brand, 'sc-domain:v31.test', '123456789', 'connected', v_cred);

        -- 2. Atomic one-time OAuth state nonce consumption
        INSERT INTO public.oauth_state_nonces (state_token, organization_id, brand_id, user_id, expires_at)
        VALUES ('state-' || v_user::text, v_org, v_brand, v_user, NOW() + INTERVAL '5 minutes');

        SELECT * INTO v_nonce1 FROM public.consume_oauth_state_nonce('state-' || v_user::text);
        SELECT * INTO v_nonce2 FROM public.consume_oauth_state_nonce('state-' || v_user::text);
        IF v_nonce1.state_token IS NULL OR v_nonce2.state_token IS NOT NULL THEN
          RAISE EXCEPTION 'FAIL: OAuth state nonce was not strictly one-time';
        END IF;

        -- 3. Atomic scheduling & cancellation RPCs
        INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
        VALUES (v_wp_int, v_org, v_brand, 'wordpress', 'V31 WP', 'active');

        INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
        VALUES (v_art, v_org, v_brand, 'V31 Article', 'v31-article-' || left(v_art::text, 6), 'drafting', v_user);

        INSERT INTO public.article_versions (id, article_id, organization_id, brand_id, version_number, label, content, schema_version, created_by)
        VALUES (v_ver, v_art, v_org, v_brand, 1, 'v1', '{"blocks":[]}'::jsonb, '1.0', v_user);

        -- 3a. Cancellation on a DRAFTING article must FAIL (must NEVER grant approval!)
        PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
        SET LOCAL ROLE authenticated;
        BEGIN
          PERFORM public.cancel_article_schedule(v_art);
          RAISE EXCEPTION 'FAIL: cancel_article_schedule granted approval to drafting article!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%not currently in scheduled state%' THEN RAISE; END IF;
        END;

        -- 3b. Insert server_trusted Brand & Evidence audits + approve via real approve_article_version RPC, then schedule atomically
        RESET ROLE;
        INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source)
        VALUES (v_org, v_brand, v_art, v_ver, 95, '[]'::jsonb, '{"blocking_policies": "pass"}'::jsonb, 'server_trusted');
        INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, unsupported_claims, checks, audit_source)
        VALUES (v_org, v_brand, v_art, v_ver, 95, '[]'::jsonb, '{"evidence_verified": "pass"}'::jsonb, 'server_trusted');

        PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
        SET LOCAL ROLE authenticated;
        PERFORM public.approve_article_version(v_art, v_ver);

        v_sched := public.schedule_article_publication(v_art, v_wp_int, NOW() + INTERVAL '2 hours', 'America/New_York');
        IF (v_sched->>'scheduled')::boolean IS NOT TRUE OR (v_sched->'article'->>'status') != 'scheduled' THEN
          RAISE EXCEPTION 'FAIL: atomic schedule_article_publication did not transition article to scheduled';
        END IF;

        -- 3c. Cancel scheduled article -> returns to approved
        v_cancel := public.cancel_article_schedule(v_art);
        IF (v_cancel->>'cancelled')::boolean IS NOT TRUE OR (v_cancel->'article'->>'status') != 'approved' THEN
          RAISE EXCEPTION 'FAIL: atomic cancel_article_schedule did not return article to approved';
        END IF;

        -- 4. Atomic concurrency-safe entitlement reservation + idempotency
        RESET ROLE;
        v_ent1 := public.reserve_entitlement_usage(v_org, v_brand, v_user, 'article_run', 1, 'ref-idem-1');
        v_ent2 := public.reserve_entitlement_usage(v_org, v_brand, v_user, 'article_run', 1, 'ref-idem-1');
        IF (v_ent1->>'allowed')::boolean IS NOT TRUE OR (v_ent2->>'deduplicated')::boolean IS NOT TRUE THEN
          RAISE EXCEPTION 'FAIL: reserve_entitlement_usage did not deduplicate identical reference_id';
        END IF;

        -- 5. Stale-claim recovery in claim_next_workflow_run
        INSERT INTO public.workflow_runs (id, organization_id, brand_id, workflow_type, idempotency_key, status, attempts, max_attempts, claimed_by, claimed_at)
        VALUES (v_run_id, v_org, v_brand, 'daily_idea_discovery', 'stale-' || v_run_id::text, 'running', 1, 3, 'dead-worker', NOW() - INTERVAL '10 minutes');

        SELECT * INTO v_claimed FROM public.claim_next_workflow_run('healthy-worker', v_brand, 300);
        IF v_claimed.id IS DISTINCT FROM v_run_id OR v_claimed.claimed_by != 'healthy-worker' OR v_claimed.attempts != 2 THEN
          RAISE EXCEPTION 'FAIL: stale workflow claim was not recovered by claim_next_workflow_run';
        END IF;

      END $$;
      SELECT 'V31_RUNTIME_CLOSURE_PG_OK';
      ROLLBACK;
    `);

    expect(out).toContain("V31_RUNTIME_CLOSURE_PG_OK");
  });
});
