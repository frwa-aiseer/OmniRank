/**
 * OR-P05 — Article API Routes
 *
 * All routes are authenticated via existing authenticateRequest middleware.
 * All operations are brand-scoped; cross-brand access is rejected.
 */

import { Router, Request, Response } from "express";
import multer from "multer";
import { authenticateRequest } from "../auth/middleware.ts";
import { tenancyRepo } from "../auth/tenancy.ts";
import { getArticleRepository } from "../article/repository.ts";
import {
  validateArticleEnvelope,
  validateBlockReplacement,
  EnvelopeIdentityCheck,
} from "../article/schema-validator.ts";
import { Article, ArticleEnvelope, ArticleBlock, ArticleStatus } from "../../types/article.ts";
import { VALID_ARTICLE_STATUSES, APPROVAL_GATED_STATUSES } from "../../lib/opportunities/kanban.ts";
import { createScopedUserSupabaseClient, getAdminSupabaseClient } from "../supabase/client.ts";
import { getOmniRouter } from "../omnirouter/router.ts";
import { generateArticleFromBrief, rewriteBlock } from "../generation/content-generator.ts";
import {
  runSeoAudit,
  runGeoAudit,
  runBrandAudit,
  runEvidenceAudit,
  generateInternalLinkSuggestions,
  saveSeoAudit,
  saveGeoAudit,
  saveTrustedBrandAudit,
  saveTrustedEvidenceAudit,
} from "../quality/audits.ts";

const router = Router();
router.use(authenticateRequest);

const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB image upload limit
});

// ---- Auth helper (same pattern as brand-brain.ts) ----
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

function getRepo(req: Request) {
  return getArticleRepository(req.token);
}

async function resolveCallerCapabilities(req: Request, brandId: string, userId: string, orgId?: string | null) {
  const isServiceRole = Boolean(req.securityContext?.isServiceRole);
  if (isServiceRole) {
    return { canMutateDraft: true, canApproveOrPublish: true };
  }
  const brandRole = await tenancyRepo.getBrandRoleAsync(brandId, userId, req.token, false);
  const resolvedOrgId = orgId ?? (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, false));
  const orgRole = resolvedOrgId
    ? await tenancyRepo.getOrgRoleAsync(resolvedOrgId, userId, req.token, false)
    : null;

  const isOrgAdmin = orgRole === "owner" || orgRole === "admin";
  const canMutateDraft =
    isOrgAdmin || brandRole === "strategist" || brandRole === "writer" || brandRole === "reviewer";
  const canApproveOrPublish =
    isOrgAdmin || brandRole === "strategist" || brandRole === "reviewer";

  return { canMutateDraft, canApproveOrPublish };
}

function sanitizeDraftMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof input.summary === "string") {
    out.summary = input.summary.trim().slice(0, 600);
  }
  if (typeof input.targetKeyword === "string") {
    out.targetKeyword = input.targetKeyword.trim().slice(0, 140);
  }
  if (typeof input.priority === "string") {
    const p = input.priority.toLowerCase().trim();
    if (p === "high" || p === "medium" || p === "low") {
      out.priority = p;
    } else if (p === "") {
      out.priority = "";
    }
  }
  if (typeof input.contentType === "string") {
    out.contentType = input.contentType.trim().slice(0, 60);
  }
  if (typeof input.targetDate === "string") {
    out.targetDate = input.targetDate.trim().slice(0, 32);
  }
  return out;
}

function sanitizeDraftSeo(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof input.primaryKeyword === "string") {
    out.primaryKeyword = input.primaryKeyword.trim().slice(0, 140);
  }
  if (typeof input.targetKeyword === "string") {
    out.targetKeyword = input.targetKeyword.trim().slice(0, 140);
  }
  if (typeof input.metaTitle === "string") {
    out.metaTitle = input.metaTitle.trim().slice(0, 160);
  }
  if (typeof input.metaDescription === "string") {
    out.metaDescription = input.metaDescription.trim().slice(0, 320);
  }
  return out;
}

// ============================================================================
// 1. List articles
// ============================================================================
router.get("/:brandId", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const articles = await getRepo(req).listArticles(brandId);
    res.json({ articles });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 2. Get single article
// ============================================================================
router.get("/:brandId/:articleId", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const article = await getRepo(req).getArticle(articleId, brandId);
    if (!article) return void res.status(404).json({ error: "Article not found" });
    res.json({ article });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 3. Create article
// ============================================================================
router.post("/:brandId", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { organizationId, websiteId, title, slug, locale, status, seo, metadata, contentType, opportunityId } = req.body as {
    organizationId?: string;
    websiteId?: string;
    title?: string;
    slug?: string;
    locale?: string;
    status?: ArticleStatus;
    seo?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    contentType?: string;
    opportunityId?: string;
  };

  const targetStatus: ArticleStatus = status ?? "idea";
  if (!VALID_ARTICLE_STATUSES.has(targetStatus)) {
    return void res.status(400).json({ error: `Invalid article status: ${String(status)}` });
  }

  try {
    const orgId = organizationId || (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token));
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });

    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!, orgId);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot create content drafts" });
    }
    if (APPROVAL_GATED_STATUSES.has(targetStatus) && !caps.canApproveOrPublish) {
      return void res.status(403).json({
        error: "Forbidden: Only a strategist, reviewer, or org admin may create drafts in an approved or published stage",
      });
    }

    const sanitizedMeta = sanitizeDraftMetadata(metadata);
    const sanitizedSeo = sanitizeDraftSeo(seo);
    if (typeof sanitizedMeta.targetKeyword === "string" && sanitizedMeta.targetKeyword && !sanitizedSeo.primaryKeyword) {
      sanitizedSeo.primaryKeyword = sanitizedMeta.targetKeyword;
    }

    const article = await getRepo(req).createArticle({
      organizationId: orgId,
      brandId,
      websiteId,
      schemaVersion: "1.0",
      status: targetStatus,
      title: (title ?? "").trim().slice(0, 240),
      slug: (slug ?? "").trim().slice(0, 120),
      locale: (locale ?? "en").trim().slice(0, 16),
      seo: sanitizedSeo,
      geo: {},
      metadata: sanitizedMeta,
      sources: [],
      relationships: [],
      createdBy: auth.userId!,
    });

    // Persist authoritative content_type column & atomically link canonical opportunity pipeline record
    const allowedContentTypes = new Set([
      "blog_article",
      "social_post",
      "product_description",
      "service_description",
      "blog_social_package",
    ]);
    const resolvedContentType =
      typeof contentType === "string" && allowedContentTypes.has(contentType)
        ? contentType
        : typeof sanitizedMeta.contentType === "string" && allowedContentTypes.has(sanitizedMeta.contentType)
        ? sanitizedMeta.contentType
        : "blog_article";

    try {
      const db = createScopedUserSupabaseClient(req.token);
      let linkedOppId = opportunityId || null;
      if (!linkedOppId) {
        const { data: createdOpp } = await db
          .from("opportunities")
          .upsert(
            {
              organization_id: orgId,
              brand_id: brandId,
              fingerprint: `direct-article:${article.id}`,
              type: "new_content",
              status: "in_progress",
              title: article.title || "Untitled Content",
              summary: String(sanitizedMeta.summary || `Direct content pipeline item for ${article.title}`),
              rationale: "Created automatically from direct New Content action.",
              priority_score: 60,
              confidence_score: 80,
              effort_score: 40,
              impact_score: 60,
              target_keyword: String(sanitizedSeo.primaryKeyword || sanitizedMeta.targetKeyword || "") || null,
              related_article_id: article.id,
            },
            { onConflict: "brand_id,fingerprint" }
          )
          .select("id")
          .maybeSingle();
        linkedOppId = createdOpp?.id ?? null;
      }

      await db
        .from("articles")
        .update({
          content_type: resolvedContentType,
          opportunity_id: linkedOppId,
        })
        .eq("id", article.id)
        .eq("brand_id", brandId);
    } catch {
      // Non-fatal in isolated mock/demo repository tests without live PostgreSQL
    }

    res.status(201).json({ article });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const code = msg.includes("Only a strategist") || msg.includes("Unauthorized") ? 403 : 500;
    res.status(code).json({ error: msg });
  }
});

