import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { tenancyRepo } from "../auth/tenancy.ts";
import { getOpportunityRepository } from "../opportunity/repository.ts";
import { getOpportunityEngine } from "../opportunity/engine.ts";
import { createScopedUserSupabaseClient } from "../supabase/client.ts";

const router = Router();
router.use(authenticateRequest);

async function resolveAuth(req: Request, brandId: string) {
  const ctx = req.securityContext;
  if (!ctx?.isAuthenticated || !ctx.userId) {
    return { error: "Authentication required", status: 401 as const };
  }
  const canAccess = await tenancyRepo.canAccessBrandAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  if (!canAccess) {
    return { error: "Forbidden: Not authorized for this brand", status: 403 as const };
  }
  return { error: null, status: 200 as const, userId: ctx.userId };
}

router.get("/:brandId", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const { status } = req.query;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const opps = await getOpportunityRepository(createScopedUserSupabaseClient(req.token)).listOpportunities(brandId, status as any);
    res.json({ opportunities: opps });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:brandId/:id", async (req: Request, res: Response) => {
  const { brandId, id } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const opp = await getOpportunityRepository(createScopedUserSupabaseClient(req.token)).getOpportunity(id, brandId);
    if (!opp) return void res.status(404).json({ error: "Opportunity not found" });
    res.json({ opportunity: opp });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:brandId/generate", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const orgId = await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token);
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });

    // Using user-scoped client to respect RLS during generation reads/writes
    const client = createScopedUserSupabaseClient(req.token);
    const engine = getOpportunityEngine(client);
    const created = await engine.generateOpportunities(brandId, orgId);
    
    res.json({
      success: true,
      createdCount: created.length,
      created,
      directCostUsd: 0,
      costBreakdown: {
        step: "signal_detection",
        label: "Brand Brain & Content Gap Signal Scan",
        directCostUsd: 0,
        provider: "brand_brain_engine",
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:brandId/:id/accept", async (req: Request, res: Response) => {
  const { brandId, id } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const opp = await getOpportunityRepository(createScopedUserSupabaseClient(req.token)).updateStatus(id, brandId, "accepted");
    res.json({ opportunity: opp });
  } catch (err: any) {
    res.status(403).json({ error: err.message });
  }
});

router.post("/:brandId/:id/dismiss", async (req: Request, res: Response) => {
  const { brandId, id } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const opp = await getOpportunityRepository(createScopedUserSupabaseClient(req.token)).updateStatus(id, brandId, "dismissed");
    res.json({ opportunity: opp });
  } catch (err: any) {
    res.status(403).json({ error: err.message });
  }
});

