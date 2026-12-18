import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { buildOpenApiDocument } from "../../../scripts/generate-openapi.ts";
import {
  autofixTableNamesInSource,
  findClosestTableName,
  loadRealTableNames,
} from "../../../scripts/autofix-schema-typos.ts";
import { createOmniRankApiClient } from "../../lib/api-client.ts";
import {
  createTypedUserSupabaseClient,
  getTypedAdminSupabaseClient,
  type Database,
} from "../supabase/client.ts";
import type { Tables, TablesInsert } from "../../types/generated/database.types.ts";

describe("Auto-Generated Typed DB & API Clients", () => {
  describe("Generated Database Types (database.types.ts)", () => {
    it("exports typed Supabase client factories backed by generated Database schema", () => {
      const userClient = createTypedUserSupabaseClient("test-token-123");
      const adminClient = getTypedAdminSupabaseClient();
      expect(typeof userClient.from).toBe("function");
      expect(typeof adminClient.from).toBe("function");

      // Compile-time type checks on core multi-tenant tables & RPCs
      type OrgRow = Tables<"organizations">;
      type BrandInsert = TablesInsert<"brands">;
      type ArticleRow = Tables<"articles">;
      type GenConfigRow = Tables<"content_generation_configs">;
      type ReserveRpcArgs = Database["public"]["Functions"]["reserve_generation_run"]["Args"];

      const sampleOrg: Pick<OrgRow, "id" | "name"> = { id: "org-1", name: "Acme" };
      const sampleBrand: Pick<BrandInsert, "organization_id" | "name"> = {
        organization_id: "org-1",
        name: "Acme Brand",
      };
      const sampleArticle: Pick<ArticleRow, "id" | "brand_id" | "status"> = {
        id: "art-1",
        brand_id: "brand-1",
        status: "drafting",
      };
      const sampleConfig: Pick<GenConfigRow, "cost_mode" | "execution_mode"> = {
        cost_mode: "quality_within_budget",
        execution_mode: "multi_agent",
      };
      const sampleRpcArgs: Pick<ReserveRpcArgs, "p_brand_id" | "p_idempotency_key"> = {
        p_brand_id: "brand-1",
        p_idempotency_key: "key-1",
      };

      expect(sampleOrg.name).toBe("Acme");
      expect(sampleBrand.name).toBe("Acme Brand");
      expect(sampleArticle.status).toBe("drafting");
      expect(sampleConfig.execution_mode).toBe("multi_agent");
      expect(sampleRpcArgs.p_idempotency_key).toBe("key-1");
    });

    it("includes all core OmniRank tables in generated database.types.ts", () => {
      const dbTypesPath = path.resolve(process.cwd(), "src/types/generated/database.types.ts");
      const content = fs.readFileSync(dbTypesPath, "utf8");
      const requiredTables = [
        "organizations",
        "brands",
        "articles",
        "opportunities",
        "keyword_sets",
        "content_outlines",
        "content_generation_configs",
        "google_oauth_connections",
        "org_subscriptions",
        "ai_budget_reservations",
      ];
      for (const table of requiredTables) {
        expect(content).toContain(`      ${table}: {`);
      }
      expect(content).toContain("      reserve_generation_run: {");
      expect(content).toContain("      complete_generation_run: {");
    });
  });

  describe("Generated OpenAPI 3.1 Spec & openapi-fetch Typed Client", () => {
    it("keeps openapi/omnirank.openapi.json strictly in sync with src/shared/api-schemas.ts (no drift)", () => {
      const specPath = path.resolve(process.cwd(), "openapi/omnirank.openapi.json");
      const committedSpec = JSON.parse(fs.readFileSync(specPath, "utf8"));
      const freshSpec = buildOpenApiDocument();
      expect(committedSpec).toEqual(freshSpec);
      expect(committedSpec.openapi).toBe("3.1.0");
      expect(Object.keys(committedSpec.paths).length).toBeGreaterThanOrEqual(12);
    });

    it("injects Bearer Authorization middleware and returns typed payloads for GET and POST", async () => {
      const seenRequests: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];

      const mockFetch: typeof globalThis.fetch = async (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const bodyText = req.method !== "GET" ? await req.clone().text() : "";
        seenRequests.push({
          url: req.url,
          method: req.method,
          auth: req.headers.get("authorization"),
          body: bodyText ? JSON.parse(bodyText) : null,
        });

        if (req.url.endsWith("/api/health")) {
          return new Response(
            JSON.stringify({
              status: "ok",
              service: "OmniRank Server",
              timestamp: "2026-12-18T00:00:00.000Z",
              nodeEnv: "test",
              authConfigured: true,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        if (req.url.includes("/api/ops/billing/org-123/checkout")) {
          return new Response(
            JSON.stringify({
              checkoutRequired: true,
              providerTransactionId: "txn_sandbox_001",
              environment: "sandbox",
              clientToken: "test_token",
            }),
            { status: 201, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      };

      const client = createOmniRankApiClient({
        baseUrl: "https://omnirank.test",
        getAccessToken: async () => "jwt-token-xyz",
        fetch: mockFetch,
      });

      const healthRes = await client.GET("/api/health");
      expect(healthRes.error).toBeUndefined();
      expect(healthRes.data?.status).toBe("ok");
      expect(healthRes.data?.authConfigured).toBe(true);

      const checkoutRes = await client.POST("/api/ops/billing/{orgId}/checkout", {
        params: { path: { orgId: "org-123" } },
        body: { planCode: "starter_monthly" },
      });
      expect(checkoutRes.error).toBeUndefined();
      expect(checkoutRes.data?.providerTransactionId).toBe("txn_sandbox_001");

      const unauthRes = await client.GET("/api/growth/{brandId}/summary", {
        params: { path: { brandId: "brand-999" } },
      });
      expect(unauthRes.data).toBeUndefined();
      expect((unauthRes.error as { error?: string } | undefined)?.error).toBe("Unauthorized");

      expect(seenRequests).toHaveLength(3);
      expect(seenRequests.every((r) => r.auth === "Bearer jwt-token-xyz")).toBe(true);
      expect(seenRequests[1].body).toEqual({ planCode: "starter_monthly" });
    });
  });

  describe("Pre-Commit Automatic Schema Typo Auto-Fixer", () => {
    it("automatically resolves common wrong/misspelled table names against real PostgreSQL tables", () => {
      const realTables = loadRealTableNames();
      expect(realTables.length).toBeGreaterThanOrEqual(70);

      expect(findClosestTableName("article_outlines", realTables)).toBe("content_outlines");
      expect(findClosestTableName("billing_subscriptions", realTables)).toBe("org_subscriptions");
      expect(findClosestTableName("content_opportunities", realTables)).toBe("opportunities");
      expect(findClosestTableName("artcles", realTables)).toBe("articles");
      // Already valid table returns null (no change)
      expect(findClosestTableName("content_outlines", realTables)).toBeNull();
      // Completely unrelated string returns null (never guesses dangerously)
      expect(findClosestTableName("totally_random_xyz_table", realTables)).toBeNull();
    });

    it("rewrites misspelled .from() calls in source code while preserving valid tables", () => {
      const realTables = loadRealTableNames();
      const input = `
        const a = await db.from("article_outlines").select("*");
        const b = await db.from('billing_subscriptions').select("id");
        const c = await db.from("articles").select("id");
      `;
      const result = autofixTableNamesInSource(input, realTables);
      expect(result.fixes).toEqual([
        { from: "article_outlines", to: "content_outlines" },
        { from: "billing_subscriptions", to: "org_subscriptions" },
      ]);
      expect(result.updated).toContain('.from("content_outlines")');
      expect(result.updated).toContain(".from('org_subscriptions')");
      expect(result.updated).toContain('.from("articles")');
    });
  });
});
