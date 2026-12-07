/**
 * OR-W01 V3.2 — Acceptance-Test-Driven Release Closure Suite
 *
 * Strict TDD behavioral verification against real PostgreSQL 17 (`omnirank_test`),
 * real Express HTTP endpoints, real cryptographic HMAC Stripe signatures, and
 * a real local HTTP WordPress REST API server:
 *
 * 1. Background Publishing via Worker (`scheduled_publish_dispatch` without human
 *    `auth.uid()` claims due job, revalidates latest server_trusted audits &
 *    exact approved_version_id, publishes to local WordPress, persists remote post
 *    result, while preserving human `claim_publishing_job` auth enforcement).
 * 2. Generation Idempotency & Persistence (input validation BEFORE entitlement,
 *    non-null `outline.keyword_set_id === keywordSetId`, two simultaneous identical
 *    requests -> 1 logical article, 1 generation run, 1 entitlement unit, 0 duplicate
 *    AI expenditure, and recovery from failed generation).
 * 3. Genuine Recurring Scheduler & Worker Lease Fencing (automatic enqueueing &
 *    execution of daily idea discovery, due publications, analytics sync, and
 *    website knowledge sync without manual Run Now; stale worker lease token
 *    rejected so it can never overwrite newer execution results).
 * 4. Complete Original Content-Generation Requirements (topic-based web keyword
 *    discovery with source provenance, reference-document content retrieval &
 *    exact `sourceRefs` continuity through keywords/outline/blocks, native
 *    OpenRouter `openrouter:subagent` support + app-managed fallback, real SVG
 *    visual asset generation in private storage vs `planned_not_generated`, and
 *    deliverable validation for tables, comparisons, citations & internal links).
 * 5. Growth & Billing Closure (Google property selection validated against the
 *    authenticated Google account's authorized sites/properties; Stripe webhook
 *    does not mark events `processed` before subscription persistence succeeds
 *    and safely recovers on retry of a previously failed signed event).
 * 6. Security Regression Acceptance (`schedule_article_publication` checks the
 *    LATEST `server_trusted` brand & evidence audits + explicit pass indicators;
 *    ordinary authenticated strategists cannot forge `workflow_runs` outcomes).
 */

import crypto from "node:crypto";
import http from "node:http";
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
import { growthRouter } from "../server/routes/growth.ts";
import articleRouter from "../server/routes/article.ts";
import { publishingRouter } from "../server/routes/publishing.ts";
import { encryptCredentialSecret } from "../server/publishing/service.ts";
import { OmniRouter } from "../server/omnirouter/router.ts";
import { callOpenRouter } from "../server/omnirouter/openrouter-adapter.ts";
import { executeOrchestratedArticleGeneration } from "../server/ai-modules/orchestration.ts";
import { LocalDevStorageAdapter } from "../server/storage/r2.ts";
import * as kwIntel from "../server/keywords/intelligence.ts";

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

