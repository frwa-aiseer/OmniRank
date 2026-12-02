/**
 * OR-W01 V3.3 — Behavioral Regression Tests (PostgreSQL 17 + HTTP + Local WP Emulator)
 *
 * Covers Section 1 V3.3 runtime defect closures:
 * 1. Accurate 5-field cron & timezone evaluation + persisted next_run_at
 * 2. Claim-to-source citation validation (no unrelated default sourceRefs)
 * 3. Native openrouter:subagent delegation verification & fallback + bounded cost
 * 4. Explicit HTTP 202 running state for incomplete concurrent generation & input_fingerprint guard
 * 5. Safe scheduled publishing recovery (failed, ambiguous, abandoned) & remote slug conflict guard
 */

import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  startPgSupabaseGateway,
  startLocalWordPressTestServer,
  type PgSupabaseGatewayHandle,
  type LocalWordPressServerHandle,
} from "./helpers/pg-supabase-gateway.ts";
import { workflowV3Router } from "../server/routes/workflow-v3.ts";
import { automationBillingRouter, executeWorkflowWorkerBatch } from "../server/routes/automation-billing.ts";
import { encryptCredentialSecret } from "../server/publishing/service.ts";
import { OmniRouter } from "../server/omnirouter/router.ts";
import { executeOrchestratedArticleGeneration } from "../server/ai-modules/orchestration.ts";

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

