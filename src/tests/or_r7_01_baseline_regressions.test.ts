/**
 * OR-R7-01 — Baseline Regression Verification Suite
 *
 * Verifies confirmed baseline fixes and core user journeys against isolated
 * local fixtures and real PostgreSQL 17 (`omnirank_test` via PgSupabaseGateway):
 * 1. Login & Authentication Gate: verified user session login, unauthenticated 401
 *    rejection (including `/api/site-renewal/:brandId/sources` which previously
 *    lacked `authenticateRequest` and returned 401 even for valid tokens).
 * 2. Brand Selection & Multi-Tenant Isolation: listing organizations & switching
 *    between multiple authorized brands (`Brand 1` <-> `Brand 2`), loading brand-scoped
 *    websites/roles/articles/site-renewal sources, and rejecting foreign tenant access (`403`).
 * 3. Existing BlockNote Editor & Saved Draft Persistence: creating a draft with a
 *    custom title, saving structured `ArticleEnvelope` blocks via working-document
 *    autosave (`PUT .../autosave`), creating an immutable milestone version
 *    (`POST .../versions`), reloading the saved draft & versions (`GET .../working-document`
 *    and `GET .../versions`), restoring a prior version, and running deterministic SEO/GEO audits.
 * 4. Local/Demo Staging Contract: `/api/opportunities/:brandId` (`200` instead of `500`),
 *    `/api/site-renewal/:brandId/sources` (`200` for authorized demo brands `Acme Cloud` &
 *    `Acme Security`, `403` for foreign `Nexus AI Lab`), and `/api/articles/:brandId` draft persistence.
 */

import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  startPgSupabaseGateway,
  type PgSupabaseGatewayHandle,
} from "./helpers/pg-supabase-gateway.ts";
import { tenancyRouter } from "../server/routes/tenancy.ts";
import articleRouter from "../server/routes/article.ts";
import opportunitiesRouter from "../server/routes/opportunities.ts";
import { siteRenewalRouter } from "../server/routes/site-renewal.ts";
import { overviewRouter } from "../server/routes/overview.ts";
import { ARTICLE_SCHEMA_VERSION, type ArticleEnvelope } from "../types/article.ts";

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/tenancy", tenancyRouter);
  app.use("/api/articles", articleRouter);
  app.use("/api/opportunities", opportunitiesRouter);
  app.use("/api/site-renewal", siteRenewalRouter);
  app.use("/api/overview", overviewRouter);
  return app;
}