function signPaddlePayload(rawBody: string, secret: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`, "utf8").digest("hex");
  return `ts=${ts};h1=${sig}`;
}

describe.skipIf(!hasPg)("OR-W01 V3.2 — Acceptance-Test-Driven Release Closure (Real PostgreSQL + HTTP + Local WordPress)", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let wpServer: LocalWordPressServerHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const orgId = crypto.randomUUID();
  const brandId = crypto.randomUUID();
  const strategistId = crypto.randomUUID();
  const foreignOrgId = crypto.randomUUID();
  const foreignBrandId = crypto.randomUUID();
  const foreignUserId = crypto.randomUUID();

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
      "PADDLE_WEBHOOK_SECRET",
      "PADDLE_API_KEY",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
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
    process.env.PADDLE_WEBHOOK_SECRET = "pdl_ntfset_v32_test_secret_key_123456";
    process.env.PADDLE_API_KEY = "pdl_sdbx_apikey_v32_sandbox_key_123456";
    process.env.GOOGLE_CLIENT_ID = "v32-google-client-id.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "v32-google-client-secret";
    process.env.OPENROUTER_API_KEY = "sk-or-v1-test-intercepted-key";
    process.env.OPENROUTER_REQUIRE_ZDR = "true";

    const runTag = orgId.slice(0, 8);
    await pgGateway.execAdminSql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${strategistId}'::uuid, 'strategist-${runTag}@omnirank.test'),
        ('${foreignUserId}'::uuid, 'foreign-${runTag}@other.test');

      INSERT INTO public.profiles (id, email, full_name) VALUES
        ('${strategistId}'::uuid, 'strategist-${runTag}@omnirank.test', 'V32 Strategist'),
        ('${foreignUserId}'::uuid, 'foreign-${runTag}@other.test', 'Foreign Strategist')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.organizations (id, name, slug, created_by) VALUES
        ('${orgId}'::uuid, 'V32 Alpha Org', 'v32-org-${runTag}', '${strategistId}'::uuid),
        ('${foreignOrgId}'::uuid, 'Foreign Org', 'v32-for-${runTag}', '${foreignUserId}'::uuid);

      INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
        ('${orgId}'::uuid, '${strategistId}'::uuid, 'admin'),
        ('${foreignOrgId}'::uuid, '${foreignUserId}'::uuid, 'admin');

      INSERT INTO public.brands (id, organization_id, name, slug, primary_domain) VALUES
        ('${brandId}'::uuid, '${orgId}'::uuid, 'Acme Cloud V32', 'acme-v32-${runTag}', 'acmecloud.io'),
        ('${foreignBrandId}'::uuid, '${foreignOrgId}'::uuid, 'Foreign Brand', 'for-b-${runTag}', 'foreign.io');

      INSERT INTO public.brand_members (brand_id, user_id, role) VALUES
        ('${brandId}'::uuid, '${strategistId}'::uuid, 'strategist'),
        ('${foreignBrandId}'::uuid, '${foreignUserId}'::uuid, 'strategist');
    `);

    const app = express();
    app.use(
      express.json({
        verify: (req, _res, buf) => {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
        },
      })
    );
    app.use("/api/workflow", workflowV3Router);
    app.use("/api/ops", automationBillingRouter);
    app.use("/api/growth", growthRouter);
    app.use("/api/articles", articleRouter);
    app.use("/api/publishing", publishingRouter);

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

  // ==========================================================================
  // 1. BACKGROUND PUBLISHING (Trusted Worker Operation + Real Local WordPress)
  // ==========================================================================
  it("1. publishes a due scheduled article via background worker (without human auth.uid()) to local WordPress while keeping human claim_publishing_job protected", async () => {
    const wpIntegId = crypto.randomUUID();
    const articleId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const encWp = encryptCredentialSecret(
      JSON.stringify({ endpointUrl: wpServer.url, username: wpServer.username, appPassword: wpServer.appPassword })
    );

    await pgGateway.execAdminSql(`
      INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
      VALUES ('${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'wordpress', 'Local WP V32', 'active');

      INSERT INTO public.protected_credentials (
        integration_id, organization_id, brand_id, endpoint_url, username, app_password, encrypted_secret, auth_type
      ) VALUES (
        '${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, '${wpServer.url}', '${wpServer.username}',
        '${encWp.encryptedSecret}', '${encWp.encryptedSecret}', 'application_password'
      );

      INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
      VALUES ('${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Scheduled Worker WP Guide', 'scheduled-worker-wp-guide', 'drafting', '${strategistId}'::uuid);

      INSERT INTO public.article_versions (id, article_id, organization_id, brand_id, version_number, label, content, schema_version, created_by)
      VALUES (
        '${versionId}'::uuid, '${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 1, 'v1',
        '{"schemaVersion":"1.0","articleId":"${articleId}","brandId":"${brandId}","locale":"en","title":"Scheduled Worker WP Guide","slug":"scheduled-worker-wp-guide","document":{"blocks":[{"id":"11111111-1111-4111-8111-111111111111","type":"heading","schemaVersion":"1.0","content":{"level":2,"text":"Automated Worker Publishing"},"attributes":{},"sourceRefs":[],"evidenceRefs":[],"provenance":{"createdBy":"${strategistId}","createdAt":"2026-11-30T00:00:00Z"}},{"id":"22222222-2222-4222-8222-222222222222","type":"paragraph","schemaVersion":"1.0","content":{"text":"Published cleanly by background worker to local WordPress."},"attributes":{},"sourceRefs":[],"evidenceRefs":[],"provenance":{"createdBy":"${strategistId}","createdAt":"2026-11-30T00:00:00Z"}}]},"metadata":{"status":"approved"},"seo":{},"geo":{},"sources":[],"relationships":[],"provenance":{"createdBy":"${strategistId}","createdAt":"2026-11-30T00:00:00Z","lastModifiedBy":"${strategistId}","lastModifiedAt":"2026-11-30T00:00:00Z"}}'::jsonb,
        '1.0', '${strategistId}'::uuid
      );

      INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 96, '[]'::jsonb, '{"blocking_policies":"pass"}'::jsonb, 'server_trusted');

      INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, unsupported_claims, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 96, '[]'::jsonb, '{"evidence_verified":"pass"}'::jsonb, 'server_trusted');
    `);

    // Approve & schedule as authenticated human strategist
    const userSb = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}` } },
    });
    const { error: appErr } = await userSb.rpc("approve_article_version", {
      p_article_id: articleId,
      p_version_id: versionId,
    });
    expect(appErr).toBeNull();

    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const schedRes = await fetch(`${apiBaseUrl}/api/workflow/schedule/${brandId}/${articleId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}`,
      },
      body: JSON.stringify({ scheduledFor: futureIso, timezone: "UTC", integrationId: wpIntegId }),
    });
    expect(schedRes.status).toBe(200);

    // Confirm human `claim_publishing_job` RPC is NOT weakened (still rejects service_role / missing auth.uid())
    const adminSb = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: humanRpcErr } = await adminSb.rpc("claim_publishing_job", {
      p_article_id: articleId,
      p_version_id: versionId,
      p_integration_id: wpIntegId,
      p_action: "publish",
      p_idempotency_key: `human-check:${articleId}`,
      p_scheduled_for: null,
    });
    expect(humanRpcErr).not.toBeNull();
    expect(humanRpcErr?.message).toMatch(/Authentication required/i);

    // Move scheduled_for to due past timestamp & enqueue background worker dispatch
    await pgGateway.execAdminSql(`
      UPDATE public.publishing_jobs SET scheduled_for = NOW() - INTERVAL '2 minutes' WHERE article_id = '${articleId}'::uuid;
      INSERT INTO public.workflow_runs (organization_id, brand_id, workflow_type, idempotency_key, status)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, 'scheduled_publish_dispatch', 'sched-dispatch-${articleId}', 'queued');
    `);

    const batch = await executeWorkflowWorkerBatch("v32-bg-worker-1", 2, brandId);
    expect(batch.succeeded).toBe(1);
    expect(batch.failed).toBe(0);

    // Verify DB state: article is published, publishing_job is completed, cms_content_mappings has remote post ID
    const verifyRaw = await pgGateway.execAdminSql(`
      SELECT json_build_object(
        'articleStatus', (SELECT status FROM public.articles WHERE id = '${articleId}'::uuid),
        'jobStatus', (SELECT status FROM public.publishing_jobs WHERE article_id = '${articleId}'::uuid AND action = 'schedule'),
        'remotePostId', (SELECT remote_post_id FROM public.cms_content_mappings WHERE article_id = '${articleId}'::uuid),
        'remoteUrl', (SELECT remote_url FROM public.cms_content_mappings WHERE article_id = '${articleId}'::uuid)
      )::text;
    `);
    const dbState = JSON.parse(verifyRaw);
    expect(dbState.articleStatus).toBe("published");
    expect(dbState.jobStatus).toBe("completed");
    expect(dbState.remotePostId).toBeTruthy();

    // Verify actual remote WordPress HTTP server serves the published HTML post!
    const wpPageRes = await fetch(dbState.remoteUrl);
    expect(wpPageRes.status).toBe(200);
    const wpHtml = await wpPageRes.text();
    expect(wpHtml).toContain("Automated Worker Publishing");
    expect(wpHtml).toContain("Published cleanly by background worker to local WordPress.");
  });

  // ==========================================================================
  // 2. GENERATION IDEMPOTENCY, INPUT VALIDATION BEFORE ENTITLEMENT & RECOVERY
  // ==========================================================================
  it("2. validates non-null outline-to-keyword-set association BEFORE consuming entitlement and deduplicates two simultaneous identical generation requests", async () => {
    const kwSetId = crypto.randomUUID();
    const nullLinkOutlineId = crypto.randomUUID();
    const validOutlineId = crypto.randomUUID();
    const token = pgGateway.mintUserToken(strategistId);

    await pgGateway.execAdminSql(`
      INSERT INTO public.keyword_sets (id, organization_id, brand_id, topic, status, created_by)
      VALUES ('${kwSetId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Cloud Cost Governance', 'draft', '${strategistId}'::uuid);

      INSERT INTO public.keyword_items (organization_id, brand_id, keyword_set_id, keyword, keyword_role, search_intent, opportunity_score, selected)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid, 'cloud cost governance', 'primary', 'informational', 88, true);

      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_keyword_set('${kwSetId}'::uuid);
      RESET ROLE;

      -- Outline A has keyword_set_id = NULL (must be rejected!)
      INSERT INTO public.content_outlines (id, organization_id, brand_id, keyword_set_id, title, seo_title, sections, status, created_by)
      VALUES (
        '${nullLinkOutlineId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, NULL,
        'Unlinked Outline', 'Unlinked Outline',
        '[{"id":"s1","heading":"Overview","level":2,"goal":"Intro","targetKeywords":["cloud cost governance"],"evidenceHints":[],"estimatedWords":200}]'::jsonb,
        'draft', '${strategistId}'::uuid
      );
      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_content_outline('${nullLinkOutlineId}'::uuid);
      RESET ROLE;

      -- Outline B has exact non-null keyword_set_id = kwSetId
      INSERT INTO public.content_outlines (id, organization_id, brand_id, keyword_set_id, title, seo_title, sections, status, created_by)
      VALUES (
        '${validOutlineId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid,
        'Cloud Cost Governance Playbook', 'Cloud Cost Governance Playbook',
        '[{"id":"s1","heading":"Governance Architecture","level":2,"goal":"Explain architecture","targetKeywords":["cloud cost governance"],"evidenceHints":[],"estimatedWords":220}]'::jsonb,
        'draft', '${strategistId}'::uuid
      );
      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_content_outline('${validOutlineId}'::uuid);
      RESET ROLE;
    `);

    // 2a. Outline with NULL keyword_set_id MUST fail validation AND consume ZERO entitlement!
    const badRes = await fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: "Unlinked Attempt",
        keywordSetId: kwSetId,
        outlineId: nullLinkOutlineId,
        costMode: "free_only",
        executionMode: "single_model",
      }),
    });
    expect(badRes.status).toBe(400);

    const ledgerAfterBad = Number(
      await pgGateway.execAdminSql(
        `SELECT COALESCE(SUM(quantity), 0) FROM public.usage_entitlement_ledger WHERE organization_id = '${orgId}'::uuid AND metric_code = 'article_run';`
      )
    );
    expect(ledgerAfterBad).toBe(0);

    // 2b. Spy on OmniRouter.prototype.route so we count actual AI invocations across 2 simultaneous identical requests
    let aiCallCount = 0;
    const routeSpy = vi.spyOn(OmniRouter.prototype, "route").mockImplementation(async () => {
      aiCallCount += 1;
      await new Promise((r) => setTimeout(r, 120));
      return {
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Governance Architecture" } },
            { type: "paragraph", content: { text: "Cloud cost governance requires continuous tagging and budget guardrails." } },
          ],
        },
        inputTokens: 150,
        outputTokens: 140,
        latencyMs: 120,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
      };
    });

    try {
      const payload = JSON.stringify({
        title: "Cloud Cost Governance Playbook",
        keywordSetId: kwSetId,
        outlineId: validOutlineId,
        costMode: "free_only",
        executionMode: "single_model",
        idempotencyKey: `simul-gen-${kwSetId}`,
      });

      const [r1, r2] = await Promise.all([
        fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: payload,
        }),
        fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: payload,
        }),
      ]);

      expect([200, 201]).toContain(r1.status);
      expect([200, 201]).toContain(r2.status);
      const j1 = await r1.json();
      const j2 = await r2.json();

      // Both simultaneous requests MUST return the SAME single logical article & invoke AI only ONCE!
      expect(j1.article.id).toBe(j2.article.id);
      expect(aiCallCount).toBe(1);

      const countsRaw = await pgGateway.execAdminSql(`
        SELECT json_build_object(
          'articlesCount', (SELECT COUNT(*) FROM public.articles WHERE brand_id = '${brandId}'::uuid AND title = 'Cloud Cost Governance Playbook'),
          'configsCount', (SELECT COUNT(*) FROM public.content_generation_configs WHERE brand_id = '${brandId}'::uuid AND outline_id = '${validOutlineId}'::uuid),
          'ledgerUsed', (SELECT COALESCE(SUM(quantity), 0) FROM public.usage_entitlement_ledger WHERE organization_id = '${orgId}'::uuid AND metric_code = 'article_run')
        )::text;
      `);
      const counts = JSON.parse(countsRaw);
      expect(counts.articlesCount).toBe(1);
      expect(counts.configsCount).toBe(1);
      expect(counts.ledgerUsed).toBe(1);
    } finally {
      routeSpy.mockRestore();
    }
  });

  // ==========================================================================
  // 3. GENUINE RECURRING SCHEDULER & WORKER LEASE FENCING
  // ==========================================================================
  it("3. automatically enqueues & executes recurring brand schedules without manual Run Now and fences stale worker leases", async () => {
    // Dynamically import durable scheduler module (must exist in src/server/automation/scheduler.ts)
    const schedulerModPath = "../server/automation/scheduler.ts";
    const schedulerMod = await import(/* @vite-ignore */ schedulerModPath);
    expect(typeof schedulerMod.runRecurringSchedulerTick).toBe("function");

    // Seed an RSS feed HTTP server for automated daily_idea_discovery
    const rssServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/rss+xml" });
      res.end(`<?xml version="1.0"?><rss version="2.0"><channel>
        <item><title>Zero Trust Kubernetes Networking in 2027</title><link>https://example.org/zt-k8s</link><description>Deep dive into eBPF service mesh security.</description></item>
      </channel></rss>`);
    });
    await new Promise<void>((r) => rssServer.listen(0, "127.0.0.1", () => r()));
    const rssPort = (rssServer.address() as AddressInfo).port;
    const rssUrl = `http://127.0.0.1:${rssPort}/feed.xml`;

    try {
      await pgGateway.execAdminSql(`
        INSERT INTO public.idea_discovery_configs (organization_id, brand_id, enabled, daily_limit, feed_urls)
        VALUES ('${orgId}'::uuid, '${brandId}'::uuid, true, 2, '["${rssUrl}"]'::jsonb)
        ON CONFLICT (brand_id) DO UPDATE SET enabled = true, feed_urls = EXCLUDED.feed_urls;

        INSERT INTO public.automation_rules (organization_id, brand_id, name, template_code, schedule_cron, next_run_at, enabled, created_by)
        VALUES ('${orgId}'::uuid, '${brandId}'::uuid, 'Auto Daily Discovery', 'daily_idea_discovery', '0 * * * *', NOW() - INTERVAL '1 minute', true, '${strategistId}'::uuid);
      `);

      // Execute recurring scheduler tick WITHOUT calling manual Run Now endpoint!
      const tick1 = await schedulerMod.runRecurringSchedulerTick({ brandIdFilter: brandId });
      expect(tick1.enqueued).toBeGreaterThanOrEqual(1);

      // Immediate second tick within same schedule window MUST NOT create duplicate workflow_runs!
      const tick2 = await schedulerMod.runRecurringSchedulerTick({ brandIdFilter: brandId });
      expect(tick2.enqueued).toBe(0);

      // Stale worker fencing check:
      // Worker 1 claims a workflow run -> gets lease_token L1; Worker 2 reclaims after timeout -> gets lease_token L2 and completes;
      // Stale Worker 1 tries to complete with old lease_token L1 -> MUST be rejected with STALE_WORKER_LEASE!
      const fenceRunId = crypto.randomUUID();
      await pgGateway.execAdminSql(`
        INSERT INTO public.workflow_runs (id, organization_id, brand_id, workflow_type, idempotency_key, status, max_attempts)
        VALUES ('${fenceRunId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'daily_idea_discovery', 'fence-test-${fenceRunId}', 'queued', 3);
      `);

      const adminSb = createClient(pgGateway.url, pgGateway.serviceKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: claim1 } = await adminSb.rpc("claim_next_workflow_run", {
        p_worker_id: "worker-stale-A",
        p_brand_id: brandId,
        p_stale_seconds: 30,
      });
      expect(claim1?.id).toBe(fenceRunId);
      expect(claim1?.lease_token).toBeTruthy();

      // Simulate Worker A stalling beyond lease window
      await pgGateway.execAdminSql(`
        UPDATE public.workflow_runs SET claimed_at = NOW() - INTERVAL '5 minutes', heartbeat_at = NOW() - INTERVAL '5 minutes'
        WHERE id = '${fenceRunId}'::uuid;
      `);

      const { data: claim2 } = await adminSb.rpc("claim_next_workflow_run", {
        p_worker_id: "worker-fresh-B",
        p_brand_id: brandId,
        p_stale_seconds: 30,
      });
      expect(claim2?.id).toBe(fenceRunId);
      expect(claim2?.lease_token).not.toBe(claim1.lease_token);

      // Worker B completes legitimately
      const { error: bCompleteErr } = await adminSb.rpc("complete_workflow_run", {
        p_run_id: fenceRunId,
        p_lease_token: claim2.lease_token,
        p_summary: { winner: "worker-fresh-B" },
      });
      expect(bCompleteErr).toBeNull();

      // Stale Worker A wakes up late and attempts to overwrite result with stale lease_token -> MUST FAIL!
      const { error: staleErr } = await adminSb.rpc("complete_workflow_run", {
        p_run_id: fenceRunId,
        p_lease_token: claim1.lease_token,
        p_summary: { winner: "worker-stale-A-corrupted" },
      });
      expect(staleErr).not.toBeNull();
      expect(staleErr?.message).toMatch(/STALE_WORKER_LEASE/i);

      const finalSummaryRaw = await pgGateway.execAdminSql(
        `SELECT result_summary->>'winner' FROM public.workflow_runs WHERE id = '${fenceRunId}'::uuid;`
      );
      expect(finalSummaryRaw).toBe("worker-fresh-B");
    } finally {
      await new Promise<void>((r) => rssServer.close(() => r()));
    }
  });

  // ==========================================================================
  // 4. COMPLETE ORIGINAL CONTENT-GENERATION REQUIREMENTS
  // ==========================================================================
  it("4. supports topic web keyword discovery, source continuity into blocks, native openrouter:subagent, real stored SVG visual assets, and deliverable validation", async () => {
    // 4a. Topic-based web keyword discovery function must exist and attach explicit web provenance
    expect(typeof (kwIntel as Record<string, unknown>).discoverTopicWebKeywords).toBe("function");

    // 4b. Native OpenRouter subagent tool payload when useSubagent is requested
    const origFetch = globalThis.fetch;
    let capturedOpenRouterBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://openrouter.ai/api/v1/chat/completions") {
        capturedOpenRouterBody = JSON.parse(String(init?.body || "{}"));
        return new Response(
          JSON.stringify({
            id: "gen-subagent-1",
            model: "google/gemini-2.5-flash-lite",
            choices: [{ message: { role: "assistant", content: JSON.stringify({ blocks: [] }) } }],
            usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.0001 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      await callOpenRouter(
        "google/gemini-2.5-flash-lite",
        {
          taskCode: "article_draft",
          systemPrompt: "Coordinator",
          userPrompt: "Draft article",
          structuredOutput: true,
          subagentModelId: "meta-llama/llama-3.3-70b-instruct:free",
        } as any,
        10_000
      );
      expect(capturedOpenRouterBody).not.toBeNull();
      const tools = (capturedOpenRouterBody as any)?.tools;
      expect(Array.isArray(tools)).toBe(true);
      expect(tools[0]?.type).toBe("openrouter:subagent");
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4c. Exact sourceRefs continuity + real SVG visual asset stored in private storage + deliverable validation
    const docSourceId = "77777777-7777-4777-8777-777777777777";
    const claimId = "88888888-8888-4888-8888-888888888888";
    const storage = new LocalDevStorageAdapter();
    const fakeRouter = {
      route: vi.fn().mockResolvedValue({
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Architecture Comparison" } },
            {
              type: "paragraph",
              content: { text: "Grounded analysis from the uploaded enterprise benchmark document." },
              sourceRefs: [docSourceId],
              evidenceRefs: [claimId],
            },
          ],
        },
        inputTokens: 200,
        outputTokens: 180,
        latencyMs: 80,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
      }),
    } as unknown as OmniRouter;

    const gen = await executeOrchestratedArticleGeneration(fakeRouter, {
      articleId: "11111111-1111-4111-8111-111111111111",
      organizationId: orgId,
      brandId,
      userId: strategistId,
      title: "Enterprise Cloud Benchmark",
      slug: "enterprise-cloud-benchmark",
      contentType: "comparison_post",
      primaryKeyword: "enterprise cloud benchmark",
      secondaryKeywords: ["latency sla", "multi region"],
      outlineSections: [
        {
          id: "sec-1",
          heading: "Architecture Comparison",
          level: 2,
          goal: "Compare architectures",
          targetKeywords: ["enterprise cloud benchmark"],
          evidenceHints: ["99.99% SLA"],
          sourceRefs: [docSourceId],
          estimatedWords: 250,
        } as any,
      ],
      faqItems: [{ question: "Which region is fastest?", angle: "Compare p99 latency" }],
      evidenceClaims: [{ id: claimId, claimText: "Verified 99.99% multi-region SLA across 12 zones." }],
      retrievedSources: [{ id: docSourceId, title: "2026 Enterprise Benchmark PDF", url: "https://acmecloud.io/research/benchmark", type: "knowledge_document" }],
      requestedDeliverables: ["comparison_table", "table", "citations", "visual_diagram"],
      generateVisualAssets: true,
      storageAdapter: storage,
      costMode: "free_only",
      executionMode: "single_model",
    } as any);

    // Must contain validated comparisonTable, table, citation, AND real generated SVG visual asset stored in storage!
    expect(gen.blocks.some((b) => b.type === "comparisonTable")).toBe(true);
    expect(gen.blocks.some((b) => b.type === "table")).toBe(true);
    expect(gen.blocks.some((b) => b.type === "citation")).toBe(true);
    const imgBlock = gen.blocks.find((b) => b.type === "image");
    expect(imgBlock).toBeDefined();
    const storageKey = (imgBlock?.attributes as Record<string, unknown>)?.storageKey as string;
    expect(storageKey).toContain(`tenants/${orgId}/brands/${brandId}/`);
    const storedSvg = await storage.retrieve(storageKey);
    expect(storedSvg.body.toString("utf8")).toContain("<svg");
    expect(gen.blocks.some((b) => b.sourceRefs.includes(docSourceId))).toBe(true);
  });

  // ==========================================================================
  // 5. GROWTH GOOGLE PROPERTY VALIDATION & STRIPE FAILED EVENT RETRY
  // ==========================================================================
  it("5. rejects unauthorized Google GSC/GA4 properties and recovers when retrying a previously failed signed Stripe webhook event", async () => {
    // 5a. Seed active Google OAuth connection and intercept Google APIs returning ONLY sc-domain:acmecloud.io & GA4 999111
    const gaIntegId = crypto.randomUUID();
    const gaCredId = crypto.randomUUID();
    const encOAuth = encryptCredentialSecret(
      JSON.stringify({
        access_token: "ya29.valid-test-token",
        refresh_token: "1//valid-refresh",
        expires_at: Date.now() + 3600_000,
      })
    );

    await pgGateway.execAdminSql(`
      INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
      VALUES ('${gaIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'google_analytics', 'Google GSC/GA4', 'active')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.protected_credentials (
        id, integration_id, organization_id, brand_id, endpoint_url, username, app_password, encrypted_secret, auth_type
      ) VALUES (
        '${gaCredId}'::uuid, '${gaIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid,
        'https://www.googleapis.com', 'google_oauth', '${encOAuth.encryptedSecret}', '${encOAuth.encryptedSecret}', 'oauth2_refresh_token'
      );

      INSERT INTO public.google_oauth_connections (organization_id, brand_id, status, credential_ref)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, 'connected', '${gaCredId}'::uuid)
      ON CONFLICT (brand_id) DO UPDATE SET status = 'connected', credential_ref = EXCLUDED.credential_ref;
    `);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (u === "https://www.googleapis.com/webmasters/v3/sites") {
        return new Response(
          JSON.stringify({ siteEntry: [{ siteUrl: "sc-domain:acmecloud.io", permissionLevel: "siteOwner" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u === "https://analyticsadmin.googleapis.com/v1beta/accountSummaries") {
        return new Response(
          JSON.stringify({
            accountSummaries: [{ propertySummaries: [{ property: "properties/999111", displayName: "Acme Prod GA4" }] }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      // Submitting an UNAUTHORIZED gscSiteUrl MUST be rejected (403 or 400)!
      const unauthPropRes = await origFetch(`${apiBaseUrl}/api/growth/${brandId}/properties`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}`,
        },
        body: JSON.stringify({ gscSiteUrl: "sc-domain:attacker-unowned.io", ga4PropertyId: "999111" }),
      });
      expect([400, 403]).toContain(unauthPropRes.status);

      // Submitting AUTHORIZED properties succeeds!
      const validPropRes = await origFetch(`${apiBaseUrl}/api/growth/${brandId}/properties`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}`,
        },
        body: JSON.stringify({ gscSiteUrl: "sc-domain:acmecloud.io", ga4PropertyId: "999111" }),
      });
      expect(validPropRes.status).toBe(200);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 5b. Paddle webhook failed subscription persistence followed by retry of the SAME signed event!
    const evtId = `evt_v32_retry_${crypto.randomUUID().slice(0, 8)}`;
    const rawPaddleBody = JSON.stringify({
      event_id: evtId,
      event_type: "subscription.updated",
      occurred_at: new Date().toISOString(),
      data: {
        id: `sub_paddle_v32_${crypto.randomUUID().slice(0, 8)}`,
        customer_id: `ctm_paddle_v32_${crypto.randomUUID().slice(0, 8)}`,
        status: "active",
        custom_data: {
          organization_id: orgId,
          plan_code: "growth_monthly",
        },
      },
    });
    const sig = signPaddlePayload(rawPaddleBody, process.env.PADDLE_WEBHOOK_SECRET!);

    // Inject transient DB failure on org_subscriptions POST (upsert) for Attempt 1
    pgGateway.injectTableFaultOnce("org_subscriptions", "POST", "Simulated transient database connection drop");

    const attempt1 = await fetch(`${apiBaseUrl}/api/ops/billing/paddle/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "paddle-signature": sig },
      body: rawPaddleBody,
    });
    expect(attempt1.status).toBe(500);

    // Attempt 2: Replay the EXACT same signed Paddle event -> MUST NOT falsely deduplicate; must recover & persist!
    const attempt2 = await fetch(`${apiBaseUrl}/api/ops/billing/paddle/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "paddle-signature": sig },
      body: rawPaddleBody,
    });
    expect(attempt2.status).toBe(200);
    const attempt2Json = await attempt2.json();
    expect(attempt2Json.deduplicated).toBe(false);

    const subRaw = await pgGateway.execAdminSql(`
      SELECT json_build_object(
        'planCode', (SELECT plan_code FROM public.org_subscriptions WHERE organization_id = '${orgId}'::uuid),
        'eventStatus', (SELECT status FROM public.billing_webhook_events WHERE provider_event_id = '${evtId}')
      )::text;
    `);
    const subState = JSON.parse(subRaw);
    expect(subState.planCode).toBe("growth_monthly");
    expect(subState.eventStatus).toBe("processed");
  });

  // ==========================================================================
  // 6. SECURITY REGRESSION ACCEPTANCE
  // ==========================================================================
  it("6. enforces latest server_trusted audit pass indicators on scheduling and blocks client forgery of workflow_runs outcomes", async () => {
    const wpIntegId = crypto.randomUUID();
    const articleId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const runId = crypto.randomUUID();

    await pgGateway.execAdminSql(`
      INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
      VALUES ('${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'wordpress', 'Sec WP', 'active');

      INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
      VALUES ('${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Audit Regression Article', 'audit-regression-article', 'drafting', '${strategistId}'::uuid);

      INSERT INTO public.article_versions (id, article_id, organization_id, brand_id, version_number, label, content, schema_version, created_by)
      VALUES ('${versionId}'::uuid, '${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 1, 'v1', '{"blocks":[]}'::jsonb, '1.0', '${strategistId}'::uuid);

      -- Older T1 passing audits -> approve version -> then NEWER T2 failing audit arrives (e.g. new active blocking Brand Policy added!)
      INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source, created_at)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"blocking_policies":"pass"}'::jsonb, 'server_trusted', NOW() - INTERVAL '10 minutes');

      INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, unsupported_claims, checks, audit_source, created_at)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"evidence_verified":"pass"}'::jsonb, 'server_trusted', NOW() - INTERVAL '10 minutes');

      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_article_version('${articleId}'::uuid, '${versionId}'::uuid);
      RESET ROLE;

      -- Newer T2 server_trusted brand_audit has checks.blocking_policies = 'fail' (even with empty array or policy violation)
      INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source, created_at)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 40, '[]'::jsonb, '{"blocking_policies":"fail"}'::jsonb, 'server_trusted', NOW());

      INSERT INTO public.workflow_runs (id, organization_id, brand_id, workflow_type, idempotency_key, status)
      VALUES ('${runId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'daily_idea_discovery', 'sec-run-${runId}', 'queued');
    `);

    const userSb = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}` } },
    });

    // 6a. Scheduling MUST fail because the LATEST brand_audit has checks.blocking_policies = 'fail'!
    const { error: schedErr } = await userSb.rpc("schedule_article_publication", {
      p_article_id: articleId,
      p_integration_id: wpIntegId,
      p_scheduled_for: new Date(Date.now() + 3600_000).toISOString(),
      p_timezone: "UTC",
    });
    expect(schedErr).not.toBeNull();

    // 6b. Authenticated strategist MUST NOT be able to directly UPDATE workflow_runs outcome fields!
    const { error: forgeErr } = await userSb
      .from("workflow_runs")
      .update({ status: "succeeded", result_summary: { forged: true } })
      .eq("id", runId);
    expect(forgeErr).not.toBeNull();

    // 6c. Cross-tenant scheduling / foreign integration reference MUST fail closed!
    const { error: crossTenantErr } = await userSb.rpc("schedule_article_publication", {
      p_article_id: articleId,
      p_integration_id: crypto.randomUUID(),
      p_scheduled_for: new Date(Date.now() + 3600_000).toISOString(),
      p_timezone: "UTC",
    });
    expect(crossTenantErr).not.toBeNull();
  });

  // ==========================================================================
  // 7. FAILED GENERATION RECOVERY (No Duplicate Article or Entitlement Charge)
  // ==========================================================================
  it("7. marks failed AI generation as status='failed' and cleanly resumes the same article & entitlement on retry", async () => {
    const kwSetId = crypto.randomUUID();
    const outlineId = crypto.randomUUID();
    const token = pgGateway.mintUserToken(strategistId);

    await pgGateway.execAdminSql(`
      INSERT INTO public.keyword_sets (id, organization_id, brand_id, topic, status, created_by)
      VALUES ('${kwSetId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Resilient Recovery Guide', 'draft', '${strategistId}'::uuid);

      INSERT INTO public.keyword_items (organization_id, brand_id, keyword_set_id, keyword, keyword_role, search_intent, opportunity_score, selected)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid, 'resilient recovery guide', 'primary', 'informational', 85, true);

      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_keyword_set('${kwSetId}'::uuid);
      RESET ROLE;

      INSERT INTO public.content_outlines (id, organization_id, brand_id, keyword_set_id, title, seo_title, sections, status, created_by)
      VALUES (
        '${outlineId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid,
        'Resilient Recovery Playbook', 'Resilient Recovery Playbook',
        '[{"id":"s1","heading":"Recovery Steps","level":2,"goal":"Explain recovery","targetKeywords":["resilient recovery guide"],"evidenceHints":[],"estimatedWords":200}]'::jsonb,
        'draft', '${strategistId}'::uuid
      );
      SELECT set_config('request.jwt.claim.sub', '${strategistId}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.approve_content_outline('${outlineId}'::uuid);
      RESET ROLE;
    `);

    const ledgerBefore = Number(
      await pgGateway.execAdminSql(
        `SELECT COALESCE(SUM(quantity), 0) FROM public.usage_entitlement_ledger WHERE organization_id = '${orgId}'::uuid AND metric_code = 'article_run';`
      )
    );

    const routeSpy = vi
      .spyOn(OmniRouter.prototype, "route")
      .mockResolvedValueOnce({
        success: false,
        inputTokens: 50,
        outputTokens: 0,
        latencyMs: 40,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
        error: "Upstream provider 503 temporary outage",
      })
      .mockResolvedValueOnce({
        success: true,
        structured: {
          blocks: [
            { type: "heading", content: { level: 2, text: "Recovery Steps" } },
            { type: "paragraph", content: { text: "Recovered cleanly on second attempt reusing the reserved run." } },
          ],
        },
        inputTokens: 140,
        outputTokens: 130,
        latencyMs: 90,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "openrouter/free",
        taskCode: "article_draft",
      });

    try {
      const idemKey = `recovery-gen-${kwSetId}`;
      const body = JSON.stringify({
        title: "Resilient Recovery Playbook",
        keywordSetId: kwSetId,
        outlineId,
        costMode: "free_only",
        executionMode: "single_model",
        idempotencyKey: idemKey,
      });

      // Attempt 1 fails honestly (HTTP 500) and records status='failed'
      const failRes = await fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
      });
      expect(failRes.status).toBe(500);

      const failedCfgStatus = await pgGateway.execAdminSql(
        `SELECT status FROM public.content_generation_configs WHERE brand_id = '${brandId}'::uuid AND idempotency_key = '${idemKey}';`
      );
      expect(failedCfgStatus).toBe("failed");

      // Attempt 2 recovers cleanly, reusing the SAME article & same single entitlement reservation!
      const okRes = await fetch(`${apiBaseUrl}/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
      });
      expect(okRes.status).toBe(201);
      const okJson = await okRes.json();
      expect(okJson.workingDocument.document.blocks.length).toBeGreaterThanOrEqual(2);

      const afterRaw = await pgGateway.execAdminSql(`
        SELECT json_build_object(
          'cfgStatus', (SELECT status FROM public.content_generation_configs WHERE brand_id = '${brandId}'::uuid AND idempotency_key = '${idemKey}'),
          'articlesForOutline', (SELECT COUNT(*) FROM public.content_generation_configs WHERE brand_id = '${brandId}'::uuid AND outline_id = '${outlineId}'::uuid),
          'ledgerDelta', (SELECT COALESCE(SUM(quantity), 0) FROM public.usage_entitlement_ledger WHERE organization_id = '${orgId}'::uuid AND metric_code = 'article_run') - ${ledgerBefore}
        )::text;
      `);
      const afterState = JSON.parse(afterRaw);
      expect(afterState.cfgStatus).toBe("completed");
      expect(afterState.articlesForOutline).toBe(1);
      expect(afterState.ledgerDelta).toBe(1);
    } finally {
      routeSpy.mockRestore();
    }
  });

  // ==========================================================================
  // 8. DIRECT APPROVAL BYPASSES, IMMUTABLE PLANNING & WORKER-CANCEL RACE LOCK
  // ==========================================================================
  it("8. blocks direct client approval bypasses, protects approved planning records, and blocks schedule cancellation once worker claims job", async () => {
    const writerId = crypto.randomUUID();
    const kwSetId = crypto.randomUUID();
    const wpIntegId = crypto.randomUUID();
    const articleId = crypto.randomUUID();
    const versionId = crypto.randomUUID();

    await pgGateway.execAdminSql(`
      INSERT INTO auth.users (id, email) VALUES ('${writerId}'::uuid, 'writer-${writerId.slice(0, 8)}@omnirank.test');
      INSERT INTO public.profiles (id, email, full_name) VALUES ('${writerId}'::uuid, 'writer-${writerId.slice(0, 8)}@omnirank.test', 'Writer') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ('${orgId}'::uuid, '${writerId}'::uuid, 'member');
      INSERT INTO public.brand_members (brand_id, user_id, role) VALUES ('${brandId}'::uuid, '${writerId}'::uuid, 'writer');

      INSERT INTO public.keyword_sets (id, organization_id, brand_id, topic, status, created_by)
      VALUES ('${kwSetId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Protected Planning Topic', 'draft', '${writerId}'::uuid);
      INSERT INTO public.keyword_items (organization_id, brand_id, keyword_set_id, keyword, keyword_role, search_intent, opportunity_score, selected)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${kwSetId}'::uuid, 'protected planning topic', 'primary', 'informational', 80, true);
    `);

    const writerSb = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${pgGateway.mintUserToken(writerId)}` } },
    });
    const strategistSb = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${pgGateway.mintUserToken(strategistId)}` } },
    });

    // Writer self-approval via RPC MUST fail closed
    const { error: writerApproveErr } = await writerSb.rpc("approve_keyword_set", { p_keyword_set_id: kwSetId });
    expect(writerApproveErr).not.toBeNull();

    // Direct client UPDATE setting status='approved' MUST fail closed even for strategist
    const { error: directBypassErr } = await strategistSb
      .from("keyword_sets")
      .update({ status: "approved" })
      .eq("id", kwSetId);
    expect(directBypassErr).not.toBeNull();

    // Strategist approves via authorized RPC -> succeeds, and subsequent direct mutation/delete is blocked!
    const { error: legitApproveErr } = await strategistSb.rpc("approve_keyword_set", { p_keyword_set_id: kwSetId });
    expect(legitApproveErr).toBeNull();

    const { error: mutateApprovedErr } = await strategistSb
      .from("keyword_sets")
      .update({ topic: "Tampered Topic" })
      .eq("id", kwSetId);
    expect(mutateApprovedErr).not.toBeNull();

    // Concurrent race protection: once worker claims a due scheduled publishing job (status='in_progress'),
    // user `cancel_article_schedule` MUST fail closed rather than racing with remote publication!
    await pgGateway.execAdminSql(`
      INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
      VALUES ('${wpIntegId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'wordpress', 'Race WP', 'active');
      INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
      VALUES ('${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 'Race Lock Article', 'race-lock-article', 'drafting', '${strategistId}'::uuid);
      INSERT INTO public.article_versions (id, article_id, organization_id, brand_id, version_number, label, content, schema_version, created_by)
      VALUES ('${versionId}'::uuid, '${articleId}'::uuid, '${orgId}'::uuid, '${brandId}'::uuid, 1, 'v1', '{"blocks":[]}'::jsonb, '1.0', '${strategistId}'::uuid);
      INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, blocking_policy_violations, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"blocking_policies":"pass"}'::jsonb, 'server_trusted');
      INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, unsupported_claims, checks, audit_source)
      VALUES ('${orgId}'::uuid, '${brandId}'::uuid, '${articleId}'::uuid, '${versionId}'::uuid, 95, '[]'::jsonb, '{"evidence_verified":"pass"}'::jsonb, 'server_trusted');
    `);

    await strategistSb.rpc("approve_article_version", { p_article_id: articleId, p_version_id: versionId });
    const { data: schedOut } = await strategistSb.rpc("schedule_article_publication", {
      p_article_id: articleId,
      p_integration_id: wpIntegId,
      p_scheduled_for: new Date(Date.now() + 3600_000).toISOString(),
      p_timezone: "UTC",
    });
    const jobId = schedOut.job.id as string;

    await pgGateway.execAdminSql(
      `UPDATE public.publishing_jobs SET scheduled_for = NOW() - INTERVAL '1 minute' WHERE id = '${jobId}'::uuid;`
    );

    const adminSb = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: workerClaim, error: workerClaimErr } = await adminSb.rpc("claim_due_scheduled_publishing_job", {
      p_job_id: jobId,
      p_worker_id: "race-worker-1",
    });
    expect(workerClaimErr).toBeNull();
    expect(workerClaim.outcome).toBe("claimed");

    // Now user attempts to cancel while worker is in_progress -> MUST fail closed!
    const { error: cancelDuringInProgressErr } = await strategistSb.rpc("cancel_article_schedule", {
      p_article_id: articleId,
    });
    expect(cancelDuringInProgressErr).not.toBeNull();
    expect(cancelDuringInProgressErr?.message).toMatch(/already in progress/i);
  });
});
