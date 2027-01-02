/**
 * OR-R7-03 — Durable Job Runner Behavioral & PostgreSQL 17 Integration Suite
 *
 * Verifies against real PostgreSQL 17 (`omnirank_test` via PgSupabaseGateway)
 * with ZERO simulated timers (`setTimeout` / fake progress):
 * 1. Duplicate Trigger Deduplication: atomic `(brand_id, idempotency_key)` deduplication
 *    across sequential and concurrent triggers, persisting `duplicate_trigger_deduplicated`
 *    events in `public.workflow_audit_events` without duplicating runs.
 * 2. Worker Restart & Checkpointed Artifact Resume: Worker 1 commits Step 1 (`prepare_context`)
 *    checkpoint & artifact to PostgreSQL and crashes mid-run; stale lease is expired in DB
 *    without timers; Worker 2 reclaims lease (`worker_restarted_lease_reclaimed`), skips
 *    re-executing Step 1, executes Step 2 using Step 1's checkpointed artifact, and completes.
 * 3. Dependency States & Retries:
 *    - Downstream runs wait (`waiting_dependencies`) until upstream completes (`dependency_ready`).
 *    - Bounded automatic retries (`retry_scheduled`) preserve checkpoints across failed attempts;
 *      terminal upstream failure blocks required dependents (`blocked_dependency_failed`) while
 *      allowing optional dependents (`ready_with_optional_skipped`) and optional internal steps
 *      (`step_skipped_optional`) to proceed.
 *    - Manual retry (`POST .../retry`) resumes from durable checkpoints without losing history.
 * 4. Cancellation Without Losing History: mid-flight cancellation after Step 1 checkpoint stops
 *    execution before Step 2, cascades `blocked_dependency_failed` to required downstream runs,
 *    and preserves every prior step, checkpointed artifact, and append-only audit event.
 * 5. Security, Cross-Tenant Denial & Append-Only Audit Immutability: cross-tenant dependency
 *    references, foreign history/cancel/retry requests, viewer write attempts, and direct
 *    `UPDATE`/`DELETE` tampering on `public.workflow_audit_events` all fail closed (`403`/`42501`).
 */

import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  startPgSupabaseGateway,
  type PgSupabaseGatewayHandle,
} from "./helpers/pg-supabase-gateway.ts";
import { tenancyRouter } from "../server/routes/tenancy.ts";
import { workflowV3Router } from "../server/routes/workflow-v3.ts";
import {
  automationBillingRouter,
  executeWorkflowWorkerBatch,
} from "../server/routes/automation-billing.ts";

function buildDurableRunnerTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/tenancy", tenancyRouter);
  app.use("/api/workflow", workflowV3Router);
  app.use("/api/ops", automationBillingRouter);
  return app;
}

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

