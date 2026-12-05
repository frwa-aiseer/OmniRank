/**
 * OR-W01 V3.5 — Autonomous External Integrations, Multi-Tenant Customer Onboarding,
 * Paddle Billing & Isolation Acceptance Suite (Real PostgreSQL 17 + Real Express HTTP)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  startPgSupabaseGateway,
  type PgSupabaseGatewayHandle,
} from "./helpers/pg-supabase-gateway.ts";
import { tenancyRouter } from "../server/routes/tenancy.ts";
import { growthRouter } from "../server/routes/growth.ts";
import { automationBillingRouter } from "../server/routes/automation-billing.ts";
import { assertPaddleAlphaSafety } from "../server/billing/paddle-adapter.ts";

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

function signPaddlePayload(rawBody: string, secret: string, tsOverride?: number): string {
  const ts = tsOverride ?? Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`, "utf8").digest("hex");
  return `ts=${ts};h1=${sig}`;
}

describe.skipIf(!hasPg)("OR-W01 V3.5 — Paddle Billing, Multi-Tenant Google OAuth & Customer Onboarding", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const customerAId = crypto.randomUUID();
  const customerBId = crypto.randomUUID();
  const customerAEmail = `cust-a-${customerAId.slice(0, 6)}@alpha.test`;
  const customerBEmail = `cust-b-${customerBId.slice(0, 6)}@beta.test`;
  let tokenA = "";
  let tokenB = "";

  let orgAId = "";
  let brandAId = "";
  let websiteAId = "";
  let orgBId = "";
  let brandBId = "";
  const subAId = `sub_pdl_${crypto.randomUUID().slice(0, 10)}`;
  const cusAId = `ctm_pdl_${crypto.randomUUID().slice(0, 10)}`;

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();

    for (const k of [
      "SUPABASE_URL",
      "VITE_SUPABASE_URL",
      "VITE_SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SECRET_KEY",
      "CREDENTIAL_ENCRYPTION_KEY",
      "DEMO_MODE",
      "APP_URL",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GSC_SITE_URL",
      "GA4_PROPERTY_ID",
      "BILLING_PROVIDER",
      "PADDLE_ENVIRONMENT",
      "PADDLE_API_KEY",
      "PADDLE_CLIENT_SIDE_TOKEN",
      "PADDLE_WEBHOOK_SECRET",
      "PADDLE_PRICE_STARTER_MONTHLY",
      "PADDLE_PRICE_GROWTH_MONTHLY",
    ]) {
      savedEnv[k] = process.env[k];
    }

    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.CREDENTIAL_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.DEMO_MODE = "false";
    process.env.APP_URL = "http://localhost:3000";
    process.env.GOOGLE_CLIENT_ID = "v35-test-client.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "v35-test-google-secret";
    // Explicitly set legacy globals to prove V3.5 NEVER falls back to them!
    process.env.GSC_SITE_URL = "https://forbidden-global-default.example.com/";
    process.env.GA4_PROPERTY_ID = "999999999";
    process.env.BILLING_PROVIDER = "paddle";
    process.env.PADDLE_ENVIRONMENT = "sandbox";
    process.env.PADDLE_API_KEY = "pdl_sdbx_apikey_v35_test_0001";
    process.env.PADDLE_CLIENT_SIDE_TOKEN = "test_client_side_token_public_0001";
    process.env.PADDLE_WEBHOOK_SECRET = "pdl_ntfset_v35_secret_key_987654321";
    process.env.PADDLE_PRICE_STARTER_MONTHLY = "pri_sdbx_starter_v35";
    process.env.PADDLE_PRICE_GROWTH_MONTHLY = "pri_sdbx_growth_v35";

    await pgGateway.execAdminSql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${customerAId}'::uuid, '${customerAEmail}'),
        ('${customerBId}'::uuid, '${customerBEmail}');
      INSERT INTO public.profiles (id, email, full_name) VALUES
        ('${customerAId}'::uuid, '${customerAEmail}', 'Customer A Owner'),
        ('${customerBId}'::uuid, '${customerBEmail}', 'Customer B Owner')
      ON CONFLICT (id) DO NOTHING;
    `);

    tokenA = pgGateway.mintUserToken(customerAId);
    tokenB = pgGateway.mintUserToken(customerBId);

    const app = express();
    app.use(
      express.json({
        verify: (req, _res, buf) => {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
        },
      })
    );
    app.use("/api/tenancy", tenancyRouter);
    app.use("/api/growth", growthRouter);
    app.use("/api/ops", automationBillingRouter);

    apiServer = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => apiServer.once("listening", resolve));
    const port = (apiServer.address() as AddressInfo).port;
    apiBaseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (apiServer) {
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
    if (pgGateway) {
      await pgGateway.close();
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("1. completes resumable idempotent onboarding for Customer A & Customer B without external integrations (V35-T01..T04, T38)", async () => {
    // Customer A: save draft step 1
    const step1 = await fetch(`${apiBaseUrl}/api/tenancy/onboarding/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        step: "integrations",
        brandName: "Alpha Cloud Corp",
        websiteUrl: "https://alphacloud.test",
        industry: "Cloud FinOps",
        audience: "Platform Engineers",
        contentObjective: "Rank for FinOps governance guides",
      }),
    });
    const s1Json = await step1.json();
    expect(step1.status, JSON.stringify(s1Json)).toBe(200);
    expect(s1Json.organizationId).toBeTruthy();
    expect(s1Json.brandId).toBeTruthy();
    expect(s1Json.websiteId).toBeTruthy();
    orgAId = s1Json.organizationId;
    brandAId = s1Json.brandId;
    websiteAId = s1Json.websiteId;

    // Resume after interruption -> GET /onboarding returns saved draft & step
    const resume = await fetch(`${apiBaseUrl}/api/tenancy/onboarding`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(resume.status).toBe(200);
    const resumeJson = await resume.json();
    expect(resumeJson.currentStep).toBe("integrations");
    expect(resumeJson.session.draft_data.brandName).toBe("Alpha Cloud Corp");

    // Repeated submission MUST NOT create duplicate organization or brand!
    const repeat = await fetch(`${apiBaseUrl}/api/tenancy/onboarding/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        step: "integrations",
        brandName: "Alpha Cloud Corp",
        websiteUrl: "https://alphacloud.test",
      }),
    });
    expect(repeat.status).toBe(200);
    const repeatJson = await repeat.json();
    expect(repeatJson.organizationId).toBe(orgAId);
    expect(repeatJson.brandId).toBe(brandAId);

    // Skip optional integrations -> enter Content Studio cleanly
    const finishA = await fetch(`${apiBaseUrl}/api/tenancy/onboarding/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ step: "completed" }),
    });
    expect(finishA.status).toBe(200);
    const finishAJson = await finishA.json();
    expect(finishAJson.completed).toBe(true);
    expect(finishAJson.redirectTo).toBe("/content");

    // Customer B registers independently (no website URL -> manual Brand Brain!)
    const stepB = await fetch(`${apiBaseUrl}/api/tenancy/onboarding/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({
        step: "completed",
        brandName: "Beta Robotics",
        industry: "Industrial Automation",
        audience: "Factory Ops",
      }),
    });
    expect(stepB.status).toBe(200);
    const sBJson = await stepB.json();
    expect(sBJson.organizationId).toBeTruthy();
    expect(sBJson.organizationId).not.toBe(orgAId);
    orgBId = sBJson.organizationId;
    brandBId = sBJson.brandId;
  });

  it("2. enforces PKCE, independent GSC/GA4 scopes, zero global property fallback, and property authorization (V35-T07, T11..T14, T18)", async () => {
    // GSC-only start requests ONLY webmasters.readonly + PKCE S256
    const gscStart = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/oauth/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ services: ["gsc"] }),
    });
    expect(gscStart.status).toBe(200);
    const gscStartJson = await gscStart.json();
    const gscUrl = new URL(gscStartJson.authUrl);
    expect(gscUrl.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/webmasters.readonly");
    expect(gscUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(gscUrl.searchParams.get("code_challenge")).toBeTruthy();

    // GA4-only start requests ONLY analytics.readonly
    const ga4Start = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/oauth/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ services: ["ga4"] }),
    });
    expect(ga4Start.status).toBe(200);
    const ga4Url = new URL((await ga4Start.json()).authUrl);
    expect(ga4Url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/analytics.readonly");

    // Combined start + callback exchange MUST NOT fall back to process.env.GSC_SITE_URL / GA4_PROPERTY_ID!
    const bothStart = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/oauth/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ services: ["gsc", "ga4"] }),
    });
    const bothUrl = new URL((await bothStart.json()).authUrl);
    const state = bothUrl.searchParams.get("state")!;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        // Verify PKCE code_verifier was forwarded
        const bodyStr = String(init?.body ?? "");
        expect(bodyStr).toContain("code_verifier=");
        return new Response(
          JSON.stringify({
            access_token: "ya29.v35_test_access",
            refresh_token: "1//v35_test_refresh",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://www.googleapis.com/webmasters/v3/sites") {
        return new Response(
          JSON.stringify({ siteEntry: [{ siteUrl: "https://alphacloud.test/", permissionLevel: "siteOwner" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://analyticsadmin.googleapis.com/v1beta/accountSummaries") {
        return new Response(
          JSON.stringify({
            accountSummaries: [{ propertySummaries: [{ property: "properties/555111222", displayName: "Alpha Cloud GA4" }] }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/dataStreams")) {
        return new Response(
          JSON.stringify({ dataStreams: [{ type: "WEB_DATA_STREAM", webStreamData: { defaultUri: "https://alphacloud.test" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
        return new Response("", { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const cbRes = await fetch(`${apiBaseUrl}/api/growth/oauth/callback?code=auth_code_123&state=${state}`, {
        redirect: "manual",
      });
      expect(cbRes.status).toBe(302);

      // Verify DB has NULL properties (NOT global env defaults!) and status='property_selection_required'
      const connRaw = await pgGateway.execAdminSql(`
        SELECT json_build_object(
          'status', status,
          'gsc', gsc_site_url,
          'ga4', ga4_property_id,
          'gscConnected', gsc_connected,
          'ga4Connected', ga4_connected
        )::text FROM public.google_oauth_connections WHERE brand_id = '${brandAId}'::uuid;
      `);
      const conn = JSON.parse(connRaw);
      expect(conn.status).toBe("property_selection_required");
      expect(conn.gsc).toBeNull();
      expect(conn.ga4).toBeNull();
      expect(conn.gscConnected).toBe(true);
      expect(conn.ga4Connected).toBe(true);

      // Discover properties including GA4 webStreamUrl
      const propsRes = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/properties`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(propsRes.status).toBe(200);
      const propsJson = await propsRes.json();
      expect(propsJson.gscSites[0].siteUrl).toBe("https://alphacloud.test/");
      expect(propsJson.ga4Properties[0].webStreamUrl).toBe("https://alphacloud.test");

      // Reject unauthorized property selection (403)
      const badProp = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/properties`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ gscSiteUrl: "https://foreign-unauthorized.com/" }),
      });
      expect(badProp.status).toBe(403);

      // Save authorized property bound to websiteAId
      const okProp = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/properties`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          gscSiteUrl: "https://alphacloud.test/",
          ga4PropertyId: "555111222",
          websiteId: websiteAId,
          ga4WebStreamUrl: "https://alphacloud.test",
        }),
      });
      expect(okProp.status).toBe(200);
      const okPropJson = await okProp.json();
      expect(okPropJson.connection.status).toBe("connected");
      expect(okPropJson.connection.website_id).toBe(websiteAId);

      // Disconnect purges credential and resets connection
      const discRes = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/disconnect`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(discRes.status).toBe(200);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("3. enforces provider-neutral Paddle Billing lifecycle, anti-forgery, deduplication, and out-of-order protection (V35-T25, T27..T37)", async () => {
    // Safety check: live API key rejected in sandbox mode
    expect(() => assertPaddleAlphaSafety("pdl_live_apikey_bad", "sandbox")).toThrow(/Refusing to use a live Paddle API key/i);

    // Free plan requires no Paddle checkout
    const freeRes = await fetch(`${apiBaseUrl}/api/ops/billing/${orgAId}/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ planCode: "alpha_free" }),
    });
    expect(freeRes.status).toBe(200);
    expect((await freeRes.json()).checkoutRequired).toBe(false);

    // Reject forged client providerPriceId & customerId
    const forgedRes = await fetch(`${apiBaseUrl}/api/ops/billing/${orgAId}/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ planCode: "starter_monthly", providerPriceId: "pri_forged_1_cent" }),
    });
    expect(forgedRes.status).toBe(400);

    // Reject invalid Paddle-Signature
    const badSigRes = await fetch(`${apiBaseUrl}/api/ops/billing/paddle/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "paddle-signature": "ts=1700000000;h1=deadbeef" },
      body: JSON.stringify({ event_id: "evt_bad", event_type: "transaction.completed" }),
    });
    expect(badSigRes.status).toBe(400);

    const secret = process.env.PADDLE_WEBHOOK_SECRET!;
    const t1 = new Date(Date.now() - 60_000).toISOString();
    const t2 = new Date(Date.now() - 30_000).toISOString();
    const t3 = new Date(Date.now() - 10_000).toISOString();
    const t4 = new Date().toISOString();

    const sendPaddleEvent = async (payload: Record<string, unknown>) => {
      const raw = JSON.stringify(payload);
      return fetch(`${apiBaseUrl}/api/ops/billing/paddle/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "paddle-signature": signPaddlePayload(raw, secret) },
        body: raw,
      });
    };

    // 1) Subscription activated on starter_monthly
    const evActivate = {
      event_id: `evt_pdl_act_${crypto.randomUUID().slice(0, 8)}`,
      event_type: "subscription.activated",
      occurred_at: t1,
      data: {
        id: subAId,
        customer_id: cusAId,
        status: "active",
        custom_data: { organization_id: orgAId, plan_code: "starter_monthly" },
        items: [{ price: { id: "pri_sdbx_starter_v35", product_id: "pro_sdbx_starter", billing_cycle: { interval: "month" } } }],
      },
    };
    expect((await sendPaddleEvent(evActivate)).status).toBe(200);

    // Duplicate delivery MUST be idempotently deduplicated
    const dupRes = await sendPaddleEvent(evActivate);
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).deduplicated).toBe(true);

    // 2) Upgrade to growth_monthly at t3
    const evUpgrade = {
      event_id: `evt_pdl_upg_${crypto.randomUUID().slice(0, 8)}`,
      event_type: "subscription.updated",
      occurred_at: t3,
      data: {
        id: subAId,
        customer_id: cusAId,
        status: "active",
        custom_data: { organization_id: orgAId, plan_code: "growth_monthly" },
      },
    };
    expect((await sendPaddleEvent(evUpgrade)).status).toBe(200);

    // 3) Out-of-order older event (t2 < t3) MUST be ignored without regressing plan from growth_monthly!
    const evStale = {
      event_id: `evt_pdl_stale_${crypto.randomUUID().slice(0, 8)}`,
      event_type: "subscription.updated",
      occurred_at: t2,
      data: {
        id: subAId,
        customer_id: cusAId,
        status: "past_due",
        custom_data: { organization_id: orgAId, plan_code: "starter_monthly" },
      },
    };
    const staleRes = await sendPaddleEvent(evStale);
    expect(staleRes.status).toBe(200);
    expect((await staleRes.json()).status).toBe("ignored_out_of_order");

    const afterStale = JSON.parse(
      await pgGateway.execAdminSql(`SELECT json_build_object('plan', plan_code, 'status', status)::text FROM public.org_subscriptions WHERE organization_id = '${orgAId}'::uuid;`)
    );
    expect(afterStale.plan).toBe("growth_monthly");
    expect(afterStale.status).toBe("active");

    // 4) Cancellation at t4 -> falls back to alpha_free / free_fallback
    const evCancel = {
      event_id: `evt_pdl_can_${crypto.randomUUID().slice(0, 8)}`,
      event_type: "subscription.canceled",
      occurred_at: t4,
      data: {
        id: subAId,
        customer_id: cusAId,
        status: "canceled",
        custom_data: { organization_id: orgAId },
      },
    };
    expect((await sendPaddleEvent(evCancel)).status).toBe(200);

    const afterCancel = JSON.parse(
      await pgGateway.execAdminSql(`SELECT json_build_object('plan', plan_code, 'status', status, 'entitlement', entitlement_state)::text FROM public.org_subscriptions WHERE organization_id = '${orgAId}'::uuid;`)
    );
    expect(afterCancel.plan).toBe("alpha_free");
    expect(afterCancel.status).toBe("canceled");
    expect(afterCancel.entitlement).toBe("free_fallback");
  });

  it("4. enforces strict cross-tenant isolation between Customer A and Customer B across API, Google, and Paddle (V35-T39, T40, T42, T44)", async () => {
    // Customer B cannot read Customer A's billing summary (403)
    const crossBilling = await fetch(`${apiBaseUrl}/api/ops/billing/${orgAId}/summary`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(crossBilling.status).toBe(403);

    // Customer B cannot access Customer A's Growth Brain / Google properties (403)
    const crossGrowth = await fetch(`${apiBaseUrl}/api/growth/${brandAId}/summary`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(crossGrowth.status).toBe(403);

    // Customer B cannot start checkout for Customer A's org (403)
    const crossCheckout = await fetch(`${apiBaseUrl}/api/ops/billing/${orgAId}/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ planCode: "starter_monthly" }),
    });
    expect(crossCheckout.status).toBe(403);

    // Cross-tenant Paddle webhook attempting to reuse Customer A's provider_subscription_id on Customer B's org -> 403!
    const hijackPayload = JSON.stringify({
      event_id: `evt_pdl_hijack_${crypto.randomUUID().slice(0, 8)}`,
      event_type: "subscription.updated",
      occurred_at: new Date().toISOString(),
      data: {
        id: subAId,
        customer_id: "ctm_pdl_orgB_hijack",
        status: "active",
        custom_data: { organization_id: orgBId, plan_code: "growth_monthly" },
      },
    });
    const hijackRes = await fetch(`${apiBaseUrl}/api/ops/billing/paddle/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "paddle-signature": signPaddlePayload(hijackPayload, process.env.PADDLE_WEBHOOK_SECRET!),
      },
      body: hijackPayload,
    });
    expect(hijackRes.status).toBe(403);

    // Customer B's org_subscriptions remains untouched (no hijacked plan)
    const orgBSubCount = await pgGateway.execAdminSql(
      `SELECT COUNT(*)::int FROM public.org_subscriptions WHERE organization_id = '${orgBId}'::uuid;`
    );
    expect(Number(orgBSubCount)).toBe(0);

    // Customer B's brand isolation: Customer B sees 0 of Customer A's brands via RLS-filtered tenancy API
    const brandsRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgAId}/brands`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    if (brandsRes.status === 200) {
      const bJson = await brandsRes.json();
      expect(bJson.brands).toEqual([]);
    } else {
      expect(brandsRes.status).toBe(403);
    }
    expect(brandBId).not.toBe(brandAId);
  });
});
