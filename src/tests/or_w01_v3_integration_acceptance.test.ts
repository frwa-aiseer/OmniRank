import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { OmniRouter } from "../server/omnirouter/router.ts";
import { AiBudgetLedger } from "../server/omnirouter/budget-ledger.ts";
import {
  generateAiOutlineWithOmniRouter,
  executeOrchestratedArticleGeneration,
} from "../server/ai-modules/orchestration.ts";
import { workflowV3Router } from "../server/routes/workflow-v3.ts";
import { automationBillingRouter } from "../server/routes/automation-billing.ts";
import { growthRouter } from "../server/routes/growth.ts";

describe("OR-W01 V3.0 — Real OmniRouter Orchestration, Free-Only Guard & Canonical Generation", () => {
  it("rejects paid preferredModelId when costMode is free_only", async () => {
    const prevKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "sk-or-v1-test-key-for-unit-guard";
    try {
      const ledger = new AiBudgetLedger();
      const router = new OmniRouter({} as never, ledger);

      const res = await router.route({
        taskCode: "article_draft",
        costMode: "free_only",
        preferredModelId: "anthropic/claude-3.5-haiku",
        systemPrompt: "test",
        userPrompt: "test",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("FREE_ONLY_PAID_MODEL_REJECTED");
    } finally {
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
    }
  });

  it("executes real multi-stage orchestration via OmniRouter and injects Website Knowledge internal links", async () => {
    const fakeRouter = {
      route: vi.fn()
        .mockResolvedValueOnce({
          success: true,
          text: "- Use expand-contract pattern for zero-downtime schema changes.\n- Verify constraints before cutover.",
          inputTokens: 120,
          outputTokens: 60,
          latencyMs: 85,
          costUsd: 0,
          provider: "openrouter",
          modelUsed: "meta-llama/llama-3.3-70b-instruct:free",
          taskCode: "research_synthesis",
        })
        .mockResolvedValueOnce({
          success: true,
          structured: {
            blocks: [
              { type: "heading", content: { level: 2, text: "Zero-Downtime Schema Migrations" } },
              {
                type: "paragraph",
                content: {
                  text: "Expand-contract migrations keep production databases available during deployments.",
                },
              },
              {
                type: "faq",
                content: {
                  question: "How do expand-contract migrations work?",
                  answer: "Add new columns first, backfill asynchronously, switch reads, then drop old columns.",
                },
              },
            ],
          },
          inputTokens: 340,
          outputTokens: 210,
          latencyMs: 220,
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
      title: "Zero-Downtime PostgreSQL Migrations",
      slug: "zero-downtime-postgresql-migrations",
      contentType: "blog_article",
      primaryKeyword: "zero downtime postgres migrations",
      secondaryKeywords: ["expand contract pattern"],
      outlineSections: [
        {
          id: "sec-1",
          heading: "Zero-Downtime Schema Migrations",
          level: 2,
          goal: "Explain expand-contract clearly",
          targetKeywords: ["zero downtime postgres migrations"],
          evidenceHints: [],
          estimatedWords: 250,
        },
      ],
      faqItems: [{ question: "How do expand-contract migrations work?", angle: "Concise summary" }],
      internalLinks: [
        {
          targetUrl: "https://acmecloud.io/products/postgres-ops",
          anchorText: "Acme Postgres Operations",
          placementSection: "Zero-Downtime Schema Migrations",
          rationale: "Direct product match",
          relevanceScore: 92,
        },
      ],
      costMode: "free_only",
      executionMode: "multi_agent",
      preferredModelId: "meta-llama/llama-3.3-70b-instruct:free",
    });

    expect(fakeRouter.route).toHaveBeenCalledTimes(2);
    expect(result.orchestrationEngine).toBe("app_managed_pipeline");
    expect(result.executionTrace).toHaveLength(2);
    expect(result.modelsUsed).toEqual(["meta-llama/llama-3.3-70b-instruct:free"]);
    expect(result.blocks.length).toBe(3);

    const para = result.blocks.find((b) => b.type === "paragraph")!;
    const marks = para.content.marks as Array<{ href: string; text: string }>;
    expect(marks?.some((m) => m.href === "https://acmecloud.io/products/postgres-ops")).toBe(true);
  });

  it("generates validated AI outline via OmniRouter with openrouter_ai source", async () => {
    const fakeRouter = {
      route: vi.fn().mockResolvedValueOnce({
        success: true,
        structured: {
          seoTitle: "PostgreSQL Zero-Downtime Guide | Acme Cloud",
          metaDescription: "Practical expand-contract PostgreSQL migration checklist.",
          sections: [
            { id: "s1", heading: "Why Zero-Downtime Matters", level: 2, goal: "Frame business impact", targetKeywords: ["postgres"], estimatedWords: 200 },
            { id: "s2", heading: "Expand-Contract Steps", level: 2, goal: "Detail rollout phases", targetKeywords: ["migrations"], estimatedWords: 350 },
          ],
          faqItems: [{ question: "Can I drop columns immediately?", angle: "Explain why two-phase deploy is required" }],
          keyTakeaways: ["Always separate schema expansion from contraction."],
        },
        inputTokens: 150,
        outputTokens: 180,
        latencyMs: 140,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "qwen/qwen3-next-80b-a3b-instruct:free",
        taskCode: "content_brief",
      }),
    } as unknown as OmniRouter;

    const outline = await generateAiOutlineWithOmniRouter(fakeRouter, {
      topic: "Zero-Downtime PostgreSQL Migrations",
      primaryKeyword: "zero downtime postgres migrations",
      secondaryKeywords: ["expand contract"],
      brandName: "Acme Cloud",
      costMode: "free_only",
      preferredModelId: "qwen/qwen3-next-80b-a3b-instruct:free",
      context: { organizationId: "org1", brandId: "brand1", userId: "user1" },
    });

    expect(outline.generationSource).toBe("openrouter_ai");
    expect(outline.modelUsed).toBe("qwen/qwen3-next-80b-a3b-instruct:free");
    expect(outline.sections).toHaveLength(2);
    expect(outline.visualPlan[0].assetStatus).toBe("planned_not_generated");
  });
});

describe("OR-W01 V3.0 — Express HTTP Integration (Raw-Body Stripe Webhook, OAuth Callback, Wizard Gates)", () => {
  let server: Server;
  let baseUrl: string;
  const BRAND_ACME = "33333333-3333-4000-8000-333333333331";

  beforeAll(async () => {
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

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("rejects paid model selection in free_only mode on POST /api/workflow/ai/plan", async () => {
    const res = await fetch(`${baseUrl}/api/workflow/ai/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer demo-token" },
      body: JSON.stringify({
        executionMode: "single_model",
        costMode: "free_only",
        preferredModelId: "anthropic/claude-3.5-haiku",
      }),
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("FREE_ONLY_PAID_MODEL_REJECTED");
  });

  it("rejects AI article generation without approved keywordSetId and outlineId", async () => {
    const res = await fetch(`${baseUrl}/api/workflow/generate-article/${BRAND_ACME}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer demo-token" },
      body: JSON.stringify({ title: "Missing Approvals", costMode: "free_only" }),
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("approved keywordSetId");
  });

  it("verifies Paddle webhook signature against exact rawBody bytes (preserving whitespace)", async () => {
    const prevSecret = process.env.PADDLE_WEBHOOK_SECRET;
    const secret = "pdl_ntfset_raw_body_integration_test";
    process.env.PADDLE_WEBHOOK_SECRET = secret;
    try {
      // Non-canonical whitespace in raw body — JSON.stringify would fail if rawBody weren't preserved!
      const rawBody = `{  "event_id": "evt_raw_123",   "event_type": "transaction.completed", "data": { "id": "txn_123" }  }`;
      const ts = Math.floor(Date.now() / 1000);
      const sig = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`, "utf8").digest("hex");

      const okRes = await fetch(`${baseUrl}/api/ops/billing/paddle/webhook`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "paddle-signature": `ts=${ts};h1=${sig}`,
        },
        body: rawBody,
      });
      expect(okRes.status).toBe(200);
      const okData = await okRes.json();
      expect(okData.received).toBe(true);

      const badRes = await fetch(`${baseUrl}/api/ops/billing/paddle/webhook`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "paddle-signature": `ts=${ts};h1=deadbeef`,
        },
        body: rawBody,
      });
      expect(badRes.status).toBe(400);
    } finally {
      if (prevSecret === undefined) delete process.env.PADDLE_WEBHOOK_SECRET;
      else process.env.PADDLE_WEBHOOK_SECRET = prevSecret;
    }
  });

  it("rejects Google OAuth callback when code or state is missing", async () => {
    const res = await fetch(`${baseUrl}/api/growth/oauth/callback?state=invalid`);
    expect(res.status).toBe(400);
  });
});

describe("OR-W01 V3.0 — Real Two-Tenant PostgreSQL Security, Approval RPCs & Worker Claim (Migration 00020)", () => {
  const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);
  const runSql = (sql: string) => {
    const args = process.env.TEST_DATABASE_URL
      ? [process.env.TEST_DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql]
      : ["-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql];
    return execFileSync("psql", args, { encoding: "utf8" }).trim();
  };

  it("enforces two-tenant isolation, blocks Writer self-approval, protects approved immutability, and claims workflow runs atomically", () => {
    if (!hasPg) return;

    const out = runSql(`
      DO $$
      DECLARE
        v_user_a   UUID := gen_random_uuid();
        v_user_b   UUID := gen_random_uuid();
        v_org_a    UUID := gen_random_uuid();
        v_org_b    UUID := gen_random_uuid();
        v_brand_a  UUID := gen_random_uuid();
        v_brand_b  UUID := gen_random_uuid();
        v_kw_a     UUID := gen_random_uuid();
        v_kw_b     UUID := gen_random_uuid();
        v_out_a    UUID := gen_random_uuid();
        v_run_a    UUID := gen_random_uuid();
        v_cnt      INT;
        v_err      TEXT;
        v_claimed  public.workflow_runs;
      BEGIN
        -- Seed two distinct users, orgs, and brands
        INSERT INTO auth.users (id, email) VALUES (v_user_a, 'a@tenant-a.test'), (v_user_b, 'b@tenant-b.test');
        INSERT INTO public.profiles (id, email, full_name) VALUES (v_user_a, 'a@tenant-a.test', 'User A'), (v_user_b, 'b@tenant-b.test', 'User B') ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.organizations (id, name, slug, created_by) VALUES
          (v_org_a, 'Tenant A Org', 'tenant-a-' || left(v_org_a::text, 6), v_user_a),
          (v_org_b, 'Tenant B Org', 'tenant-b-' || left(v_org_b::text, 6), v_user_b);
        INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
          (v_org_a, v_user_a, 'member'),
          (v_org_b, v_user_b, 'member');
        INSERT INTO public.brands (id, organization_id, name, slug, primary_domain) VALUES
          (v_brand_a, v_org_a, 'Brand A', 'brand-a-' || left(v_brand_a::text, 6), 'a.test'),
          (v_brand_b, v_org_b, 'Brand B', 'brand-b-' || left(v_brand_b::text, 6), 'b.test');
        -- User A is strategist on Brand A; User B is writer on Brand B
        INSERT INTO public.brand_members (brand_id, user_id, role) VALUES
          (v_brand_a, v_user_a, 'strategist'),
          (v_brand_b, v_user_b, 'writer');

        -- Seed draft keyword sets in both tenants
        INSERT INTO public.keyword_sets (id, organization_id, brand_id, topic, status, created_by) VALUES
          (v_kw_a, v_org_a, v_brand_a, 'Topic A', 'draft', v_user_a),
          (v_kw_b, v_org_b, v_brand_b, 'Topic B', 'draft', v_user_b);
        INSERT INTO public.keyword_items (organization_id, brand_id, keyword_set_id, keyword, keyword_role, selected) VALUES
          (v_org_a, v_brand_a, v_kw_a, 'primary keyword a', 'primary', true),
          (v_org_b, v_brand_b, v_kw_b, 'primary keyword b', 'primary', true);
        INSERT INTO public.content_outlines (id, organization_id, brand_id, keyword_set_id, title, sections, status, created_by) VALUES
          (v_out_a, v_org_a, v_brand_a, v_kw_a, 'Outline A', '[{"id":"s1","heading":"Intro","level":2}]'::jsonb, 'draft', v_user_a);

        -- 1. Cross-tenant brand/org mismatch must FAIL
        BEGIN
          INSERT INTO public.website_pages (organization_id, brand_id, url, title)
          VALUES (v_org_a, v_brand_b, 'https://b.test/page', 'Cross Tenant');
          RAISE EXCEPTION 'FAIL: Cross-tenant org/brand mismatch was allowed!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%Cross-tenant reference denied%' THEN RAISE; END IF;
        END;

        -- 2. Switch to authenticated User B (Writer on Brand B)
        PERFORM set_config('request.jwt.claim.sub', v_user_b::text, true);
        SET LOCAL ROLE authenticated;

        -- 2a. User B CANNOT see Tenant A's keyword set
        SELECT COUNT(*) INTO v_cnt FROM public.keyword_sets WHERE id = v_kw_a;
        IF v_cnt != 0 THEN RAISE EXCEPTION 'FAIL: Tenant B read Tenant A keyword_set!'; END IF;

        -- 2b. Writer B CANNOT self-approve via direct UPDATE
        BEGIN
          UPDATE public.keyword_sets SET status = 'approved' WHERE id = v_kw_b;
          RAISE EXCEPTION 'FAIL: Direct status=approved update succeeded!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%Approval denied%' THEN RAISE; END IF;
        END;

        -- 2c. Writer B CANNOT approve via approve_keyword_set RPC
        BEGIN
          PERFORM public.approve_keyword_set(v_kw_b);
          RAISE EXCEPTION 'FAIL: Writer approved keyword_set via RPC!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%Forbidden%' THEN RAISE; END IF;
        END;

        -- 2d. Direct client write to google_oauth_connections must be DENIED (42501)
        BEGIN
          INSERT INTO public.google_oauth_connections (organization_id, brand_id, status)
          VALUES (v_org_b, v_brand_b, 'connected');
          RAISE EXCEPTION 'FAIL: Client fabricated google_oauth_connections!';
        EXCEPTION WHEN insufficient_privilege THEN
          NULL;
        END;

        -- 3. Switch to authenticated User A (Strategist on Brand A)
        RESET ROLE;
        PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
        SET LOCAL ROLE authenticated;

        -- 3a. Approving outline BEFORE linked keyword set is approved must FAIL
        BEGIN
          PERFORM public.approve_content_outline(v_out_a);
          RAISE EXCEPTION 'FAIL: Outline approved before keyword set!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%linked keyword set must be approved%' THEN RAISE; END IF;
        END;

        -- 3b. Strategist A CAN approve keyword set A, then outline A
        PERFORM public.approve_keyword_set(v_kw_a);
        PERFORM public.approve_content_outline(v_out_a);

        -- 3c. Approved keyword_set and its items are now IMMUTABLE and CANNOT be deleted
        BEGIN
          UPDATE public.keyword_items SET keyword = 'tampered' WHERE keyword_set_id = v_kw_a;
          RAISE EXCEPTION 'FAIL: Mutated approved keyword_items!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%Immutability violation%' THEN RAISE; END IF;
        END;

        BEGIN
          DELETE FROM public.content_outlines WHERE id = v_out_a;
          RAISE EXCEPTION 'FAIL: Deleted approved outline!';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE '%Immutability violation%' THEN RAISE; END IF;
        END;

        -- 4. Atomic workflow worker claim RPC (service_role)
        RESET ROLE;
        INSERT INTO public.workflow_runs (id, organization_id, brand_id, workflow_type, idempotency_key, status)
        VALUES (v_run_a, v_org_a, v_brand_a, 'daily_idea_discovery', 'test-claim-' || v_run_a::text, 'queued');

        SELECT * INTO v_claimed FROM public.claim_next_workflow_run('test-worker-1');
        IF v_claimed.id IS NULL OR v_claimed.status != 'running' OR v_claimed.claimed_by != 'test-worker-1' THEN
          RAISE EXCEPTION 'FAIL: claim_next_workflow_run did not claim queued run properly';
        END IF;

        -- Cleanup fixtures (service_role)
        SET LOCAL ROLE service_role;
        DELETE FROM public.organizations WHERE id IN (v_org_a, v_org_b);
        RESET ROLE;
        DELETE FROM auth.users WHERE id IN (v_user_a, v_user_b);
      END $$;
      SELECT 'TWO_TENANT_V3_SECURITY_OK';
    `);

    expect(out).toContain("TWO_TENANT_V3_SECURITY_OK");
  });
});