router.post("/:brandId/:id/create-article", async (req: Request, res: Response) => {
  const { brandId, id } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const client = createScopedUserSupabaseClient(req.token);
    const oppRepo = getOpportunityRepository(client);
    const existingOpp = await oppRepo.getOpportunity(id, brandId);
    if (!existingOpp) return void res.status(404).json({ error: "Opportunity not found" });

    const orgId =
      existingOpp.organizationId ||
      (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, req.securityContext?.isServiceRole));
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });

    const body = (req.body ?? {}) as { targetStage?: "ideation" | "in_progress"; openInEditor?: boolean };
    const desiredStatus = body.openInEditor
      ? "drafting"
      : body.targetStage === "ideation"
        ? "idea"
        : "drafting";

    // Auto-accept 'new' signals when promoted by an authorized user
    if (existingOpp.status === "new") {
      try {
        await oppRepo.updateStatus(id, brandId, "accepted");
      } catch {
        // continue if writer or already accepted
      }
    }

    let articleId: string | null = existingOpp.relatedArticleId || null;

    // Check if an article already references this opportunity
    if (!articleId) {
      const { data: linkedArt } = await client
        .from("articles")
        .select("id")
        .eq("brand_id", brandId)
        .eq("opportunity_id", id)
        .maybeSingle();
      if (linkedArt?.id) articleId = String(linkedArt.id);
    }

    // Create canonical article directly (supports all signal types and guarantees unique slug)
    if (!articleId) {
      const cleanTitle = (existingOpp.title || existingOpp.targetKeyword || "Untitled Content Draft").trim();
      const slugBase =
        cleanTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 56) || "signal-draft";
      const uniqueSlug = `${slugBase}-${Date.now().toString(36).slice(-5)}`;

      const { data: insertedArt, error: insertErr } = await client
        .from("articles")
        .insert({
          organization_id: orgId,
          brand_id: brandId,
          opportunity_id: id,
          schema_version: "1.0",
          status: desiredStatus,
          title: cleanTitle,
          slug: uniqueSlug,
          locale: "en",
          content_type: "blog_article",
          seo: existingOpp.targetKeyword ? { primaryKeyword: existingOpp.targetKeyword } : {},
          geo: {},
          metadata: {
            generatedFromOpportunity: id,
            summary: existingOpp.summary || "",
            targetKeyword: existingOpp.targetKeyword || "",
            rationale: existingOpp.rationale || "",
            priority: existingOpp.priorityScore >= 75 ? "high" : existingOpp.priorityScore >= 50 ? "medium" : "low",
            contentType: "blog_article",
          },
          sources: [],
          relationships: [],
          created_by: auth.userId,
        })
        .select("*")
        .single();

      if (insertErr) {
        // Fallback to RPC if direct insert encountered policy constraint
        const { data: rpcArtId, error: rpcErr } = await client.rpc("handoff_opportunity_to_article", {
          p_opportunity_id: id,
          p_brand_id: brandId,
        });
        if (rpcErr || !rpcArtId) {
          throw new Error(insertErr.message || rpcErr?.message || "Failed to create pipeline article from signal");
        }
        articleId = String(rpcArtId);
      } else if (insertedArt?.id) {
        articleId = String(insertedArt.id);
      }
    } else if (body.openInEditor) {
      // Ensure article moves into In-Progress ('drafting') when user clicks Start Research
      await client
        .from("articles")
        .update({ status: "drafting", updated_at: new Date().toISOString() })
        .eq("id", articleId)
        .eq("brand_id", brandId)
        .eq("status", "idea");
    }

    // Ensure a seeded working document exists so opening in BlockNote Editor has a structured starting canvas
    if (articleId) {
      const { data: existingDoc } = await client
        .from("article_working_documents")
        .select("article_id")
        .eq("article_id", articleId)
        .maybeSingle();

      if (!existingDoc) {
        const nowIso = new Date().toISOString();
        const titleText = (existingOpp.title || "Untitled Draft").trim();
        const starterEnvelope = {
          schemaVersion: "1.0",
          articleId,
          brandId,
          locale: "en",
          title: titleText,
          slug: "",
          document: {
            blocks: [
              {
                id: crypto.randomUUID(),
                type: "callout",
                schemaVersion: "1.0",
                content: {
                  variant: "info",
                  text: `Research Brief: ${existingOpp.summary || titleText}${existingOpp.rationale ? ` — ${existingOpp.rationale}` : ""}`,
                },
                attributes: {},
                provenance: { createdBy: auth.userId, createdAt: nowIso, aiGenerated: false },
              },
              {
                id: crypto.randomUUID(),
                type: "heading",
                schemaVersion: "1.0",
                content: { text: `Key Insights: ${titleText}`, level: 2 },
                attributes: { level: 2 },
                provenance: { createdBy: auth.userId, createdAt: nowIso, aiGenerated: false },
              },
              {
                id: crypto.randomUUID(),
                type: "paragraph",
                schemaVersion: "1.0",
                content: {
                  text: existingOpp.targetKeyword
                    ? `Target keyword focus: ${existingOpp.targetKeyword}. Start drafting your section or use Smart Block Rewrite and Optimize tools in the right panel.`
                    : "Start drafting your section here, or use the Studio AI & SEO tools on the right sidebar to expand and optimize.",
                },
                attributes: {},
                provenance: { createdBy: auth.userId, createdAt: nowIso, aiGenerated: false },
              },
            ],
          },
          metadata: { status: desiredStatus, generatedFromOpportunity: id },
          seo: existingOpp.targetKeyword ? { primaryKeyword: existingOpp.targetKeyword } : {},
          geo: {},
          sources: [],
          relationships: [],
          provenance: { createdBy: auth.userId, createdAt: nowIso },
        };

        await client.from("article_working_documents").upsert(
          {
            article_id: articleId,
            brand_id: brandId,
            organization_id: orgId,
            content: starterEnvelope,
            last_saved_by: auth.userId,
            saved_at: nowIso,
          },
          { onConflict: "article_id" }
        );
      }

      // Link opportunity -> article and mark in_progress so it moves cleanly out of unpromoted signals
      await client
        .from("opportunities")
        .update({
          status: "in_progress",
          related_article_id: articleId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("brand_id", brandId);
    }

    const { data: artRow } = articleId
      ? await client.from("articles").select("*").eq("id", articleId).eq("brand_id", brandId).maybeSingle()
      : { data: null };

    const mappedArticle = artRow
      ? {
          id: artRow.id,
          organizationId: artRow.organization_id,
          brandId: artRow.brand_id,
          opportunityId: artRow.opportunity_id ?? id,
          title: artRow.title,
          slug: artRow.slug,
          status: artRow.status,
          schemaVersion: artRow.schema_version,
          locale: artRow.locale || "en",
          seo: artRow.seo ?? {},
          geo: artRow.geo ?? {},
          metadata: artRow.metadata ?? {},
          createdBy: artRow.created_by,
          createdAt: artRow.created_at,
          updatedAt: artRow.updated_at,
        }
      : null;

    const opp = await oppRepo.getOpportunity(id, brandId);
    res.json({ opportunity: opp, articleId, article: mappedArticle, directCostUsd: 0 });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:brandId/:id/complete", async (req: Request, res: Response) => {
  const { brandId, id } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { articleId } = req.body;

  try {
    const opp = await getOpportunityRepository(createScopedUserSupabaseClient(req.token)).updateStatus(id, brandId, "completed", articleId);
    res.json({ opportunity: opp });
  } catch (err: any) {
    res.status(403).json({ error: err.message });
  }
});

export default router;