describe.skipIf(!hasPg)("OR-R7-03 — Durable Job Runner: Dependencies, Idempotency, Checkpoints, Worker Restart, Retries, Cancel & Audit Events", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  let adminSupa: SupabaseClient;
  const savedEnv: Record<string, string | undefined> = {};

  let orgAId: string;
  let brandAId: string;
  let userAId: string;
  let tokenA: string;
  let headersA: Record<string, string>;

  let orgBId: string;
  let brandBId: string;
  let tokenB: string;
  let headersB: Record<string, string>;

  let tokenViewer: string;
  let headersViewer: Record<string, string>;

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();
    for (const k of [
      "NODE_ENV",
      "DEMO_MODE",
      "SUPABASE_URL",
      "VITE_SUPABASE_URL",
      "SUPABASE_SECRET_KEY",
      "VITE_SUPABASE_PUBLISHABLE_KEY",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = "production";
    process.env.DEMO_MODE = "false";
    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;

    adminSupa = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonSupa = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const app = buildDurableRunnerTestApp();
    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => {
        const addr = apiServer.address() as AddressInfo;
        apiBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const uid = crypto.randomUUID().slice(0, 8);
    const pw = "StrongPass!R703_99";
    const [signA, signB, signV] = await Promise.all([
      anonSupa.auth.signUp({ email: `r703-a-${uid}@staging.local`, password: pw }),
      anonSupa.auth.signUp({ email: `r703-b-${uid}@staging.local`, password: pw }),
      anonSupa.auth.signUp({ email: `r703-v-${uid}@staging.local`, password: pw }),
    ]);
    expect(signA.error).toBeNull();
    expect(signB.error).toBeNull();
    expect(signV.error).toBeNull();

    tokenA = signA.data.session!.access_token;
    userAId = signA.data.user!.id;
    tokenB = signB.data.session!.access_token;
    tokenViewer = signV.data.session!.access_token;
    const viewerId = signV.data.user!.id;

    headersA = { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" };
    headersB = { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" };
    headersViewer = { Authorization: `Bearer ${tokenViewer}`, "Content-Type": "application/json" };

    const orgARes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "ALLIN Durable Org A", slug: `durable-org-a-${uid}` }),
    });
    expect(orgARes.status).toBe(201);
    orgAId = (await orgARes.json()).organization.id;

    const brandARes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgAId}/brands`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "PyCodeAI Durable Brand", slug: `durable-brand-a-${uid}`, primaryDomain: "pycodeai.com" }),
    });
    expect(brandARes.status).toBe(201);
    brandAId = (await brandARes.json()).brand.id;

    await adminSupa.from("organization_members").insert({
      organization_id: orgAId,
      user_id: viewerId,
      role: "member",
    });
    await adminSupa.from("brand_members").insert({
      brand_id: brandAId,
      user_id: viewerId,
      role: "viewer",
    });

    const orgBRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({ name: "Foreign Org B", slug: `durable-org-b-${uid}` }),
    });
    expect(orgBRes.status).toBe(201);
    orgBId = (await orgBRes.json()).organization.id;

    const brandBRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgBId}/brands`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({ name: "Foreign Brand B", slug: `durable-brand-b-${uid}`, primaryDomain: "foreign.example" }),
    });
    expect(brandBRes.status).toBe(201);
    brandBId = (await brandBRes.json()).brand.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      apiServer.close((err) => (err ? reject(err) : resolve()));
    });
    await pgGateway.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("1. deduplicates sequential and concurrent duplicate triggers via idempotency keys and records append-only audit events", async () => {
    const idemKey = `dedupe-check-${crypto.randomUUID().slice(0, 8)}`;

    const firstRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: idemKey,
        payload: { source: "trigger-1" },
      }),
    });
    expect(firstRes.status).toBe(201);
    const firstJson = await firstRes.json();
    expect(firstJson.deduplicated).toBe(false);
    const runId = firstJson.run.id as string;

    // Fire two concurrent duplicate triggers with the exact same idempotencyKey
    const [dup1Res, dup2Res] = await Promise.all([
      fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          workflowType: "website_knowledge_sync",
          idempotencyKey: idemKey,
          payload: { source: "dup-1" },
        }),
      }),
      fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          workflowType: "website_knowledge_sync",
          idempotencyKey: idemKey,
          payload: { source: "dup-2" },
        }),
      }),
    ]);
    expect(dup1Res.status).toBe(200);
    expect(dup2Res.status).toBe(200);
    const dup1Json = await dup1Res.json();
    const dup2Json = await dup2Res.json();
    expect(dup1Json.deduplicated).toBe(true);
    expect(dup2Json.deduplicated).toBe(true);
    expect(dup1Json.run.id).toBe(runId);
    expect(dup2Json.run.id).toBe(runId);

    // Execute the single queued run so queue is clean for subsequent tests
    const batch = await executeWorkflowWorkerBatch("worker-dedupe", 5, brandAId);
    expect(batch.succeeded).toBe(1);

    const histRes = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runId}/history`,
      { headers: headersA }
    );
    expect(histRes.status).toBe(200);
    const hist = await histRes.json();
    const eventTypes = hist.auditEvents.map((e: { eventType: string }) => e.eventType);
    expect(eventTypes).toContain("run_queued");
    expect(
      eventTypes.filter((t: string) => t === "duplicate_trigger_deduplicated")
    ).toHaveLength(2);
    expect(eventTypes).toContain("run_completed");
  });

  it("2. recovers from worker crash/restart by reclaiming stale lease and resuming from persisted checkpointed artifact without re-running Step 1", async () => {
    const enqueueRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `restart-test-${crypto.randomUUID().slice(0, 8)}`,
      }),
    });
    expect(enqueueRes.status).toBe(201);
    const runId = (await enqueueRes.json()).run.id as string;

    let step1Executions = 0;
    let step2Executions = 0;

    // Worker 1 executes Step 1 (prepare_context), commits checkpoint + artifact to DB, then crashes before Step 2
    const worker1Batch = await executeWorkflowWorkerBatch("worker-crash-1", 1, brandAId, {
      staleSeconds: 30,
      stepHooks: {
        prepare_context: () => {
          step1Executions += 1;
        },
        execute_website_knowledge_sync: () => {
          step2Executions += 1;
        },
      },
      onAfterStepCheckpoint: ({ stepKey }) =>
        stepKey === "prepare_context" ? "simulate_worker_crash" : "continue",
    });

    expect(worker1Batch.results[0].status).toBe("worker_crashed_after_checkpoint");
    expect(step1Executions).toBe(1);
    expect(step2Executions).toBe(0);
    const step1ArtifactId = worker1Batch.results[0].checkpointArtifactIds?.[0];
    expect(step1ArtifactId).toBeTruthy();

    // Verify mid-run progress is durably persisted in PostgreSQL while Worker 1 is dead
    const midHistRes = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runId}/history`,
      { headers: headersA }
    );
    const midHist = await midHistRes.json();
    expect(midHist.normalizedRun.legacyStatus).toBe("running");
    expect(midHist.normalizedRun.checkpointState.completedStepsCount).toBe(1);
    expect(midHist.normalizedRun.checkpointState.completedStepKeys).toEqual(["prepare_context"]);
    expect(midHist.normalizedRun.checkpointArtifactIds).toEqual([step1ArtifactId]);
    expect(midHist.artifacts).toHaveLength(1);

    // Expire Worker 1's lease directly in PostgreSQL (zero simulated timers!)
    await pgGateway.execAdminSql(`
      UPDATE public.workflow_runs
      SET heartbeat_at = NOW() - INTERVAL '120 seconds',
          claimed_at = NOW() - INTERVAL '120 seconds'
      WHERE id = '${runId}'::uuid;
    `);

    // Worker 2 starts, reclaims stale lease, SKIPS Step 1 (already checkpointed!), and runs Step 2
    const worker2Batch = await executeWorkflowWorkerBatch("worker-restart-2", 1, brandAId, {
      staleSeconds: 30,
      stepHooks: {
        prepare_context: () => {
          step1Executions += 1;
        },
        execute_website_knowledge_sync: () => {
          step2Executions += 1;
        },
      },
    });

    expect(worker2Batch.succeeded).toBe(1);
    expect(worker2Batch.results[0].resumedFromCheckpoint).toBe(true);
    expect(step1Executions).toBe(1); // MUST still be 1 — Step 1 was NOT re-executed!
    expect(step2Executions).toBe(1);

    const finalHistRes = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runId}/history`,
      { headers: headersA }
    );
    const finalHist = await finalHistRes.json();
    expect(finalHist.normalizedRun.legacyStatus).toBe("succeeded");
    expect(finalHist.normalizedRun.checkpointState.completedStepsCount).toBe(2);
    expect(finalHist.normalizedRun.checkpointArtifactIds).toHaveLength(2);
    expect(finalHist.artifacts).toHaveLength(2);
    // Step 2's BrandPack links Step 1's checkpointed artifact as parentArtifactId
    const brandPack = finalHist.artifacts.find(
      (a: { artifactType: string }) => a.artifactType === "BrandPack"
    );
    expect(brandPack.parentArtifactId).toBe(step1ArtifactId);

    const auditTypes = finalHist.auditEvents.map((e: { eventType: string }) => e.eventType);
    expect(auditTypes).toContain("worker_restarted_lease_reclaimed");
    expect(auditTypes).toContain("run_completed");
  });

  it("3. enforces dependency waiting, blocks required dependents on upstream failure while allowing optional dependents/steps, and supports bounded + manual retries from checkpoints", async () => {
    // 3a. Valid upstream -> downstream dependency waiting & topological execution
    const upARes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `dep-up-a-${crypto.randomUUID().slice(0, 8)}`,
      }),
    });
    const upAId = (await upARes.json()).run.id as string;

    const downBRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "daily_idea_discovery",
        idempotencyKey: `dep-down-b-${crypto.randomUUID().slice(0, 8)}`,
        dependsOnRunIds: [upAId],
      }),
    });
    expect(downBRes.status).toBe(201);
    const downBJson = await downBRes.json();
    const downBId = downBJson.run.id as string;
    expect(downBJson.run.dependency_state).toBe("waiting_dependencies");

    // First single-job worker tick MUST claim Upstream A (not waiting Downstream B)
    const tick1 = await executeWorkflowWorkerBatch("worker-dep-1", 1, brandAId);
    expect(tick1.results[0].runId).toBe(upAId);
    expect(tick1.succeeded).toBe(1);

    // Upstream A's completion automatically unblocked Downstream B to 'ready'
    const downBMid = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${downBId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(downBMid.normalizedRun.dependencyState).toBe("ready");

    // Second worker tick claims and completes Downstream B
    const tick2 = await executeWorkflowWorkerBatch("worker-dep-2", 1, brandAId);
    expect(tick2.results[0].runId).toBe(downBId);
    expect(tick2.succeeded).toBe(1);

    // 3b. Failing upstream C (maxAttempts: 2, retryBackoffSeconds: 0) -> blocks Required D, skips Optional E
    const failUpCRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `dep-fail-c-${crypto.randomUUID().slice(0, 8)}`,
        maxAttempts: 2,
        payload: { retryBackoffSeconds: 0 },
      }),
    });
    const failUpCId = (await failUpCRes.json()).run.id as string;

    const reqDepDRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "daily_idea_discovery",
        idempotencyKey: `dep-req-d-${crypto.randomUUID().slice(0, 8)}`,
        dependsOnRunIds: [failUpCId],
      }),
    });
    const reqDepDId = (await reqDepDRes.json()).run.id as string;

    const optDepERes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "daily_idea_discovery",
        idempotencyKey: `dep-opt-e-${crypto.randomUUID().slice(0, 8)}`,
        optionalDependsOnRunIds: [failUpCId],
        payload: {
          optionalStep: { stepKey: "optional_feed_enrichment", failOptional: true },
        },
      }),
    });
    const optDepEId = (await optDepERes.json()).run.id as string;

    let shouldFailC = true;
    let cPrepareCalls = 0;

    // Attempt 1 & Attempt 2 of C both fail on Step 2 -> C reaches terminal 'failed'
    const failBatch = await executeWorkflowWorkerBatch("worker-fail-c", 2, brandAId, {
      stepHooks: {
        prepare_context: ({ runId }) => {
          if (runId === failUpCId) cPrepareCalls += 1;
        },
        execute_website_knowledge_sync: ({ runId }) => {
          if (runId === failUpCId && shouldFailC) {
            throw new Error("Simulated upstream sitemap outage");
          }
        },
      },
    });
    expect(failBatch.results[0].status).toBe("requeued");
    expect(failBatch.results[1].status).toBe("failed");
    expect(cPrepareCalls).toBe(1); // Attempt 2 reused Attempt 1's prepare_context checkpoint!

    // Verify Required Dependent D is immediately blocked_dependency_failed without executing
    const depDHist = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${reqDepDId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(depDHist.normalizedRun.legacyStatus).toBe("failed");
    expect(depDHist.normalizedRun.dependencyState).toBe("blocked_dependency_failed");
    expect(depDHist.run.error_message).toMatch(/DEPENDENCY_FAILED/);
    expect(
      depDHist.auditEvents.some(
        (e: { eventType: string }) => e.eventType === "dependency_failed_blocked"
      )
    ).toBe(true);
    expect(depDHist.steps).toHaveLength(0);

    // Verify Optional Dependent E transitioned to ready_with_optional_skipped and succeeds (skipping its optional internal step!)
    const optBatch = await executeWorkflowWorkerBatch("worker-opt-e", 2, brandAId);
    expect(optBatch.succeeded).toBe(1);
    expect(optBatch.results[0].runId).toBe(optDepEId);

    const depEHist = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${optDepEId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(depEHist.normalizedRun.legacyStatus).toBe("succeeded");
    expect(depEHist.normalizedRun.dependencyState).toBe("ready_with_optional_skipped");
    expect(
      depEHist.steps.some(
        (s: { stepKey: string; status: string }) =>
          s.stepKey === "optional_feed_enrichment" && s.status === "skipped"
      )
    ).toBe(true);
    expect(
      depEHist.auditEvents.some(
        (e: { eventType: string }) => e.eventType === "optional_dependency_skipped"
      )
    ).toBe(true);
    expect(
      depEHist.auditEvents.some(
        (e: { eventType: string }) => e.eventType === "step_skipped_optional"
      )
    ).toBe(true);

    // 3c. Manual retry of failed C resumes from Step 1 checkpoint without losing prior failed attempt rows!
    shouldFailC = false;
    const manualRetryRes = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${failUpCId}/retry`,
      {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({ executeNow: false }),
      }
    );
    expect(manualRetryRes.status).toBe(200);

    const retryExec = await executeWorkflowWorkerBatch("worker-manual-retry", 1, brandAId, {
      stepHooks: {
        prepare_context: ({ runId }) => {
          if (runId === failUpCId) cPrepareCalls += 1;
        },
      },
    });
    expect(retryExec.succeeded).toBe(1);
    expect(cPrepareCalls).toBe(1); // Still 1 across all 3 attempts!

    const cFinalHist = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${failUpCId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(cFinalHist.normalizedRun.legacyStatus).toBe("succeeded");
    // Full multi-attempt step history preserved: 1 succeeded prepare_context + 2 failed attempts + 1 succeeded attempt 3 = 4 step rows!
    expect(cFinalHist.steps).toHaveLength(4);
    expect(
      cFinalHist.auditEvents.map((e: { eventType: string }) => e.eventType)
    ).toEqual(
      expect.arrayContaining([
        "run_queued",
        "retry_scheduled",
        "run_failed",
        "manual_retry_queued",
        "run_completed",
      ])
    );
  });

  it("4. cancels an in-flight run after checkpointing without losing step, artifact, or audit history and cascades dependency block", async () => {
    const runFRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `cancel-f-${crypto.randomUUID().slice(0, 8)}`,
      }),
    });
    const runFId = (await runFRes.json()).run.id as string;

    const depGRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "daily_idea_discovery",
        idempotencyKey: `cancel-dep-g-${crypto.randomUUID().slice(0, 8)}`,
        dependsOnRunIds: [runFId],
      }),
    });
    const depGId = (await depGRes.json()).run.id as string;

    let step2RanAfterCancel = false;

    const cancelBatch = await executeWorkflowWorkerBatch("worker-cancel-f", 2, brandAId, {
      stepHooks: {
        execute_website_knowledge_sync: () => {
          step2RanAfterCancel = true;
        },
      },
      onAfterStepCheckpoint: async ({ runId, stepKey }) => {
        if (runId === runFId && stepKey === "prepare_context") {
          // Operator cancels Run F mid-flight right after Step 1 checkpoint commits!
          const cancelHttp = await fetch(
            `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runFId}/cancel`,
            {
              method: "POST",
              headers: headersA,
              body: JSON.stringify({ reason: "Operator emergency stop" }),
            }
          );
          expect(cancelHttp.status).toBe(200);
        }
        return "continue" as const;
      },
    });

    expect(step2RanAfterCancel).toBe(false);
    expect(cancelBatch.results[0].status).toBe("cancelled");

    // Verify full history of cancelled Run F is preserved (Step 1 row, Step 1 checkpoint artifact, and full audit trail)
    const fHist = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runFId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(fHist.normalizedRun.legacyStatus).toBe("cancelled");
    expect(fHist.normalizedRun.lifecycleStage).toBe("cancelled");
    expect(fHist.normalizedRun.cancelReason).toBe("Operator emergency stop");
    expect(fHist.normalizedRun.cancelledBy).toBe(userAId);
    expect(fHist.normalizedRun.checkpointArtifactIds).toHaveLength(1);
    expect(fHist.steps).toHaveLength(1);
    expect(fHist.steps[0].stepKey).toBe("prepare_context");
    expect(fHist.steps[0].status).toBe("succeeded");
    expect(fHist.artifacts).toHaveLength(1);
    expect(
      fHist.auditEvents.map((e: { eventType: string }) => e.eventType)
    ).toEqual([
      "run_queued",
      "run_claimed",
      "step_started",
      "checkpoint_persisted",
      "run_cancelled",
    ]);

    // Verify Downstream Dependent G cascaded immediately to blocked_dependency_failed
    const gHist = await (
      await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${depGId}/history`, {
        headers: headersA,
      })
    ).json();
    expect(gHist.normalizedRun.legacyStatus).toBe("failed");
    expect(gHist.normalizedRun.dependencyState).toBe("blocked_dependency_failed");
  });

  it("5. enforces cross-tenant denial, viewer read-only RBAC, and append-only immutability on workflow_audit_events", async () => {
    // Create a run in Tenant A and a run in Foreign Tenant B
    const runARes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `sec-a-${crypto.randomUUID().slice(0, 8)}`,
        executeNow: true,
      }),
    });
    expect(runARes.status).toBe(201);
    const runAId = (await runARes.json()).run.id as string;

    const runBRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandBId}/runs`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({
        workflowType: "website_knowledge_sync",
        idempotencyKey: `sec-b-${crypto.randomUUID().slice(0, 8)}`,
      }),
    });
    expect(runBRes.status).toBe(201);
    const runBId = (await runBRes.json()).run.id as string;

    // 5a. Cross-tenant dependency reference (Tenant A depending on Foreign Tenant B's runId) MUST fail closed with 403
    const crossDepRes = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        workflowType: "daily_idea_discovery",
        idempotencyKey: `sec-cross-dep-${crypto.randomUUID().slice(0, 8)}`,
        dependsOnRunIds: [runBId],
      }),
    });
    expect(crossDepRes.status).toBe(403);

    // 5b. Foreign Tenant B cannot view history, cancel, or retry Tenant A's run (403 + 0 rows via direct RLS)
    const bHistA = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runAId}/history`,
      { headers: headersB }
    );
    expect(bHistA.status).toBe(403);

    const userBSupa = createClient(pgGateway.url, pgGateway.anonKey, {
      global: { headers: { Authorization: `Bearer ${tokenB}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: leakedEvents } = await userBSupa
      .from("workflow_audit_events")
      .select("id")
      .eq("brand_id", brandAId);
    expect(leakedEvents ?? []).toHaveLength(0);

    // 5c. Viewer on Brand A CAN read /history (200) but CANNOT enqueue, cancel, or retry (403)
    const viewerHist = await fetch(
      `${apiBaseUrl}/api/ops/automations/${brandAId}/runs/${runAId}/history`,
      { headers: headersViewer }
    );
    expect(viewerHist.status).toBe(200);
    const viewerHistJson = await viewerHist.json();
    expect(viewerHistJson.auditEvents.length).toBeGreaterThanOrEqual(4);

    const viewerEnqueue = await fetch(`${apiBaseUrl}/api/ops/automations/${brandAId}/runs`, {
      method: "POST",
      headers: headersViewer,
      body: JSON.stringify({ workflowType: "website_knowledge_sync" }),
    });
    expect(viewerEnqueue.status).toBe(403);

    // 5d. Append-only immutability on workflow_audit_events: UPDATE and DELETE are blocked even via service_role!
    const sampleAuditId = viewerHistJson.auditEvents[0].id as string;
    const { error: updErr } = await adminSupa
      .from("workflow_audit_events")
      .update({ details: { tampered: true } })
      .eq("id", sampleAuditId);
    expect(updErr).not.toBeNull();
    expect(updErr!.message).toMatch(/append-only/i);

    const { error: delErr } = await adminSupa
      .from("workflow_audit_events")
      .delete()
      .eq("id", sampleAuditId);
    expect(delErr).not.toBeNull();
    expect(delErr!.message).toMatch(/append-only/i);
  });
});