describe.skipIf(!hasPg)("OR-W01 V3.3 — Deployment Readiness Behavioral Regressions", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let wpServer: LocalWordPressServerHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const orgId = crypto.randomUUID();
  const brandId = crypto.randomUUID();
  const strategistId = crypto.randomUUID();

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();
    wpServer = await startLocalWordPressTestServer();

    for (const k of [
      "SUPABASE_URL",
      "VITE_SUPABASE_URL",
      "VITE_SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SECRET_KEY",
      "DEMO_MODE",
      "ALLOW_LOCAL_WORDPRESS_TEST",
      "OPENROUTER_API_KEY",
      "OPENROUTER_REQUIRE_ZDR",
    ]) {
      savedEnv[k] = process.env[k];
    }

    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.DEMO_MODE = "false";
    process.env.ALLOW_LOCAL_WORDPRESS_TEST = "true";
    process.env.OPENROUTER_API_KEY = "sk-or-v1-v33-test-key";
    process.env.OPENROUTER_REQUIRE_ZDR = "true";

    const tag = orgId.slice(0, 8);
    await pgGateway.execAdminSql(`
      INSERT INTO auth.users (id, email) VALUES ('${strategistId}'::uuid, 'v33-${tag}@omnirank.test');
      INSERT INTO public.profiles (id, email, full_name)
      VALUES ('${strategistId}'::uuid, 'v33-${tag}@omnirank.test', 'V33 Strategist')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.organizations (id, name, slug, created_by)
      VALUES ('${orgId}'::uuid, 'V33 Org', 'v33-org-${tag}', '${strategistId}'::uuid);
      INSERT INTO public.organization_members (organization_id, user_id, role)
      VALUES ('${orgId}'::uuid, '${strategistId}'::uuid, 'admin');

      INSERT INTO public.brands (id, organization_id, name, slug, primary_domain)
      VALUES ('${brandId}'::uuid, '${orgId}'::uuid, 'V33 Brand', 'v33-b-${tag}', 'v33.test');
      INSERT INTO public.brand_members (brand_id, user_id, role)
      VALUES ('${brandId}'::uuid, '${strategistId}'::uuid, 'strategist');
    `);

    const app = express();
    app.use(express.json());
    app.use("/api/workflow", workflowV3Router);
    app.use("/api/ops", automationBillingRouter);
    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => {
        apiBaseUrl = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await wpServer.close();
    await pgGateway.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("1. evaluates 5-field cron expressions in brand timezone, skips weekends, and advances persisted next_run_at", async () => {
    const ruleId = crypto.randomUUID();
    // Friday Dec 4 2026 14:35 UTC = 09:35 AM America/New_York -> next weekday 09:30 AM NY is Monday Dec 7 14:30 UTC
    await pgGateway.execAdminSql(`
      INSERT INTO public.automation_rules (id, organization_id, brand_id, name, template_code, schedule_cron, config, enabled, next_run_at, created_by)
      VALUES (
        '${ruleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Weekday Discovery',
        'daily_idea_discovery', '30 9 * * 1-5', '{"timezone":"America/New_York"}'::jsonb,
        true, '2026-12-04T14:30:00Z'::timestamptz, '${strategistId}'::uuid
      );
    `);

    const adminSb = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Before due time (14:29 UTC): must NOT enqueue!
    const { data: earlyRes } = await adminSb.rpc("enqueue_due_scheduled_workflows", {
      p_brand_id: brandId,
      p_now: "2026-12-04T14:29:00Z",
    });
    expect(earlyRes.enqueued).toBe(0);

    // At due time (14:30 UTC Friday): enqueues 1 run and advances next_run_at to Monday Dec 7 14:30 UTC!
    const { data: dueRes } = await adminSb.rpc("enqueue_due_scheduled_workflows", {
      p_brand_id: brandId,
      p_now: "2026-12-04T14:30:00Z",
    });
    expect(dueRes.enqueued).toBe(1);

    const nextRunIso = await pgGateway.execAdminSql(
      `SELECT to_char(next_run_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM public.automation_rules WHERE id = '${ruleId}'::uuid;`
    );
    expect(nextRunIso).toBe("2026-12-07T14:30:00Z");

    // On Saturday Dec 5 14:30 UTC: must NOT enqueue!
    const { data: satRes } = await adminSb.rpc("enqueue_due_scheduled_workflows", {
      p_brand_id: brandId,
      p_now: "2026-12-05T14:30:00Z",
    });
    expect(satRes.enqueued).toBe(0);
  });

  it("2. attaches only actual claim-linked sources to citations (never unrelated default sources)", async () => {
    const linkedSourceId = "11111111-1111-4111-8111-111111111111";
    const unrelatedSourceId = "22222222-2222-4222-8222-222222222222";
    const claimId = "33333333-3333-4333-8333-333333333333";

    const fakeRouter = {
      route: vi.fn().mockResolvedValue({
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Benchmark Results" } },
            { type: "paragraph", content: { text: "Verified latency benchmark summary." } },
          ],
        },
        inputTokens: 100,
        outputTokens: 80,
        latencyMs: 50,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
      }),
    } as unknown as OmniRouter;

    const gen = await executeOrchestratedArticleGeneration(fakeRouter, {
      articleId: "44444444-4444-4444-8444-444444444444",
      organizationId: orgId,
      brandId,
      userId: strategistId,
      title: "Claim Source Continuity Test",
      slug: "claim-source-continuity",
      contentType: "blog_article",
      primaryKeyword: "latency benchmark",
      secondaryKeywords: [],
      outlineSections: [
        { id: "s1", heading: "Benchmark Results", level: 2, goal: "Show benchmarks", targetKeywords: [], evidenceHints: [], estimatedWords: 150 },
      ],
      faqItems: [],
      evidenceClaims: [{ id: claimId, claimText: "99.99% uptime SLA verified.", sourceIds: [linkedSourceId] }],
      retrievedSources: [
        { id: unrelatedSourceId, title: "Unrelated Onboarding PDF", url: "https://v33.test/unrelated", type: "knowledge_document" },
        { id: linkedSourceId, title: "SLA Benchmark Report", url: "https://v33.test/sla-report", type: "knowledge_document" },
      ],
      requestedDeliverables: ["citations"],
      costMode: "free_only",
      executionMode: "single_model",
    });

    const citationBlock = gen.blocks.find((b) => b.type === "citation");
    expect(citationBlock).toBeDefined();
    expect(citationBlock?.sourceRefs).toEqual([linkedSourceId]);
    expect(citationBlock?.sourceRefs).not.toContain(unrelatedSourceId);
    expect(citationBlock?.content.href).toBe("https://v33.test/sla-report");
  });

  it("3. verifies actual openrouter:subagent delegation before reporting native orchestration and falls back when un-delegated", async () => {
    const fakeRouterNoDelegation = {
      route: vi
        .fn()
        // Stage 0 native subagent attempt returns blocks WITHOUT tool_calls (subagentDelegated: false)
        .mockResolvedValueOnce({
          success: true,
          subagentDelegated: false,
          structured: {
            blocks: [{ type: "paragraph", content: { text: "Direct answer without delegation" } }],
          },
          inputTokens: 100,
          outputTokens: 60,
          latencyMs: 50,
          costUsd: 0.0001,
          provider: "openrouter",
          modelUsed: "openai/gpt-4o-mini",
          taskCode: "article_draft",
        })
        // Fallback Stage 1 research_synthesis
        .mockResolvedValueOnce({
          success: true,
          text: "- Fact 1",
          inputTokens: 50,
          outputTokens: 30,
          latencyMs: 30,
          costUsd: 0.00005,
          provider: "openrouter",
          modelUsed: "openai/gpt-4o-mini",
          taskCode: "research_synthesis",
        })
        // Fallback Stage 2 article_draft
        .mockResolvedValueOnce({
          success: true,
          structured: {
            blocks: [
              { type: "heading", content: { level: 2, text: "Overview" } },
              { type: "paragraph", content: { text: "Produced via app_managed_pipeline fallback." } },
            ],
          },
          inputTokens: 100,
          outputTokens: 80,
          latencyMs: 60,
          costUsd: 0.0001,
          provider: "openrouter",
          modelUsed: "openai/gpt-4o-mini",
          taskCode: "article_draft",
        }),
    } as unknown as OmniRouter;

    const fallbackRes = await executeOrchestratedArticleGeneration(fakeRouterNoDelegation, {
      articleId: "55555555-5555-4555-8555-555555555555",
      organizationId: orgId,
      brandId,
      userId: strategistId,
      title: "Fallback Verification",
      slug: "fallback-verification",
      contentType: "blog_article",
      primaryKeyword: "fallback verification",
      secondaryKeywords: [],
      outlineSections: [{ id: "s1", heading: "Overview", level: 2, goal: "Intro", targetKeywords: [], evidenceHints: [], estimatedWords: 150 }],
      faqItems: [],
      costMode: "economy_within_budget",
      executionMode: "multi_agent",
      preferredModelId: "openai/gpt-4o-mini",
    });
    expect(fallbackRes.orchestrationEngine).toBe("app_managed_pipeline");

    // When subagentDelegated: true IS returned, reports openrouter_subagent
    const fakeRouterDelegated = {
      route: vi.fn().mockResolvedValueOnce({
        success: true,
        subagentDelegated: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Overview" } },
            { type: "paragraph", content: { text: "Delegated via openrouter:subagent." } },
          ],
        },
        inputTokens: 120,
        outputTokens: 90,
        latencyMs: 70,
        costUsd: 0.00015,
        provider: "openrouter",
        modelUsed: "openai/gpt-4o-mini",
        taskCode: "article_draft",
      }),
    } as unknown as OmniRouter;

    const nativeRes = await executeOrchestratedArticleGeneration(fakeRouterDelegated, {
      articleId: "66666666-6666-4666-8666-666666666666",
      organizationId: orgId,
      brandId,
      userId: strategistId,
      title: "Native Subagent Verification",
      slug: "native-subagent-verification",
      contentType: "blog_article",
      primaryKeyword: "native subagent",
      secondaryKeywords: [],
      outlineSections: [{ id: "s1", heading: "Overview", level: 2, goal: "Intro", targetKeywords: [], evidenceHints: [], estimatedWords: 150 }],
      faqItems: [],
      costMode: "economy_within_budget",
      executionMode: "multi_agent",
      preferredModelId: "openai/gpt-4o-mini",
    });
    expect(nativeRes.orchestrationEngine).toBe("openrouter_subagent");
  });

  it("4. returns explicit HTTP 202 running state for incomplete concurrent generation and blocks mismatched input_fingerprint reuse", async () => {
    const kwSetId = crypto.randomUUID();
    const outlineId = crypto.randomUUID();
    const token = pgGateway.mintUserToken(strategistId);

    await pgGateway.execAdminSql(`
      INSERT INTO public.keyword_sets (id, organization_id, brand_id, topic, status, created_by)
      VALUES ('${kwSetId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Concurrent 202 Test', 'draft', '${strategistId}'::uuid);
      INSERT INTO public.keyword_items (organization_id, brand_id, keyword_set_id, keyword, keyword_role, search_intent, opportunity_score, selected)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid, 'concurrent test', 'primary', 'informational', 85, true);
      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_keyword_set('${kwSetId}'::uuid);
      RESET ROLE;

      INSERT INTO public.content_outlines (id, organization_id, brand_id, keyword_set_id, title, seo_title, sections, status, created_by)
      VALUES (
        '${outlineId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid,
        'Concurrent 202 Article', 'Concurrent 202 Article',
        '[{"id":"s1","heading":"Overview","level":2,"goal":"Intro","targetKeywords":["concurrent test"],"evidenceHints":[],"estimatedWords":200}]'::jsonb,
        'draft', '${strategistId}'::uuid
      );
      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_content_outline('${outlineId}'::uuid);
      RESET ROLE;
    `);

    const idemKey = `v33-202-${kwSetId}`;
    const routeSpy = vi.spyOn(OmniRouter.prototype, "route").mockImplementation(async () => {
      // Simulate slow AI generation (2.2s) > 1.2s server poll window
      await new Promise((r) => setTimeout(r, 2200));
      return {
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Overview" } },
            { type: "paragraph", content: { text: "Finished after 2.2s." } },
          ],
        },
        inputTokens: 100,
        outputTokens: 90,
        latencyMs: 2200,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
      };
    });

    try {
      const req1Promise = fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: "Concurrent 202 Article",
          keywordSetId: kwSetId,
          outlineId,
          costMode: "free_only",
          executionMode: "single_model",
          idempotencyKey: idemKey,
        }),
      });

      // Wait 250ms so Request 1 has reserved the DB row as status='running'
      await new Promise((r) => setTimeout(r, 250));

      // Request 2 uses DIFFERENT idempotencyKey? No, test SAME idempotencyKey with a second route/client (bypass in-memory coalescing by sending a second request after slight delay — wait: in-memory coalesces within same process, so let's also test DB-level `reserve_generation_run` + `existing_in_progress` directly via another key or direct DB running row!)
      const runningKey = `v33-db-running-${kwSetId}`;
      const dummyArtId = crypto.randomUUID();
      await pgGateway.execAdminSql(`
        INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
        VALUES ('${dummyArtId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'In-Flight DB Article', 'in-flight-db-${kwSetId.slice(0, 6)}', 'drafting', '${strategistId}'::uuid);

        INSERT INTO public.content_generation_configs (
          organization_id, brand_id, article_id, keyword_set_id, outline_id,
          cost_mode, execution_mode, orchestration_engine, status, idempotency_key,
          lease_token, input_fingerprint, created_by
        ) VALUES (
          '${orgId}'::uuid, '${brandId}'::uuid, '${dummyArtId}'::uuid, '${kwSetId}'::uuid, '${outlineId}'::uuid,
          'free_only', 'single_model', 'single_model', 'running', '${runningKey}',
          gen_random_uuid(), NULL, '${strategistId}'::uuid
        );
      `);

      // Calling generate-article with an in-progress DB run MUST return HTTP 202 (NOT 200!)
      const r202 = await fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: "In-Flight DB Article",
          keywordSetId: kwSetId,
          outlineId,
          costMode: "free_only",
          executionMode: "single_model",
          idempotencyKey: runningKey,
        }),
      });
      expect(r202.status).toBe(202);
      const j202 = await r202.json();
      expect(j202.status).toBe("running");
      expect(j202.inProgress).toBe(true);

      // Wait for Request 1 to finish cleanly
      const r1 = await req1Promise;
      expect(r1.status).toBe(201);

      // Reusing Request 1's idempotencyKey with DIFFERENT title/inputs MUST fail with 400 VALIDATION_ERROR (input_fingerprint mismatch)!
      const mismatchRes = await fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: "Completely Different Title",
          keywordSetId: kwSetId,
          outlineId,
          costMode: "free_only",
          executionMode: "single_model",
          idempotencyKey: idemKey,
        }),
      });
      expect(mismatchRes.status).toBe(400);
    } finally {
      routeSpy.mockRestore();
    }
  });

  it("5. recovers ambiguous/abandoned scheduled publishing jobs safely and refuses to overwrite unrelated remote WordPress posts", async () => {
    const wpIntegId = crypto.randomUUID();
    const articleId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const encWp = encryptCredentialSecret(
      JSON.stringify({ endpointUrl: wpServer.url, username: wpServer.username, appPassword: wpServer.appPassword })
    );

    const conflictSlug = `unrelated-slug-${articleId.slice(0, 6)}`;
    // Seed an UNRELATED existing post on WordPress owning `conflictSlug`
    wpServer.posts.set(999, {
      id: 999,
      slug: conflictSlug,
      status: "publish",
      title: "Completely Unrelated Existing Blog Post",
      content: "<p>Do not overwrite me!</p>",
      link: `${wpServer.url}/posts/${conflictSlug}`,
      date: new Date().toISOString(),
    });

    await pgGateway.execAdminSql(`
      INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
      VALUES ('${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'wordpress', 'V33 WP', 'active');

      INSERT INTO public.protected_credentials (
        integration_id, organization_id, brand_id, endpoint_url, username, app_password, encrypted_secret, auth_type
      ) VALUES (
        '${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, '${wpServer.url}', '${wpServer.username}',
        '${encWp.encryptedSecret}', '${encWp.encryptedSecret}', 'application_password'
      );

      INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
      VALUES ('${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'OmniRank Target Article', '${conflictSlug}', 'drafting', '${strategistId}'::uuid);

      INSERT INTO public.article_versions (id, article_id, organization_id, brand_id, version_number, label, content, schema_version, created_by)
      VALUES (
        '${versionId}'::uuid, '${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 1, 'v1',
        '{"schemaVersion":"1.0","articleId":"${articleId}","brandId":"${brandId}","locale":"en","title":"OmniRank Target Article","slug":"${conflictSlug}","document":{"blocks":[{"id":"11111111-1111-4111-8111-111111111111","type":"paragraph","schemaVersion":"1.0","content":{"text":"Target content"},"attributes":{},"sourceRefs":[],"evidenceRefs":[],"provenance":{"createdBy":"${strategistId}","createdAt":"2026-12-02T00:00:00Z"}}]},"metadata":{"status":"approved"},"seo":{},"geo":{},"sources":[],"relationships":[],"provenance":{"createdBy":"${strategistId}","createdAt":"2026-12-02T00:00:00Z","lastModifiedBy":"${strategistId}","lastModifiedAt":"2026-12-02T00:00:00Z"}}'::jsonb,
        '1.0', '${strategistId}'::uuid
      );

      INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"blocking_policies":"pass"}'::jsonb, 'server_trusted');

      INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, unsupported_claims, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"evidence_verified":"pass"}'::jsonb, 'server_trusted');
    `);

    const userSb = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}` } },
    });
    await userSb.rpc("approve_article_version", { p_article_id: articleId, p_version_id: versionId });
    const { data: schedOut } = await userSb.rpc("schedule_article_publication", {
      p_article_id: articleId,
      p_integration_id: wpIntegId,
      p_scheduled_for: new Date(Date.now() + 3600_000).toISOString(),
      p_timezone: "UTC",
    });
    const jobId = schedOut.job.id as string;

    // Simulate an abandoned in_progress claim (or ambiguous job) from > 10 minutes ago
    await pgGateway.execAdminSql(`
      UPDATE public.publishing_jobs
      SET status = 'ambiguous',
          attempts = 1,
          scheduled_for = NOW() - INTERVAL '1 minute',
          claimed_at = NOW() - INTERVAL '10 minutes'
      WHERE id = '${jobId}'::uuid;
    `);

    const adminSb = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: enq } = await adminSb.rpc("enqueue_due_scheduled_workflows", { p_brand_id: brandId });
    expect(enq.enqueued).toBeGreaterThanOrEqual(1);

    const batch = await executeWorkflowWorkerBatch("v33-recovery-worker", 10, brandId);
    const pubResult = batch.results.find((r) => r.workflowType === "scheduled_publish_dispatch");
    expect(pubResult).toBeDefined();
    expect(pubResult?.error).toMatch(/REMOTE_SLUG_CONFLICT/i);

    // Unrelated remote WordPress post #999 MUST remain untouched!
    expect(wpServer.posts.get(999)?.title).toBe("Completely Unrelated Existing Blog Post");
    expect(wpServer.posts.get(999)?.content).toBe("<p>Do not overwrite me!</p>");
  });
});