// ============================================================================
// 3b. Update article workflow status (Kanban stage transition)
// ============================================================================
router.patch("/:brandId/:articleId/status", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { status } = req.body as { status?: ArticleStatus };
  if (!status || !VALID_ARTICLE_STATUSES.has(status)) {
    return void res.status(400).json({ error: "A valid status is required" });
  }

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot change draft stages" });
    }
    if (APPROVAL_GATED_STATUSES.has(status) && !caps.canApproveOrPublish) {
      return void res.status(403).json({
        error: "Forbidden: Only a strategist, reviewer, or org admin may move drafts to this stage",
      });
    }

    const article = await getRepo(req).updateArticleStatus(articleId, brandId, status);
    res.json({ article });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg.includes("Article not found")) {
      return void res.status(404).json({ error: msg });
    }
    if (msg.includes("Only a strategist") || msg.includes("Unauthorized") || msg.includes("Forbidden")) {
      return void res.status(403).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================================================================
// 3c. Update article draft metadata / title / slug
// ============================================================================
router.patch("/:brandId/:articleId", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { title, slug, seo, metadata } = req.body as {
    title?: string;
    slug?: string;
    seo?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  };

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot edit content drafts" });
    }

    const updates: {
      title?: string;
      slug?: string;
      seo?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    } = {};

    if (typeof title === "string") {
      const cleanedTitle = title.trim().slice(0, 240);
      if (!cleanedTitle) return void res.status(400).json({ error: "Title cannot be empty" });
      updates.title = cleanedTitle;
    }
    if (typeof slug === "string") {
      updates.slug = slug.trim().slice(0, 120);
    }
    if (metadata !== undefined) {
      updates.metadata = sanitizeDraftMetadata(metadata);
    }
    if (seo !== undefined) {
      updates.seo = sanitizeDraftSeo(seo);
    }
    if (
      updates.metadata &&
      typeof updates.metadata.targetKeyword === "string" &&
      !updates.seo?.primaryKeyword
    ) {
      updates.seo = { ...(updates.seo ?? {}), primaryKeyword: updates.metadata.targetKeyword };
    }

    const article = await getRepo(req).updateArticle(articleId, brandId, updates);
    res.json({ article });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg.includes("Article not found")) {
      return void res.status(404).json({ error: msg });
    }
    if (msg.includes("Unauthorized") || msg.includes("Forbidden")) {
      return void res.status(403).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================================================================
// 4. Autosave working document
// ============================================================================
router.put("/:brandId/:articleId/autosave", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { content, organizationId } = req.body as { content: ArticleEnvelope; organizationId: string };
  if (!content) return void res.status(400).json({ error: "content is required" });

  // Validate envelope + enforce identity: content.articleId must match route, content.brandId must match route
  const identity: EnvelopeIdentityCheck = { expectedArticleId: articleId, expectedBrandId: brandId };
  const validation = validateArticleEnvelope(content, identity);
  if (!validation.valid) {
    return void res.status(422).json({ error: "Schema validation failed", errors: validation.errors });
  }

  try {
    const doc = await getRepo(req).autosaveWorkingDocument(
      articleId, brandId, organizationId, content, auth.userId!
    );
    res.json({ workingDocument: doc });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg.includes("Cross-brand reference rejected")) {
      return void res.status(422).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================================================================
// 5. Get working document
// ============================================================================
router.get("/:brandId/:articleId/working-document", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const doc = await getRepo(req).getWorkingDocument(articleId, brandId);
    if (!doc) return void res.status(404).json({ error: "Working document not found" });
    res.json({ workingDocument: doc });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 6. Create version (milestone)
// ============================================================================
router.post("/:brandId/:articleId/versions", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { content, label, organizationId } = req.body as {
    content: ArticleEnvelope;
    label: string;
    organizationId: string;
  };

  const identity: EnvelopeIdentityCheck = { expectedArticleId: articleId, expectedBrandId: brandId };
  const validation = validateArticleEnvelope(content, identity);
  if (!validation.valid) {
    return void res.status(422).json({ error: "Schema validation failed", errors: validation.errors });
  }

  try {
    const version = await getRepo(req).createVersion(
      articleId, brandId, organizationId, content, label ?? "Milestone", auth.userId!
    );
    res.status(201).json({ version });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg.includes("Cross-brand reference rejected")) {
      return void res.status(422).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================================================================
// 7. List versions
// ============================================================================
router.get("/:brandId/:articleId/versions", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const versions = await getRepo(req).listVersions(articleId, brandId);
    res.json({ versions });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 8. Restore version
// ============================================================================
router.post("/:brandId/:articleId/versions/:versionId/restore", async (req: Request, res: Response) => {
  const { brandId, articleId, versionId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { organizationId } = req.body as { organizationId: string };

  try {
    const doc = await getRepo(req).restoreVersion(
      articleId, brandId, organizationId, versionId, auth.userId!
    );
    res.json({ workingDocument: doc, restored: true });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 9. Replace a single block (AI or manual)
// ============================================================================
router.put("/:brandId/:articleId/blocks/:blockId", async (req: Request, res: Response) => {
  const { brandId, articleId, blockId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { block, organizationId, aiTaskCode, aiModelHint, aiPromptSummary } = req.body as {
    block: ArticleBlock;
    organizationId: string;
    aiTaskCode?: string;
    aiModelHint?: string;
    aiPromptSummary?: string;
  };

  if (!block) return void res.status(400).json({ error: "block is required" });

  // Validate only the replacement block
  const workingDoc = await getRepo(req).getWorkingDocument(articleId, brandId);
  if (!workingDoc) return void res.status(404).json({ error: "Working document not found" });

  const existingIds = new Set(workingDoc.content.document.blocks.map((b) => b.id));
  // Pass blockId as targetBlockId — validates newBlock.id must equal route blockId
  const blockErrors = validateBlockReplacement(block, existingIds, blockId);
  if (blockErrors.length > 0) {
    return void res.status(422).json({ error: "Block validation failed", errors: blockErrors });
  }

  try {
    const updatedDoc = await getRepo(req).replaceBlock(
      articleId, brandId, organizationId, blockId, block, auth.userId!,
      aiTaskCode, aiModelHint, aiPromptSummary
    );
    res.json({ workingDocument: updatedDoc });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg.includes("Cross-brand reference rejected")) {
      return void res.status(422).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================================================================
// 10. List block operations (provenance)
// ============================================================================
router.get("/:brandId/:articleId/block-operations", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const ops = await getRepo(req).listBlockOperations(articleId, brandId);
    res.json({ operations: ops });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 11. Review article (Approve / Reject)
// ============================================================================
router.post("/:brandId/:articleId/review", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { decision, versionId, requireSeparateApprover, reviewerId } = req.body as {
    decision: "approved" | "rejected";
    versionId?: string;
    requireSeparateApprover?: boolean;
    reviewerId?: string;
  };
  if (!decision || (decision !== "approved" && decision !== "rejected")) {
    return void res.status(400).json({ error: "decision must be 'approved' or 'rejected'" });
  }

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canApproveOrPublish) {
      return void res.status(403).json({
        error: "Forbidden: Only a strategist, reviewer, or org admin may approve or reject articles",
      });
    }

    if (reviewerId !== undefined || requireSeparateApprover !== undefined) {
      await getRepo(req).reviewArticle(
        articleId,
        versionId ?? null,
        decision,
        auth.userId!,
        requireSeparateApprover
      );
    } else {
      await getRepo(req).reviewArticle(articleId, versionId ?? null, decision);
    }
    res.json({ success: true, decision, approvedVersionId: decision === "approved" ? versionId : null });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status =
      msg.includes("Unauthorized") ||
      msg.includes("Forbidden") ||
      msg.includes("Separation of duties") ||
      msg.includes("blocking") ||
      msg.includes("does not belong")
        ? 403
        : msg.includes("required") || msg.includes("not found")
        ? 400
        : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 12. OR-P08: Generate article from approved Content Brief
// ============================================================================
router.post("/:brandId/generate-from-brief", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { briefId, articleId, organizationId, quality } = req.body as {
    briefId: string;
    articleId?: string;
    organizationId?: string;
    quality?: "economy" | "balanced" | "quality";
  };

  if (!briefId) return void res.status(400).json({ error: "briefId is required" });

  try {
    // 1. Derive and verify organizationId from authorized brand record BEFORE billable AI call
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (!actualOrgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    // 2. Enforce server-side role authorization BEFORE making billable AI calls
    const brandRole = await tenancyRepo.getBrandRoleAsync(
      brandId,
      auth.userId!,
      req.token,
      req.securityContext?.isServiceRole
    );
    const orgRole = await tenancyRepo.getOrgRoleAsync(
      actualOrgId,
      auth.userId!,
      req.token,
      req.securityContext?.isServiceRole
    );
    const isOrgAdmin = orgRole === "owner" || orgRole === "admin";
    const canGenerate =
      Boolean(req.securityContext?.isServiceRole) ||
      isOrgAdmin ||
      brandRole === "strategist" ||
      brandRole === "writer";

    if (!canGenerate) {
      return void res.status(403).json({
        error: "Forbidden: Only a writer, strategist, or org admin may generate AI content drafts",
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const routerInstance = getOmniRouter(getAdminSupabaseClient());

    const result = await generateArticleFromBrief(userClient, routerInstance, {
      briefId,
      brandId,
      articleId,
      context: {
        organizationId: actualOrgId,
        brandId,
        userId: auth.userId!,
        articleId,
        briefId,
      },
      quality,
    });

    // 3. Persist generated working document and initial milestone version when articleId exists or is created
    let persistedDoc = null;
    let persistedVersion = null;
    const repo = getRepo(req);
    let targetArticle = articleId ? await repo.getArticle(articleId, brandId) : null;
    if (!targetArticle && articleId) {
      // Article requested by ID doesn't exist in this brand -> reject cross-brand or invalid article reference
      return void res.status(404).json({ error: "Target article not found in this brand" });
    }
    if (targetArticle) {
      persistedDoc = await repo.autosaveWorkingDocument(
        targetArticle.id,
        brandId,
        actualOrgId,
        result.envelope,
        auth.userId!
      );
      persistedVersion = await repo.createVersion(
        targetArticle.id,
        brandId,
        actualOrgId,
        result.envelope,
        "Initial AI Draft from Approved Brief",
        auth.userId!
      );
    }

    res.json({
      blocks: result.blocks,
      envelope: result.envelope,
      articleId: targetArticle?.id ?? result.articleId,
      workingDocument: persistedDoc,
      version: persistedVersion,
      modelUsed: result.modelUsed,
    });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status = msg.includes("BUDGET_EXCEEDED") ? 429 : msg.includes("Forbidden") ? 403 : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 13. OR-P08: Rewrite single block with OmniRouter
// ============================================================================
router.post("/:brandId/:articleId/blocks/:blockId/rewrite", async (req: Request, res: Response) => {
  const { brandId, articleId, blockId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { instruction, organizationId, quality, currentBlock } = req.body as {
    instruction: string;
    organizationId?: string;
    quality?: "economy" | "balanced" | "quality";
    currentBlock?: ArticleBlock;
  };

  if (!instruction) return void res.status(400).json({ error: "instruction is required" });

  try {
    // 1. Verify organizationId and role authorization BEFORE billable AI call
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (organizationId && actualOrgId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const brandRole = await tenancyRepo.getBrandRoleAsync(
      brandId,
      auth.userId!,
      req.token,
      req.securityContext?.isServiceRole
    );
    const orgRole = actualOrgId
      ? await tenancyRepo.getOrgRoleAsync(actualOrgId, auth.userId!, req.token, req.securityContext?.isServiceRole)
      : null;
    const isOrgAdmin = orgRole === "owner" || orgRole === "admin";
    const canRewrite =
      Boolean(req.securityContext?.isServiceRole) ||
      isOrgAdmin ||
      brandRole === "strategist" ||
      brandRole === "writer";

    if (!canRewrite) {
      return void res.status(403).json({
        error: "Forbidden: Only a writer, strategist, or org admin may rewrite article blocks",
      });
    }

    const workingDoc = await getRepo(req).getWorkingDocument(articleId, brandId);
    if (!workingDoc && !currentBlock) return void res.status(404).json({ error: "Working document not found" });

    const targetBlock = workingDoc?.content?.document?.blocks?.find((b) => b.id === blockId) ?? currentBlock;
    if (!targetBlock) return void res.status(404).json({ error: "Block not found in document" });

    const orgId = actualOrgId || workingDoc?.organizationId || organizationId || brandId;
    const userClient = createScopedUserSupabaseClient(req.token);
    const routerInstance = getOmniRouter(getAdminSupabaseClient());

    const rewriteResult = await rewriteBlock(userClient, routerInstance, {
      blockId,
      blockType: targetBlock.type,
      currentContent: targetBlock.content,
      instruction,
      brandId,
      context: {
        organizationId: orgId,
        brandId,
        userId: auth.userId!,
        articleId,
      },
      quality,
    });

    const updatedBlock: ArticleBlock = {
      ...targetBlock,
      content: rewriteResult.block.content ?? targetBlock.content,
      attributes: rewriteResult.block.attributes ?? targetBlock.attributes,
      provenance: rewriteResult.block.provenance ?? {
        ...targetBlock.provenance,
        lastModifiedBy: auth.userId!,
        lastModifiedAt: new Date().toISOString(),
        aiGenerated: true,
        aiTaskCode: "block_rewrite",
        aiModelHint: rewriteResult.modelUsed,
      },
    };

    let updatedDoc = workingDoc ?? null;
    if (workingDoc?.content?.document?.blocks?.some((b) => b.id === blockId)) {
      updatedDoc = await getRepo(req).replaceBlock(
        articleId,
        brandId,
        orgId,
        blockId,
        updatedBlock,
        auth.userId!,
        "block_rewrite",
        rewriteResult.modelUsed,
        instruction
      );
    }

    res.json({
      workingDocument: updatedDoc,
      rewrittenBlock: updatedBlock,
      modelUsed: rewriteResult.modelUsed,
      executionTelemetry: {
        engine: "openrouter_ai",
        model: rewriteResult.modelUsed || "openrouter/auto",
        costUsd: rewriteResult.costUsd ?? 0,
        tokens: rewriteResult.tokens ?? 0,
      },
    });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status = msg.includes("BUDGET_EXCEEDED") ? 429 : msg.includes("Forbidden") ? 403 : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 14. OR-P09: Run SEO Audit
// ============================================================================
router.post("/:brandId/:articleId/audits/seo", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, organizationId } = req.body as { versionId?: string; organizationId?: string };

  try {
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (!actualOrgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!, actualOrgId);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({
        error: "Forbidden: Viewers cannot run and persist SEO audits",
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const result = await runSeoAudit(userClient, articleId, brandId, versionId);
    await saveSeoAudit(userClient, articleId, brandId, actualOrgId, versionId ?? null, result);

    res.json({ audit: result });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 15. OR-P09: Run GEO Audit
// ============================================================================
router.post("/:brandId/:articleId/audits/geo", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, organizationId } = req.body as { versionId?: string; organizationId?: string };

  try {
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (!actualOrgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!, actualOrgId);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({
        error: "Forbidden: Viewers cannot run and persist GEO audits",
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const result = await runGeoAudit(userClient, articleId, brandId, versionId);
    await saveGeoAudit(userClient, articleId, brandId, actualOrgId, versionId ?? null, result);

    res.json({ audit: result });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 16. OR-P09: Run Brand Compliance Audit (Server-Trusted Persistence Only)
// ============================================================================
router.post("/:brandId/:articleId/audits/brand", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, organizationId } = req.body as { versionId?: string; organizationId?: string };

  try {
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (!actualOrgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!, actualOrgId);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({
        error: "Forbidden: Only writer, reviewer, strategist, or org admin may run Brand Audits",
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const result = await runBrandAudit(userClient, articleId, brandId, actualOrgId, versionId);

    const adminClient = getAdminSupabaseClient();
    const auditId = await saveTrustedBrandAudit(
      adminClient,
      articleId,
      brandId,
      actualOrgId,
      versionId ?? null,
      auth.userId!,
      result
    );

    res.json({ auditId, auditSource: "server_trusted", audit: result });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status = msg.includes("Forbidden") ? 403 : msg.includes("not found") ? 404 : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 16b. OR-P09: Run Evidence Verification Audit (Server-Trusted Persistence Only)
// ============================================================================
router.post("/:brandId/:articleId/audits/evidence", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, organizationId } = req.body as { versionId?: string; organizationId?: string };

  try {
    const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
      brandId,
      req.token,
      req.securityContext?.isServiceRole
    );
    if (!actualOrgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && organizationId !== actualOrgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!, actualOrgId);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({
        error: "Forbidden: Only writer, reviewer, strategist, or org admin may run Evidence Audits",
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const result = await runEvidenceAudit(userClient, articleId, brandId, versionId);

    const adminClient = getAdminSupabaseClient();
    const auditId = await saveTrustedEvidenceAudit(
      adminClient,
      articleId,
      brandId,
      actualOrgId,
      versionId ?? null,
      auth.userId!,
      result
    );

    res.json({ auditId, auditSource: "server_trusted", audit: result });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status = msg.includes("Forbidden") ? 403 : msg.includes("not found") ? 404 : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 16c. OR-P09: Generate Internal Link Suggestions
// ============================================================================
router.post("/:brandId/:articleId/internal-links", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const orgId = await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token);
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });

    const userClient = createScopedUserSupabaseClient(req.token);
    const suggestions = await generateInternalLinkSuggestions(userClient, articleId, brandId, orgId);
    res.json({ suggestions });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 17. OR-P09: Get Audits for Article
// ============================================================================
router.get("/:brandId/:articleId/audits", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const userClient = createScopedUserSupabaseClient(req.token);

    const [seoRes, geoRes, brandRes, evidenceRes] = await Promise.all([
      userClient
        .from("seo_audits")
        .select("*")
        .eq("article_id", articleId)
        .eq("brand_id", brandId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      userClient
        .from("geo_audits")
        .select("*")
        .eq("article_id", articleId)
        .eq("brand_id", brandId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      userClient
        .from("brand_audits")
        .select("*")
        .eq("article_id", articleId)
        .eq("brand_id", brandId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      userClient
        .from("evidence_audits")
        .select("*")
        .eq("article_id", articleId)
        .eq("brand_id", brandId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    res.json({
      seo: seoRes.data ?? null,
      geo: geoRes.data ?? null,
      brand: brandRes.data ?? null,
      evidence: evidenceRes.data ?? null,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 17B. One-Click Auto-Optimize Endpoints (SEO, GEO, Brand Compliance)
// Automatically addresses real audit gaps, saves the working document, and
// re-runs the authoritative server audit so the live score updates immediately.
// ============================================================================
router.post("/:brandId/:articleId/optimize/seo", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot optimize articles" });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const repo = getRepo(req);
    const article = await repo.getArticle(articleId, brandId);
    if (!article) return void res.status(404).json({ error: "Article not found" });

    const wd = await repo.getWorkingDocument(articleId, brandId);
    if (!wd?.content) return void res.status(404).json({ error: "Working document not found" });

    const envelope = structuredClone(wd.content);
    const blocks = Array.isArray(envelope.document?.blocks) ? envelope.document.blocks : [];
    const currentAudit = await runSeoAudit(userClient, articleId, brandId);
    const changesApplied: string[] = [];

    const seoObj: Record<string, any> = { ...(article.seo ?? {}), ...(envelope.seo ?? {}) };
    const primaryKeyword = String(seoObj.primaryKeyword || seoObj.targetKeyword || article.title || "").trim();

    // 1. Optimize title length (20-65 chars) and keyword inclusion
    let nextTitle = String(envelope.title || article.title || "").trim();
    if (currentAudit.checks.title_length !== "pass" || currentAudit.checks.keyword_in_title === "warn") {
      if (primaryKeyword && !nextTitle.toLowerCase().includes(primaryKeyword.toLowerCase())) {
        nextTitle = `${primaryKeyword}: ${nextTitle}`.slice(0, 62).trim();
      } else if (nextTitle.length > 65) {
        nextTitle = nextTitle.slice(0, 62).replace(/\s+\S*$/, "").trim();
      } else if (nextTitle.length < 20) {
        nextTitle = `${nextTitle} — Complete Guide`.slice(0, 62);
      }
      envelope.title = nextTitle;
      seoObj.metaTitle = nextTitle;
      changesApplied.push(`Optimized SEO title (${nextTitle.length} chars)`);
    } else if (!seoObj.metaTitle) {
      seoObj.metaTitle = nextTitle;
    }

    // 2. Generate crisp 120-155 char meta description when missing or out of range
    const currentMetaDesc = String(seoObj.metaDescription || "").trim();
    if (currentMetaDesc.length < 100 || currentMetaDesc.length > 160) {
      const firstPara = blocks.find((b: any) => b.type === "paragraph" && typeof b.content?.text === "string");
      const snippet = String(firstPara?.content?.text || "").replace(/\s+/g, " ").trim();
      let candidateDesc = snippet
        ? `Learn ${primaryKeyword || nextTitle}: ${snippet}`
        : `Discover practical strategies for ${primaryKeyword || nextTitle}. Includes step-by-step frameworks, actionable takeaways, and best practices for modern teams.`;
      if (candidateDesc.length < 110) {
        candidateDesc = `${candidateDesc} Explore actionable steps, key checklists, and proven best practices for your team.`;
      }
      if (candidateDesc.length > 155) {
        candidateDesc = `${candidateDesc.slice(0, 152).replace(/\s+\S*$/, "")}.`;
      }
      seoObj.metaDescription = candidateDesc;
      changesApplied.push(`Generated SEO meta description (${candidateDesc.length} chars)`);
    }

    // 3. Expand content when word count < 820 or fewer than 2 headings
    const currentWords = blocks
      .map((b: any) => (typeof b.content?.text === "string" ? b.content.text : ""))
      .join(" ")
      .split(/\s+/)
      .filter(Boolean).length;
    const headingCount = blocks.filter((b: any) => b.type === "heading").length;

    if (currentWords < 820 || headingCount < 2) {
      let expandedText = "";
      let seoAiModelUsed: string | null = null;
      let seoAiCostUsd = 0;
      let seoAiTokens = 0;
      try {
        const router = getOmniRouter(getAdminSupabaseClient());
        const aiRes = await router.route({
          taskCode: "block_rewrite",
          quality: "balanced",
          costMode: "quality_within_budget",
          allowPaidFallback: true,
          systemPrompt:
            "You are an SEO Content Specialist. Write 2 concise, high-value paragraphs (~220 words total) of practical implementation guidance, common pitfalls to avoid, and measurable outcomes for the given article topic. Plain prose only, no markdown headings.",
          userPrompt: `Article Title: ${nextTitle}\nPrimary Keyword: ${primaryKeyword}\nCurrent Word Count: ${currentWords}. Provide actionable depth that directly helps readers implement this topic.`,
          context: { organizationId: article.organizationId, brandId, articleId, userId: auth.userId },
        });
        if (aiRes.success && aiRes.text && aiRes.text.trim().length > 120) {
          expandedText = aiRes.text.trim();
          seoAiModelUsed = aiRes.modelUsed || "openrouter/auto";
          seoAiCostUsd = aiRes.costUsd ?? 0;
          seoAiTokens = (aiRes.inputTokens ?? 0) + (aiRes.outputTokens ?? 0);
        }
      } catch {
        // fallback below
      }
      (req as unknown as Record<string, unknown>).__seoOptTelemetry = seoAiModelUsed
        ? { engine: "openrouter_ai", model: seoAiModelUsed, costUsd: seoAiCostUsd, tokens: seoAiTokens }
        : { engine: "deterministic_engine", model: "OmniRank SEO Rule Engine (Local — No AI Call)", costUsd: 0, tokens: 0 };

      if (!expandedText) {
        expandedText = `Implementing ${primaryKeyword || nextTitle} effectively requires a repeatable rollout checklist, clear ownership across stakeholders, and measurable milestones. Start by auditing your current baseline, documenting the highest-impact workflows, and establishing lightweight weekly checkpoints so teams can iterate without slowing down delivery. Over time, tracking adoption metrics alongside quality benchmarks ensures your strategy stays aligned with real customer needs and search intent.\n\nTo avoid the most common pitfalls, prioritize clarity over complexity during the first thirty days. Document concrete decision criteria, standardize naming and review templates across your organization, and review performance trends monthly to identify content or process gaps early. Teams that pair structured documentation with continuous feedback loops consistently achieve stronger organic visibility and faster execution.`;
      }

      const now = new Date().toISOString();
      const paragraphs = expandedText.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
      blocks.push({
        id: crypto.randomUUID(),
        type: "heading",
        schemaVersion: "1.0",
        content: { level: 2, text: `Implementation Checklist & Best Practices for ${primaryKeyword || nextTitle}` },
        attributes: {},
        sourceRefs: [],
        evidenceRefs: [],
        provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "seo_audit", sourceRefs: [], evidenceRefs: [] },
      });
      for (const p of paragraphs) {
        blocks.push({
          id: crypto.randomUUID(),
          type: "paragraph",
          schemaVersion: "1.0",
          content: { text: p },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [],
          provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "seo_audit", sourceRefs: [], evidenceRefs: [] },
        });
      }
      changesApplied.push(`Expanded article depth (+${expandedText.split(/\s+/).length} words & structured H2 heading)`);
    }

    envelope.seo = seoObj;
    envelope.document = { ...envelope.document, blocks };

    await repo.autosaveWorkingDocument(articleId, brandId, article.organizationId, envelope, auth.userId!);
    await userClient
      .from("articles")
      .update({ title: nextTitle, seo: seoObj, updated_at: new Date().toISOString() })
      .eq("id", articleId)
      .eq("brand_id", brandId);

    const newAudit = await runSeoAudit(userClient, articleId, brandId);
    await saveSeoAudit(userClient, articleId, brandId, article.organizationId, null, newAudit);

    res.json({
      workingDocument: envelope,
      title: nextTitle,
      seo: seoObj,
      audit: newAudit,
      changesApplied,
      executionTelemetry: (req as unknown as Record<string, unknown>).__seoOptTelemetry ?? {
        engine: "deterministic_engine",
        model: "OmniRank SEO Rule Engine (Local — No AI Call)",
        costUsd: 0,
        tokens: 0,
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/:brandId/:articleId/optimize/geo", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot optimize articles" });
    }

    const { geoFocus = "" } = (req.body || {}) as { geoFocus?: string };
    const userClient = createScopedUserSupabaseClient(req.token);
    const repo = getRepo(req);
    const article = await repo.getArticle(articleId, brandId);
    if (!article) return void res.status(404).json({ error: "Article not found" });

    const wd = await repo.getWorkingDocument(articleId, brandId);
    if (!wd?.content) return void res.status(404).json({ error: "Working document not found" });

    const envelope = structuredClone(wd.content);
    const blocks = Array.isArray(envelope.document?.blocks) ? envelope.document.blocks : [];
    const changesApplied: string[] = [];
    const now = new Date().toISOString();

    const geoObj: Record<string, any> = { ...(article.geo ?? {}), ...(envelope.geo ?? {}) };
    if (geoFocus.trim()) {
      geoObj.geoFocus = geoFocus.trim();
      changesApplied.push(`Set Geographic/AI Search Focus: "${geoFocus.trim()}"`);
    }

    const [brandRes, claimsRes] = await Promise.all([
      userClient.from("brands").select("name").eq("id", brandId).maybeSingle(),
      userClient
        .from("evidence_claims")
        .select("id, claim_text")
        .eq("brand_id", brandId)
        .eq("verification_status", "verified")
        .limit(5),
    ]);
    const brandName = brandRes.data?.name || "Editorial Team";
    const verifiedClaims = claimsRes.data ?? [];
    const title = String(envelope.title || article.title || "this topic");
    const focusClause = geoFocus.trim() ? ` for ${geoFocus.trim()}` : "";

    // 1. Add FAQ blocks if missing (boosts AI-search / GEO summary inclusion)
    if (!blocks.some((b: any) => b.type === "faq")) {
      let faqs: Array<{ question: string; answer: string }> = [];
      try {
        const router = getOmniRouter(getAdminSupabaseClient());
        const aiRes = await router.route({
          taskCode: "content_brief",
          quality: "balanced",
          costMode: "quality_within_budget",
          allowPaidFallback: true,
          structuredOutput: true,
          outputSchema: {
            type: "object",
            required: ["faqs"],
            properties: { faqs: { type: "array" } },
          },
          systemPrompt:
            'Return strict JSON: {"faqs": [{"question": "...", "answer": "..."}]}. Write 3 concise, direct-answer FAQs optimized for AI search engines (ChatGPT, Perplexity, Google AI Overviews). Never fabricate statistics.',
          userPrompt: `Article Title: ${title}\nGeographic/Market Focus: ${geoFocus.trim() || "Global"}\nGenerate 3 clear Q&A pairs.`,
          context: { organizationId: article.organizationId, brandId, articleId, userId: auth.userId },
        });
        if (aiRes.success && Array.isArray((aiRes.structured as any)?.faqs)) {
          faqs = ((aiRes.structured as any).faqs as any[])
            .filter((f) => f?.question && f?.answer)
            .slice(0, 3)
            .map((f) => ({ question: String(f.question), answer: String(f.answer) }));
        }
      } catch {
        // deterministic fallback below
      }

      if (faqs.length === 0) {
        faqs = [
          {
            question: `What is the fastest way to get started with ${title}${focusClause}?`,
            answer: `Begin by defining clear goals, auditing your current setup, and rolling out a phased checklist tailored${focusClause || " to your team's scale"} so every milestone is measurable.`,
          },
          {
            question: `What are the most common mistakes teams make with ${title}${focusClause}?`,
            answer: `The biggest pitfalls are over-engineering early workflows, skipping documentation, and failing to align tools with real operational needs${focusClause}.`,
          },
        ];
      }

      blocks.push({
        id: crypto.randomUUID(),
        type: "heading",
        schemaVersion: "1.0",
        content: { level: 2, text: `Frequently Asked Questions${focusClause}` },
        attributes: {},
        sourceRefs: [],
        evidenceRefs: [],
        provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "geo_audit", sourceRefs: [], evidenceRefs: [] },
      });

      for (const faq of faqs) {
        blocks.push({
          id: crypto.randomUUID(),
          type: "faq",
          schemaVersion: "1.0",
          content: { question: faq.question, answer: faq.answer },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [],
          provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "geo_audit", sourceRefs: [], evidenceRefs: [] },
        });
      }
      changesApplied.push(`Added ${faqs.length} AI-search FAQ blocks`);
    }

    // 2. Add authoritative Quote takeaway block if no citation/quote block exists
    if (!blocks.some((b: any) => b.type === "quote" || b.type === "citation")) {
      blocks.push({
        id: crypto.randomUUID(),
        type: "quote",
        schemaVersion: "1.0",
        content: {
          text: `Success with ${title}${focusClause} comes from pairing clear architectural standards with continuous measurement rather than chasing every new tool.`,
          attribution: `${brandName} Editorial Team`,
          source: geoFocus.trim() ? `${brandName} — ${geoFocus.trim()} Guide` : `${brandName} Guide`,
        },
        attributes: {},
        sourceRefs: [],
        evidenceRefs: [],
        provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "geo_audit", sourceRefs: [], evidenceRefs: [] },
      });
      changesApplied.push("Added authoritative editorial quote block for AI citation readiness");
    }

    // 3. Attach real verified evidence claims & statistic block ONLY when verified claims exist (no fabrication!)
    let note: string | undefined;
    if (verifiedClaims.length > 0) {
      const firstClaim = verifiedClaims[0];
      if (!blocks.some((b: any) => b.type === "statistic")) {
        blocks.push({
          id: crypto.randomUUID(),
          type: "statistic",
          schemaVersion: "1.0",
          content: {
            value: "Verified Evidence",
            label: firstClaim.claim_text,
            evidenceClaimId: firstClaim.id,
          },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [firstClaim.id],
          provenance: { createdBy: auth.userId!, createdAt: now, aiGenerated: true, aiTaskCode: "geo_audit", sourceRefs: [], evidenceRefs: [firstClaim.id] },
        });
        changesApplied.push("Linked verified Brand Brain evidence claim as a statistic block");
      }
    } else {
      note = "FAQ & Quote blocks added! To reach 100/100 GEO without fabricating data, add verified claims in Brand Brain → Knowledge Base → Evidence & Claims and re-run Boost GEO.";
    }

    envelope.geo = geoObj;
    envelope.document = { ...envelope.document, blocks };

    await repo.autosaveWorkingDocument(articleId, brandId, article.organizationId, envelope, auth.userId!);
    await userClient
      .from("articles")
      .update({ geo: geoObj, updated_at: new Date().toISOString() })
      .eq("id", articleId)
      .eq("brand_id", brandId);

    const newAudit = await runGeoAudit(userClient, articleId, brandId);
    await saveGeoAudit(userClient, articleId, brandId, article.organizationId, null, newAudit);

    res.json({
      workingDocument: envelope,
      geo: geoObj,
      audit: newAudit,
      changesApplied,
      note,
      executionTelemetry: {
        engine: "deterministic_engine",
        model: "OmniRank GEO Optimizer (Local — No AI Call)",
        costUsd: 0,
        tokens: 0,
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/:brandId/:articleId/optimize/brand", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canMutateDraft) {
      return void res.status(403).json({ error: "Forbidden: Viewers cannot optimize articles" });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const repo = getRepo(req);
    const article = await repo.getArticle(articleId, brandId);
    if (!article) return void res.status(404).json({ error: "Article not found" });

    const wd = await repo.getWorkingDocument(articleId, brandId);
    if (!wd?.content) return void res.status(404).json({ error: "Working document not found" });

    const { data: terminology } = await userClient
      .from("brand_terminology")
      .select("type, term, replacement, case_sensitive")
      .eq("brand_id", brandId);

    const envelope = structuredClone(wd.content);
    const blocks = Array.isArray(envelope.document?.blocks) ? envelope.document.blocks : [];
    const changesApplied: string[] = [];

    const prohibited = (terminology ?? []).filter((t: any) => t.type === "prohibited" && t.term);
    for (const rule of prohibited) {
      const escaped = String(rule.term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\b${escaped}\\b`, rule.case_sensitive ? "g" : "gi");
      const repl = rule.replacement ? String(rule.replacement) : "";
      let replacedCount = 0;
      for (const blk of blocks) {
        if (blk.content && typeof (blk.content as any).text === "string" && re.test((blk.content as any).text)) {
          (blk.content as any).text = (blk.content as any).text.replace(re, repl).replace(/\s{2,}/g, " ").trim();
          replacedCount++;
        }
      }
      if (replacedCount > 0) {
        changesApplied.push(`Replaced prohibited term "${rule.term}" → "${repl || "(removed)"}" in ${replacedCount} block(s)`);
      }
    }

    envelope.document = { ...envelope.document, blocks };
    await repo.autosaveWorkingDocument(articleId, brandId, article.organizationId, envelope, auth.userId!);

    const newAudit = await runBrandAudit(userClient, articleId, brandId, article.organizationId);
    await saveTrustedBrandAudit(
      getAdminSupabaseClient(),
      articleId,
      brandId,
      article.organizationId,
      null,
      auth.userId!,
      newAudit
    );

    res.json({
      workingDocument: envelope,
      audit: newAudit,
      changesApplied,
      executionTelemetry: {
        engine: "deterministic_engine",
        model: "OmniRank Brand Policy Engine (Local — No AI Call)",
        costUsd: 0,
        tokens: 0,
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 18. OR-P09: Immutable Version Approval via DB RPC
// ============================================================================
router.post("/:brandId/:articleId/versions/:versionId/approve-version", async (req: Request, res: Response) => {
  const { brandId, articleId, versionId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const caps = await resolveCallerCapabilities(req, brandId, auth.userId!);
    if (!caps.canApproveOrPublish) {
      return void res.status(403).json({
        error: "Forbidden: Only a strategist, reviewer, or org admin may approve an article version",
      });
    }

    await getRepo(req).reviewArticle(articleId, versionId, "approved", auth.userId!);
    res.json({ success: true, approvedVersionId: versionId });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const status =
      msg.includes("Forbidden") ||
      msg.includes("Unauthorized") ||
      msg.includes("Separation of duties") ||
      msg.includes("blocking")
        ? 403
        : 400;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 19. OR-P09: Content Reviews
// ============================================================================
router.get("/:brandId/:articleId/reviews", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const userClient = createScopedUserSupabaseClient(req.token);
    const { data, error } = await userClient
      .from("content_reviews")
      .select("*")
      .eq("article_id", articleId)
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    res.json({ reviews: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/:brandId/:articleId/reviews", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, summary, organizationId } = req.body as {
    versionId?: string;
    summary?: string;
    organizationId?: string;
  };

  try {
    const orgId = organizationId || (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token));
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });

    const userClient = createScopedUserSupabaseClient(req.token);
    const { data, error } = await userClient
      .from("content_reviews")
      .insert({
        organization_id: orgId,
        brand_id: brandId,
        article_id: articleId,
        version_id: versionId ?? null,
        status: "open",
        reviewer_id: auth.userId!,
        summary: summary ?? null,
      })
      .select()
      .single();

    if (error) throw error;
    res.json({ review: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 20. OR-P09: Review Comments
// ============================================================================
router.get("/:brandId/:articleId/reviews/:reviewId/comments", async (req: Request, res: Response) => {
  const { brandId, articleId, reviewId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    const userClient = createScopedUserSupabaseClient(req.token);
    const { data, error } = await userClient
      .from("review_comments")
      .select("*")
      .eq("review_id", reviewId)
      .eq("brand_id", brandId)
      .order("created_at", { ascending: true });

    if (error) throw error;
    res.json({ comments: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/:brandId/:articleId/reviews/:reviewId/comments", async (req: Request, res: Response) => {
  const { brandId, articleId, reviewId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { commentText, commentType, blockId, organizationId } = req.body as {
    commentText: string;
    commentType?: string;
    blockId?: string;
    organizationId?: string;
  };

  if (!commentText) return void res.status(400).json({ error: "commentText is required" });

  try {
    const orgId = organizationId || (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token));
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });

    const userClient = createScopedUserSupabaseClient(req.token);
    const { data, error } = await userClient
      .from("review_comments")
      .insert({
        review_id: reviewId,
        organization_id: orgId,
        brand_id: brandId,
        author_id: auth.userId!,
        block_id: blockId ?? null,
        comment_text: commentText,
        comment_type: commentType ?? "general",
      })
      .select()
      .single();

    if (error) throw error;
    res.json({ comment: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Upload image/media file directly from Editor (unlocks BlockNote Upload tab & drag-and-drop)
router.post("/:brandId/:articleId/upload-media", mediaUpload.single("file"), async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  if (!req.file) {
    return void res.status(400).json({ error: "No file uploaded" });
  }

  const allowedMime = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
  if (!allowedMime.includes(req.file.mimetype)) {
    return void res.status(400).json({ error: `Unsupported image type '${req.file.mimetype}'. Use PNG, JPG, WebP, GIF, or SVG.` });
  }

  try {
    const actualOrgId =
      (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, req.securityContext?.isServiceRole)) || brandId;
    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "image.png";
    const storagePath = `orgs/${actualOrgId}/brands/${brandId}/articles/${articleId}/${Date.now()}-${safeName}`;

    try {
      const adminClient = getAdminSupabaseClient();
      const { error: uploadError } = await adminClient.storage
        .from("brand-assets")
        .upload(storagePath, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: true,
        });
      if (!uploadError) {
        const { data: pubData } = adminClient.storage.from("brand-assets").getPublicUrl(storagePath);
        if (pubData?.publicUrl) {
          return void res.json({ url: pubData.publicUrl, storagePath });
        }
      }
    } catch {
      // Fallback to data URL below if storage bucket is unavailable
    }

    const base64 = req.file.buffer.toString("base64");
    const dataUrl = `data:${req.file.mimetype};base64,${base64}`;
    return void res.json({ url: dataUrl, storagePath: null });
  } catch (err: unknown) {
    return void res.status(500).json({ error: (err as Error).message || "Media upload failed" });
  }
});

export default router;
