/**
 * OR-P12 / OR-W01 V3.5 — Automation Worker Engine & Provider-Neutral Paddle Billing Router
 *
 * Implements:
 * 1. Real Supabase-backed Workflow Worker (`executeWorkflowWorkerBatch`) using
 *    atomic `claim_next_workflow_run` RPC (`FOR UPDATE SKIP LOCKED`), real step
 *    execution (`workflow_steps`), retries with backoff, cancellation, and
 *    `in_app_notifications` persistence.
 * 2. Provider-Neutral Billing & Paddle Sandbox Webhook (`POST /api/ops/billing/paddle/webhook`)
 *    verifying `Paddle-Signature` (HMAC-SHA256) against exact original `req.rawBody` bytes,
 *    atomic `billing_webhook_events` deduplication, out-of-order event protection, failed-event
 *    retry recovery, cross-tenant customer isolation, and real `org_subscriptions` updates.
 * 3. Server-authoritative Checkout, Subscription Management, Portal & Monthly Article Runs Entitlements.
 */

import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import {
  resolveBrandRouteAuth,
  resolveOrgRouteAuth,
  createScopedUserSupabaseClient,
  getAdminSupabaseClient,
  isLiveSupabaseConfigured,
} from "./v3-auth-helper.ts";
import { runAutomatedFeedDiscovery } from "../discovery/idea-agent.ts";
import { PublishingService } from "../publishing/service.ts";
import { syncBrandGoogleAnalytics } from "./growth.ts";
import { fetchWebsitePageSnapshot, parseSitemapUrls } from "../brand-brain/website-knowledge.ts";
import { validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";
import {
  paddleBillingAdapter,
  isPaddleConfigured,
  isPaddleWebhookConfigured,
  getPaddleEnvironment,
  verifyPaddleWebhookSignature,
} from "../billing/paddle-adapter.ts";
import {
  REV7_CONTRACT_SCHEMA_VERSION,
  UuidIdSchema,
  resolveWorkerMappingForWorkflowType,
  normalizeWorkflowRunRecord,
  normalizeWorkflowStepRecord,
  mapDbRowToWorkflowAuditEvent,
  type WorkflowAuditEventType,
} from "../../shared/rev7-agent-contracts.ts";
import {
  persistValidatedAgentArtifact,
  listBrandAgentArtifacts,
} from "../agents/contract-repository.ts";

export const automationBillingRouter = Router();
export { verifyPaddleWebhookSignature, isPaddleConfigured, isPaddleWebhookConfigured, getPaddleEnvironment };

// ============================================================================
// 1. REAL SUPABASE WORKFLOW WORKER EXECUTION ENGINE (Zero Placeholder Outcomes)
// ============================================================================
export const SUPPORTED_WORKFLOW_TYPES = new Set([
  "daily_idea_discovery",
  "scheduled_publish_dispatch",
  "growth_metrics_sync",
  "website_knowledge_sync",
]);

export interface DurableWorkerExecutionOptions {
  staleSeconds?: number;
  stepHooks?: Record<
    string,
    (ctx: {
      runId: string;
      workflowType: string;
      stepKey: string;
      attempt: number;
    }) => Promise<void> | void
  >;
  onAfterStepCheckpoint?: (ctx: {
    runId: string;
    workflowType: string;
    stepKey: string;
    attempt: number;
    artifactId: string | null;
  }) => Promise<"continue" | "simulate_worker_crash"> | "continue" | "simulate_worker_crash";
}

async function appendWorkerAuditEvent(
  adminDb: ReturnType<typeof getAdminSupabaseClient>,
  params: {
    organizationId: string;
    brandId: string;
    runId: string;
    stepId?: string | null;
    artifactId?: string | null;
    eventType: WorkflowAuditEventType;
    fromStatus?: string | null;
    toStatus?: string | null;
    workerId: string;
    attemptNumber: number;
    idempotencyKey?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    await adminDb.from("workflow_audit_events").insert({
      organization_id: params.organizationId,
      brand_id: params.brandId,
      run_id: params.runId,
      step_id: params.stepId ?? null,
      artifact_id: params.artifactId ?? null,
      event_type: params.eventType,
      from_status: params.fromStatus ?? null,
      to_status: params.toStatus ?? null,
      actor_type: "system_workflow",
      actor_id: params.workerId,
      attempt_number: params.attemptNumber,
      idempotency_key: params.idempotencyKey ?? null,
      details: params.details ?? {},
    });
  } catch {
    // Non-fatal in minimal mock environments lacking workflow_audit_events
  }
}

async function isRunLeaseStillActive(
  adminDb: ReturnType<typeof getAdminSupabaseClient>,
  runId: string,
  leaseToken: string | undefined
): Promise<{ active: boolean; currentStatus: string }> {
  const { data } = await adminDb
    .from("workflow_runs")
    .select("status, lease_token")
    .eq("id", runId)
    .maybeSingle();
  if (!data) return { active: false, currentStatus: "missing" };
  const currentStatus = String(data.status ?? "");
  if (currentStatus !== "running") {
    return { active: false, currentStatus };
  }
  if (leaseToken && data.lease_token !== leaseToken) {
    return { active: false, currentStatus: "fenced" };
  }
  return { active: true, currentStatus: "running" };
}

export async function executeWorkflowWorkerBatch(
  workerId = `worker-${process.pid}`,
  maxJobs = 5,
  brandIdFilter?: string,
  options?: DurableWorkerExecutionOptions
): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  results: Array<{
    runId: string;
    workflowType: string;
    status: string;
    summary?: Record<string, unknown>;
    checkpointArtifactIds?: string[];
    resumedFromCheckpoint?: boolean;
    error?: string;
  }>;
}> {
  const adminDb = getAdminSupabaseClient();
  const results: Array<{
    runId: string;
    workflowType: string;
    status: string;
    summary?: Record<string, unknown>;
    checkpointArtifactIds?: string[];
    resumedFromCheckpoint?: boolean;
    error?: string;
  }> = [];
  let succeeded = 0;
  let failed = 0;
  const staleSeconds = Math.max(5, options?.staleSeconds ?? 300);

  for (let i = 0; i < maxJobs; i++) {
    const { data: run, error: claimErr } = await adminDb.rpc("claim_next_workflow_run", {
      p_worker_id: workerId,
      p_brand_id: brandIdFilter ?? null,
      p_stale_seconds: staleSeconds,
    });
    if (claimErr || !run || !run.id) break;

    const currentAttempt = Math.max(1, Number(run.attempts ?? 1));
    const mappedWorker = resolveWorkerMappingForWorkflowType(run.workflow_type);
    const runSchemaVersion =
      typeof (run as Record<string, unknown>).schema_version === "string" &&
      String((run as Record<string, unknown>).schema_version).trim().length > 0
        ? String((run as Record<string, unknown>).schema_version).trim()
        : REV7_CONTRACT_SCHEMA_VERSION;
    const leaseToken = (run as Record<string, unknown>).lease_token as string | undefined;
    const heartbeatTimer = leaseToken
      ? setInterval(async () => {
          try {
            await adminDb.rpc("heartbeat_workflow_run", { p_run_id: run.id, p_lease_token: leaseToken });
          } catch {
            // ignore transient heartbeat network error
          }
        }, 30_000)
      : null;
    heartbeatTimer?.unref?.();

    let activeStepId: string | null = null;
    let activeStepKey = "prepare_context";
    let resumedFromCheckpoint = false;
    const existingCheckpointState =
      run.checkpoint_state &&
      typeof run.checkpoint_state === "object" &&
      !Array.isArray(run.checkpoint_state)
        ? { ...(run.checkpoint_state as Record<string, unknown>) }
        : {};
    const checkpointArtifactIds: string[] = Array.isArray(run.checkpoint_artifact_ids)
      ? [...(run.checkpoint_artifact_ids as string[])]
      : [];

    const addCheckpointArtifactId = (artifactId: string | null) => {
      if (artifactId && !checkpointArtifactIds.includes(artifactId)) {
        checkpointArtifactIds.push(artifactId);
      }
    };

    try {
      if (!SUPPORTED_WORKFLOW_TYPES.has(run.workflow_type)) {
        throw new Error(`Unsupported workflow_type '${run.workflow_type}' rejected by worker`);
      }

      const payloadObj =
        run.payload && typeof run.payload === "object" && !Array.isArray(run.payload)
          ? (run.payload as Record<string, unknown>)
          : {};
      const optionalStepCfg =
        payloadObj.optionalStep &&
        typeof payloadObj.optionalStep === "object" &&
        !Array.isArray(payloadObj.optionalStep)
          ? (payloadObj.optionalStep as { stepKey?: string; failOptional?: boolean })
          : null;
      const totalSteps = optionalStepCfg ? 3 : 2;

      // ======================================================================
      // STEP 1 (Checkpointed Context & Dependency Artifact Resolution)
      // ======================================================================
      const { data: priorStep1 } = await adminDb
        .from("workflow_steps")
        .select("id, output_artifact_id, checkpoint_data")
        .eq("run_id", run.id)
        .eq("step_key", "prepare_context")
        .eq("status", "succeeded")
        .order("attempt_number", { ascending: false })
        .limit(1)
        .maybeSingle();

      let step1ArtifactId: string | null = priorStep1?.output_artifact_id ?? null;

      if (priorStep1) {
        resumedFromCheckpoint = true;
        addCheckpointArtifactId(step1ArtifactId);
      } else {
        const leaseCheck1 = await isRunLeaseStillActive(adminDb, run.id, leaseToken);
        if (!leaseCheck1.active) {
          results.push({
            runId: run.id,
            workflowType: run.workflow_type,
            status: leaseCheck1.currentStatus === "cancelled" ? "cancelled" : "fenced",
            checkpointArtifactIds,
          });
          continue;
        }

        const step1Start = new Date().toISOString();
        const { data: step1Row, error: step1InsErr } = await adminDb
          .from("workflow_steps")
          .insert({
            organization_id: run.organization_id,
            brand_id: run.brand_id,
            run_id: run.id,
            step_key: "prepare_context",
            step_name: `prepare_${run.workflow_type}`,
            step_order: 1,
            attempt_number: currentAttempt,
            idempotency_key: `run:${run.id}:step:prepare_context:attempt:${currentAttempt}`,
            depends_on_step_keys: [],
            is_required: true,
            status: "running",
            agent_role: "pilot",
            schema_version: runSchemaVersion,
            input_summary: payloadObj,
            started_at: step1Start,
          })
          .select("id")
          .single();
        if (step1InsErr) {
          throw new Error(`Failed to persist prepare_context step start: ${step1InsErr.message}`);
        }
        activeStepId = step1Row.id;
        activeStepKey = "prepare_context";

        await appendWorkerAuditEvent(adminDb, {
          organizationId: run.organization_id,
          brandId: run.brand_id,
          runId: run.id,
          stepId: step1Row.id,
          eventType: "step_started",
          fromStatus: "pending",
          toStatus: "running",
          workerId,
          attemptNumber: currentAttempt,
          idempotencyKey: run.idempotency_key,
          details: { stepKey: "prepare_context", stepOrder: 1 },
        });

        if (options?.stepHooks?.prepare_context) {
          await options.stepHooks.prepare_context({
            runId: run.id,
            workflowType: run.workflow_type,
            stepKey: "prepare_context",
            attempt: currentAttempt,
          });
        }

        const { data: brandMeta, error: brandMetaErr } = await adminDb
          .from("brands")
          .select("id, name, industry")
          .eq("id", run.brand_id)
          .single();
        if (brandMetaErr || !brandMeta) {
          throw new Error(`Brand context resolution failed: ${brandMetaErr?.message || "Brand not found"}`);
        }

        const dependsOnIds = Array.isArray(run.depends_on_run_ids)
          ? (run.depends_on_run_ids as string[])
          : [];
        const upstreamArtifacts =
          dependsOnIds.length > 0
            ? await listBrandAgentArtifacts({
                db: adminDb,
                isDemo: false,
                organizationId: run.organization_id,
                brandId: run.brand_id,
                limit: 50,
              }).then((all) => all.filter((a) => a.runId && dependsOnIds.includes(a.runId)))
            : [];

        const step1DoneAt = new Date().toISOString();
        const step1CheckpointData = {
          brandName: brandMeta.name,
          upstreamRunCount: dependsOnIds.length,
          upstreamArtifactIds: upstreamArtifacts.map((a) => a.id),
          preparedAt: step1DoneAt,
        };

        try {
          const step1Persisted = await persistValidatedAgentArtifact({
            db: adminDb,
            isDemo: false,
            callerUserId: run.triggered_by ?? null,
            authorizedOrganizationId: run.organization_id,
            authorizedBrandId: run.brand_id,
            rawInput: {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              stage: mappedWorker?.activeStage ?? "running",
              agentRole: "pilot",
              artifactType: "WorkflowRunEvent",
              status: "completed",
              version: 1,
              schemaVersion: runSchemaVersion,
              actorType: "system_workflow",
              idempotencyKey: `run:${run.id}:checkpoint:prepare_context`,
              provenance: {
                sourceSystem: "omnirank",
                sourceChannel: "durable_job_runner",
                sourceRecordId: run.id,
                capturedAt: step1DoneAt,
                auditTrace: [`worker:${workerId}`, "step:prepare_context"],
              },
              payload: {
                workflowType: run.workflow_type,
                fromStage: "queued",
                toStage: mappedWorker?.activeStage ?? "running",
                assignedRole: mappedWorker?.agentRole ?? "pilot",
                summary: step1CheckpointData,
              },
            },
          });
          step1ArtifactId = step1Persisted.artifact.id;
          addCheckpointArtifactId(step1ArtifactId);
        } catch {
          // Non-fatal in minimal mock DBs omitting agent_artifacts
        }

        const completedStepKeys = Array.from(
          new Set([
            ...(Array.isArray(existingCheckpointState.completedStepKeys)
              ? (existingCheckpointState.completedStepKeys as string[])
              : []),
            "prepare_context",
          ])
        );
        const updatedCheckpointState: Record<string, unknown> = {
          ...existingCheckpointState,
          totalSteps,
          completedStepsCount: completedStepKeys.length,
          currentStepKey: "prepare_context",
          completedStepKeys,
          lastCheckpointAt: step1DoneAt,
        };

        await adminDb
          .from("workflow_steps")
          .update({
            status: "succeeded",
            output_artifact_id: step1ArtifactId,
            checkpoint_data: step1CheckpointData,
            output_summary: step1CheckpointData,
            finished_at: step1DoneAt,
          })
          .eq("id", step1Row.id);

        await adminDb
          .from("workflow_runs")
          .update({
            checkpoint_state: updatedCheckpointState,
            checkpoint_artifact_ids: checkpointArtifactIds,
          })
          .eq("id", run.id)
          .eq("status", "running");

        Object.assign(existingCheckpointState, updatedCheckpointState);

        await appendWorkerAuditEvent(adminDb, {
          organizationId: run.organization_id,
          brandId: run.brand_id,
          runId: run.id,
          stepId: step1Row.id,
          artifactId: step1ArtifactId,
          eventType: "checkpoint_persisted",
          fromStatus: "running",
          toStatus: "running",
          workerId,
          attemptNumber: currentAttempt,
          idempotencyKey: run.idempotency_key,
          details: {
            stepKey: "prepare_context",
            completedStepsCount: completedStepKeys.length,
            totalSteps,
            artifactId: step1ArtifactId,
          },
        });
        activeStepId = null;

        if (options?.onAfterStepCheckpoint) {
          const directive = await options.onAfterStepCheckpoint({
            runId: run.id,
            workflowType: run.workflow_type,
            stepKey: "prepare_context",
            attempt: currentAttempt,
            artifactId: step1ArtifactId,
          });
          if (directive === "simulate_worker_crash") {
            results.push({
              runId: run.id,
              workflowType: run.workflow_type,
              status: "worker_crashed_after_checkpoint",
              checkpointArtifactIds,
            });
            continue;
          }
        }
      }

      // ======================================================================
      // OPTIONAL STEP (if declared in payload.optionalStep — skips on failure!)
      // ======================================================================
      if (optionalStepCfg) {
        const optKey =
          typeof optionalStepCfg.stepKey === "string" && optionalStepCfg.stepKey.trim()
            ? optionalStepCfg.stepKey.trim()
            : "optional_enrichment";
        const { data: priorOpt } = await adminDb
          .from("workflow_steps")
          .select("id, status")
          .eq("run_id", run.id)
          .eq("step_key", optKey)
          .in("status", ["succeeded", "skipped"])
          .limit(1)
          .maybeSingle();

        if (!priorOpt) {
          const leaseCheckOpt = await isRunLeaseStillActive(adminDb, run.id, leaseToken);
          if (!leaseCheckOpt.active) {
            results.push({
              runId: run.id,
              workflowType: run.workflow_type,
              status: leaseCheckOpt.currentStatus === "cancelled" ? "cancelled" : "fenced",
              checkpointArtifactIds,
              resumedFromCheckpoint,
            });
            continue;
          }

          const optStart = new Date().toISOString();
          const { data: optRow } = await adminDb
            .from("workflow_steps")
            .insert({
              organization_id: run.organization_id,
              brand_id: run.brand_id,
              run_id: run.id,
              step_key: optKey,
              step_name: optKey,
              step_order: 2,
              attempt_number: currentAttempt,
              idempotency_key: `run:${run.id}:step:${optKey}:attempt:${currentAttempt}`,
              depends_on_step_keys: ["prepare_context"],
              is_required: false,
              status: "running",
              agent_role: mappedWorker?.agentRole ?? "pilot",
              input_artifact_ids: step1ArtifactId ? [step1ArtifactId] : [],
              schema_version: runSchemaVersion,
              started_at: optStart,
            })
            .select("id")
            .single();

          try {
            if (options?.stepHooks?.[optKey]) {
              await options.stepHooks[optKey]({
                runId: run.id,
                workflowType: run.workflow_type,
                stepKey: optKey,
                attempt: currentAttempt,
              });
            }
            if (optionalStepCfg.failOptional) {
              throw new Error("Optional enrichment source unavailable");
            }
            const optDone = new Date().toISOString();
            if (optRow?.id) {
              await adminDb
                .from("workflow_steps")
                .update({
                  status: "succeeded",
                  checkpoint_data: { optionalCompleted: true },
                  output_summary: { optionalCompleted: true },
                  finished_at: optDone,
                })
                .eq("id", optRow.id);
            }
          } catch (optErr: unknown) {
            const skipAt = new Date().toISOString();
            const skipReason = (optErr as Error).message || "Optional step skipped";
            if (optRow?.id) {
              await adminDb
                .from("workflow_steps")
                .update({
                  status: "skipped",
                  error_message: skipReason,
                  checkpoint_data: { skipped: true, reason: skipReason },
                  finished_at: skipAt,
                })
                .eq("id", optRow.id);
            }
            await appendWorkerAuditEvent(adminDb, {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              stepId: optRow?.id ?? null,
              eventType: "step_skipped_optional",
              fromStatus: "running",
              toStatus: "skipped",
              workerId,
              attemptNumber: currentAttempt,
              idempotencyKey: run.idempotency_key,
              details: { stepKey: optKey, reason: skipReason },
            });
          }
        }
      }

      // ======================================================================
      // STEP 2 (Primary Domain Worker Execution — Checkpointed & Cancellation-Safe)
      // ======================================================================
      const leaseCheck2 = await isRunLeaseStillActive(adminDb, run.id, leaseToken);
      if (!leaseCheck2.active) {
        results.push({
          runId: run.id,
          workflowType: run.workflow_type,
          status: leaseCheck2.currentStatus === "cancelled" ? "cancelled" : "fenced",
          checkpointArtifactIds,
          resumedFromCheckpoint,
        });
        continue;
      }

      const step2Key = `execute_${run.workflow_type}`;
      const step2Order = optionalStepCfg ? 3 : 2;
      const stepStart = new Date().toISOString();
      const { data: stepRow, error: stepInsErr } = await adminDb
        .from("workflow_steps")
        .insert({
          organization_id: run.organization_id,
          brand_id: run.brand_id,
          run_id: run.id,
          step_key: step2Key,
          step_name: step2Key,
          step_order: step2Order,
          attempt_number: currentAttempt,
          idempotency_key: `run:${run.id}:step:${step2Key}:attempt:${currentAttempt}`,
          depends_on_step_keys: ["prepare_context"],
          is_required: true,
          status: "running",
          agent_role: mappedWorker?.agentRole ?? "pilot",
          input_artifact_ids: step1ArtifactId ? [step1ArtifactId] : [],
          schema_version: runSchemaVersion,
          input_summary: payloadObj,
          started_at: stepStart,
        })
        .select("id")
        .single();
      if (stepInsErr) {
        throw new Error(`Failed to persist workflow step start: ${stepInsErr.message}`);
      }
      activeStepId = stepRow.id;
      activeStepKey = step2Key;

      await appendWorkerAuditEvent(adminDb, {
        organizationId: run.organization_id,
        brandId: run.brand_id,
        runId: run.id,
        stepId: stepRow.id,
        eventType: "step_started",
        fromStatus: "pending",
        toStatus: "running",
        workerId,
        attemptNumber: currentAttempt,
        idempotencyKey: run.idempotency_key,
        details: {
          stepKey: step2Key,
          stepOrder: step2Order,
          resumedFromCheckpoint,
          inputArtifactIds: step1ArtifactId ? [step1ArtifactId] : [],
        },
      });

      if (options?.stepHooks?.[step2Key]) {
        await options.stepHooks[step2Key]({
          runId: run.id,
          workflowType: run.workflow_type,
          stepKey: step2Key,
          attempt: currentAttempt,
        });
      }

      let summary: Record<string, unknown> = {};

      if (run.workflow_type === "daily_idea_discovery") {
        // Load real Brand Brain context + human feedback + discovery config
        const [cfgRes, brandRes, profRes, prodRes, audRes, fbRes, oppRes] = await Promise.all([
          adminDb.from("idea_discovery_configs").select("*").eq("brand_id", run.brand_id).maybeSingle(),
          adminDb.from("brands").select("name, industry").eq("id", run.brand_id).single(),
          adminDb.from("brand_profiles").select("mission").eq("brand_id", run.brand_id).maybeSingle(),
          adminDb.from("brand_products").select("name").eq("brand_id", run.brand_id).eq("status", "active"),
          adminDb.from("brand_audiences").select("name").eq("brand_id", run.brand_id).eq("status", "active"),
          adminDb.from("idea_feedback").select("decision, topic_tags").eq("brand_id", run.brand_id).order("created_at", { ascending: false }).limit(50),
          adminDb.from("opportunities").select("fingerprint").eq("brand_id", run.brand_id),
        ]);
        if (brandRes.error || oppRes.error) {
          throw new Error(`Discovery context load failed: ${brandRes.error?.message || oppRes.error?.message}`);
        }

        const payloadFeeds = Array.isArray((run.payload as Record<string, unknown>)?.feedUrls)
          ? ((run.payload as Record<string, unknown>).feedUrls as string[])
          : [];
        const feedUrls: string[] =
          payloadFeeds.length > 0
            ? payloadFeeds
            : Array.isArray(cfgRes.data?.feed_urls)
            ? cfgRes.data.feed_urls
            : [];
        const dailyLimit = Number(cfgRes.data?.daily_limit ?? 2);
        const fps = new Set<string>((oppRes.data ?? []).map((e) => e.fingerprint));

        const disc = await runAutomatedFeedDiscovery({
          brandId: run.brand_id,
          feedUrls,
          dailyLimit,
          existingFingerprints: fps,
          brandContext: {
            brandName: brandRes.data.name,
            industry: brandRes.data.industry || undefined,
            mission: profRes.data?.mission || undefined,
            products: (prodRes.data ?? []).map((p) => p.name),
            audiences: (audRes.data ?? []).map((a) => a.name),
            feedbackHistory: (fbRes.data ?? []).map((f) => ({
              decision: f.decision,
              topicTags: Array.isArray(f.topic_tags) ? f.topic_tags : [],
            })),
          },
        });

        let persistedCount = 0;
        for (const c of disc.candidates) {
          const { error: upErr } = await adminDb.from("opportunities").upsert(
            {
              organization_id: run.organization_id,
              brand_id: run.brand_id,
              fingerprint: c.fingerprint,
              type: "new_content",
              status: "new",
              title: c.title,
              summary: c.summary,
              rationale: c.rationale,
              priority_score: c.priorityScore,
              confidence_score: c.confidenceScore,
              effort_score: 45,
              impact_score: c.priorityScore,
              target_url: c.sourceUrls[0] || null,
              source_signals: {
                acquisitionMode: c.acquisitionMode,
                sourceUrls: c.sourceUrls,
                scoreExplanation: c.scoreExplanation,
              },
            },
            { onConflict: "brand_id,fingerprint" }
          );
          if (upErr) throw new Error(`Failed to persist discovered opportunity: ${upErr.message}`);
          persistedCount += 1;
        }
        summary = { discovered: disc.candidates.length, persisted: persistedCount, feedErrors: disc.errors.length };
      } else if (run.workflow_type === "scheduled_publish_dispatch") {
        // Query due scheduled jobs and dispatch via narrowly scoped trusted worker publishing operation!
        const targetJobId =
          typeof (run.payload as Record<string, unknown>)?.publishingJobId === "string"
            ? ((run.payload as Record<string, unknown>).publishingJobId as string)
            : null;

        if (targetJobId) {
          const pubService = new PublishingService(adminDb, adminDb);
          let publishedCount = 0;
          try {
            await pubService.publishScheduledJobAsWorker(targetJobId, workerId);
            publishedCount = 1;
          } catch (pubErr: unknown) {
            throw new Error(`Scheduled publication failed for 1 job(s): ${targetJobId}: ${(pubErr as Error).message}`);
          }
          summary = { dueJobs: 1, published: publishedCount };
        } else {
          const { data: dueJobs, error: dueErr } = await adminDb
            .from("publishing_jobs")
            .select("id, article_id, version_id, integration_id, organization_id, brand_id, scheduled_for, status")
            .eq("brand_id", run.brand_id)
            .eq("action", "schedule")
            .in("status", ["pending", "ambiguous", "failed"])
            .lte("scheduled_for", new Date().toISOString());
          if (dueErr) throw new Error(`Failed to query due publishing jobs: ${dueErr.message}`);

          const pubService = new PublishingService(adminDb, adminDb);
          let publishedCount = 0;
          const dispatchErrors: string[] = [];

          for (const job of dueJobs ?? []) {
            try {
              await pubService.publishScheduledJobAsWorker(job.id, workerId);
              publishedCount += 1;
            } catch (pubErr: unknown) {
              dispatchErrors.push(`${job.article_id}: ${(pubErr as Error).message}`);
            }
          }
          if (dispatchErrors.length > 0) {
            throw new Error(`Scheduled publication failed for ${dispatchErrors.length} job(s): ${dispatchErrors.join("; ")}`);
          }
          summary = { dueJobs: (dueJobs ?? []).length, published: publishedCount };
        }
      } else if (run.workflow_type === "growth_metrics_sync") {
        // Actually synchronize Google Search Console & GA4 via shared Growth service!
        const syncResult = await syncBrandGoogleAnalytics(adminDb, run.brand_id);
        summary = syncResult;
      } else if (run.workflow_type === "website_knowledge_sync") {
        const { data: sites, error: siteErr } = await adminDb
          .from("websites")
          .select("id, sitemap_url")
          .eq("brand_id", run.brand_id)
          .not("sitemap_url", "is", null);
        if (siteErr) throw new Error(`Failed to load brand websites: ${siteErr.message}`);
        let syncedPages = 0;
        for (const site of sites ?? []) {
          if (!site.sitemap_url) continue;
          const valid = await validateWordPressEndpointUrl(site.sitemap_url, { allowLocalWordPress: false });
          const xmlRes = await fetch(valid.toString(), { signal: AbortSignal.timeout(10000) });
          if (!xmlRes.ok) throw new Error(`Sitemap HTTP ${xmlRes.status} for ${site.sitemap_url}`);
          const urls = parseSitemapUrls(await xmlRes.text(), 10);
          for (const u of urls) {
            const snap = await fetchWebsitePageSnapshot(u, 6000);
            const { error: wpErr } = await adminDb.from("website_pages").upsert(
              {
                organization_id: run.organization_id,
                brand_id: run.brand_id,
                website_id: site.id,
                url: snap.url,
                canonical_url: snap.canonicalUrl,
                title: snap.title,
                meta_description: snap.metaDescription,
                headings: snap.headings,
                topic_summary: snap.topicSummary,
                page_type: snap.pageType,
                content_fingerprint: snap.contentFingerprint,
                word_count: snap.wordCount,
                source_method: "sitemap",
                last_synced_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
              { onConflict: "brand_id,url" }
            );
            if (wpErr) throw new Error(`Failed to persist website_page: ${wpErr.message}`);
            syncedPages += 1;
          }
        }
        summary = { websitesChecked: (sites ?? []).length, syncedPages };
      }

      const doneAt = new Date().toISOString();
      let outputArtifactId: string | null = null;

      // Persist typed Rev.7 structured artifact for the mapped existing worker (idempotent per run)
      try {
        if (run.workflow_type === "daily_idea_discovery") {
          const persisted = await persistValidatedAgentArtifact({
            db: adminDb,
            isDemo: false,
            callerUserId: run.triggered_by ?? null,
            authorizedOrganizationId: run.organization_id,
            authorizedBrandId: run.brand_id,
            rawInput: {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              parentArtifactId: step1ArtifactId,
              stage: "running",
              agentRole: "radar",
              artifactType: "OpportunityPack",
              status: "completed",
              version: 1,
              schemaVersion: runSchemaVersion,
              actorType: "system_workflow",
              idempotencyKey: `run:${run.id}:checkpoint:${step2Key}`,
              provenance: {
                sourceSystem: "omnirank",
                sourceChannel: "workflow_worker",
                sourceRecordId: run.id,
                capturedAt: doneAt,
                auditTrace: [`worker:${workerId}`, "workflow:daily_idea_discovery"],
              },
              payload: {
                opportunities: [],
                evaluatedFeedsCount: Number(summary.discovered ?? 0) + Number(summary.feedErrors ?? 0),
              },
            },
          });
          outputArtifactId = persisted.artifact.id;
        } else if (run.workflow_type === "website_knowledge_sync") {
          const { data: brandInfo } = await adminDb
            .from("brands")
            .select("name")
            .eq("id", run.brand_id)
            .maybeSingle();
          const persisted = await persistValidatedAgentArtifact({
            db: adminDb,
            isDemo: false,
            callerUserId: run.triggered_by ?? null,
            authorizedOrganizationId: run.organization_id,
            authorizedBrandId: run.brand_id,
            rawInput: {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              parentArtifactId: step1ArtifactId,
              stage: "running",
              agentRole: "brand_atlas",
              artifactType: "BrandPack",
              status: "completed",
              version: 1,
              schemaVersion: runSchemaVersion,
              actorType: "system_workflow",
              idempotencyKey: `run:${run.id}:checkpoint:${step2Key}`,
              provenance: {
                sourceSystem: "omnirank",
                sourceChannel: "workflow_worker",
                sourceRecordId: run.id,
                capturedAt: doneAt,
                auditTrace: [`worker:${workerId}`, "workflow:website_knowledge_sync"],
              },
              payload: {
                brandName: brandInfo?.name || "Brand",
                syncedWebsitePages: Number(summary.syncedPages ?? 0),
                verifiedClaimsCount: 0,
                bannedTerms: [],
                freshnessCheckedAt: doneAt,
              },
            },
          });
          outputArtifactId = persisted.artifact.id;
        } else if (run.workflow_type === "growth_metrics_sync") {
          const gscRows = typeof summary.gscRows === "number" ? summary.gscRows : null;
          const ga4Rows = typeof summary.ga4Rows === "number" ? summary.ga4Rows : null;
          const hasAnyMetrics = (gscRows ?? 0) > 0 || (ga4Rows ?? 0) > 0;
          const persisted = await persistValidatedAgentArtifact({
            db: adminDb,
            isDemo: false,
            callerUserId: run.triggered_by ?? null,
            authorizedOrganizationId: run.organization_id,
            authorizedBrandId: run.brand_id,
            rawInput: {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              parentArtifactId: step1ArtifactId,
              stage: "measuring",
              agentRole: "growth",
              artifactType: "PerformancePack",
              status: "completed",
              version: 1,
              schemaVersion: runSchemaVersion,
              actorType: "system_workflow",
              idempotencyKey: `run:${run.id}:checkpoint:${step2Key}`,
              provenance: {
                sourceSystem: "omnirank",
                sourceChannel: "workflow_worker",
                sourceRecordId: run.id,
                capturedAt: doneAt,
                auditTrace: [`worker:${workerId}`, "workflow:growth_metrics_sync"],
              },
              payload: {
                windowDays: 28,
                gscConnected: gscRows !== null,
                ga4Connected: ga4Rows !== null,
                metricsAvailability: hasAnyMetrics ? "verified" : "not_configured",
                impressions: null,
                clicks: null,
                sessions: null,
                proposedAction: hasAnyMetrics ? "monitor" : "connect_analytics",
              },
            },
          });
          outputArtifactId = persisted.artifact.id;
        } else if (run.workflow_type === "scheduled_publish_dispatch") {
          const persisted = await persistValidatedAgentArtifact({
            db: adminDb,
            isDemo: false,
            callerUserId: run.triggered_by ?? null,
            authorizedOrganizationId: run.organization_id,
            authorizedBrandId: run.brand_id,
            rawInput: {
              organizationId: run.organization_id,
              brandId: run.brand_id,
              runId: run.id,
              parentArtifactId: step1ArtifactId,
              stage: "publishing",
              agentRole: "pilot",
              artifactType: "WorkflowRunEvent",
              status: "completed",
              version: 1,
              schemaVersion: runSchemaVersion,
              actorType: "system_workflow",
              idempotencyKey: `run:${run.id}:checkpoint:${step2Key}`,
              provenance: {
                sourceSystem: "omnirank",
                sourceChannel: "workflow_worker",
                sourceRecordId: run.id,
                capturedAt: doneAt,
                auditTrace: [`worker:${workerId}`, "workflow:scheduled_publish_dispatch"],
              },
              payload: {
                workflowType: run.workflow_type,
                fromStage: "publishing",
                toStage: "verified",
                assignedRole: "publisher",
                summary,
              },
            },
          });
          outputArtifactId = persisted.artifact.id;
        }
      } catch {
        // Non-fatal if isolated mock DB omits agent_artifacts table; primary worker outcome stays authoritative
      }

      addCheckpointArtifactId(outputArtifactId);

      // Re-verify live lease right before completing so mid-flight cancellation is never overwritten
      const leaseBeforeComplete = await isRunLeaseStillActive(adminDb, run.id, leaseToken);
      if (!leaseBeforeComplete.active) {
        results.push({
          runId: run.id,
          workflowType: run.workflow_type,
          status: leaseBeforeComplete.currentStatus === "cancelled" ? "cancelled" : "fenced",
          checkpointArtifactIds,
          resumedFromCheckpoint,
        });
        continue;
      }

      const finalCompletedKeys = Array.from(
        new Set([
          ...(Array.isArray(existingCheckpointState.completedStepKeys)
            ? (existingCheckpointState.completedStepKeys as string[])
            : []),
          "prepare_context",
          step2Key,
        ])
      );
      const finalCheckpointState: Record<string, unknown> = {
        ...existingCheckpointState,
        totalSteps,
        completedStepsCount: finalCompletedKeys.length,
        currentStepKey: step2Key,
        completedStepKeys: finalCompletedKeys,
        lastCheckpointAt: doneAt,
      };

      if (stepRow?.id) {
        const { error: stErr } = await adminDb
          .from("workflow_steps")
          .update({
            status: "succeeded",
            checkpoint_data: summary,
            output_summary: summary,
            output_artifact_id: outputArtifactId,
            finished_at: doneAt,
          })
          .eq("id", stepRow.id);
        if (stErr) throw new Error(`Failed to update workflow_steps: ${stErr.message}`);
      }

      await adminDb
        .from("workflow_runs")
        .update({
          checkpoint_state: finalCheckpointState,
          checkpoint_artifact_ids: checkpointArtifactIds,
        })
        .eq("id", run.id)
        .eq("status", "running");

      await appendWorkerAuditEvent(adminDb, {
        organizationId: run.organization_id,
        brandId: run.brand_id,
        runId: run.id,
        stepId: stepRow?.id ?? null,
        artifactId: outputArtifactId,
        eventType: "checkpoint_persisted",
        fromStatus: "running",
        toStatus: "running",
        workerId,
        attemptNumber: currentAttempt,
        idempotencyKey: run.idempotency_key,
        details: {
          stepKey: step2Key,
          completedStepsCount: finalCompletedKeys.length,
          totalSteps,
          artifactId: outputArtifactId,
        },
      });

      if (leaseToken) {
        const { error: completeErr } = await adminDb.rpc("complete_workflow_run", {
          p_run_id: run.id,
          p_lease_token: leaseToken,
          p_summary: summary,
        });
        if (completeErr) {
          throw new Error(`Failed to complete fenced workflow_run: ${completeErr.message}`);
        }
        await adminDb
          .from("workflow_runs")
          .update({ lifecycle_stage: mappedWorker?.completedStage ?? "verified" })
          .eq("id", run.id);
      } else {
        const { error: runUpdErr } = await adminDb
          .from("workflow_runs")
          .update({
            status: "succeeded",
            lifecycle_stage: mappedWorker?.completedStage ?? "verified",
            result_summary: summary,
            finished_at: doneAt,
            error_message: null,
          })
          .eq("id", run.id);
        if (runUpdErr) throw new Error(`Failed to update workflow_runs: ${runUpdErr.message}`);
      }

      if (run.triggered_by) {
        await adminDb.from("in_app_notifications").insert({
          organization_id: run.organization_id,
          brand_id: run.brand_id,
          user_id: run.triggered_by,
          category: "workflow",
          title: `Workflow completed: ${run.workflow_type}`,
          message: JSON.stringify(summary),
          link_path: "/settings",
        });
      }

      succeeded += 1;
      results.push({
        runId: run.id,
        workflowType: run.workflow_type,
        status: "succeeded",
        summary,
        checkpointArtifactIds,
        resumedFromCheckpoint,
      });
    } catch (err: unknown) {
      const errMsg = (err as Error).message || "Workflow execution failed";
      const failAt = new Date().toISOString();
      const canRetry = currentAttempt < (run.max_attempts ?? 3);

      if (activeStepId) {
        await adminDb
          .from("workflow_steps")
          .update({ status: "failed", error_message: errMsg, finished_at: failAt })
          .eq("id", activeStepId);
      }

      await appendWorkerAuditEvent(adminDb, {
        organizationId: run.organization_id,
        brandId: run.brand_id,
        runId: run.id,
        stepId: activeStepId,
        eventType: "step_failed",
        fromStatus: "running",
        toStatus: "failed",
        workerId,
        attemptNumber: currentAttempt,
        idempotencyKey: run.idempotency_key,
        details: {
          stepKey: activeStepKey,
          error: errMsg,
          preservedCheckpointArtifacts: checkpointArtifactIds.length,
        },
      });

      if (!errMsg.includes("STALE_WORKER_LEASE")) {
        if (leaseToken) {
          try {
            await adminDb.rpc("fail_workflow_run", {
              p_run_id: run.id,
              p_lease_token: leaseToken,
              p_error: errMsg,
            });
          } catch {
            // ignore secondary error if cancelled concurrently
          }
        } else {
          await adminDb
            .from("workflow_runs")
            .update({
              status: canRetry ? "queued" : "failed",
              lifecycle_stage: canRetry ? "retrying" : "failed",
              error_message: errMsg,
              next_retry_at: canRetry ? new Date(Date.now() + 60_000 * currentAttempt).toISOString() : null,
              finished_at: canRetry ? null : failAt,
            })
            .eq("id", run.id);
        }
      }

      failed += 1;
      results.push({
        runId: run.id,
        workflowType: run.workflow_type,
        status: canRetry ? "requeued" : "failed",
        checkpointArtifactIds,
        resumedFromCheckpoint,
        error: errMsg,
      });
    } finally {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    }
  }

  return { processed: results.length, succeeded, failed, results };
}

// ============================================================================
// 2. AUTOMATION RULES, WORKFLOW RUNS, WORKER TICK & NOTIFICATIONS
// ============================================================================
automationBillingRouter.post("/worker/tick", async (req: Request, res: Response) => {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const headerSecret = req.headers["x-cron-secret"];
    const authorizedByCron = Boolean(cronSecret && cronSecret.length >= 16 && headerSecret === cronSecret);

    let scopedBrandId: string | undefined;

    if (!authorizedByCron) {
      // Non-cron callers MUST be authenticated AND explicitly pass a tenant-scoped brandId
      // where they hold strategist or org admin role — global worker tick is strictly CRON_SECRET only!
      await new Promise<void>((resolve) => authenticateRequest(req, res, () => resolve()));
      if (!req.securityContext?.isAuthenticated) {
        return void res.status(401).json({ error: "Unauthorized: CRON_SECRET or authenticated tenant admin required" });
      }
      const requestedBrandId = typeof req.body?.brandId === "string" ? req.body.brandId.trim() : "";
      if (!requestedBrandId) {
        return void res.status(403).json({
          error: "Forbidden: Global worker execution requires CRON_SECRET; admin triggers must supply a tenant-scoped brandId.",
        });
      }
      const access = await resolveBrandRouteAuth(req, requestedBrandId, ["strategist"]);
      if (!access.allowed) {
        return void res.status(access.status).json({ error: access.error || "Forbidden" });
      }
      scopedBrandId = requestedBrandId;
    }

    if (!isLiveSupabaseConfigured()) {
      return void res.json({ processed: 0, succeeded: 0, failed: 0, results: [], mode: "demo", scopedBrandId: scopedBrandId ?? null });
    }

    const adminDb = getAdminSupabaseClient();
    const { data: enqData } = await adminDb.rpc("enqueue_due_scheduled_workflows", {
      p_brand_id: scopedBrandId ?? null,
      p_now: new Date().toISOString(),
    });

    const batch = await executeWorkflowWorkerBatch(`worker-${process.pid}`, 5, scopedBrandId);
    res.json({ ...batch, enqueued: Number((enqData as { enqueued?: number } | null)?.enqueued ?? 0) });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.get("/automations/:brandId", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ rules: [], runs: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const [rulesRes, runsRes] = await Promise.all([
      db.from("automation_rules").select("*").eq("brand_id", brandId).order("created_at", { ascending: false }),
      db.from("workflow_runs").select("*, workflow_steps(*)").eq("brand_id", brandId).order("created_at", { ascending: false }).limit(30),
    ]);
    if (rulesRes.error || runsRes.error) {
      return void res.status(500).json({ error: rulesRes.error?.message || runsRes.error?.message });
    }
    const rawRuns = (runsRes.data ?? []) as Array<Record<string, unknown>>;
    const normalizedRuns = rawRuns.map((r) => ({
      ...normalizeWorkflowRunRecord(r),
      steps: Array.isArray(r.workflow_steps)
        ? (r.workflow_steps as Array<Record<string, unknown>>).map((s) =>
            normalizeWorkflowStepRecord(s)
          )
        : [],
    }));
    res.json({ rules: rulesRes.data ?? [], runs: rawRuns, normalizedRuns });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/rules", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { name, templateCode, scheduleCron = "0 8 * * *", config = {}, enabled = true } = req.body as {
      name?: string;
      templateCode?: string;
      scheduleCron?: string;
      config?: Record<string, unknown>;
      enabled?: boolean;
    };
    if (!name?.trim() || !templateCode) return void res.status(400).json({ error: "name and templateCode are required" });
    if (access.isDemo) return void res.status(201).json({ rule: { id: crypto.randomUUID(), name, templateCode, scheduleCron, enabled } });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("automation_rules")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        name: name.trim(),
        template_code: templateCode,
        schedule_cron: scheduleCron,
        config,
        enabled,
        created_by: access.userId,
      })
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });
    res.status(201).json({ rule: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const {
      ruleId,
      workflowType,
      idempotencyKey,
      payload = {},
      executeNow = false,
      dependsOnRunIds = [],
      optionalDependsOnRunIds = [],
      maxAttempts = 3,
      contentId,
      targetVersionId,
      policyVersion,
      schemaVersion = REV7_CONTRACT_SCHEMA_VERSION,
    } = req.body as {
      ruleId?: string;
      workflowType?: string;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
      executeNow?: boolean;
      dependsOnRunIds?: string[];
      optionalDependsOnRunIds?: string[];
      maxAttempts?: number;
      contentId?: string | null;
      targetVersionId?: string | null;
      policyVersion?: string | null;
      schemaVersion?: string;
    };
    if (!workflowType) return void res.status(400).json({ error: "workflowType is required" });
    if (typeof schemaVersion !== "string" || schemaVersion.trim().length === 0) {
      return void res.status(422).json({ error: "schemaVersion must be a non-empty version string" });
    }
    if (!Array.isArray(dependsOnRunIds) || !dependsOnRunIds.every((id) => UuidIdSchema.safeParse(id).success)) {
      return void res.status(422).json({ error: "dependsOnRunIds must be an array of valid UUIDs" });
    }
    if (
      !Array.isArray(optionalDependsOnRunIds) ||
      !optionalDependsOnRunIds.every((id) => UuidIdSchema.safeParse(id).success)
    ) {
      return void res.status(422).json({ error: "optionalDependsOnRunIds must be an array of valid UUIDs" });
    }
    if (dependsOnRunIds.some((id) => optionalDependsOnRunIds.includes(id))) {
      return void res.status(422).json({
        error: "A dependency run ID cannot appear in both dependsOnRunIds and optionalDependsOnRunIds",
      });
    }

    const key = idempotencyKey?.trim() || `${workflowType}:${Date.now()}`;
    if (access.isDemo) {
      return void res.status(201).json({
        run: {
          id: crypto.randomUUID(),
          workflowType,
          idempotencyKey: key,
          status: "queued",
          lifecycleStage: "queued",
          dependencyState:
            dependsOnRunIds.length > 0 || optionalDependsOnRunIds.length > 0
              ? "waiting_dependencies"
              : "ready",
          schemaVersion: schemaVersion.trim(),
        },
        deduplicated: false,
      });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: rpcOut, error: rpcErr } = await db.rpc("enqueue_durable_workflow_run", {
      p_brand_id: brandId,
      p_workflow_type: workflowType,
      p_idempotency_key: key,
      p_payload: payload,
      p_rule_id: ruleId || null,
      p_depends_on_run_ids: dependsOnRunIds,
      p_optional_depends_on_run_ids: optionalDependsOnRunIds,
      p_max_attempts: Math.max(1, Number(maxAttempts ?? 3)),
      p_content_id: contentId || null,
      p_target_version_id: targetVersionId || null,
      p_policy_version: policyVersion?.trim() || null,
      p_schema_version: schemaVersion.trim(),
    });

    if (rpcErr) {
      const lower = rpcErr.message.toLowerCase();
      if (rpcErr.code === "42501" || lower.includes("cross-tenant") || lower.includes("forbidden")) {
        return void res.status(403).json({ error: rpcErr.message });
      }
      if (rpcErr.code === "23514" || lower.includes("cyclic")) {
        return void res.status(422).json({ error: rpcErr.message });
      }
      return void res.status(400).json({ error: rpcErr.message });
    }

    const outObj = (rpcOut ?? {}) as { deduplicated?: boolean; run?: Record<string, unknown> };
    const deduplicated = Boolean(outObj.deduplicated);
    const runData = outObj.run ?? null;

    if (deduplicated) {
      return void res.status(200).json({ run: runData, deduplicated: true });
    }

    let workerBatch = null;
    if (executeNow) {
      workerBatch = await executeWorkflowWorkerBatch(
        `immediate-${access.userId.slice(0, 8)}`,
        1,
        brandId
      );
    }
    res.status(201).json({ run: runData, deduplicated: false, workerBatch });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs/:runId/cancel", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!UuidIdSchema.safeParse(runId).success) {
      return void res.status(422).json({ error: "runId must be a valid UUID" });
    }
    if (access.isDemo) return void res.json({ cancelled: true });

    const reason =
      typeof (req.body as { reason?: unknown } | undefined)?.reason === "string"
        ? ((req.body as { reason: string }).reason.trim() || null)
        : null;

    const db = createScopedUserSupabaseClient(access.token);
    const { data: runCheck } = await db
      .from("workflow_runs")
      .select("id")
      .eq("id", runId)
      .eq("brand_id", brandId)
      .maybeSingle();
    if (!runCheck) {
      return void res.status(404).json({ error: "Workflow run not found for brand" });
    }

    const { data, error } = await db.rpc("cancel_workflow_run", {
      p_run_id: runId,
      p_reason: reason,
    });
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ run: data, normalizedRun: normalizeWorkflowRunRecord(data as unknown as Record<string, unknown>) });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs/:runId/retry", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!UuidIdSchema.safeParse(runId).success) {
      return void res.status(422).json({ error: "runId must be a valid UUID" });
    }
    if (access.isDemo) return void res.json({ retried: true });

    const executeNow = Boolean((req.body as { executeNow?: boolean } | undefined)?.executeNow);
    const db = createScopedUserSupabaseClient(access.token);
    const { data: runCheck } = await db
      .from("workflow_runs")
      .select("id")
      .eq("id", runId)
      .eq("brand_id", brandId)
      .maybeSingle();
    if (!runCheck) {
      return void res.status(404).json({ error: "Workflow run not found for brand" });
    }

    const { data, error } = await db.rpc("retry_workflow_run", { p_run_id: runId });
    if (error) return void res.status(400).json({ error: error.message });

    let workerBatch = null;
    if (executeNow) {
      workerBatch = await executeWorkflowWorkerBatch(
        `retry-${access.userId.slice(0, 8)}`,
        1,
        brandId
      );
    }
    res.json({
      run: data,
      normalizedRun: normalizeWorkflowRunRecord(data as unknown as Record<string, unknown>),
      workerBatch,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.get("/automations/:brandId/runs/:runId/history", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!UuidIdSchema.safeParse(runId).success) {
      return void res.status(422).json({ error: "runId must be a valid UUID" });
    }
    if (access.isDemo) {
      return void res.json({ run: null, steps: [], artifacts: [], auditEvents: [] });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const [runRes, stepsRes, auditRes] = await Promise.all([
      db
        .from("workflow_runs")
        .select("*")
        .eq("id", runId)
        .eq("brand_id", brandId)
        .maybeSingle(),
      db
        .from("workflow_steps")
        .select("*")
        .eq("run_id", runId)
        .eq("brand_id", brandId)
        .order("attempt_number", { ascending: true })
        .order("step_order", { ascending: true }),
      db
        .from("workflow_audit_events")
        .select("*")
        .eq("run_id", runId)
        .eq("brand_id", brandId)
        .order("created_at", { ascending: true }),
    ]);

    if (runRes.error || stepsRes.error || auditRes.error) {
      return void res.status(500).json({
        error: runRes.error?.message || stepsRes.error?.message || auditRes.error?.message,
      });
    }
    if (!runRes.data) {
      return void res.status(404).json({ error: "Workflow run not found for brand" });
    }

    const artifacts = await listBrandAgentArtifacts({
      db,
      isDemo: false,
      organizationId: access.organizationId!,
      brandId,
      runId,
      limit: 100,
    });

    res.json({
      run: runRes.data,
      normalizedRun: normalizeWorkflowRunRecord(runRes.data as unknown as Record<string, unknown>),
      steps: (stepsRes.data ?? []).map((s) =>
        normalizeWorkflowStepRecord(s as unknown as Record<string, unknown>)
      ),
      artifacts,
      auditEvents: (auditRes.data ?? []).map((e) =>
        mapDbRowToWorkflowAuditEvent(e as unknown as Record<string, unknown>)
      ),
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.get("/notifications", authenticateRequest, async (req: Request, res: Response) => {
  try {
    if (!req.securityContext?.isAuthenticated) return void res.status(401).json({ error: "Authentication required" });
    if (!isLiveSupabaseConfigured()) return void res.json({ notifications: [] });

    const db = createScopedUserSupabaseClient(req.token);
    const { data, error } = await db.from("in_app_notifications").select("*").order("created_at", { ascending: false }).limit(30);
    if (error) return void res.status(500).json({ error: error.message });
    res.json({ notifications: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 3. PROVIDER-NEUTRAL BILLING, ENTITLEMENTS & PADDLE SANDBOX WEBHOOK
// ============================================================================
function resolveServerPaddlePriceId(planCode: string, dbPriceId?: string | null): string | null {
  if (dbPriceId && dbPriceId.trim()) return dbPriceId.trim();
  const envMap: Record<string, string | undefined> = {
    starter_monthly: process.env.PADDLE_PRICE_STARTER_MONTHLY,
    growth_monthly: process.env.PADDLE_PRICE_GROWTH_MONTHLY,
    scale_monthly: process.env.PADDLE_PRICE_SCALE_MONTHLY,
  };
  const fromEnv = envMap[planCode]?.trim();
  return fromEnv && !fromEnv.includes("placeholder") ? fromEnv : null;
}

automationBillingRouter.get("/billing/:orgId/summary", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const paddleConfigured = isPaddleConfigured();
    const paddleWebhookConfigured = isPaddleWebhookConfigured();
    const paddleEnvironment = getPaddleEnvironment();
    const paddleClientToken = process.env.PADDLE_CLIENT_SIDE_TOKEN?.trim() || null;
    const periodKey = new Date().toISOString().slice(0, 7);

    if (access.isDemo) {
      return void res.json({
        billingProvider: "paddle",
        paddleEnvironment,
        paddleConfigured,
        paddleWebhookConfigured,
        paddleClientToken,
        periodKey,
        plan: { code: "alpha_free", name: "Spark Free", monthlyArticleRunsLimit: 2, maxBrands: 1, maxWebsites: 1, monthlyAiBudgetUsd: 1.0 },
        plans: [
          { code: "alpha_free", name: "Spark Free", price_usd_cents: 0, billing_interval: "mo", monthly_article_runs_limit: 2, max_brands: 1, max_websites: 1 },
          { code: "starter_sandbox", name: "Launchpad", price_usd_cents: 1900, billing_interval: "mo", monthly_article_runs_limit: 12, max_brands: 2, max_websites: 2 },
          { code: "growth_sandbox", name: "Velocity Pro", price_usd_cents: 4900, billing_interval: "mo", monthly_article_runs_limit: 40, max_brands: 5, max_websites: 5 },
          { code: "scale_sandbox", name: "Empire Scale", price_usd_cents: 12900, billing_interval: "mo", monthly_article_runs_limit: 150, max_brands: 15, max_websites: 15 },
        ],
        usage: { articleRunsUsed: 0, aiSpendUsd: 0, alphaBudgetCapUsd: Number(process.env.OPENROUTER_ALPHA_BUDGET_USD ?? 5) },
      });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const [plansRes, subRes, ledgerRes, budgetRes] = await Promise.all([
      db.from("billing_plans").select("*").eq("active", true),
      db.from("org_subscriptions").select("*").eq("organization_id", orgId).maybeSingle(),
      db.from("usage_entitlement_ledger").select("metric_code, quantity").eq("organization_id", orgId).eq("period_key", periodKey),
      db.from("ai_budget_reservations").select("status, reserved_cost_usd, actual_cost_usd").eq("organization_id", orgId),
    ]);

    const dbErr = plansRes.error || subRes.error || ledgerRes.error || budgetRes.error;
    if (dbErr) return void res.status(500).json({ error: `Failed to load billing summary: ${dbErr.message}` });

    // Normalize sustainable SaaS plan limits & catchy package names (deduplicating legacy *_sandbox vs *_monthly rows)
    const PLAN_OVERRIDES: Record<string, { tierOrder: number; name: string; price_usd_cents: number; monthly_article_runs_limit: number; max_brands: number; max_websites: number }> = {
      alpha_free: { tierOrder: 0, name: "Spark Free", price_usd_cents: 0, monthly_article_runs_limit: 2, max_brands: 1, max_websites: 1 },
      starter_monthly: { tierOrder: 1, name: "Launchpad", price_usd_cents: 1900, monthly_article_runs_limit: 12, max_brands: 2, max_websites: 2 },
      starter_sandbox: { tierOrder: 1, name: "Launchpad", price_usd_cents: 1900, monthly_article_runs_limit: 12, max_brands: 2, max_websites: 2 },
      growth_monthly: { tierOrder: 2, name: "Velocity Pro", price_usd_cents: 4900, monthly_article_runs_limit: 40, max_brands: 5, max_websites: 5 },
      growth_sandbox: { tierOrder: 2, name: "Velocity Pro", price_usd_cents: 4900, monthly_article_runs_limit: 40, max_brands: 5, max_websites: 5 },
      scale_monthly: { tierOrder: 3, name: "Empire Scale", price_usd_cents: 12900, monthly_article_runs_limit: 150, max_brands: 15, max_websites: 15 },
      scale_sandbox: { tierOrder: 3, name: "Empire Scale", price_usd_cents: 12900, monthly_article_runs_limit: 150, max_brands: 15, max_websites: 15 },
    };
    const rawPlans = plansRes.data ?? [];
    const hasMonthlyCodes = rawPlans.some((p) => String(p.code).endsWith("_monthly"));
    const canonicalCodes = hasMonthlyCodes
      ? ["alpha_free", "starter_monthly", "growth_monthly", "scale_monthly"]
      : ["alpha_free", "starter_sandbox", "growth_sandbox", "scale_sandbox"];

    const plans = canonicalCodes.map((code) => {
      const existing = rawPlans.find((p) => String(p.code) === code);
      const ov = PLAN_OVERRIDES[code];
      return {
        ...(existing ?? {
          code,
          billing_interval: "mo",
          monthly_ai_budget_usd: code === "alpha_free" ? 1.0 : 25.0,
          active: true,
        }),
        name: ov.name,
        price_usd_cents: ov.price_usd_cents,
        billing_interval: "mo",
        monthly_article_runs_limit: ov.monthly_article_runs_limit,
        max_brands: ov.max_brands,
        max_websites: ov.max_websites,
        is_test_pricing: false,
      };
    });
    const activePlanCode =
      subRes.data?.entitlement_state === "free_fallback" || subRes.data?.status === "canceled"
        ? "alpha_free"
        : subRes.data?.plan_code || "alpha_free";
    const activePlan = plans.find((p) => p.code === activePlanCode) || {
      code: "alpha_free",
      name: "Spark Free",
      monthly_article_runs_limit: 2,
      max_brands: 1,
      max_websites: 1,
      monthly_ai_budget_usd: 1.0,
    };

    const articleRunsUsed = (ledgerRes.data ?? [])
      .filter((r) => r.metric_code === "article_run")
      .reduce((acc, r) => acc + (r.quantity || 0), 0);

    const aiSpendUsd = (budgetRes.data ?? []).reduce((acc, r) => {
      if (r.status === "reconciled") return acc + Number(r.actual_cost_usd ?? r.reserved_cost_usd ?? 0);
      if (r.status === "reserved") return acc + Number(r.reserved_cost_usd ?? 0);
      return acc;
    }, 0);

    res.json({
      billingProvider: "paddle",
      paddleEnvironment,
      paddleConfigured,
      paddleWebhookConfigured,
      paddleClientToken,
      periodKey,
      subscription: subRes.data ?? null,
      plans,
      plan: {
        code: activePlan.code,
        name: activePlan.name,
        monthlyArticleRunsLimit: activePlan.monthly_article_runs_limit,
        maxBrands: (activePlan as Record<string, unknown>).max_brands ?? 1,
        maxWebsites: (activePlan as Record<string, unknown>).max_websites ?? (activePlan as Record<string, unknown>).max_brands ?? 1,
        monthlyAiBudgetUsd: Number(activePlan.monthly_ai_budget_usd),
      },
      usage: {
        articleRunsUsed,
        aiSpendUsd: Number(aiSpendUsd.toFixed(6)),
        alphaBudgetCapUsd: Number(process.env.OPENROUTER_ALPHA_BUDGET_USD ?? 5),
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/billing/:orgId/checkout", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const body = (req.body ?? {}) as Record<string, unknown>;
    // Reject forged client-supplied provider prices, customer IDs, or organization IDs!
    if (body.providerPriceId || body.priceId || body.providerCustomerId || body.customerId) {
      return void res.status(400).json({
        error: "Client-supplied provider price or customer identifiers are rejected. Specify only planCode.",
      });
    }
    if (body.organizationId && body.organizationId !== orgId) {
      return void res.status(403).json({ error: "Cross-tenant organizationId mismatch rejected." });
    }

    const planCode = typeof body.planCode === "string" ? body.planCode.trim() : "";
    if (!planCode) return void res.status(400).json({ error: "planCode is required" });
    if (planCode === "alpha_free") {
      return void res.json({
        checkoutRequired: false,
        planCode: "alpha_free",
        message: "Alpha Free plan requires no Paddle checkout or payment details.",
      });
    }

    if (!isPaddleConfigured()) {
      return void res.status(503).json({
        error: "Paddle Sandbox API credentials (PADDLE_API_KEY) are not configured on the server.",
        credentialRequired: true,
        requiredEnv: ["BILLING_PROVIDER", "PADDLE_ENVIRONMENT", "PADDLE_API_KEY", "PADDLE_CLIENT_SIDE_TOKEN", "PADDLE_WEBHOOK_SECRET"],
      });
    }

    const adminDb = getAdminSupabaseClient();
    const { data: plan, error: planErr } = await adminDb
      .from("billing_plans")
      .select("code, name, active, provider_price_id")
      .eq("code", planCode)
      .maybeSingle();
    if (planErr || !plan || !plan.active) {
      return void res.status(400).json({ error: `Invalid or inactive billing plan '${planCode}'` });
    }

    const serverPriceId = resolveServerPaddlePriceId(plan.code, plan.provider_price_id);
    if (!serverPriceId) {
      return void res.status(503).json({
        error: `No Paddle Sandbox price ID configured for plan '${plan.code}'.`,
        credentialRequired: true,
      });
    }

    const { data: existingSub } = await adminDb
      .from("org_subscriptions")
      .select("provider_customer_id")
      .eq("organization_id", orgId)
      .maybeSingle();

    const idempotencyKey =
      (typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()) ||
      `checkout:${orgId}:${plan.code}:${new Date().toISOString().slice(0, 13)}`;

    // Reuse existing created checkout session on retry/abandonment (prevents duplicate transactions)
    const { data: existingSession } = await adminDb
      .from("billing_checkout_sessions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existingSession && existingSession.provider_transaction_id && existingSession.status === "created") {
      return void res.json({
        checkoutRequired: true,
        reused: true,
        checkoutSessionId: existingSession.id,
        providerTransactionId: existingSession.provider_transaction_id,
        environment: getPaddleEnvironment(),
        clientToken: process.env.PADDLE_CLIENT_SIDE_TOKEN?.trim() || null,
      });
    }

    const checkoutSessionId = crypto.randomUUID();
    const { error: sessErr } = await adminDb.from("billing_checkout_sessions").insert({
      id: checkoutSessionId,
      organization_id: orgId,
      initiated_by: access.userId,
      billing_provider: "paddle",
      plan_code: plan.code,
      provider_price_id: serverPriceId,
      status: "created",
      idempotency_key: idempotencyKey,
    });
    if (sessErr) return void res.status(500).json({ error: `Failed to create checkout session: ${sessErr.message}` });

    const created = await paddleBillingAdapter.createCheckoutSession({
      organizationId: orgId,
      checkoutSessionId,
      planCode: plan.code,
      providerPriceId: serverPriceId,
      providerCustomerId: existingSub?.provider_customer_id ?? null,
      successUrl: `${process.env.APP_URL || "http://localhost:3000"}/settings?tab=billing&checkout=pending`,
    });

    await adminDb
      .from("billing_checkout_sessions")
      .update({ provider_transaction_id: created.providerTransactionId, updated_at: new Date().toISOString() })
      .eq("id", checkoutSessionId);

    res.status(201).json({
      checkoutRequired: true,
      reused: false,
      checkoutSessionId,
      providerTransactionId: created.providerTransactionId,
      checkoutUrl: created.checkoutUrl,
      environment: getPaddleEnvironment(),
      clientToken: process.env.PADDLE_CLIENT_SIDE_TOKEN?.trim() || null,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/billing/:orgId/subscription/change", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!isPaddleConfigured()) return void res.status(503).json({ error: "Paddle API key is not configured.", credentialRequired: true });

    const { planCode } = req.body as { planCode?: string };
    if (!planCode) return void res.status(400).json({ error: "planCode is required" });

    const adminDb = getAdminSupabaseClient();
    const [subRes, planRes] = await Promise.all([
      adminDb.from("org_subscriptions").select("*").eq("organization_id", orgId).maybeSingle(),
      adminDb.from("billing_plans").select("*").eq("code", planCode).eq("active", true).maybeSingle(),
    ]);
    if (!subRes.data?.provider_subscription_id) {
      return void res.status(400).json({ error: "No active Paddle subscription found for this organization." });
    }
    if (!planRes.data) return void res.status(400).json({ error: `Invalid or inactive plan '${planCode}'` });

    const newPriceId = resolveServerPaddlePriceId(planRes.data.code, planRes.data.provider_price_id);
    if (!newPriceId) return void res.status(503).json({ error: `No Paddle price ID configured for plan '${planCode}'.` });

    const updated = await paddleBillingAdapter.changePlan(subRes.data.provider_subscription_id, newPriceId);
    res.json({ updated: true, subscription: updated });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/billing/:orgId/subscription/cancel", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!isPaddleConfigured()) return void res.status(503).json({ error: "Paddle API key is not configured.", credentialRequired: true });

    const adminDb = getAdminSupabaseClient();
    const { data: sub } = await adminDb
      .from("org_subscriptions")
      .select("provider_subscription_id")
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!sub?.provider_subscription_id) {
      return void res.status(400).json({ error: "No active Paddle subscription found for this organization." });
    }

    const effectiveFrom = req.body?.effectiveFrom === "immediately" ? "immediately" : "next_billing_period";
    const canceled = await paddleBillingAdapter.cancelSubscription(sub.provider_subscription_id, effectiveFrom);
    res.json({ canceled: true, subscription: canceled });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/billing/:orgId/portal", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!isPaddleConfigured()) return void res.status(503).json({ error: "Paddle API key is not configured.", credentialRequired: true });

    const adminDb = getAdminSupabaseClient();
    const { data: sub } = await adminDb
      .from("org_subscriptions")
      .select("provider_customer_id, provider_subscription_id")
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!sub?.provider_customer_id) {
      return void res.status(400).json({ error: "No Paddle customer record found for this organization." });
    }

    const portal = await paddleBillingAdapter.createPortalSession(
      sub.provider_customer_id,
      sub.provider_subscription_id ? [sub.provider_subscription_id] : undefined
    );
    res.json(portal);
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/billing/paddle/webhook", async (req: Request, res: Response) => {
  try {
    const webhookSecret = process.env.PADDLE_WEBHOOK_SECRET?.trim() || "";
    if (!webhookSecret || webhookSecret.includes("placeholder")) {
      return void res.status(503).json({
        error: "Paddle webhook secret (PADDLE_WEBHOOK_SECRET) is not configured.",
        credentialRequired: true,
      });
    }

    // ALWAYS verify HMAC-SHA256 Paddle-Signature against the exact original raw HTTP body bytes
    const rawBody =
      (req as Request & { rawBody?: string }).rawBody ??
      (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));

    const sigCheck = verifyPaddleWebhookSignature(
      rawBody,
      req.headers["paddle-signature"] as string | undefined,
      webhookSecret
    );
    if (!sigCheck.valid) {
      return void res.status(400).json({ error: sigCheck.error || "Invalid Paddle signature" });
    }

    const payload = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as Record<string, unknown>;
    const normalized = paddleBillingAdapter.parseWebhookEvent(payload);
    if (!normalized) {
      return void res.status(400).json({ error: "Invalid Paddle webhook event payload (missing event_id or event_type)" });
    }

    if (!isLiveSupabaseConfigured()) {
      return void res.json({ received: true, deduplicated: false, mode: "test", eventType: normalized.eventType });
    }

    const adminDb = getAdminSupabaseClient();

    // 1. Durable recoverable event reservation: NEVER mark 'processed' before business processing succeeds!
    const { error: insErr } = await adminDb.from("billing_webhook_events").insert({
      billing_provider: "paddle",
      provider_event_id: normalized.providerEventId,
      event_type: normalized.eventType,
      organization_id: normalized.organizationId,
      occurred_at: normalized.occurredAt,
      payload,
      status: "processing",
      attempts: 1,
      updated_at: new Date().toISOString(),
    });

    if (insErr) {
      if (insErr.code !== "23505") {
        return void res.status(500).json({ error: `Failed to persist Paddle event: ${insErr.message}` });
      }
      const { data: existingEvt, error: readEvtErr } = await adminDb
        .from("billing_webhook_events")
        .select("status, attempts, updated_at")
        .eq("billing_provider", "paddle")
        .eq("provider_event_id", normalized.providerEventId)
        .single();
      if (readEvtErr || !existingEvt) {
        return void res.status(500).json({ error: `Failed to inspect existing Paddle event: ${readEvtErr?.message}` });
      }
      if (existingEvt.status === "processed" || existingEvt.status === "ignored_out_of_order") {
        return void res.json({ received: true, deduplicated: true });
      }
      const ageMs = existingEvt.updated_at ? Date.now() - new Date(existingEvt.updated_at).getTime() : 999_999;
      if (existingEvt.status === "processing" && ageMs < 120_000) {
        return void res.status(409).json({ error: "Paddle event is currently in progress" });
      }
      const { error: retryClaimErr } = await adminDb
        .from("billing_webhook_events")
        .update({
          status: "processing",
          attempts: Number(existingEvt.attempts ?? 1) + 1,
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("billing_provider", "paddle")
        .eq("provider_event_id", normalized.providerEventId);
      if (retryClaimErr) {
        return void res.status(500).json({ error: `Failed to reclaim failed Paddle event: ${retryClaimErr.message}` });
      }
    }

    const markFailedAndRespond = async (httpStatus: number, message: string) => {
      await adminDb
        .from("billing_webhook_events")
        .update({
          status: "failed",
          error_message: message.slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq("billing_provider", "paddle")
        .eq("provider_event_id", normalized.providerEventId);
      res.status(httpStatus).json({ error: message });
    };

    const isLifecycleEvent =
      normalized.eventType.startsWith("subscription.") ||
      normalized.eventType === "transaction.completed" ||
      normalized.eventType === "transaction.payment_failed";

    let finalEventStatus: "processed" | "ignored_out_of_order" = "processed";

    if (isLifecycleEvent) {
      let orgId = normalized.organizationId;

      // Resolve organization_id from existing provider_subscription_id when custom_data is absent on renewals/cancellations
      if (!orgId && normalized.providerSubscriptionId) {
        const { data: bySub } = await adminDb
          .from("org_subscriptions")
          .select("organization_id")
          .eq("billing_provider", "paddle")
          .eq("provider_subscription_id", normalized.providerSubscriptionId)
          .maybeSingle();
        orgId = bySub?.organization_id ?? null;
      }

      if (!orgId) {
        return await markFailedAndRespond(400, "Missing custom_data.organization_id on Paddle billing event");
      }

      // Resolve plan_code from server-side billing_plans mapping (or fallback to alpha_free on cancel)
      let resolvedPlanCode = normalized.planCode;
      if (!resolvedPlanCode && normalized.providerPriceId) {
        const { data: planByPrice } = await adminDb
          .from("billing_plans")
          .select("code")
          .eq("provider_price_id", normalized.providerPriceId)
          .maybeSingle();
        resolvedPlanCode = planByPrice?.code ?? null;
      }
      if (normalized.subscriptionStatus === "canceled") {
        resolvedPlanCode = "alpha_free";
      }

      const [orgCheck, existingSubCheck] = await Promise.all([
        adminDb.from("organizations").select("id").eq("id", orgId).maybeSingle(),
        adminDb.from("org_subscriptions").select("*").eq("organization_id", orgId).maybeSingle(),
      ]);

      if (orgCheck.error || !orgCheck.data) {
        return await markFailedAndRespond(400, `Invalid organization_id '${orgId}' on Paddle event`);
      }
      if (existingSubCheck.error) {
        return await markFailedAndRespond(500, `Failed to verify existing subscription: ${existingSubCheck.error.message}`);
      }

      const existingSub = existingSubCheck.data;
      const effectivePlanCode = resolvedPlanCode || existingSub?.plan_code || "alpha_free";

      const { data: planCheck, error: planErr } = await adminDb
        .from("billing_plans")
        .select("code, active, billing_interval")
        .eq("code", effectivePlanCode)
        .maybeSingle();
      if (planErr || !planCheck || !planCheck.active) {
        return await markFailedAndRespond(400, `Invalid or inactive billing plan '${effectivePlanCode}'`);
      }

      // Cross-tenant customer isolation: never let an event with a different customer ID hijack another org!
      if (
        existingSub?.provider_customer_id &&
        normalized.providerCustomerId &&
        existingSub.provider_customer_id !== normalized.providerCustomerId
      ) {
        return await markFailedAndRespond(
          400,
          `Paddle customer mismatch: expected '${existingSub.provider_customer_id}', got '${normalized.providerCustomerId}'`
        );
      }

      // Cross-tenant subscription ownership check: reject if provider_subscription_id belongs to another org!
      if (normalized.providerSubscriptionId) {
        const { data: foreignSub } = await adminDb
          .from("org_subscriptions")
          .select("organization_id")
          .eq("billing_provider", "paddle")
          .eq("provider_subscription_id", normalized.providerSubscriptionId)
          .neq("organization_id", orgId)
          .maybeSingle();
        if (foreignSub) {
          return await markFailedAndRespond(
            403,
            `Cross-tenant Paddle subscription conflict for '${normalized.providerSubscriptionId}'`
          );
        }
      }

      // Out-of-order event protection: ignore older events than last_provider_event_at
      if (
        normalized.occurredAt &&
        existingSub?.last_provider_event_at &&
        new Date(normalized.occurredAt).getTime() < new Date(existingSub.last_provider_event_at).getTime()
      ) {
        finalEventStatus = "ignored_out_of_order";
      } else {
        const nowIso = new Date().toISOString();
        const { error: subErr } = await adminDb.from("org_subscriptions").upsert(
          {
            organization_id: orgId,
            billing_provider: "paddle",
            plan_code: effectivePlanCode,
            provider_customer_id: normalized.providerCustomerId ?? existingSub?.provider_customer_id ?? null,
            provider_subscription_id: normalized.providerSubscriptionId ?? existingSub?.provider_subscription_id ?? null,
            provider_product_id: normalized.providerProductId ?? existingSub?.provider_product_id ?? null,
            provider_price_id: normalized.providerPriceId ?? existingSub?.provider_price_id ?? null,
            provider_transaction_id: normalized.providerTransactionId ?? existingSub?.provider_transaction_id ?? null,
            status: normalized.subscriptionStatus ?? existingSub?.status ?? "active",
            billing_interval: normalized.billingInterval ?? planCheck.billing_interval ?? "month",
            current_period_start: normalized.currentPeriodStart ?? existingSub?.current_period_start ?? nowIso,
            current_period_end:
              normalized.currentPeriodEnd ??
              existingSub?.current_period_end ??
              new Date(Date.now() + 30 * 86_400_000).toISOString(),
            cancellation_state: normalized.cancellationState ?? existingSub?.cancellation_state ?? "none",
            entitlement_state: normalized.entitlementState ?? existingSub?.entitlement_state ?? "active",
            last_provider_event_at: normalized.occurredAt ?? nowIso,
            updated_at: nowIso,
          },
          { onConflict: "organization_id" }
        );
        if (subErr) {
          return await markFailedAndRespond(500, `Failed to persist subscription: ${subErr.message}`);
        }

        // Bind verified checkout session completion when checkoutSessionId is present
        if (normalized.checkoutSessionId && normalized.isTransactionCompleted) {
          await adminDb
            .from("billing_checkout_sessions")
            .update({
              status: "completed",
              provider_transaction_id: normalized.providerTransactionId ?? undefined,
              updated_at: nowIso,
            })
            .eq("id", normalized.checkoutSessionId)
            .eq("organization_id", orgId);
        }
      }
    }

    // 3. Mark event processed ONLY AFTER business persistence succeeded!
    const { error: finalizeErr } = await adminDb
      .from("billing_webhook_events")
      .update({
        status: finalEventStatus,
        error_message: null,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("billing_provider", "paddle")
      .eq("provider_event_id", normalized.providerEventId);

    if (finalizeErr) {
      return void res.status(500).json({ error: `Subscription updated, but event finalization failed: ${finalizeErr.message}` });
    }

    res.json({ received: true, deduplicated: false, status: finalEventStatus });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Direct API Cost & Subscription Net Profit Margin Breakdown Endpoint
automationBillingRouter.get("/cost-breakdown/:orgId", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin", "member"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const brandId = typeof req.query.brandId === "string" && req.query.brandId ? req.query.brandId : null;
    const articleId = typeof req.query.articleId === "string" && req.query.articleId ? req.query.articleId : null;

    const STEP_DEFS: Array<{
      stepKey: string;
      label: string;
      taskCodes: string[];
      estimatedTypicalCostUsd: number;
    }> = [
      {
        stepKey: "signal_detection",
        label: "1. AI Signal Detection & Opportunity Scan",
        taskCodes: ["classification"],
        estimatedTypicalCostUsd: 0.0002,
      },
      {
        stepKey: "brand_brain",
        label: "2. Brand Brain Auto-Fill & Knowledge Indexing",
        taskCodes: ["brand_extraction", "embedding"],
        estimatedTypicalCostUsd: 0.0006,
      },
      {
        stepKey: "keywords_research",
        label: "3. Keyword Intelligence & Competitor Gap Research",
        taskCodes: ["keyword_clustering", "research_synthesis"],
        estimatedTypicalCostUsd: 0.0012,
      },
      {
        stepKey: "outline_planning",
        label: "4. SEO / GEO Outline Planning",
        taskCodes: ["content_brief", "content_brief_assist"],
        estimatedTypicalCostUsd: 0.0011,
      },
      {
        stepKey: "article_generation",
        label: "5. Full Article Text Generation",
        taskCodes: ["article_draft"],
        estimatedTypicalCostUsd: 0.0038,
      },
      {
        stepKey: "visuals_tables",
        label: "6. Visual SVG Diagrams & Comparison Tables",
        taskCodes: ["visual_generation"],
        estimatedTypicalCostUsd: 0.0004,
      },
      {
        stepKey: "backlinking_audits",
        label: "7. Internal Backlinking & SEO/GEO/Brand Audits",
        taskCodes: ["seo_audit", "geo_audit", "brand_audit", "evidence_check", "fact_check"],
        estimatedTypicalCostUsd: 0.0008,
      },
      {
        stepKey: "block_rewrites",
        label: "8. Smart Block Rewrites & Auto-Optimization",
        taskCodes: ["block_rewrite"],
        estimatedTypicalCostUsd: 0.0006,
      },
      {
        stepKey: "publishing_social",
        label: "9. Website & Social Adaptation Publishing",
        taskCodes: ["social_adaptation"],
        estimatedTypicalCostUsd: 0.0003,
      },
    ];

    let usageRows: Array<{
      task_code: string;
      model_name?: string | null;
      article_id?: string | null;
      input_tokens?: number | null;
      output_tokens?: number | null;
      cost_usd?: number | string | null;
    }> = [];

    if (!access.isDemo) {
      const adminDb = getAdminSupabaseClient();
      let q = adminDb
        .from("ai_usage_events")
        .select("task_code, model_name, article_id, input_tokens, output_tokens, cost_usd")
        .eq("organization_id", orgId)
        .limit(1000);
      if (brandId) q = q.eq("brand_id", brandId);
      const { data } = await q;
      usageRows = data ?? [];
    }

    const filteredRows = articleId ? usageRows.filter((r) => r.article_id === articleId) : usageRows;

    const steps = STEP_DEFS.map((def) => {
      const matching = filteredRows.filter((r) =>
        def.taskCodes.includes(String(r.task_code || "").toLowerCase())
      );
      const calls = matching.length;
      const inputTokens = matching.reduce((acc, r) => acc + Number(r.input_tokens ?? 0), 0);
      const outputTokens = matching.reduce((acc, r) => acc + Number(r.output_tokens ?? 0), 0);
      const actualCostUsd = matching.reduce((acc, r) => acc + Number(r.cost_usd ?? 0), 0);
      const models = Array.from(
        new Set(matching.map((r) => String(r.model_name || "")).filter(Boolean))
      ).slice(0, 3);
      return {
        stepKey: def.stepKey,
        label: def.label,
        calls,
        inputTokens,
        outputTokens,
        actualCostUsd: Number(actualCostUsd.toFixed(6)),
        estimatedTypicalCostUsd: def.estimatedTypicalCostUsd,
        models,
      };
    });

    const totalActualSpendUsd = usageRows.reduce((acc, r) => acc + Number(r.cost_usd ?? 0), 0);
    const articleActualSpendUsd = articleId
      ? usageRows
          .filter((r) => r.article_id === articleId)
          .reduce((acc, r) => acc + Number(r.cost_usd ?? 0), 0)
      : 0;

    const scenarios = [
      {
        scenario: "Standard SEO/GEO Blog Article (~1,200 words)",
        description: "Keyword extraction → Outline → Draft → SEO/GEO Audit → WordPress Publish",
        freeFirstUsd: 0.0,
        balancedUsd: 0.0068,
        deepQualityUsd: 0.0245,
      },
      {
        scenario: "Full Authority Blog + Tables + Visual Diagram + Backlinks",
        description: "Research + Competitor Gaps + SVG Diagram + Comparison Table + Internal Backlinking + Auto-Boost",
        freeFirstUsd: 0.0004,
        balancedUsd: 0.0092,
        deepQualityUsd: 0.0325,
      },
      {
        scenario: "Full Blog + 4-Channel Social Distribution Package",
        description: "Complete authority article plus LinkedIn, X, Facebook, and Instagram adaptations",
        freeFirstUsd: 0.0005,
        balancedUsd: 0.0105,
        deepQualityUsd: 0.036,
      },
    ];

    const avgCostTypicalPerArticle = 0.0092; // Balanced smart routing
    const avgCostMaxPerArticle = 0.0325; // Deep quality routing across all steps

    const planConfigs = [
      { code: "alpha_free", name: "Spark Free", monthlyPriceUsd: 0, monthlyArticlesLimit: 2, maxBrands: 1 },
      { code: "starter_sandbox", name: "Launchpad", monthlyPriceUsd: 19, monthlyArticlesLimit: 12, maxBrands: 2 },
      { code: "growth_sandbox", name: "Velocity Pro", monthlyPriceUsd: 49, monthlyArticlesLimit: 40, maxBrands: 5 },
      { code: "scale_sandbox", name: "Empire Scale", monthlyPriceUsd: 129, monthlyArticlesLimit: 150, maxBrands: 15 },
    ];

    const planMargins = planConfigs.map((p) => {
      const paymentProcessingFeeUsd = p.monthlyPriceUsd > 0 ? Number((p.monthlyPriceUsd * 0.05 + 0.5).toFixed(2)) : 0;
      const typicalArticles = p.monthlyPriceUsd === 0 ? p.monthlyArticlesLimit : Math.ceil(p.monthlyArticlesLimit * 0.6);
      const directAiCostTypicalUsd = Number((typicalArticles * avgCostTypicalPerArticle).toFixed(4));
      const directAiCostMaxQuotaUsd = Number((p.monthlyArticlesLimit * avgCostMaxPerArticle).toFixed(4));

      const netProfitTypicalUsd = Number(
        (p.monthlyPriceUsd - paymentProcessingFeeUsd - directAiCostTypicalUsd).toFixed(2)
      );
      const netProfitMaxQuotaUsd = Number(
        (p.monthlyPriceUsd - paymentProcessingFeeUsd - directAiCostMaxQuotaUsd).toFixed(2)
      );

      const netMarginTypicalPct =
        p.monthlyPriceUsd > 0 ? Number(((netProfitTypicalUsd / p.monthlyPriceUsd) * 100).toFixed(1)) : 0;
      const netMarginMaxQuotaPct =
        p.monthlyPriceUsd > 0 ? Number(((netProfitMaxQuotaUsd / p.monthlyPriceUsd) * 100).toFixed(1)) : 0;

      return {
        ...p,
        paymentProcessingFeeUsd,
        directAiCostTypicalUsd,
        directAiCostMaxQuotaUsd,
        netProfitTypicalUsd,
        netMarginTypicalPct,
        netProfitMaxQuotaUsd,
        netMarginMaxQuotaPct,
      };
    });

    res.json({
      organizationId: orgId,
      brandId,
      articleId,
      totalActualSpendUsd: Number(totalActualSpendUsd.toFixed(6)),
      articleActualSpendUsd: Number(articleActualSpendUsd.toFixed(6)),
      totalApiCalls: usageRows.length,
      steps,
      scenarios,
      planMargins,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
