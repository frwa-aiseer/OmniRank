/**
 * Production Polish Behavioral Acceptance Suite (PostgreSQL + Express HTTP)
 *
 * Verifies:
 * 1. Spark Free 1-Brand & 1-Website limit enforcement (HTTP 402 PLAN_LIMIT_REACHED -> Launchpad upgrade prompt).
 * 2. Real Organization & Brand Team Invitations lifecycle (create, list with inviteUrl, revoke).
 * 3. Direct API Cost & Subscription Net Profit Margin Breakdown endpoint (9 steps, 3 scenarios, 4 packages).
 * 4. AI Signal -> Pipeline Board & Start Research -> Seeded Editor Working Document handoff.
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
import { automationBillingRouter } from "../server/routes/automation-billing.ts";
import opportunitiesRouter from "../server/routes/opportunities.ts";

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

describe.skipIf(!hasPg)("Production Polish — Plan Limits, Team Invites, Costing Margin & Signal Handoff", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const ownerId = crypto.randomUUID();
  const ownerEmail = `owner-${ownerId.slice(0, 6)}@omnirank.test`;
  let ownerToken = "";
  let orgId = "";
  let brandId = "";

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();
    for (const k of ["SUPABASE_URL", "VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY", "DEMO_MODE"]) {
      savedEnv[k] = process.env[k];
    }
    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.DEMO_MODE = "false";

    await pgGateway.execAdminSql(`
      INSERT INTO auth.users (id, email) VALUES ('${ownerId}'::uuid, '${ownerEmail}');
      INSERT INTO public.profiles (id, email, full_name) VALUES ('${ownerId}'::uuid, '${ownerEmail}', 'Owner Test')
      ON CONFLICT (id) DO NOTHING;
    `);
    ownerToken = pgGateway.mintUserToken(ownerId);

    const app = express();
    app.use(express.json());
    app.use("/api/tenancy", tenancyRouter);
    app.use("/api/ops", automationBillingRouter);
    app.use("/api/opportunities", opportunitiesRouter);

    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => {
        const addr = apiServer.address() as AddressInfo;
        apiBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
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

  it("1. enforces 1-Brand & 1-Website limit on Spark Free with HTTP 402 PLAN_LIMIT_REACHED", async () => {
    const orgRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ name: "Spark Limit Org", slug: `spark-org-${Date.now()}` }),
    });
    expect(orgRes.status).toBe(201);
    const orgPayload = await orgRes.json();
    orgId = orgPayload.organization.id;

    // 1st brand succeeds on Spark Free
    const b1Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgId}/brands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ name: "First Brand", slug: "first-brand", primaryDomain: "firstbrand.com" }),
    });
    expect(b1Res.status).toBe(201);
    const b1Payload = await b1Res.json();
    brandId = b1Payload.brand.id;

    // 2nd brand is blocked with 402 PLAN_LIMIT_REACHED suggesting Launchpad
    const b2Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgId}/brands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ name: "Second Brand", slug: "second-brand", primaryDomain: "secondbrand.com" }),
    });
    expect(b2Res.status).toBe(402);
    const b2Err = await b2Res.json();
    expect(b2Err.code).toBe("PLAN_LIMIT_REACHED");
    expect(b2Err.limitType).toBe("brand");
    expect(b2Err.maxAllowed).toBe(1);
    expect(b2Err.currentPlanName).toBe("Spark Free");
    expect(b2Err.suggestedPlanName).toBe("Launchpad");

    // 1st website succeeds on Spark Free
    const w1Res = await fetch(`${apiBaseUrl}/api/tenancy/brands/${brandId}/websites`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ domain: "firstbrand.com" }),
    });
    expect(w1Res.status).toBe(201);

    // 2nd website is blocked with 402 PLAN_LIMIT_REACHED
    const w2Res = await fetch(`${apiBaseUrl}/api/tenancy/brands/${brandId}/websites`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ domain: "extra.firstbrand.com" }),
    });
    expect(w2Res.status).toBe(402);
    const w2Err = await w2Res.json();
    expect(w2Err.code).toBe("PLAN_LIMIT_REACHED");
    expect(w2Err.limitType).toBe("website");
  });

  it("2. creates, lists, and revokes real Organization & Brand team invitations", async () => {
    const invRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgId}/invitations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ email: "newteammate@company.test", role: "admin" }),
    });
    expect(invRes.status).toBe(201);
    const invData = await invRes.json();
    expect(invData.addedDirectly).toBe(false);
    expect(invData.inviteUrl).toContain("?invite=inv_");

    const listRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgId}/invitations`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.invitations.some((i: any) => i.email === "newteammate@company.test")).toBe(true);

    const delRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgId}/invitations/${invData.invitation.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(delRes.status).toBe(200);
  });

  it("3. returns 9-step direct API cost breakdown and net subscription profit margins", async () => {
    const costRes = await fetch(`${apiBaseUrl}/api/ops/cost-breakdown/${orgId}?brandId=${brandId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(costRes.status).toBe(200);
    const costData = await costRes.json();
    expect(costData.steps).toHaveLength(9);
    expect(costData.scenarios).toHaveLength(3);
    expect(costData.planMargins.map((p: any) => p.name)).toEqual([
      "Spark Free",
      "Launchpad",
      "Velocity Pro",
      "Empire Scale",
    ]);
    const launchpad = costData.planMargins.find((p: any) => p.name === "Launchpad");
    expect(launchpad.netMarginTypicalPct).toBeGreaterThan(85);
  });

  it("4. detects Brand Brain AI signals and promotes any signal into an In-Progress article with a seeded working document for Start Research", async () => {
    await pgGateway.execAdminSql(`
      INSERT INTO public.brand_products (brand_id, name, category, value_proposition, status)
      VALUES ('${brandId}'::uuid, 'PyCode AI Cloud IDE', 'Developer Tools', 'Autonomous cloud coding workflows', 'active');
    `);

    const genRes = await fetch(`${apiBaseUrl}/api/opportunities/${brandId}/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(genRes.status).toBe(200);
    const genData = await genRes.json();
    expect(genData.createdCount).toBeGreaterThanOrEqual(1);
    expect(genData.directCostUsd).toBe(0);
    const oppId = genData.created[0].id;

    const promoteRes = await fetch(`${apiBaseUrl}/api/opportunities/${brandId}/${oppId}/create-article`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ targetStage: "in_progress", openInEditor: true }),
    });
    expect(promoteRes.status).toBe(200);
    const promoteData = await promoteRes.json();
    expect(promoteData.articleId).toBeTruthy();
    expect(promoteData.article.status).toBe("drafting");
    expect(promoteData.opportunity.relatedArticleId).toBe(promoteData.articleId);

    const docOut = await pgGateway.execAdminSql(
      `SELECT COUNT(*)::int FROM public.article_working_documents WHERE article_id = '${promoteData.articleId}'::uuid;`
    );
    expect(docOut.trim()).toContain("1");
  });
});