describe("OR-R7-01 — Local / Demo Baseline Regressions (Opportunities, Site Renewal Auth, Multi-Brand & Saved Draft)", () => {
  let server: Server;
  let baseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const BRAND_ACME_CLOUD = "33333333-3333-4000-8000-333333333331";
  const BRAND_ACME_SECURITY = "33333333-3333-4000-8000-333333333332";
  const BRAND_FOREIGN_NEXUS = "33333333-3333-4000-8000-333333333333";
  const ORG_ACME = "11111111-1111-4000-8000-111111111111";
  const ALEX_ID = "00000000-0000-4000-8000-000000000001";

  beforeAll(async () => {
    for (const k of ["NODE_ENV", "DEMO_MODE", "SUPABASE_URL", "VITE_SUPABASE_URL", "SUPABASE_SECRET_KEY"]) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = "test";
    process.env.DEMO_MODE = "true";
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;

    const app = buildTestApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("returns 200 (not 500 or 401) for /api/opportunities and /api/site-renewal/sources across authorized brands and 403 for foreign tenant", async () => {
    const headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer demo-token",
    };

    // 1. Authorized Brand 1 (Acme Cloud)
    const oppRes1 = await fetch(`${baseUrl}/api/opportunities/${BRAND_ACME_CLOUD}`, { headers });
    expect(oppRes1.status).toBe(200);
    const oppData1 = await oppRes1.json();
    expect(Array.isArray(oppData1.opportunities)).toBe(true);

    const srRes1 = await fetch(`${baseUrl}/api/site-renewal/${BRAND_ACME_CLOUD}/sources`, { headers });
    expect(srRes1.status).toBe(200);
    const srData1 = await srRes1.json();
    expect(srData1.brandId).toBe(BRAND_ACME_CLOUD);

    // 2. Brand Selection Switch -> Authorized Brand 2 (Acme Security, via Org Owner inheritance)
    const oppRes2 = await fetch(`${baseUrl}/api/opportunities/${BRAND_ACME_SECURITY}`, { headers });
    expect(oppRes2.status).toBe(200);
    const srRes2 = await fetch(`${baseUrl}/api/site-renewal/${BRAND_ACME_SECURITY}/sources`, { headers });
    expect(srRes2.status).toBe(200);

    // 3. Foreign Tenant (Nexus AI Lab) -> Fail closed with 403
    const foreignOpp = await fetch(`${baseUrl}/api/opportunities/${BRAND_FOREIGN_NEXUS}`, { headers });
    expect(foreignOpp.status).toBe(403);
    const foreignSr = await fetch(`${baseUrl}/api/site-renewal/${BRAND_FOREIGN_NEXUS}/sources`, { headers });
    expect(foreignSr.status).toBe(403);
  });

  it("persists editor draft creation, BlockNote working-document autosave, version save, and reload isolation across brands", async () => {
    const headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer demo-token",
    };

    // Create draft on Brand 1
    const createRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_CLOUD}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        organizationId: ORG_ACME,
        title: "OR-R7-01 Saved Draft Verification",
        slug: "or-r7-01-saved-draft-verification",
        status: "drafting",
        locale: "en",
      }),
    });
    expect(createRes.status).toBe(201);
    const { article } = await createRes.json();
    expect(article.title).toBe("OR-R7-01 Saved Draft Verification");

    const envelope: ArticleEnvelope = {
      schemaVersion: ARTICLE_SCHEMA_VERSION,
      articleId: article.id,
      brandId: BRAND_ACME_CLOUD,
      locale: "en",
      title: "OR-R7-01 Saved Draft Verification",
      slug: article.slug,
      document: {
        blocks: [
          {
            id: crypto.randomUUID(),
            type: "heading",
            schemaVersion: ARTICLE_SCHEMA_VERSION,
            content: { level: 2, text: "Direct Answer Summary" },
            attributes: {},
            sourceRefs: [],
            evidenceRefs: [],
            provenance: { createdBy: ALEX_ID, createdAt: new Date().toISOString() },
          },
          {
            id: crypto.randomUUID(),
            type: "paragraph",
            schemaVersion: ARTICLE_SCHEMA_VERSION,
            content: { text: "Verified saved draft content persisted in BlockNote structured JSON." },
            attributes: {},
            sourceRefs: [],
            evidenceRefs: [],
            provenance: { createdBy: ALEX_ID, createdAt: new Date().toISOString() },
          },
        ],
      },
      metadata: { status: "drafting" },
      seo: { primaryKeyword: "saved draft verification", metaDescription: "Baseline regression verification for saved drafts in BlockNote Canvas." },
      geo: {},
      sources: [],
      relationships: [],
      provenance: { createdBy: ALEX_ID, createdAt: new Date().toISOString() },
    };

    // Autosave working document
    const saveRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_CLOUD}/${article.id}/autosave`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ content: envelope, organizationId: ORG_ACME }),
    });
    expect(saveRes.status).toBe(200);

    // Save milestone version
    const verRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_CLOUD}/${article.id}/versions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: envelope, label: "Baseline v1", organizationId: ORG_ACME }),
    });
    expect(verRes.status).toBe(201);

    // Reload saved draft and versions (simulating browser refresh)
    const reloadDocRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_CLOUD}/${article.id}/working-document`, { headers });
    expect(reloadDocRes.status).toBe(200);
    const reloadDoc = await reloadDocRes.json();
    expect(reloadDoc.workingDocument.content.title).toBe("OR-R7-01 Saved Draft Verification");
    expect(reloadDoc.workingDocument.content.document.blocks).toHaveLength(2);

    const reloadListRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_CLOUD}`, { headers });
    expect(reloadListRes.status).toBe(200);
    const reloadList = await reloadListRes.json();
    expect(reloadList.articles.some((a: { id: string }) => a.id === article.id)).toBe(true);

    // Brand 2 (Acme Security) list remains cleanly isolated from Brand 1's draft
    const brand2ListRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME_SECURITY}`, { headers });
    expect(brand2ListRes.status).toBe(200);
    const brand2List = await brand2ListRes.json();
    expect(brand2List.articles.some((a: { id: string }) => a.id === article.id)).toBe(false);
  });
});

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

