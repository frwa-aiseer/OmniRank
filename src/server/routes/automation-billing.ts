/**
 * OR-P12 / OR-W01 V3.0 — Automation Worker Engine & Billing/Entitlements Router
 *
 * Implements:
 * 1. Real Supabase-backed Workflow Worker (`executeWorkflowWorkerBatch`) using
 *    atomic `claim_next_workflow_run` RPC (`FOR UPDATE SKIP LOCKED`), real step
 *    execution (`workflow_steps`), retries with backoff, cancellation, and
 *    `in_app_notifications` persistence.
 * 2. Cryptographic Stripe Sandbox Webhook (`POST /api/ops/billing/stripe/webhook`)
 *    verifying HMAC-SHA256 against the exact original `req.rawBody` bytes, atomic
 *    `stripe_webhook_events` deduplication (unique constraint), checked DB
 *    persistence, and real `org_subscriptions` updates.
 * 3. Server-authoritative Billing Summary & Monthly Article Runs Entitlements.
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

export const automationBillingRouter = Router();

export function isStripeSandboxConfigured(): boolean {
  return Boolean(
    process.env.STRIPE_SECRET_KEY &&
      process.env.STRIPE_WEBHOOK_SECRET &&
      !process.env.STRIPE_SECRET_KEY.includes("placeholder") &&
      !process.env.STRIPE_WEBHOOK_SECRET.includes("placeholder")
  );
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  toleranceSeconds = 300
): { valid: boolean; error?: string } {
  if (!signatureHeader || !webhookSecret) {
    return { valid: false, error: "Missing Stripe signature header or webhook secret" };
  }
  const parts = signatureHeader.split(",").reduce<Record<string, string>>((acc, item) => {
    const [k, v] = item.split("=");
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});

  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!timestamp || !v1) return { valid: false, error: "Malformed Stripe-Signature header" };

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { valid: false, error: "Stripe webhook timestamp outside tolerance window" };
  }

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac("sha256", webhookSecret).update(signedPayload, "utf8").digest("hex");

  const sigBuf = Buffer.from(v1, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, error: "Invalid Stripe webhook signature" };
  }
  return { valid: true };
}

// ============================================================================
// 1. REAL SUPABASE WORKFLOW WORKER EXECUTION ENGINE (Zero Placeholder Outcomes)
// ============================================================================
export const SUPPORTED_WORKFLOW_TYPES = new Set([
  "daily_idea_discovery",
  "scheduled_publish_dispatch",
  "growth_metrics_sync",
  "website_knowledge_sync",
]);

export async function executeWorkflowWorkerBatch(
  workerId = `worker-${process.pid}`,
  maxJobs = 5,
  brandIdFilter?: string
): Promise<{ processed: number; succeeded: number; failed: number; results: Array<{ runId: string; workflowType: string; status: string; summary?: Record<string, unknown>; error?: string }> }> {
  const adminDb = getAdminSupabaseClient();
  const results: Array<{ runId: string; workflowType: string; status: string; summary?: Record<string, unknown>; error?: string }> = [];
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < maxJobs; i++) {
    const { data: run, error: claimErr } = await adminDb.rpc("claim_next_workflow_run", {
      p_worker_id: workerId,
      p_brand_id: brandIdFilter ?? null,
      p_stale_seconds: 300,
    });
    if (claimErr || !run || !run.id) break;

    const stepStart = new Date().toISOString();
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

    const { data: stepRow, error: stepInsErr } = await adminDb
      .from("workflow_steps")
      .insert({
        organization_id: run.organization_id,
        brand_id: run.brand_id,
        run_id: run.id,
        step_name: `execute_${run.workflow_type}`,
        step_order: 1,
        status: "running",
        input_summary: run.payload ?? {},
        started_at: stepStart,
      })
      .select("id")
      .single();
    if (stepInsErr) {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      throw new Error(`Failed to persist workflow step start: ${stepInsErr.message}`);
    }

    try {
      if (!SUPPORTED_WORKFLOW_TYPES.has(run.workflow_type)) {
        throw new Error(`Unsupported workflow_type '${run.workflow_type}' rejected by worker`);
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
      if (leaseToken) {
        const { error: completeErr } = await adminDb.rpc("complete_workflow_run", {
          p_run_id: run.id,
          p_lease_token: leaseToken,
          p_summary: summary,
        });
        if (completeErr) {
          throw new Error(`Failed to complete fenced workflow_run: ${completeErr.message}`);
        }
      } else {
        const { error: runUpdErr } = await adminDb
          .from("workflow_runs")
          .update({ status: "succeeded", result_summary: summary, finished_at: doneAt, error_message: null })
          .eq("id", run.id);
        if (runUpdErr) throw new Error(`Failed to update workflow_runs: ${runUpdErr.message}`);
      }

      if (stepRow?.id) {
        const { error: stErr } = await adminDb
          .from("workflow_steps")
          .update({ status: "succeeded", output_summary: summary, finished_at: doneAt })
          .eq("id", stepRow.id);
        if (stErr) throw new Error(`Failed to update workflow_steps: ${stErr.message}`);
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
      results.push({ runId: run.id, workflowType: run.workflow_type, status: "succeeded", summary });
    } catch (err: unknown) {
      const errMsg = (err as Error).message || "Workflow execution failed";
      const failAt = new Date().toISOString();
      const canRetry = (run.attempts ?? 1) < (run.max_attempts ?? 3);

      if (stepRow?.id) {
        await adminDb
          .from("workflow_steps")
          .update({ status: "failed", error_message: errMsg, finished_at: failAt })
          .eq("id", stepRow.id);
      }

      if (!errMsg.includes("STALE_WORKER_LEASE")) {
        if (leaseToken) {
          try {
            await adminDb.rpc("fail_workflow_run", {
              p_run_id: run.id,
              p_lease_token: leaseToken,
              p_error: errMsg,
            });
          } catch {
            // ignore secondary error
          }
        } else {
          await adminDb
            .from("workflow_runs")
            .update({
              status: canRetry ? "queued" : "failed",
              error_message: errMsg,
              next_retry_at: canRetry ? new Date(Date.now() + 60_000 * (run.attempts ?? 1)).toISOString() : null,
              finished_at: canRetry ? null : failAt,
            })
            .eq("id", run.id);
        }
      }

      failed += 1;
      results.push({ runId: run.id, workflowType: run.workflow_type, status: canRetry ? "requeued" : "failed", error: errMsg });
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
    res.json({ rules: rulesRes.data ?? [], runs: runsRes.data ?? [] });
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
    const { ruleId, workflowType, idempotencyKey, payload = {}, executeNow = false } = req.body as {
      ruleId?: string;
      workflowType?: string;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
      executeNow?: boolean;
    };
    if (!workflowType) return void res.status(400).json({ error: "workflowType is required" });
    const key = idempotencyKey?.trim() || `${workflowType}:${Date.now()}`;
    if (access.isDemo) {
      return void res.status(201).json({ run: { id: crypto.randomUUID(), workflowType, idempotencyKey: key, status: "queued" }, deduplicated: false });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: existing } = await db
      .from("workflow_runs")
      .select("*")
      .eq("brand_id", brandId)
      .eq("idempotency_key", key)
      .maybeSingle();

    if (existing) return void res.json({ run: existing, deduplicated: true });

    const { data, error } = await db
      .from("workflow_runs")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        rule_id: ruleId || null,
        workflow_type: workflowType,
        idempotency_key: key,
        status: "queued",
        attempts: 0,
        payload,
        triggered_by: access.userId,
      })
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });

    let workerBatch = null;
    if (executeNow) {
      workerBatch = await executeWorkflowWorkerBatch(`immediate-${access.userId.slice(0, 8)}`, 1);
    }
    res.status(201).json({ run: data, deduplicated: false, workerBatch });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs/:runId/cancel", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ cancelled: true });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db.rpc("cancel_workflow_run", { p_run_id: runId });
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ run: data });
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
// 3. BILLING, ENTITLEMENTS & RAW-BODY STRIPE SANDBOX WEBHOOK
// ============================================================================
automationBillingRouter.get("/billing/:orgId/summary", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const stripeConfigured = isStripeSandboxConfigured();
    const periodKey = new Date().toISOString().slice(0, 7);

    if (access.isDemo) {
      return void res.json({
        stripeConfigured,
        periodKey,
        plan: { code: "alpha_free", name: "Alpha Free", monthlyArticleRunsLimit: 25, monthlyAiBudgetUsd: 5.0 },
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

    const plans = plansRes.data ?? [];
    const activePlanCode = subRes.data?.plan_code || "alpha_free";
    const activePlan = plans.find((p) => p.code === activePlanCode) || {
      code: "alpha_free",
      name: "Alpha Free",
      monthly_article_runs_limit: 25,
      monthly_ai_budget_usd: 5.0,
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
      stripeConfigured,
      periodKey,
      subscription: subRes.data ?? null,
      plans,
      plan: {
        code: activePlan.code,
        name: activePlan.name,
        monthlyArticleRunsLimit: activePlan.monthly_article_runs_limit,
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

automationBillingRouter.post("/billing/stripe/webhook", async (req: Request, res: Response) => {
  try {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "";
    if (!webhookSecret || webhookSecret.includes("placeholder")) {
      return void res.status(503).json({
        error: "Stripe webhook secret (STRIPE_WEBHOOK_SECRET) is not configured.",
        credentialRequired: true,
      });
    }

    // ALWAYS verify HMAC-SHA256 against the exact original raw HTTP body bytes
    const rawBody =
      (req as Request & { rawBody?: string }).rawBody ??
      (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));

    const sigCheck = verifyStripeWebhookSignature(
      rawBody,
      req.headers["stripe-signature"] as string | undefined,
      webhookSecret
    );
    if (!sigCheck.valid) {
      return void res.status(400).json({ error: sigCheck.error || "Invalid Stripe signature" });
    }

    const event = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const stripeEventId = event?.id as string | undefined;
    const eventType = event?.type as string | undefined;
    if (!stripeEventId || !eventType) {
      return void res.status(400).json({ error: "Invalid Stripe event payload" });
    }

    const obj = (event?.data?.object ?? {}) as Record<string, unknown>;
    const meta = (obj.metadata ?? {}) as Record<string, string>;
    const orgId = meta.organization_id || null;

    if (!isLiveSupabaseConfigured()) {
      return void res.json({ received: true, deduplicated: false, mode: "test" });
    }

    const adminDb = getAdminSupabaseClient();

    // 1. Durable recoverable event reservation: NEVER mark 'processed' before business processing succeeds!
    const { error: insErr } = await adminDb.from("stripe_webhook_events").insert({
      stripe_event_id: stripeEventId,
      event_type: eventType,
      organization_id: orgId,
      payload: event,
      status: "processing",
      attempts: 1,
      updated_at: new Date().toISOString(),
    });

    if (insErr) {
      if (insErr.code !== "23505") {
        return void res.status(500).json({ error: `Failed to persist Stripe event: ${insErr.message}` });
      }
      const { data: existingEvt, error: readEvtErr } = await adminDb
        .from("stripe_webhook_events")
        .select("status, attempts, updated_at")
        .eq("stripe_event_id", stripeEventId)
        .single();
      if (readEvtErr || !existingEvt) {
        return void res.status(500).json({ error: `Failed to inspect existing Stripe event: ${readEvtErr?.message}` });
      }
      if (existingEvt.status === "processed" || existingEvt.status === "ignored") {
        return void res.json({ received: true, deduplicated: true });
      }
      const ageMs = existingEvt.updated_at ? Date.now() - new Date(existingEvt.updated_at).getTime() : 999_999;
      if (existingEvt.status === "processing" && ageMs < 120_000) {
        return void res.status(409).json({ error: "Stripe event is currently in progress" });
      }
      // Recoverable retry of a previously failed (or timed-out processing) event
      const { error: retryClaimErr } = await adminDb
        .from("stripe_webhook_events")
        .update({
          status: "processing",
          attempts: Number(existingEvt.attempts ?? 1) + 1,
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("stripe_event_id", stripeEventId);
      if (retryClaimErr) {
        return void res.status(500).json({ error: `Failed to reclaim failed Stripe event: ${retryClaimErr.message}` });
      }
    }

    const markFailedAndRespond = async (httpStatus: number, message: string) => {
      await adminDb
        .from("stripe_webhook_events")
        .update({
          status: "failed",
          error_message: message.slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq("stripe_event_id", stripeEventId);
      res.status(httpStatus).json({ error: message });
    };

    const isSubscriptionEvent =
      eventType === "checkout.session.completed" ||
      eventType === "customer.subscription.updated" ||
      eventType === "customer.subscription.deleted";

    if (isSubscriptionEvent) {
      if (!orgId) {
        return await markFailedAndRespond(400, "Missing metadata.organization_id on Stripe subscription event");
      }

      const planCode =
        eventType === "customer.subscription.deleted"
          ? "alpha_free"
          : meta.plan_code || "growth_sandbox";
      const incomingCustomer = typeof obj.customer === "string" && obj.customer.trim() ? obj.customer.trim() : null;
      const incomingSubId =
        typeof obj.subscription === "string" && obj.subscription.trim()
          ? obj.subscription.trim()
          : typeof obj.id === "string" && eventType.startsWith("customer.subscription")
          ? obj.id.trim()
          : null;

      // 2. Validate organization, active billing_plans entry, and customer/subscription ownership consistency
      const [orgCheck, planCheck, existingSubCheck] = await Promise.all([
        adminDb.from("organizations").select("id").eq("id", orgId).maybeSingle(),
        adminDb.from("billing_plans").select("code, active").eq("code", planCode).maybeSingle(),
        adminDb.from("org_subscriptions").select("stripe_customer_id, stripe_subscription_id").eq("organization_id", orgId).maybeSingle(),
      ]);

      if (orgCheck.error || !orgCheck.data) {
        return await markFailedAndRespond(400, `Invalid organization_id '${orgId}' on Stripe event`);
      }
      if (planCheck.error || !planCheck.data || !planCheck.data.active) {
        return await markFailedAndRespond(400, `Invalid or inactive billing plan '${planCode}'`);
      }
      if (existingSubCheck.error) {
        return await markFailedAndRespond(500, `Failed to verify existing subscription: ${existingSubCheck.error.message}`);
      }
      if (
        existingSubCheck.data?.stripe_customer_id &&
        incomingCustomer &&
        existingSubCheck.data.stripe_customer_id !== incomingCustomer
      ) {
        return await markFailedAndRespond(
          400,
          `Stripe customer mismatch: expected '${existingSubCheck.data.stripe_customer_id}', got '${incomingCustomer}'`
        );
      }

      const subStatus =
        eventType === "customer.subscription.deleted"
          ? "canceled"
          : String(obj.status || "active");

      const { error: subErr } = await adminDb.from("org_subscriptions").upsert(
        {
          organization_id: orgId,
          plan_code: planCode,
          stripe_customer_id: incomingCustomer ?? existingSubCheck.data?.stripe_customer_id ?? null,
          stripe_subscription_id: incomingSubId ?? existingSubCheck.data?.stripe_subscription_id ?? null,
          status: ["active", "trialing", "past_due", "canceled", "incomplete"].includes(subStatus)
            ? subStatus
            : "active",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id" }
      );

      if (subErr) {
        return await markFailedAndRespond(500, `Failed to update subscription: ${subErr.message}`);
      }
    }

    // 3. Mark event 'processed' ONLY AFTER business persistence succeeded!
    const { error: finalizeErr } = await adminDb
      .from("stripe_webhook_events")
      .update({
        status: isSubscriptionEvent ? "processed" : "ignored",
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("stripe_event_id", stripeEventId);

    if (finalizeErr) {
      return void res.status(500).json({ error: `Subscription updated, but event finalization failed: ${finalizeErr.message}` });
    }

    res.json({ received: true, deduplicated: false });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
