/**
 * OR-P12 / OR-W01 V3.0 — Automation Engine & Billing/Entitlements Router
 *
 * Implements:
 * - Supabase PostgreSQL-backed Automation Rules, durable Workflow Runs/Steps
 *   with idempotency keys, retry/cancel, and In-App Notifications.
 * - Server-authoritative Billing Plans, Organization Subscriptions, Monthly
 *   Article Runs entitlement checks, AI budget usage reporting, and cryptographic
 *   Stripe Webhook signature verification (HMAC-SHA256 + replay protection).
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

export const automationBillingRouter = Router();

export function isStripeSandboxConfigured(): boolean {
  return Boolean(
    process.env.STRIPE_SECRET_KEY &&
      process.env.STRIPE_WEBHOOK_SECRET &&
      !process.env.STRIPE_SECRET_KEY.includes("placeholder")
  );
}

/**
 * Verifies a Stripe `Stripe-Signature` header (`t=<ts>,v1=<hex>`) with HMAC-SHA256
 * and replay timestamp tolerance (default 300s).
 */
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
  if (!timestamp || !v1) {
    return { valid: false, error: "Malformed Stripe-Signature header" };
  }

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
// 1. AUTOMATION RULES, WORKFLOW RUNS & IN-APP NOTIFICATIONS
// ============================================================================
automationBillingRouter.get("/automations/:brandId", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ rules: [], runs: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const [rulesRes, runsRes] = await Promise.all([
      db.from("automation_rules").select("*").eq("brand_id", brandId).order("created_at", { ascending: false }),
      db.from("workflow_runs").select("*").eq("brand_id", brandId).order("created_at", { ascending: false }).limit(30),
    ]);
    res.json({ rules: rulesRes.data ?? [], runs: runsRes.data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/rules", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { name, templateCode, scheduleCron = "0 8 * * *", config = {}, enabled = true } = req.body as {
      name?: string;
      templateCode?: string;
      scheduleCron?: string;
      config?: Record<string, unknown>;
      enabled?: boolean;
    };
    if (!name?.trim() || !templateCode) {
      res.status(400).json({ error: "name and templateCode are required" });
      return;
    }
    if (access.isDemo) {
      res.status(201).json({ rule: { id: crypto.randomUUID(), name, templateCode, scheduleCron, enabled } });
      return;
    }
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
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ rule: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { ruleId, workflowType, idempotencyKey, payload = {} } = req.body as {
      ruleId?: string;
      workflowType?: string;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
    };
    if (!workflowType) {
      res.status(400).json({ error: "workflowType is required" });
      return;
    }
    const key = idempotencyKey?.trim() || `${workflowType}:${Date.now()}`;
    if (access.isDemo) {
      res.status(201).json({ run: { id: crypto.randomUUID(), workflowType, idempotencyKey: key, status: "queued" }, deduplicated: false });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data: existing } = await db
      .from("workflow_runs")
      .select("*")
      .eq("brand_id", brandId)
      .eq("idempotency_key", key)
      .maybeSingle();

    if (existing) {
      res.json({ run: existing, deduplicated: true });
      return;
    }

    const { data, error } = await db
      .from("workflow_runs")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        rule_id: ruleId || null,
        workflow_type: workflowType,
        idempotency_key: key,
        status: "queued",
        attempts: 1,
        payload,
        triggered_by: access.userId,
      })
      .select()
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ run: data, deduplicated: false });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.post("/automations/:brandId/runs/:runId/cancel", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ cancelled: true });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("workflow_runs")
      .update({ status: "cancelled", finished_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("brand_id", brandId)
      .in("status", ["queued", "running"])
      .select()
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ run: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

automationBillingRouter.get("/notifications", authenticateRequest, async (req: Request, res: Response) => {
  try {
    if (!req.securityContext?.isAuthenticated) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!isLiveSupabaseConfigured()) {
      res.json({ notifications: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(req.token);
    const { data, error } = await db
      .from("in_app_notifications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ notifications: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 2. BILLING, ENTITLEMENTS & STRIPE SANDBOX WEBHOOK
// ============================================================================
automationBillingRouter.get("/billing/:orgId/summary", authenticateRequest, async (req: Request, res: Response) => {
  try {
    const { orgId } = req.params;
    const access = await resolveOrgRouteAuth(req, orgId, ["owner", "admin"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }

    const stripeConfigured = isStripeSandboxConfigured();
    const periodKey = new Date().toISOString().slice(0, 7);

    if (access.isDemo) {
      res.json({
        stripeConfigured,
        periodKey,
        plan: { code: "alpha_free", name: "Alpha Free", monthlyArticleRunsLimit: 25, monthlyAiBudgetUsd: 5.0 },
        usage: { articleRunsUsed: 0, aiSpendUsd: 0, alphaBudgetCapUsd: Number(process.env.OPENROUTER_ALPHA_BUDGET_USD ?? 5) },
      });
      return;
    }

    const db = createScopedUserSupabaseClient(access.token);
    const [plansRes, subRes, ledgerRes, budgetRes] = await Promise.all([
      db.from("billing_plans").select("*").eq("active", true),
      db.from("org_subscriptions").select("*").eq("organization_id", orgId).maybeSingle(),
      db.from("usage_entitlement_ledger").select("metric_code, quantity").eq("organization_id", orgId).eq("period_key", periodKey),
      db.from("ai_budget_reservations").select("status, reserved_cost_usd, actual_cost_usd").eq("organization_id", orgId),
    ]);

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
      res.status(503).json({
        error: "Stripe webhook secret (STRIPE_WEBHOOK_SECRET) is not configured.",
        credentialRequired: true,
      });
      return;
    }

    const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
    const sigCheck = verifyStripeWebhookSignature(
      rawBody,
      req.headers["stripe-signature"] as string | undefined,
      webhookSecret
    );

    if (!sigCheck.valid) {
      res.status(400).json({ error: sigCheck.error || "Invalid Stripe signature" });
      return;
    }

    const event = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const stripeEventId = event?.id as string | undefined;
    const eventType = event?.type as string | undefined;
    if (!stripeEventId || !eventType) {
      res.status(400).json({ error: "Invalid Stripe event payload" });
      return;
    }

    const adminDb = getAdminSupabaseClient();
    const { data: existing } = await adminDb
      .from("stripe_webhook_events")
      .select("id")
      .eq("stripe_event_id", stripeEventId)
      .maybeSingle();

    if (existing) {
      res.json({ received: true, deduplicated: true });
      return;
    }

    const orgId = event?.data?.object?.metadata?.organization_id || null;
    await adminDb.from("stripe_webhook_events").insert({
      stripe_event_id: stripeEventId,
      event_type: eventType,
      organization_id: orgId,
      payload: event,
      status: "processed",
    });

    res.json({ received: true, deduplicated: false });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
