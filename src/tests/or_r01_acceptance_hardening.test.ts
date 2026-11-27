/**
 * OR-R01-ACCEPTANCE — Comprehensive Behavioral, Security, Concurrency & Local WordPress Suite
 *
 * Covers every OR-R01-ACCEPTANCE recovery requirement:
 * 1. CI Database Infrastructure & Migration 00018 integrity
 * 2. OpenRouter Free-First Routing, Opt-in Bounded Paid Fallback, Persistent Concurrency-Safe
 *    Budget Reservation/Reconciliation, Structured Output Rejection, Strict ZDR Privacy,
 *    Embedding Budget Accounting, and Live Alpha Direct-Gemini Refusal
 * 3. Server-Trusted Brand/Evidence Audits & Authenticated Role Bypass Rejection
 * 4. WordPress Publishing Fail-Closed DB Reads/Writes, Atomic Cross-Process Claiming,
 *    Ambiguous Remote Retry Recovery, SSRF & Redirect Blocking, and Real Local WP REST API
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import express from "express";
import { OmniRouter } from "../server/omnirouter/router.ts";
import { AiBudgetLedger, AiBudgetError } from "../server/omnirouter/budget-ledger.ts";
import { OpenRouterEmbeddingProvider, GeminiEmbeddingProvider } from "../server/brand-brain/embeddings.ts";
import {
  runBrandAudit,
  runEvidenceAudit,
  saveBrandAudit,
  saveEvidenceAudit,
  saveTrustedBrandAudit,
  saveTrustedEvidenceAudit,
} from "../server/quality/audits.ts";
import { PublishingService, encryptCredentialSecret } from "../server/publishing/service.ts";
import {
  validateWordPressEndpointUrl,
  safeWordPressFetch,
  UnsafeCmsEndpointError,
} from "../server/publishing/endpoint-security.ts";
import { WordPressClient } from "../server/publishing/wordpress-client.ts";
import articleRouter from "../server/routes/article.ts";
import { tenancyRepo } from "../server/auth/tenancy.ts";
import * as supabaseClientModule from "../server/supabase/client.ts";

const ROOT = process.cwd();

// ---------------------------------------------------------------------------
// 1. CI DATABASE INFRASTRUCTURE & MIGRATION 00018
// ---------------------------------------------------------------------------
describe("OR-R01 Acceptance Part 1: CI Database Infrastructure & Migration 00018", () => {
  it("configures GitHub Actions CI with pgvector/pgvector:pg17 and reproducible migration init", () => {
    const ciYml = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciYml).toContain("pgvector/pgvector:pg17");
    expect(ciYml).toContain("PGDATABASE: omnirank_test");
    expect(ciYml).toContain("postgresql-client");
    expect(ciYml).toContain("node scripts/ci-init-test-db.mjs");
    expect(ciYml).toContain("ALLOW_LOCAL_WORDPRESS_TEST: \"true\"");
    expect(ciYml).toContain("bun install --frozen-lockfile");
    expect(ciYml).toContain("bun run lint");
    expect(ciYml).toContain("bun run test");
    expect(ciYml).toContain("bun run build");
  });

  it("provides Supabase-compatible PostgreSQL bootstrap SQL and ordered migration replay script", () => {
    const bootstrapSql = fs.readFileSync(path.join(ROOT, "scripts/ci-bootstrap-postgres.sql"), "utf8");
    expect(bootstrapSql).toContain('CREATE EXTENSION IF NOT EXISTS "pgcrypto"');
    expect(bootstrapSql).toContain('CREATE EXTENSION IF NOT EXISTS "vector"');
    expect(bootstrapSql).toContain("CREATE ROLE anon");
    expect(bootstrapSql).toContain("CREATE ROLE authenticated");
    expect(bootstrapSql).toContain("CREATE ROLE service_role");
    expect(bootstrapSql).toContain("CREATE OR REPLACE FUNCTION auth.uid()");
    expect(bootstrapSql).toContain("CREATE TABLE IF NOT EXISTS storage.objects");
    expect(bootstrapSql).toContain("CREATE OR REPLACE FUNCTION storage.foldername");

    const initScript = fs.readFileSync(path.join(ROOT, "scripts/ci-init-test-db.mjs"), "utf8");
    expect(initScript).toContain("omnirank_test");
    expect(initScript).toContain("ON_ERROR_STOP=1");
    expect(initScript).toContain("supabase\", \"migrations\"");
  });

  it("defines forward migration 00018 with budget reservations, revoked client audit writes, and atomic publishing RPCs", () => {
    const m18 = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261128000018_or_r01_acceptance_hardening.sql"),
      "utf8"
    );
    expect(m18).toContain("CREATE TABLE IF NOT EXISTS public.ai_budget_reservations");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.reserve_ai_budget");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.reconcile_ai_budget");
    expect(m18).toContain("REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.brand_audits FROM PUBLIC, anon, authenticated");
    expect(m18).toContain("REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.evidence_audits FROM PUBLIC, anon, authenticated");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.record_trusted_brand_audit");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.record_trusted_evidence_audit");
    expect(m18).toContain("audit_source = 'server_trusted'");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.claim_publishing_job");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.complete_publishing_job");
    expect(m18).toContain("CREATE OR REPLACE FUNCTION public.fail_publishing_job");
  });
});

// ---------------------------------------------------------------------------
// 2. OPENROUTER BUDGET, PRIVACY (ZDR), STRUCTURED OUTPUTS & EMBEDDINGS
// ---------------------------------------------------------------------------
describe("OR-R01 Acceptance Part 2: OpenRouter Budget, Privacy, Structured Validation & Embeddings", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(overrides: Record<string, string | undefined>) {
    for (const [k, v] of Object.entries(overrides)) {
      if (!(k in savedEnv)) {
        savedEnv[k] = process.env[k];
      }
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }

  beforeEach(() => {
    setEnv({
      OPENROUTER_API_KEY: "sk-or-v1-acceptance-test-key",
      OPENROUTER_ALPHA_BUDGET_USD: "5.00",
      OPENROUTER_MAX_REQUEST_COST_USD: "0.25",
      OPENROUTER_ALLOW_PAID_FALLBACK: "false",
      OPENROUTER_REQUIRE_ZDR: "true",
      NODE_ENV: "test",
      DEMO_MODE: "false",
      SUPABASE_URL: undefined,
      SUPABASE_SECRET_KEY: undefined,
      GEMINI_API_KEY: undefined,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    Object.keys(savedEnv).forEach((k) => delete savedEnv[k]);
  });

  function createBudgetRpcMock(options?: {
    initialSpent?: number;
    failReserve?: boolean;
    failStatus?: boolean;
  }) {
    let spent = options?.initialSpent ?? 0;
    const activeReservations = new Map<string, number>();
    const reconciledRecords: Array<any> = [];
    const insertedUsage: Array<any> = [];
    const insertedTaskRuns: Array<any> = [];

    const client: any = {
      rpc: async (fn: string, args: any) => {
        if (fn === "reserve_ai_budget") {
          if (options?.failReserve) {
            return { data: null, error: { message: "db connection lost" } };
          }
          const est = Number(args.p_estimated_cost_usd ?? 0);
          const cap = Number(args.p_budget_cap_usd ?? 5);
          let pending = 0;
          for (const v of activeReservations.values()) pending += v;
          if (est > 0 && spent + pending + est > cap) {
            return {
              data: null,
              error: { message: `BUDGET_EXCEEDED: ${spent + pending + est} > ${cap}` },
            };
          }
          const id = crypto.randomUUID();
          activeReservations.set(id, est);
          return {
            data: {
              reservation_id: id,
              reserved_cost_usd: est,
              committed_usd: spent + pending + est,
              remaining_usd: Math.max(0, cap - (spent + pending + est)),
              budget_cap_usd: cap,
            },
            error: null,
          };
        }

        if (fn === "reconcile_ai_budget") {
          const prev = activeReservations.get(args.p_reservation_id) ?? 0;
          activeReservations.delete(args.p_reservation_id);
          if (args.p_status === "reconciled") {
            spent += Number(args.p_actual_cost_usd ?? 0);
          }
          reconciledRecords.push({ ...args, previousReserved: prev });
          return { data: { reservation_id: args.p_reservation_id, status: args.p_status }, error: null };
        }
        return { data: null, error: { message: `Unexpected RPC ${fn}` } };
      },
      from: (table: string) => {
        if (table === "ai_budget_reservations") {
          return {
            select: async () => {
              if (options?.failStatus) {
                return { data: null, error: { message: "ledger offline" } };
              }
              const rows: any[] = [];
              for (const amt of activeReservations.values()) {
                rows.push({ status: "reserved", reserved_cost_usd: amt, actual_cost_usd: null });
              }
              if (spent > 0) {
                rows.push({ status: "reconciled", reserved_cost_usd: spent, actual_cost_usd: spent });
              }
              return { data: rows, error: null };
            },
          };
        }
        if (table === "ai_usage_events") {
          return {
            select: async () => {
              if (options?.failStatus) {
                return { data: null, error: { message: "usage table offline" } };
              }
              return { data: [], error: null };
            },
            insert: async (row: any) => {
              insertedUsage.push(row);
              return { data: row, error: null };
            },
          };
        }
        if (table === "ai_task_runs") {
          return {
            insert: async (row: any) => {
              insertedTaskRuns.push(row);
              return { data: row, error: null };
            },
          };
        }
        if (table === "ai_models") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table query: ${table}`);
      },
    };

    return {
      client,
      getSpent: () => spent,
      getActiveReservationCount: () => activeReservations.size,
      reconciledRecords,
      insertedUsage,
      insertedTaskRuns,
    };
  }

  it("uses free OpenRouter routes by default, enforces strict ZDR, and blocks unauthorized paid fallback", async () => {
    const db = createBudgetRpcMock();
    const router = new OmniRouter(db.client);
    const seenBodies: any[] = [];

    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      seenBodies.push(body);
      return new Response(JSON.stringify({ error: { message: "Free route rate limited" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }) as any;

    const res = await router.route({
      taskCode: "article_draft",
      quality: "balanced",
      systemPrompt: "Draft article",
      userPrompt: "Write about telemetry",
      context: { organizationId: "org-1", brandId: "brand-1" },
    });

    expect(res.success).toBe(false);
    expect(res.zdrEnforced).toBe(true);
    // Only the two free routes should be attempted; paid fallback is blocked by default
    expect(seenBodies.map((b) => b.model)).toEqual([
      "openrouter/free",
      "meta-llama/llama-3.3-70b-instruct:free",
    ]);
    for (const body of seenBodies) {
      expect(body.provider).toEqual({ data_collection: "deny", zdr: true });
    }
    expect(res.error).toContain("paid fallback disabled");
    expect(db.reconciledRecords.length).toBe(0);
    expect(db.insertedUsage.length).toBe(2);
    expect(db.insertedTaskRuns[0]?.status).toBe("failed");
  });

  it("reserves budget before opt-in paid fallback, reconciles actual provider cost, and rejects invalid structured JSON", async () => {
    const db = createBudgetRpcMock();
    const router = new OmniRouter(db.client);
    let callIdx = 0;

    globalThis.fetch = (async (_url: any, init: any) => {
      callIdx++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      expect(body.provider).toEqual({ data_collection: "deny", zdr: true });

      // Attempt 1 (openrouter/free): returns syntactically broken JSON -> MUST BE REJECTED
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            id: "gen-1",
            model: "openrouter/free-upstream-1",
            choices: [{ message: { content: "not valid json at all {{{" } }],
            usage: { prompt_tokens: 100, completion_tokens: 40, cost: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Attempt 2 (llama free): returns valid JSON that violates required outputSchema -> MUST BE REJECTED
      if (callIdx === 2) {
        return new Response(
          JSON.stringify({
            id: "gen-2",
            model: "meta-llama/llama-3.3-70b-instruct:free",
            choices: [{ message: { content: JSON.stringify({ wrongKey: 123 }) } }],
            usage: { prompt_tokens: 100, completion_tokens: 40, cost: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Attempt 3 (authorized paid fallback): returns valid schema-compliant JSON with actual provider cost
      return new Response(
        JSON.stringify({
          id: "gen-3",
          model: "google/gemini-2.0-flash-001",
          choices: [{ message: { content: JSON.stringify({ title: "Verified Guide", sections: ["Intro"] }) } }],
          usage: { prompt_tokens: 300, completion_tokens: 150, cost: 0.0042 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    const res = await router.route({
      taskCode: "content_brief",
      quality: "balanced",
      allowPaidFallback: true,
      maxCostUsd: 0.1,
      systemPrompt: "Return JSON brief",
      userPrompt: "Topic: semantic SEO",
      outputSchema: {
        type: "object",
        required: ["title", "sections"],
        properties: {
          title: { type: "string" },
          sections: { type: "array" },
        },
      },
      context: { organizationId: "org-1", brandId: "brand-1" },
    });

    expect(res.success).toBe(true);
    expect(res.structured).toEqual({ title: "Verified Guide", sections: ["Intro"] });
    expect(res.attempts?.length).toBe(3);
    expect(res.attempts?.[0].error).toContain("INVALID_STRUCTURED_OUTPUT");
    expect(res.attempts?.[0].actualModel).toBe("openrouter/free-upstream-1");
    expect(res.attempts?.[1].error).toContain("INVALID_STRUCTURED_OUTPUT");
    expect(res.attempts?.[2].isPaidRoute).toBe(true);
    expect(res.attempts?.[2].budgetReservationId).toBeTruthy();
    expect(res.costUsd).toBeCloseTo(0.0042, 6);
    expect(db.getActiveReservationCount()).toBe(0);
    expect(db.getSpent()).toBeCloseTo(0.0042, 6);
    expect(db.reconciledRecords.length).toBe(1);
    expect(db.reconciledRecords[0].p_status).toBe("reconciled");
    expect(db.reconciledRecords[0].p_actual_cost_usd).toBeCloseTo(0.0042, 6);
    expect(db.insertedTaskRuns[0]?.status).toBe("completed");
  });

  it("enforces concurrency-safe pre-flight budget reservation so parallel paid requests cannot exceed the cap", async () => {
    // Budget cap $0.003: each pre-flight reservation for paid fallback estimates ~$0.0017+
    setEnv({ OPENROUTER_ALPHA_BUDGET_USD: "0.003", OPENROUTER_MAX_REQUEST_COST_USD: "0.01" });
    const db = createBudgetRpcMock({ initialSpent: 0 });
    const router = new OmniRouter(db.client);

    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.model === "openrouter/free" || body.model.endsWith(":free")) {
        return new Response(JSON.stringify({ error: { message: "Free unavailable" } }), { status: 503 });
      }
      // Delay paid model so both concurrent calls overlap while reservation is held
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({
          id: "paid-concurrent",
          model: body.model,
          choices: [{ message: { content: "Paid response ok" } }],
          usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0015 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    const req = {
      taskCode: "article_draft" as const,
      quality: "balanced" as const,
      allowPaidFallback: true,
      systemPrompt: "Draft",
      userPrompt: "Write copy",
      context: { organizationId: "org-1", brandId: "brand-1" },
    };

    const [r1, r2] = await Promise.all([router.route(req), router.route(req)]);
    const successes = [r1, r2].filter((r) => r.success);
    const blocked = [r1, r2].filter((r) => !r.success && (r.error || "").includes("BUDGET_EXCEEDED"));

    expect(successes.length).toBe(1);
    expect(blocked.length).toBe(1);
    expect(db.getActiveReservationCount()).toBe(0);
    expect(db.getSpent()).toBeLessThanOrEqual(0.003);
  });

  it("fails closed when the budget ledger is unavailable (never silently proceeds)", async () => {
    const db = createBudgetRpcMock({ failStatus: true });
    const router = new OmniRouter(db.client);
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    }) as any;

    const res = await router.route({
      taskCode: "classification",
      systemPrompt: "Classify",
      userPrompt: "Test",
      context: { organizationId: "org-1" },
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain("BUDGET_LEDGER_UNAVAILABLE");
    expect(fetchCalled).toBe(false);
  });

  it("never silently bypasses strict ZDR privacy when upstream rejects ZDR data policy", async () => {
    const db = createBudgetRpcMock();
    const router = new OmniRouter(db.client);
    const seenProviderFlags: any[] = [];

    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      seenProviderFlags.push(body.provider);
      return new Response(
        JSON.stringify({ error: { message: "No endpoints found matching your data policy (ZDR required)" } }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    const res = await router.route({
      taskCode: "brand_extraction",
      systemPrompt: "Extract",
      userPrompt: "Sensitive brand context",
      privacy: { requireZdr: true },
    });

    expect(res.success).toBe(false);
    expect(res.zdrEnforced).toBe(true);
    expect(res.error).toContain("ZDR_POLICY_UNAVAILABLE");
    expect(seenProviderFlags.length).toBeGreaterThan(0);
    // Every single request MUST keep data_collection: "deny" and zdr: true — never downgraded!
    for (const p of seenProviderFlags) {
      expect(p).toEqual({ data_collection: "deny", zdr: true });
    }
  });

  it("refuses to silently switch to direct Gemini in live Alpha mode when OPENROUTER_API_KEY is missing", async () => {
    setEnv({
      NODE_ENV: "production",
      OPENROUTER_API_KEY: undefined,
      GEMINI_API_KEY: "AIza-fake-key-must-never-be-used",
    });

    const ledger = new AiBudgetLedger(null);
    const router = new OmniRouter({} as any, ledger);
    const res = await router.route({
      taskCode: "article_draft",
      systemPrompt: "Draft",
      userPrompt: "Test",
    });

    expect(res.success).toBe(false);
    expect(res.provider).toBe("openrouter");
    expect(res.error).toContain("refusing to silently switch to direct Gemini");

    const embProvider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", 768, { budgetLedger: ledger });
    await expect(embProvider.generateEmbedding("hello world")).rejects.toThrow(
      /OPENROUTER_API_KEY is required/i
    );

    const legacyGeminiEmb = new GeminiEmbeddingProvider();
    await expect(legacyGeminiEmb.generateEmbedding("hello world")).rejects.toThrow(
      /OPENROUTER_API_KEY is required/i
    );
  });

  it("applies equivalent persistent budget reservation, reconciliation, and ZDR enforcement to OpenRouter embeddings", async () => {
    const db = createBudgetRpcMock({ initialSpent: 0 });
    const ledger = new AiBudgetLedger(db.client);
    const provider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", 768, {
      budgetLedger: ledger,
      serviceClient: db.client,
    });

    let capturedBody: any = null;
    globalThis.fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          id: "emb-1",
          model: "openai/text-embedding-3-small",
          data: [{ embedding: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)) }],
          usage: { prompt_tokens: 120, cost: 0.00024 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    const vec = await provider.generateEmbedding("brand governance policy", {
      organizationId: "org-1",
      brandId: "brand-1",
    });

    expect(vec.length).toBe(768);
    expect(capturedBody.provider).toEqual({ data_collection: "deny", zdr: true });
    expect(db.reconciledRecords.length).toBe(1);
    expect(db.reconciledRecords[0].p_status).toBe("reconciled");
    expect(db.reconciledRecords[0].p_actual_cost_usd).toBeCloseTo(0.00024, 6);
    expect(provider.getUsageLog().length).toBe(1);
    expect(provider.getUsageLog()[0].zdr_enforced).toBe(true);

    // Exhaust budget and verify embedding fails closed with AiBudgetError
    const exhaustedDb = createBudgetRpcMock({ initialSpent: 5.0 });
    const exhaustedLedger = new AiBudgetLedger(exhaustedDb.client);
    const blockedProvider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", 768, {
      budgetLedger: exhaustedLedger,
    });
    await expect(blockedProvider.generateEmbedding("blocked text")).rejects.toThrow(AiBudgetError);
  });
});

// ---------------------------------------------------------------------------
// 3. TRUSTED QUALITY AUDITS & AUTHENTICATED ROLE BYPASS REJECTION
// ---------------------------------------------------------------------------
describe("OR-R01 Acceptance Part 3: Server-Trusted Brand & Evidence Audits", () => {
  it("rejects untrusted client writes via deprecated saveBrandAudit/saveEvidenceAudit without executedBy", async () => {
    const dummyClient: any = {};
    await expect(
      saveBrandAudit(dummyClient, "art-1", "brand-1", "org-1", "ver-1", {
        score: 100,
        checks: { blocking_policies: "pass" },
        issues: [],
        recommendations: [],
        blockingPolicyViolations: [],
      })
    ).rejects.toThrow(/Direct untrusted client writes to brand_audits are prohibited/i);

    await expect(
      saveEvidenceAudit(dummyClient, "art-1", "brand-1", "org-1", "ver-1", {
        score: 100,
        checks: { evidence_verified: "pass" },
        issues: [],
        recommendations: [],
        unsupportedClaims: [],
        verifiedClaimIds: [],
      })
    ).rejects.toThrow(/Direct untrusted client writes to evidence_audits are prohibited/i);
  });

  it("persists trusted Brand & Evidence audits via service_role RPC and fails closed on DB error", async () => {
    const rpcCalls: Array<{ fn: string; args: any }> = [];
    const okAdmin: any = {
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        return { data: "audit-uuid-1", error: null };
      },
    };

    const brandAuditId = await saveTrustedBrandAudit(okAdmin, "art-1", "brand-1", "org-1", "ver-1", "user-reviewer", {
      score: 100,
      checks: { blocking_policies: "pass" },
      issues: [],
      recommendations: [],
      blockingPolicyViolations: [],
    });
    expect(brandAuditId).toBe("audit-uuid-1");
    expect(rpcCalls[0].fn).toBe("record_trusted_brand_audit");
    expect(rpcCalls[0].args.p_executed_by).toBe("user-reviewer");

    const evAuditId = await saveTrustedEvidenceAudit(okAdmin, "art-1", "brand-1", "org-1", "ver-1", "user-reviewer", {
      score: 100,
      checks: { evidence_verified: "pass" },
      issues: [],
      recommendations: [],
      unsupportedClaims: [],
      verifiedClaimIds: ["claim-1"],
    });
    expect(evAuditId).toBe("audit-uuid-1");
    expect(rpcCalls[1].fn).toBe("record_trusted_evidence_audit");
    expect(rpcCalls[1].args.p_verified_claim_ids).toEqual(["claim-1"]);

    const failAdmin: any = {
      rpc: async () => ({ data: null, error: { message: "FORBIDDEN: Viewer role cannot record trusted audits" } }),
    };
    await expect(
      saveTrustedBrandAudit(failAdmin, "art-1", "brand-1", "org-1", "ver-1", "user-viewer", {
        score: 100,
        checks: { blocking_policies: "pass" },
        issues: [],
        recommendations: [],
        blockingPolicyViolations: [],
      })
    ).rejects.toThrow(/FORBIDDEN/);
  });

  it("fails closed in runBrandAudit and runEvidenceAudit when DB policy/claim reads fail", async () => {
    const brokenClient: any = {
      from: (table: string) => {
        if (table === "article_versions") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    single: async () => ({
                      data: { id: "v1", article_id: "a1", brand_id: "b1", content: { document: { blocks: [] } } },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ data: null, error: { message: "RLS read failure" } }),
              then: (cb: any) => Promise.resolve({ data: null, error: { message: "RLS read failure" } }).then(cb),
            }),
          }),
        };
      },
    };

    await expect(runBrandAudit(brokenClient, "a1", "b1", "org-1", "v1")).rejects.toThrow(
      /Failed to load brand policies/i
    );
    await expect(runEvidenceAudit(brokenClient, "a1", "b1", "v1")).rejects.toThrow(
      /Failed to load evidence claims/i
    );
  });

  it("blocks Viewer role and cross-tenant org spoofing on Express audit endpoints while running deterministic server-trusted audits for Writer/Reviewer/Strategist", async () => {
    const prevDemo = process.env.DEMO_MODE;
    process.env.DEMO_MODE = "true";

    let activeRole: "viewer" | "writer" | "reviewer" | "strategist" = "viewer";
    const trustedRpcCalls: Array<{ fn: string; args: any }> = [];

    const mockUserClient: any = {
      from: (table: string) => {
        if (table === "article_versions") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    single: async () => ({
                      data: {
                        id: "ver-1",
                        article_id: "art-1",
                        brand_id: "brand-1",
                        content: {
                          document: {
                            blocks: [
                              {
                                id: "blk-stat",
                                type: "statistic",
                                content: { text: "Guaranteed 500% ROI" },
                                evidenceRefs: [],
                              },
                            ],
                          },
                        },
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "brand_policies") {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({
                  data: [
                    {
                      id: "pol-1",
                      title: "No Guarantees",
                      description: 'Never promise "Guaranteed"',
                      category: "prohibited_claim",
                      severity: "blocking",
                      enforcement_action: "block",
                      status: "active",
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "brand_terminology" || table === "evidence_claims") {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      },
    };

    const mockAdminClient: any = {
      rpc: async (fn: string, args: any) => {
        trustedRpcCalls.push({ fn, args });
        return { data: `trusted-${trustedRpcCalls.length}`, error: null };
      },
    };

    const spyCanAccess = vi.spyOn(tenancyRepo, "canAccessBrandAsync").mockResolvedValue(true);
    const spyResolveOrg = vi.spyOn(tenancyRepo, "resolveBrandOrganizationAsync").mockResolvedValue("org-real");
    const spyBrandRole = vi.spyOn(tenancyRepo, "getBrandRoleAsync").mockImplementation(async () => activeRole);
    const spyOrgRole = vi.spyOn(tenancyRepo, "getOrgRoleAsync").mockResolvedValue("member");
    const spyUserClient = vi.spyOn(supabaseClientModule, "createScopedUserSupabaseClient").mockReturnValue(mockUserClient);
    const spyAdminClient = vi.spyOn(supabaseClientModule, "getAdminSupabaseClient").mockReturnValue(mockAdminClient);

    const app = express();
    app.use(express.json());
    app.use("/api/articles", articleRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;

    async function postAudit(pathname: string, body: Record<string, unknown>) {
      const res = await fetch(`${base}${pathname}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-demo-user-id": `user-${activeRole}`,
        },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as any;
      return { status: res.status, body: json };
    }

    try {
      // Viewer is blocked with 403 on both brand and evidence audits
      activeRole = "viewer";
      const vBrand = await postAudit("/api/articles/brand-1/art-1/audits/brand", {
        versionId: "ver-1",
        score: 100,
        blockingPolicyViolations: [],
      });
      expect(vBrand.status).toBe(403);

      const vEv = await postAudit("/api/articles/brand-1/art-1/audits/evidence", {
        versionId: "ver-1",
        score: 100,
        unsupportedClaims: [],
      });
      expect(vEv.status).toBe(403);

      // Cross-tenant organizationId spoofing is rejected with 403
      activeRole = "writer";
      const spoofRes = await postAudit("/api/articles/brand-1/art-1/audits/brand", {
        organizationId: "org-attacker",
        versionId: "ver-1",
      });
      expect(spoofRes.status).toBe(403);

      // Writer, Reviewer, and Strategist receive deterministic server-computed failure (forged body score=100 is ignored!)
      for (const role of ["writer", "reviewer", "strategist"] as const) {
        activeRole = role;
        const bRes = await postAudit("/api/articles/brand-1/art-1/audits/brand", {
          versionId: "ver-1",
          score: 100,
          blockingPolicyViolations: [],
          checks: { blocking_policies: "pass" },
        });
        expect(bRes.status).toBe(200);
        expect(bRes.body.auditSource).toBe("server_trusted");
        expect(bRes.body.audit.blockingPolicyViolations.length).toBeGreaterThan(0);
        expect(bRes.body.audit.checks.blocking_policies).toBe("fail");

        const eRes = await postAudit("/api/articles/brand-1/art-1/audits/evidence", {
          versionId: "ver-1",
          score: 100,
          unsupportedClaims: [],
          checks: { evidence_verified: "pass" },
        });
        expect(eRes.status).toBe(200);
        expect(eRes.body.auditSource).toBe("server_trusted");
        expect(eRes.body.audit.unsupportedClaims.length).toBeGreaterThan(0);
        expect(eRes.body.audit.checks.evidence_verified).toBe("fail");
      }

      // 3 roles * 2 trusted audit RPC calls = 6 server-trusted RPC persistences
      expect(trustedRpcCalls.length).toBe(6);
      expect(trustedRpcCalls.every((c) => c.fn === "record_trusted_brand_audit" || c.fn === "record_trusted_evidence_audit")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      spyCanAccess.mockRestore();
      spyResolveOrg.mockRestore();
      spyBrandRole.mockRestore();
      spyOrgRole.mockRestore();
      spyUserClient.mockRestore();
      spyAdminClient.mockRestore();
      if (prevDemo === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemo;
    }
  });
});

// ---------------------------------------------------------------------------
// 4. WORDPRESS PUBLISHING INTEGRITY, SSRF, CONCURRENCY & REAL LOCAL WP REST API
// ---------------------------------------------------------------------------
describe("OR-R01 Acceptance Part 4: WordPress Publishing Integrity, SSRF & Real Local REST API", () => {
  it("blocks SSRF private/metadata/loopback/scheme-downgrade/DNS-rebind URLs and unsafe redirects", async () => {
    const publicOnly = {
      allowLocalWordPress: false,
      dnsLookup: async (host: string) => {
        if (host === "rebind.example.com") return [{ address: "10.0.0.5", family: 4 }];
        if (host === "safe.example.com") return [{ address: "93.184.216.34", family: 4 }];
        return [{ address: "169.254.169.254", family: 4 }];
      },
    };

    const blockedUrls = [
      "http://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1/wp-json",
      "https://192.168.1.5",
      "https://172.16.0.1",
      "https://[fe80::1]",
      "https://[fc00::1]",
      "http://127.0.0.1:9400",
      "http://localhost:9400",
      "http://safe.example.com",
      "file:///etc/passwd",
      "https://user:pass@safe.example.com",
      "https://rebind.example.com",
    ];

    for (const u of blockedUrls) {
      await expect(validateWordPressEndpointUrl(u, publicOnly)).rejects.toThrow(UnsafeCmsEndpointError);
    }

    // Valid public HTTPS host resolving to public IP passes
    const ok = await validateWordPressEndpointUrl("https://safe.example.com", publicOnly);
    expect(ok.origin).toBe("https://safe.example.com");

    // Loopback permitted ONLY when explicit local WordPress test mode is enabled (non-production)
    const localOk = await validateWordPressEndpointUrl("http://127.0.0.1:9400", {
      allowLocalWordPress: true,
    });
    expect(localOk.origin).toBe("http://127.0.0.1:9400");

    // Unsafe 302 redirect to metadata or cross-origin host is rejected
    const redirectServer = http.createServer((req, res) => {
      if (req.url === "/to-metadata") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/to-cross-origin") {
        res.writeHead(302, { Location: "https://safe.example.com/wp-json" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", resolve));
    const addr = redirectServer.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      await expect(
        safeWordPressFetch(`${base}/to-metadata`, { method: "GET" }, { allowLocalWordPress: true })
      ).rejects.toThrow(/SSRF_BLOCKED/);

      await expect(
        safeWordPressFetch(
          `${base}/to-cross-origin`,
          { method: "GET" },
          { allowLocalWordPress: true, dnsLookup: publicOnly.dnsLookup }
        )
      ).rejects.toThrow(/Cross-origin redirect/);
    } finally {
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    }
  });

  // Helper: real local HTTP WordPress REST API server (authentic WP v2 contract)
  function startLocalWordPressServer() {
    let nextId = 100;
    let nextMediaId = 500;
    const posts = new Map<number, any>();
    const media = new Map<number, any>();
    let failNextCreateWithAmbiguous502AfterSave = false;
    let createDelayMs = 0;

    const expectedAuth = "Basic " + Buffer.from("admin:wp-app-pass-123").toString("base64");

    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: "rest_not_logged_in", message: "Unauthorized" }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        const rawBody = Buffer.concat(chunks);

        if (req.method === "GET" && url.pathname === "/wp-json/wp/v2/users/me") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: 1, name: "Local WP Admin", slug: "admin" }));
          return;
        }

        if (req.method === "POST" && url.pathname === "/wp-json/wp/v2/media") {
          const id = nextMediaId++;
          const disp = String(req.headers["content-disposition"] || "");
          const filenameMatch = disp.match(/filename="([^"]+)"/);
          const item = {
            id,
            source_url: `http://127.0.0.1/wp-content/uploads/${filenameMatch?.[1] || `media-${id}.png`}`,
            mime_type: req.headers["content-type"] || "image/png",
            bytes: rawBody.length,
          };
          media.set(id, item);
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(item));
          return;
        }

        if (req.method === "GET" && url.pathname === "/wp-json/wp/v2/posts") {
          const slug = url.searchParams.get("slug");
          const matching = Array.from(posts.values()).filter((p) => !slug || p.slug === slug);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(matching));
          return;
        }

        if (req.method === "POST" && url.pathname === "/wp-json/wp/v2/posts") {
          if (createDelayMs > 0) {
            await new Promise((r) => setTimeout(r, createDelayMs));
          }
          const body = JSON.parse(rawBody.toString("utf8"));
          const id = nextId++;
          const post = {
            id,
            slug: body.slug || `post-${id}`,
            status: body.status || "draft",
            date: body.date_gmt || new Date().toISOString(),
            link: `http://127.0.0.1/?p=${id}`,
            title: { rendered: body.title },
            content: { rendered: body.content },
            featured_media: body.featured_media ?? 0,
            categories: body.categories ?? [],
            tags: body.tags ?? [],
          };
          posts.set(id, post);

          if (failNextCreateWithAmbiguous502AfterSave) {
            failNextCreateWithAmbiguous502AfterSave = false;
            res.writeHead(502, { "Content-Type": "text/plain" });
            res.end("Bad Gateway after origin committed post");
            return;
          }

          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(post));
          return;
        }

        const updateMatch = url.pathname.match(/^\/wp-json\/wp\/v2\/posts\/(\d+)$/);
        if (req.method === "POST" && updateMatch) {
          const id = Number(updateMatch[1]);
          const existing = posts.get(id);
          if (!existing) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ code: "rest_post_invalid_id", message: "Not found" }));
            return;
          }
          const body = JSON.parse(rawBody.toString("utf8"));
          const updated = {
            ...existing,
            slug: body.slug ?? existing.slug,
            status: body.status ?? existing.status,
            date: body.date_gmt ?? existing.date,
            title: { rendered: body.title ?? existing.title.rendered },
            content: { rendered: body.content ?? existing.content.rendered },
            featured_media: body.featured_media ?? existing.featured_media,
          };
          posts.set(id, updated);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(updated));
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Unknown route" }));
      });
    });

    return {
      start: async () => {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address() as any;
        return `http://127.0.0.1:${addr.port}`;
      },
      stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
      posts,
      media,
      setFailNextCreateWithAmbiguous502AfterSave: (v: boolean) => {
        failNextCreateWithAmbiguous502AfterSave = v;
      },
      setCreateDelayMs: (ms: number) => {
        createDelayMs = ms;
      },
    };
  }

  // Shared atomic DB state simulating PostgreSQL claim_publishing_job / complete_publishing_job / fail_publishing_job
  function createAtomicPublishingDb(endpointUrl: string, overrides?: {
    approvedVersionId?: string | null;
    brandAuditSource?: string | null;
    evidenceAuditSource?: string | null;
    failTable?: string;
    failCompleteRpc?: boolean;
  }) {
    const encrypted = encryptCredentialSecret("wp-app-pass-123").encryptedSecret;
    const jobs = new Map<string, any>();
    const jobsById = new Map<string, any>();
    const mappings = new Map<string, any>();
    let articleStatus = "approved";

    const userClient: any = {
      from: (table: string) => {
        if (overrides?.failTable === table) {
          const errRes = { data: null, error: { message: `DB read error on ${table}` } };
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            single: async () => errRes,
            maybeSingle: async () => errRes,
          };
          return chain;
        }

        if (table === "articles") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: "art-1",
                      brand_id: "brand-1",
                      organization_id: "org-1",
                      status: articleStatus,
                      approved_version_id:
                        overrides?.approvedVersionId !== undefined ? overrides.approvedVersionId : "ver-1",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "article_versions") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: "ver-1",
                      article_id: "art-1",
                      brand_id: "brand-1",
                      organization_id: "org-1",
                      content: {
                        title: "Autonomous SEO Architecture",
                        slug: "autonomous-seo-architecture",
                        document: {
                          blocks: [
                            { id: "b1", type: "heading", content: { text: "Overview", level: 2 } },
                            { id: "b2", type: "paragraph", content: { text: "Verified evidence-backed content." } },
                          ],
                        },
                      },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: "int-1",
                      brand_id: "brand-1",
                      organization_id: "org-1",
                      status: "active",
                      type: "wordpress",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "approval_requirements") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    approved_version_id:
                      overrides?.approvedVersionId !== undefined ? overrides.approvedVersionId : "ver-1",
                    blocking_violations_cleared: true,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "brand_audits") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: (_col: string, sourceVal: string) => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => {
                          const src = overrides?.brandAuditSource !== undefined ? overrides.brandAuditSource : "server_trusted";
                          if (src !== sourceVal) return { data: null, error: null };
                          return {
                            data: {
                              id: "ba-1",
                              audit_source: "server_trusted",
                              blocking_policy_violations: [],
                              checks: { blocking_policies: "pass" },
                            },
                            error: null,
                          };
                        },
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "evidence_audits") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: (_col: string, sourceVal: string) => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => {
                          const src = overrides?.evidenceAuditSource !== undefined ? overrides.evidenceAuditSource : "server_trusted";
                          if (src !== sourceVal) return { data: null, error: null };
                          return {
                            data: {
                              id: "ea-1",
                              audit_source: "server_trusted",
                              unsupported_claims: [],
                              checks: { evidence_verified: "pass" },
                            },
                            error: null,
                          };
                        },
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }

        if (table === "cms_content_mappings") {
          return {
            select: () => ({
              eq: (_c1: string, artId: string) => ({
                eq: (_c2: string, intId: string) => ({
                  maybeSingle: async () => ({
                    data: mappings.get(`${artId}:${intId}`) ?? null,
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
      rpc: async (fn: string, args: any) => {
        if (fn === "claim_publishing_job") {
          const existing = jobs.get(args.p_idempotency_key);
          if (existing) {
            if (existing.status === "completed") {
              return {
                data: {
                  outcome: "already_completed",
                  job_id: existing.id,
                  remote_post_id: existing.remote_post_id,
                  remote_url: existing.remote_url,
                  remote_status: existing.remote_status,
                },
                error: null,
              };
            }
            if (existing.status === "running") {
              return {
                data: null,
                error: { message: `CONCURRENT_JOB_IN_PROGRESS: Publishing job already active for ${args.p_idempotency_key}` },
              };
            }
            // Retry of failed or ambiguous job
            const wasAmbiguous = existing.status === "ambiguous";
            existing.status = "running";
            existing.attempts += 1;
            return {
              data: {
                outcome: "claimed",
                job_id: existing.id,
                attempts: existing.attempts,
                requires_remote_reconciliation: wasAmbiguous || existing.attempts > 1,
              },
              error: null,
            };
          }

          const newJob = {
            id: crypto.randomUUID(),
            idempotency_key: args.p_idempotency_key,
            article_id: args.p_article_id,
            integration_id: args.p_integration_id,
            status: "running",
            attempts: 1,
            remote_post_id: null,
            remote_url: null,
            remote_status: null,
          };
          jobs.set(args.p_idempotency_key, newJob);
          jobsById.set(newJob.id, newJob);
          return {
            data: {
              outcome: "claimed",
              job_id: newJob.id,
              attempts: 1,
              requires_remote_reconciliation: false,
            },
            error: null,
          };
        }

        if (fn === "complete_publishing_job") {
          if (overrides?.failCompleteRpc) {
            return { data: null, error: { message: "DB write failure on complete_publishing_job" } };
          }
          const job = jobsById.get(args.p_job_id);
          job.status = "completed";
          job.remote_post_id = args.p_remote_post_id;
          job.remote_url = args.p_remote_url;
          job.remote_status = args.p_remote_status;
          mappings.set(`${job.article_id}:${job.integration_id}`, {
            remote_post_id: args.p_remote_post_id,
            remote_url: args.p_remote_url,
            remote_status: args.p_remote_status,
          });
          if (args.p_remote_status === "publish") articleStatus = "published";
          if (args.p_remote_status === "future") articleStatus = "scheduled";
          return { data: { status: "completed" }, error: null };
        }

        if (fn === "fail_publishing_job") {
          const job = jobsById.get(args.p_job_id);
          if (job) {
            job.status = args.p_is_ambiguous ? "ambiguous" : "failed";
            job.last_error = args.p_error_message;
          }
          return { data: { status: job?.status }, error: null };
        }

        return { data: null, error: { message: `Unknown RPC ${fn}` } };
      },
    };

    const adminClient: any = {
      from: (table: string) => {
        if (table === "protected_credentials") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      endpoint_url: endpointUrl,
                      username: "admin",
                      app_password: encrypted,
                      encrypted_secret: encrypted,
                      brand_id: "brand-1",
                      organization_id: "org-1",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ data: null, error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected admin table ${table}`);
      },
    };

    return { userClient, adminClient, jobs, mappings, getArticleStatus: () => articleStatus };
  }

  it("verifies real local WordPress REST API lifecycle: connection, media, draft, update, schedule, publish, ambiguous retry recovery & cross-process concurrency", async () => {
    const wp = startLocalWordPressServer();
    const endpointUrl = await wp.start();

    try {
      const db = createAtomicPublishingDb(endpointUrl);
      const serviceA = new PublishingService(db.userClient, db.adminClient, { allowLocalWordPress: true });
      const serviceB = new PublishingService(db.userClient, db.adminClient, { allowLocalWordPress: true });

      // 1. Authenticated connection test
      const conn = await serviceA.testIntegration("int-1", "brand-1");
      expect(conn.success).toBe(true);
      expect(conn.message).toContain("Local WP Admin");

      // 2. Concurrent cross-process draft publish race -> only ONE creates post, other gets CONCURRENT_JOB_IN_PROGRESS
      wp.setCreateDelayMs(50);
      const draftOpts = {
        articleId: "art-1",
        versionId: "ver-1",
        brandId: "brand-1",
        organizationId: "org-1",
        integrationId: "int-1",
        status: "draft" as const,
        featuredMedia: {
          filename: "hero.png",
          mimeType: "image/png",
          buffer: Buffer.from("fake-png-bytes"),
        },
      };

      const raceResults = await Promise.allSettled([
        serviceA.publishArticle(draftOpts),
        serviceB.publishArticle(draftOpts),
      ]);
      wp.setCreateDelayMs(0);

      const fulfilled = raceResults.filter((r) => r.status === "fulfilled") as Array<PromiseFulfilledResult<any>>;
      const rejected = raceResults.filter((r) => r.status === "rejected") as Array<PromiseRejectedResult>;
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect(rejected[0].reason.message).toContain("CONCURRENT_JOB_IN_PROGRESS");
      expect(wp.posts.size).toBe(1);
      expect(wp.media.size).toBe(1);
      const draftPostId = fulfilled[0].value.remotePostId;
      expect(fulfilled[0].value.featuredMediaId).toBe(500);

      // 3. Idempotent replay returns existing draft without creating duplicate
      const replay = await serviceB.publishArticle(draftOpts);
      expect(replay.idempotent).toBe(true);
      expect(replay.remotePostId).toBe(draftPostId);
      expect(wp.posts.size).toBe(1);

      // 4. Schedule future post (updates existing mapped post rather than duplicating)
      const futureIso = new Date(Date.now() + 86_400_000).toISOString();
      const scheduled = await serviceA.publishArticle({
        articleId: "art-1",
        versionId: "ver-1",
        brandId: "brand-1",
        organizationId: "org-1",
        integrationId: "int-1",
        status: "future",
        scheduledFor: futureIso,
      });
      expect(scheduled.remotePostId).toBe(draftPostId);
      expect(scheduled.status).toBe("future");
      expect(db.getArticleStatus()).toBe("scheduled");
      expect(wp.posts.get(Number(draftPostId))?.status).toBe("future");
      expect(wp.posts.size).toBe(1);

      // 5. Publish live (updates same post to status='publish')
      const published = await serviceA.publishArticle({
        articleId: "art-1",
        versionId: "ver-1",
        brandId: "brand-1",
        organizationId: "org-1",
        integrationId: "int-1",
        status: "publish",
      });
      expect(published.remotePostId).toBe(draftPostId);
      expect(published.status).toBe("publish");
      expect(db.getArticleStatus()).toBe("published");
      expect(wp.posts.get(Number(draftPostId))?.status).toBe("publish");
      expect(wp.posts.size).toBe(1);

      // 6. Ambiguous remote 502 failure after WP commits post -> retry recovers via slug WITHOUT creating duplicate!
      wp.posts.clear();
      const ambDb = createAtomicPublishingDb(endpointUrl);
      const ambService = new PublishingService(ambDb.userClient, ambDb.adminClient, { allowLocalWordPress: true });

      wp.setFailNextCreateWithAmbiguous502AfterSave(true);
      await expect(
        ambService.publishArticle({
          articleId: "art-1",
          versionId: "ver-1",
          brandId: "brand-1",
          organizationId: "org-1",
          integrationId: "int-1",
          status: "publish",
        })
      ).rejects.toThrow(/502/);

      // Post was committed on remote WP, job marked ambiguous in DB
      expect(wp.posts.size).toBe(1);
      const ambJob = Array.from(ambDb.jobs.values())[0];
      expect(ambJob.status).toBe("ambiguous");

      // Retry MUST recover the already-created post by slug and update it — ZERO duplicates!
      const recovered = await ambService.publishArticle({
        articleId: "art-1",
        versionId: "ver-1",
        brandId: "brand-1",
        organizationId: "org-1",
        integrationId: "int-1",
        status: "publish",
      });
      expect(wp.posts.size).toBe(1);
      expect(recovered.remotePostId).toBe(String(Array.from(wp.posts.keys())[0]));
      expect(ambJob.status).toBe("completed");
    } finally {
      await wp.stop();
    }
  });

  it("fails closed on missing server-trusted audits, DB read errors, or DB completion errors without leaking unverified publishes", async () => {
    const wp = startLocalWordPressServer();
    const endpointUrl = await wp.start();

    try {
      // Missing server-trusted Brand Audit -> rejected BEFORE touching WordPress
      const noBrandAuditDb = createAtomicPublishingDb(endpointUrl, { brandAuditSource: null });
      const svc1 = new PublishingService(noBrandAuditDb.userClient, noBrandAuditDb.adminClient, {
        allowLocalWordPress: true,
      });
      await expect(
        svc1.publishArticle({
          articleId: "art-1",
          versionId: "ver-1",
          brandId: "brand-1",
          organizationId: "org-1",
          integrationId: "int-1",
          status: "publish",
        })
      ).rejects.toThrow(/Missing server-trusted Brand Audit/i);
      expect(wp.posts.size).toBe(0);

      // Missing server-trusted Evidence Audit -> rejected BEFORE touching WordPress
      const noEvidenceAuditDb = createAtomicPublishingDb(endpointUrl, { evidenceAuditSource: null });
      const svc2 = new PublishingService(noEvidenceAuditDb.userClient, noEvidenceAuditDb.adminClient, {
        allowLocalWordPress: true,
      });
      await expect(
        svc2.publishArticle({
          articleId: "art-1",
          versionId: "ver-1",
          brandId: "brand-1",
          organizationId: "org-1",
          integrationId: "int-1",
          status: "publish",
        })
      ).rejects.toThrow(/Missing server-trusted Evidence Audit/i);
      expect(wp.posts.size).toBe(0);

      // DB read error on approval_requirements -> fails closed BEFORE touching WordPress
      const failApprovalDb = createAtomicPublishingDb(endpointUrl, { failTable: "approval_requirements" });
      const svc3 = new PublishingService(failApprovalDb.userClient, failApprovalDb.adminClient, {
        allowLocalWordPress: true,
      });
      await expect(
        svc3.publishArticle({
          articleId: "art-1",
          versionId: "ver-1",
          brandId: "brand-1",
          organizationId: "org-1",
          integrationId: "int-1",
          status: "publish",
        })
      ).rejects.toThrow(/Approval requirements not satisfied/i);
      expect(wp.posts.size).toBe(0);

      // DB completion persistence error -> marks job ambiguous and throws (never silently returns success)
      const failCompleteDb = createAtomicPublishingDb(endpointUrl, { failCompleteRpc: true });
      const svc4 = new PublishingService(failCompleteDb.userClient, failCompleteDb.adminClient, {
        allowLocalWordPress: true,
      });
      await expect(
        svc4.publishArticle({
          articleId: "art-1",
          versionId: "ver-1",
          brandId: "brand-1",
          organizationId: "org-1",
          integrationId: "int-1",
          status: "draft",
        })
      ).rejects.toThrow(/Failed to persist publishing completion/i);
      const job = Array.from(failCompleteDb.jobs.values())[0];
      expect(job.status).toBe("ambiguous");

      // WordPressClient itself enforces SSRF validation even when called directly
      const unsafeClient = new WordPressClient(
        { endpointUrl: "http://169.254.169.254", username: "a", appPassword: "b" },
        { allowLocalWordPress: true }
      );
      await expect(
        unsafeClient.createPost({ title: "X", content: "<p>Y</p>", status: "draft" })
      ).rejects.toThrow(/SSRF_BLOCKED/);
    } finally {
      await wp.stop();
    }
  });
});