describe.skipIf(!hasPg)("OR-R7-01 — Real PostgreSQL 17 Login, Multi-Brand Selection, BlockNote Editor & Saved Draft E2E", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const userAEmail = `r701-usera-${crypto.randomUUID().slice(0, 8)}@staging.local`;
  const userAPassword = "StrongPass!R701_A";
  const userBEmail = `r701-userb-${crypto.randomUUID().slice(0, 8)}@staging.local`;
  const userBPassword = "StrongPass!R701_B";

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();
    for (const k of ["NODE_ENV", "DEMO_MODE", "SUPABASE_URL", "VITE_SUPABASE_URL", "SUPABASE_SECRET_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY"]) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = "production";
    process.env.DEMO_MODE = "false";
    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;

    const app = buildTestApp();
    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => {
        const addr = apiServer.address() as AddressInfo;
        apiBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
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

  it("verifies real sign-up/sign-in login, multi-brand selection, foreign-tenant blocking, editor draft save/reload/restore, and site-renewal auth", async () => {
    // 1. Unauthenticated requests MUST fail closed with 401 in production mode
    const unauthTenancy = await fetch(`${apiBaseUrl}/api/tenancy/organizations`);
    expect(unauthTenancy.status).toBe(401);

    // 2. Real Supabase Auth sign-up & login via PgSupabaseGateway
    const supaA = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signUpA, error: signUpErrA } = await supaA.auth.signUp({
      email: userAEmail,
      password: userAPassword,
      options: { data: { full_name: "Rev7 Baseline User A" } },
    });
    expect(signUpErrA).toBeNull();
    expect(signUpA.user?.id).toBeTruthy();

    const { data: signInA, error: signInErrA } = await supaA.auth.signInWithPassword({
      email: userAEmail,
      password: userAPassword,
    });
    expect(signInErrA).toBeNull();
    const tokenA = signInA.session!.access_token;
    const userAId = signInA.user!.id;

    // Second isolated tenant User B
    const supaB = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signUpB } = await supaB.auth.signUp({
      email: userBEmail,
      password: userBPassword,
    });
    const tokenB = signUpB.session!.access_token;

    const headersA = { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` };
    const headersB = { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` };

    // 3. Create Organization A + Upgrade entitlement to Launchpad so User A can have 2 brands for multi-brand switching
    const orgARes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "Rev7 Staging Org A", slug: `rev7-org-a-${Date.now()}` }),
    });
    expect(orgARes.status).toBe(201);
    const { organization: orgA } = await orgARes.json();

    await pgGateway.execAdminSql(`
      INSERT INTO public.org_subscriptions (organization_id, plan_code, status)
      VALUES ('${orgA.id}', 'starter_monthly', 'active')
      ON CONFLICT (organization_id) DO UPDATE SET plan_code = 'starter_monthly', status = 'active';
    `);

    const brand1Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgA.id}/brands`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "Brand One", slug: "brand-one", primaryDomain: "brandone.example" }),
    });
    expect(brand1Res.status).toBe(201);
    const { brand: brand1 } = await brand1Res.json();

    const brand2Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgA.id}/brands`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "Brand Two", slug: "brand-two", primaryDomain: "brandtwo.example" }),
    });
    expect(brand2Res.status).toBe(201);
    const { brand: brand2 } = await brand2Res.json();

    // Verify Brand Selection listing returns both authorized brands
    const listBrandsRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgA.id}/brands`, {
      headers: headersA,
    });
    expect(listBrandsRes.status).toBe(200);
    const { brands: listedBrands } = await listBrandsRes.json();
    expect(listedBrands.map((b: { id: string }) => b.id)).toEqual(expect.arrayContaining([brand1.id, brand2.id]));

    // Verify Site Renewal route now succeeds (200) for authenticated User A and fails closed (401 / 403) for anon / User B
    const unauthSr = await fetch(`${apiBaseUrl}/api/site-renewal/${brand1.id}/sources`);
    expect(unauthSr.status).toBe(401);
    const foreignSr = await fetch(`${apiBaseUrl}/api/site-renewal/${brand1.id}/sources`, { headers: headersB });
    expect(foreignSr.status).toBe(403);
    const validSr = await fetch(`${apiBaseUrl}/api/site-renewal/${brand1.id}/sources`, { headers: headersA });
    expect(validSr.status).toBe(200);

    // 4. Existing Editor & Saved Draft Lifecycle on Brand 1
    const createArtRes = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        organizationId: orgA.id,
        title: "PostgreSQL Persisted BlockNote Draft",
        slug: "postgresql-persisted-blocknote-draft",
        status: "drafting",
        locale: "en",
      }),
    });
    expect(createArtRes.status).toBe(201);
    const { article } = await createArtRes.json();

    const block1Id = crypto.randomUUID();
    const block2Id = crypto.randomUUID();
    const v1Envelope: ArticleEnvelope = {
      schemaVersion: ARTICLE_SCHEMA_VERSION,
      articleId: article.id,
      brandId: brand1.id,
      locale: "en",
      title: "PostgreSQL Persisted BlockNote Draft",
      slug: article.slug,
      document: {
        blocks: [
          {
            id: block1Id,
            type: "heading",
            schemaVersion: ARTICLE_SCHEMA_VERSION,
            content: { level: 2, text: "Section 1: Saved Draft Heading" },
            attributes: {},
            sourceRefs: [],
            evidenceRefs: [],
            provenance: { createdBy: userAId, createdAt: new Date().toISOString() },
          },
          {
            id: block2Id,
            type: "paragraph",
            schemaVersion: ARTICLE_SCHEMA_VERSION,
            content: { text: "Initial saved paragraph v1 in PostgreSQL." },
            attributes: {},
            sourceRefs: [],
            evidenceRefs: [],
            provenance: { createdBy: userAId, createdAt: new Date().toISOString() },
          },
        ],
      },
      metadata: { status: "drafting" },
      seo: { primaryKeyword: "postgresql blocknote draft", metaDescription: "Testing real PostgreSQL saved draft persistence for BlockNote Canvas." },
      geo: {},
      sources: [],
      relationships: [],
      provenance: { createdBy: userAId, createdAt: new Date().toISOString() },
    };

    // Save working document (autosave) & Version 1
    const autosave1 = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/autosave`, {
      method: "PUT",
      headers: headersA,
      body: JSON.stringify({ content: v1Envelope, organizationId: orgA.id }),
    });
    expect(autosave1.status).toBe(200);

    const saveV1 = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/versions`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ content: v1Envelope, label: "Initial Draft v1", organizationId: orgA.id }),
    });
    expect(saveV1.status).toBe(201);
    const { version: version1 } = await saveV1.json();
    expect(version1.versionNumber).toBe(1);

    // Edit working document further without creating a version (simulating autosaved in-progress edit)
    const editedEnvelope: ArticleEnvelope = {
      ...v1Envelope,
      title: "PostgreSQL Persisted BlockNote Draft (Edited)",
      document: {
        blocks: [
          v1Envelope.document.blocks[0],
          {
            ...v1Envelope.document.blocks[1],
            content: { text: "Updated autosaved paragraph before reload." },
          },
        ],
      },
    };
    const autosave2 = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/autosave`, {
      method: "PUT",
      headers: headersA,
      body: JSON.stringify({ content: editedEnvelope, organizationId: orgA.id }),
    });
    expect(autosave2.status).toBe(200);

    // Reload working document & confirm exact edited draft persisted
    const reloadWd = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/working-document`, {
      headers: headersA,
    });
    expect(reloadWd.status).toBe(200);
    const reloadWdJson = await reloadWd.json();
    expect(reloadWdJson.workingDocument.content.title).toBe("PostgreSQL Persisted BlockNote Draft (Edited)");
    expect(reloadWdJson.workingDocument.content.document.blocks[1].content.text).toBe(
      "Updated autosaved paragraph before reload."
    );

    // Restore Version 1 & confirm working document rolls back to v1
    const restoreRes = await fetch(
      `${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/versions/${version1.id}/restore`,
      {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({ organizationId: orgA.id }),
      }
    );
    expect(restoreRes.status).toBe(200);
    const restoredJson = await restoreRes.json();
    expect(restoredJson.workingDocument.content.document.blocks[1].content.text).toBe(
      "Initial saved paragraph v1 in PostgreSQL."
    );

    // Run deterministic SEO audit on the saved draft
    const seoAuditRes = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/audits/seo`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ organizationId: orgA.id }),
    });
    expect(seoAuditRes.status).toBe(200);
    const seoAuditJson = await seoAuditRes.json();
    expect(typeof seoAuditJson.audit.score).toBe("number");

    // Brand 2 sees 0 articles from Brand 1, and User B is rejected with 403 on Brand 1
    const brand2Articles = await fetch(`${apiBaseUrl}/api/articles/${brand2.id}`, { headers: headersA });
    expect(brand2Articles.status).toBe(200);
    const brand2ArticlesJson = await brand2Articles.json();
    expect(brand2ArticlesJson.articles).toHaveLength(0);

    const userBForbidden = await fetch(`${apiBaseUrl}/api/articles/${brand1.id}/${article.id}/working-document`, {
      headers: headersB,
    });
    expect(userBForbidden.status).toBe(403);
  });
});
