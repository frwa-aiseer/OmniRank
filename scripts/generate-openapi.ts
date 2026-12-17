/**
 * Generates `openapi/omnirank.openapi.json` (OpenAPI 3.1.0) directly from
 * Zod v4 schemas in `src/shared/api-schemas.ts` using native `z.toJSONSchema()`.
 *
 * Run with: `bun run gen:openapi`
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  AiModelsResponseSchema,
  ArticleListResponseSchema,
  BillingCheckoutRequestSchema,
  BillingCheckoutResponseSchema,
  BillingStatusResponseSchema,
  ErrorResponseSchema,
  GenerateArticleRequestSchema,
  GenerateArticleResponseSchema,
  GrowthOAuthStartRequestSchema,
  GrowthOAuthStartResponseSchema,
  GrowthPropertiesUpdateRequestSchema,
  GrowthPropertiesUpdateResponseSchema,
  GrowthSummaryResponseSchema,
  GrowthSyncResponseSchema,
  HealthResponseSchema,
  OpportunityListResponseSchema,
  OverviewResponseSchema,
} from "../src/shared/api-schemas.ts";

function toSchema(schema: z.ZodType) {
  const raw = z.toJSONSchema(schema, { target: "draft-2020-12", unrepresentable: "any" }) as Record<string, unknown>;
  delete raw.$schema;
  return raw;
}

const jsonContent = (schema: z.ZodType) => ({
  "application/json": {
    schema: toSchema(schema),
  },
});

const errorResp = {
  description: "Error response",
  content: jsonContent(ErrorResponseSchema),
};

const pathParam = (name: string, description: string) => ({
  name,
  in: "path" as const,
  required: true,
  description,
  schema: { type: "string" },
});

export function buildOpenApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "OmniRank API",
      version: "3.5.0",
      description:
        "Auto-generated OpenAPI 3.1 specification for OmniRank's Express API. Generated from `src/shared/api-schemas.ts`.",
    },
    servers: [
      { url: "https://omnirank-production-91c3281f.up.railway.app", description: "Railway Production" },
      { url: "http://localhost:3000", description: "Local Development" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      "/api/health": {
        get: {
          operationId: "getHealth",
          summary: "Server health check",
          security: [],
          responses: {
            "200": { description: "Healthy", content: jsonContent(HealthResponseSchema) },
          },
        },
      },
      "/api/overview/{brandId}": {
        get: {
          operationId: "getBrandOverview",
          summary: "Authoritative brand overview metrics",
          parameters: [pathParam("brandId", "Brand UUID")],
          responses: {
            "200": { description: "Overview metrics", content: jsonContent(OverviewResponseSchema) },
            "401": errorResp,
            "403": errorResp,
            "500": errorResp,
          },
        },
      },
      "/api/growth/{brandId}/summary": {
        get: {
          operationId: "getGrowthSummary",
          summary: "Get Growth Brain GSC & GA4 summary metrics and recommendations",
          parameters: [
            pathParam("brandId", "Brand UUID"),
            {
              name: "days",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 7, maximum: 90, default: 30 },
            },
          ],
          responses: {
            "200": { description: "Growth summary", content: jsonContent(GrowthSummaryResponseSchema) },
            "401": errorResp,
            "403": errorResp,
            "500": errorResp,
          },
        },
      },
      "/api/growth/{brandId}/oauth/start": {
        post: {
          operationId: "startGrowthOAuth",
          summary: "Initiate PKCE-protected Google OAuth flow for GSC and/or GA4",
          parameters: [pathParam("brandId", "Brand UUID")],
          requestBody: {
            required: false,
            content: jsonContent(GrowthOAuthStartRequestSchema),
          },
          responses: {
            "200": { description: "OAuth authorization URL", content: jsonContent(GrowthOAuthStartResponseSchema) },
            "400": errorResp,
            "401": errorResp,
            "503": errorResp,
          },
        },
      },
      "/api/growth/{brandId}/properties": {
        post: {
          operationId: "saveGrowthProperties",
          summary: "Save authorized GSC site and GA4 property selection for a brand",
          parameters: [pathParam("brandId", "Brand UUID")],
          requestBody: {
            required: true,
            content: jsonContent(GrowthPropertiesUpdateRequestSchema),
          },
          responses: {
            "200": { description: "Saved connection", content: jsonContent(GrowthPropertiesUpdateResponseSchema) },
            "400": errorResp,
            "401": errorResp,
            "403": errorResp,
          },
        },
      },
      "/api/growth/{brandId}/sync": {
        post: {
          operationId: "syncGrowthMetrics",
          summary: "Synchronize GSC and GA4 metrics for a connected brand",
          parameters: [pathParam("brandId", "Brand UUID")],
          responses: {
            "200": { description: "Sync outcome", content: jsonContent(GrowthSyncResponseSchema) },
            "400": errorResp,
            "401": errorResp,
            "500": errorResp,
          },
        },
      },
      "/api/workflow/ai/models": {
        get: {
          operationId: "listAiModels",
          summary: "List live OpenRouter models available to OmniRouter",
          responses: {
            "200": { description: "Model catalog", content: jsonContent(AiModelsResponseSchema) },
            "401": errorResp,
          },
        },
      },
      "/api/workflow/generate-article/{brandId}": {
        post: {
          operationId: "generateArticle",
          summary: "Generate a complete canonical AI article from approved keywords & outline",
          parameters: [pathParam("brandId", "Brand UUID")],
          requestBody: {
            required: true,
            content: jsonContent(GenerateArticleRequestSchema),
          },
          responses: {
            "200": { description: "Deduplicated or completed article", content: jsonContent(GenerateArticleResponseSchema) },
            "201": { description: "Newly generated article", content: jsonContent(GenerateArticleResponseSchema) },
            "202": { description: "Concurrent generation still running", content: jsonContent(GenerateArticleResponseSchema) },
            "400": errorResp,
            "401": errorResp,
            "402": errorResp,
            "500": errorResp,
          },
        },
      },
      "/api/ops/billing/{orgId}/status": {
        get: {
          operationId: "getBillingStatus",
          summary: "Get Paddle Billing status, active plan, entitlements, and Alpha AI spend",
          parameters: [pathParam("orgId", "Organization UUID")],
          responses: {
            "200": { description: "Billing status", content: jsonContent(BillingStatusResponseSchema) },
            "401": errorResp,
            "403": errorResp,
          },
        },
      },
      "/api/ops/billing/{orgId}/checkout": {
        post: {
          operationId: "createBillingCheckout",
          summary: "Create a Paddle Billing Sandbox checkout transaction",
          parameters: [pathParam("orgId", "Organization UUID")],
          requestBody: {
            required: true,
            content: jsonContent(BillingCheckoutRequestSchema),
          },
          responses: {
            "200": { description: "Reused checkout session", content: jsonContent(BillingCheckoutResponseSchema) },
            "201": { description: "Created checkout session", content: jsonContent(BillingCheckoutResponseSchema) },
            "400": errorResp,
            "401": errorResp,
            "403": errorResp,
            "503": errorResp,
          },
        },
      },
      "/api/articles/{brandId}": {
        get: {
          operationId: "listBrandArticles",
          summary: "List canonical articles for a brand",
          parameters: [pathParam("brandId", "Brand UUID")],
          responses: {
            "200": { description: "Brand articles", content: jsonContent(ArticleListResponseSchema) },
            "401": errorResp,
            "403": errorResp,
          },
        },
      },
      "/api/opportunities/{brandId}": {
        get: {
          operationId: "listBrandOpportunities",
          summary: "List content opportunities for a brand",
          parameters: [pathParam("brandId", "Brand UUID")],
          responses: {
            "200": { description: "Brand opportunities", content: jsonContent(OpportunityListResponseSchema) },
            "401": errorResp,
            "403": errorResp,
          },
        },
      },
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const outPath = path.resolve(process.cwd(), "openapi/omnirank.openapi.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const doc = buildOpenApiDocument();
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log(`[gen:openapi] Generated ${outPath} (${Object.keys(doc.paths).length} paths).`);
}
