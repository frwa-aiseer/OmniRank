import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import { getServerEnv } from "./src/server/env.ts";
import { tenancyRouter } from "./src/server/routes/tenancy.ts";
import brandBrainRouter from "./src/server/routes/brand-brain.ts";
import articleRouter from "./src/server/routes/article.ts";
import opportunitiesRouter from "./src/server/routes/opportunities.ts";
import { researchRouter } from "./src/server/routes/research.ts";
import { publishingRouter } from "./src/server/routes/publishing.ts";
import { overviewRouter } from "./src/server/routes/overview.ts";
import { workflowV3Router } from "./src/server/routes/workflow-v3.ts";
import { growthRouter } from "./src/server/routes/growth.ts";
import { automationBillingRouter } from "./src/server/routes/automation-billing.ts";
import { siteRenewalRouter } from "./src/server/routes/site-renewal.ts";
import { startDurableRecurringScheduler } from "./src/server/automation/scheduler.ts";

async function startServer() {
  const app = express();
  const env = getServerEnv();
  const PORT = Number(process.env.PORT || env.PORT || 3000);

  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    })
  );

  // Tenancy and Authorization API
  app.use("/api/tenancy", tenancyRouter);

  // Brand Brain Core API
  app.use("/api/brand-brain", brandBrainRouter);

  // Article API (OR-P05)
  app.use("/api/articles", articleRouter);

  // Opportunity Engine API (OR-P06)
  app.use("/api/opportunities", opportunitiesRouter);

  // Research API (OR-P07)
  app.use("/api/research", researchRouter);

  // Publishing API (OR-P10)
  app.use("/api/publishing", publishingRouter);

  // Authoritative Overview API (OR-W01 V3.0)
  app.use("/api/overview", overviewRouter);

  // Unified V3.0 Workflow API (Website Knowledge, Discovery, Keywords, Outlines, AI Catalog, Social, RLS Diagnostics)
  app.use("/api/workflow", workflowV3Router);

  // Growth Brain API (OR-P11: GSC, GA4, Recommendations)
  app.use("/api/growth", growthRouter);

  // Automation Engine & Billing/Entitlements API (OR-P12)
  app.use("/api/ops", automationBillingRouter);

  // Site Renewal Engine (Old Website Decay Scan & Automated Remote Content Renewal)
  app.use("/api/site-renewal", siteRenewalRouter);

  // Health and Diagnostic API route
  app.get("/api/health", (req, res) => {
    res.json({
      status: "ok",
      service: "OmniRank Server",
      timestamp: new Date().toISOString(),
      nodeEnv: env.NODE_ENV,
      authConfigured: Boolean(env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
    });
  });

  // Auto-generated OpenAPI 3.1 specification
  app.get("/api/openapi.json", (_req, res) => {
    const specPath = path.join(process.cwd(), "openapi", "omnirank.openapi.json");
    if (!fs.existsSync(specPath)) {
      res.status(404).json({ error: "OpenAPI specification not generated. Run `bun run gen:openapi`." });
      return;
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.sendFile(specPath);
  });

  // Inngest Event Webhook Endpoint Placeholder
  app.post("/api/inngest", (req, res) => {
    res.json({
      message: "OmniRank Inngest Endpoint active",
      received: true,
    });
  });

  // Vite middleware for development vs static build for production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true" ? false : undefined,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[OmniRank] Server running on http://0.0.0.0:${PORT}`);
    if (process.env.DISABLE_RECURRING_SCHEDULER !== "true") {
      startDurableRecurringScheduler(Number(process.env.SCHEDULER_INTERVAL_MS || 30_000));
    }
  });
}

startServer().catch((err) => {
  console.error("[OmniRank Server Startup Error]:", err);
  process.exit(1);
});
