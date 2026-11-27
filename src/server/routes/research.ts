import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { createScopedUserSupabaseClient, isLiveSupabaseConfigured } from "../supabase/client.ts";
import {
  getResearchRepositoryForRequest,
  getDemoResearchRepository,
  isMissingResearchSchemaError,
} from "../research/repository.ts";
import { getResearchEngine } from "../research/engine.ts";
import { tenancyRepo } from "../auth/tenancy.ts";
import { BrandRole } from "../../types/index.ts";

export const researchRouter = Router();
researchRouter.use(authenticateRequest);

async function resolveAuth(
  req: Request,
  brandId: string,
  allowedRoles?: BrandRole[]
): Promise<{
  error: string | null;
  status: 200 | 401 | 403;
  userId?: string;
  role?: BrandRole | null;
}> {
  const ctx = req.securityContext;
  if (!ctx?.isAuthenticated || !ctx.userId) {
    return { error: "Authentication required", status: 401 as const };
  }
  const canAccess = await tenancyRepo.canAccessBrandAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  if (!canAccess) {
    return { error: "Forbidden: Not authorized for this brand", status: 403 as const };
  }
  if (ctx.isServiceRole) {
    return { error: null, status: 200 as const, userId: ctx.userId, role: "strategist" };
  }
  const role = await tenancyRepo.getBrandRoleAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  if (allowedRoles && (!role || !allowedRoles.includes(role))) {
    return {
      error: `Forbidden: Role '${role || "none"}' is not authorized for this research action`,
      status: 403 as const,
    };
  }
  return { error: null, status: 200 as const, userId: ctx.userId, role };
}

function handleResearchError(res: Response, err: unknown) {
  if (isMissingResearchSchemaError(err)) {
    return void res.status(503).json({
      error:
        "Research Engine tables are not yet initialized in Supabase. Apply migration 20260929000013_research_engine_schema.sql and reload the PostgREST schema cache.",
      code: "SCHEMA_NOT_INITIALIZED",
      migration: "supabase/migrations/20260929000013_research_engine_schema.sql",
    });
  }
  const message = err instanceof Error ? err.message : "Research request failed";
  const lower = message.toLowerCase();
  if (lower.includes("unauthorized") || lower.includes("forbidden") || lower.includes("access denied") || lower.includes("cannot")) {
    return void res.status(403).json({ error: message });
  }
  if (lower.includes("not found") || lower.includes("invalid") || lower.includes("must reference")) {
    return void res.status(400).json({ error: message });
  }
  return void res.status(500).json({ error: message });
}

async function resolveOrgId(req: Request, brandId: string): Promise<{ orgId: string | null; mismatch: boolean }> {
  const actualOrgId = await tenancyRepo.resolveBrandOrganizationAsync(
    brandId,
    req.token,
    req.securityContext?.isServiceRole
  );
  const requestedOrgId =
    typeof req.body?.orgId === "string"
      ? req.body.orgId.trim()
      : typeof req.body?.organizationId === "string"
      ? req.body.organizationId.trim()
      : "";
  if (requestedOrgId && actualOrgId && requestedOrgId !== actualOrgId) {
    return { orgId: null, mismatch: true };
  }
  return { orgId: actualOrgId || (requestedOrgId || null), mismatch: false };
}

// ... PROJECTS ...
researchRouter.get("/:brandId/projects", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json(await getResearchRepositoryForRequest(req.token).getProjects(req.params.brandId));
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const objective = typeof req.body?.objective === "string" ? req.body.objective.trim() : "";
    if (!title) return void res.status(400).json({ error: "Project title is required" });
    res.json(
      await getResearchRepositoryForRequest(req.token).createManualProject(
        req.params.brandId,
        orgId,
        title,
        objective || "Explore topic and gather evidence",
        req.body?.mode || "standard"
      )
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.get("/:brandId/projects/:id", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const repo = getResearchRepositoryForRequest(req.token);
    const project = await repo.getProject(req.params.id, req.params.brandId);
    if (!project) return void res.status(404).json({ error: "Project not found" });
    res.json({ project, brief: await repo.getBriefForProject(req.params.id, req.params.brandId) });
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/handoff/:opportunityId", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json({
      projectId: await getResearchRepositoryForRequest(req.token).handoffOpportunity(
        req.params.opportunityId,
        req.params.brandId
      ),
    });
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

// ... QUESTIONS ...
researchRouter.get("/:brandId/projects/:projectId/questions", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json(await getResearchRepositoryForRequest(req.token).listQuestions(req.params.projectId, req.params.brandId));
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects/:projectId/questions", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
    res.json(
      await getResearchRepositoryForRequest(req.token).addQuestion(
        req.params.projectId,
        req.params.brandId,
        orgId,
        req.body.text
      )
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.put("/:brandId/projects/:projectId/questions/:id", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    if (
      auth.role === "writer" &&
      (req.body?.originType !== undefined ||
        req.body?.origin_type !== undefined ||
        req.body?.originReference !== undefined ||
        req.body?.origin_reference !== undefined)
    ) {
      return void res.status(403).json({ error: "Forbidden: Writers cannot modify question provenance fields" });
    }
    res.json(
      await getResearchRepositoryForRequest(req.token).updateQuestion(req.params.id, req.params.brandId, {
        status: req.body?.status,
        questionText: req.body?.questionText,
      })
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

// ... SOURCES ...
researchRouter.get("/:brandId/projects/:projectId/sources", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json(await getResearchRepositoryForRequest(req.token).listSources(req.params.projectId, req.params.brandId));
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects/:projectId/sources", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
    res.json(
      await getResearchRepositoryForRequest(req.token).addSource(
        req.params.projectId,
        req.params.brandId,
        orgId,
        req.body
      )
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

// ... FINDINGS ...
researchRouter.get("/:brandId/projects/:projectId/findings", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json(await getResearchRepositoryForRequest(req.token).listFindings(req.params.projectId, req.params.brandId));
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects/:projectId/findings", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
    res.json(
      await getResearchRepositoryForRequest(req.token).addFinding(
        req.params.projectId,
        req.params.brandId,
        orgId,
        req.body.text,
        req.body.questionId,
        req.body.sourceRefs
      )
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects/:projectId/findings/:id/review", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["reviewer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    await getResearchRepositoryForRequest(req.token).reviewFinding(
      req.params.id,
      req.params.brandId,
      req.body.supportStatus,
      req.body.confidenceScore,
      req.body.notes
    );
    res.json({ success: true });
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

// ... BRIEF ...
researchRouter.post("/:brandId/projects/:projectId/brief/prepare", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
    if (isLiveSupabaseConfigured()) {
      res.json(
        await getResearchEngine(createScopedUserSupabaseClient(req.token)).prepareBrief(
          req.params.projectId,
          req.params.brandId,
          orgId
        )
      );
    } else {
      res.json(
        await getDemoResearchRepository().prepareBrief(req.params.projectId, req.params.brandId, orgId)
      );
    }
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.put("/:brandId/projects/:projectId/brief", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["writer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const { orgId, mismatch } = await resolveOrgId(req, req.params.brandId);
    if (mismatch) return void res.status(403).json({ error: "Cross-tenant organizationId mismatch" });
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });

    if (auth.role === "writer" && (req.body?.status === "approved" || req.body?.status === "rejected")) {
      return void res.status(403).json({ error: "Forbidden: Writers cannot approve or reject content briefs" });
    }
    res.json(
      await getResearchRepositoryForRequest(req.token).saveBrief(
        req.params.projectId,
        req.params.brandId,
        orgId,
        req.body
      )
    );
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});

researchRouter.post("/:brandId/projects/:projectId/brief/:id/review", async (req: Request, res: Response) => {
  const auth = await resolveAuth(req, req.params.brandId, ["reviewer", "strategist"]);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const targetStatus = req.body?.status;
    if (auth.role === "reviewer") {
      if (targetStatus === "approved" || targetStatus === "rejected") {
        return void res.status(403).json({ error: "Unauthorized: Reviewers cannot approve or reject briefs" });
      }
      if (targetStatus === "draft") {
        return void res.status(403).json({ error: "Unauthorized: Reviewers cannot revert briefs to draft" });
      }
      const existing = await getResearchRepositoryForRequest(req.token).getBriefForProject(
        req.params.projectId,
        req.params.brandId
      );
      if (existing && (existing.status === "approved" || existing.status === "rejected")) {
        return void res.status(403).json({ error: "Unauthorized: Reviewers cannot modify finalized briefs" });
      }
    }
    await getResearchRepositoryForRequest(req.token).reviewBrief(req.params.id, targetStatus, req.body.notes);
    res.json({ success: true });
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});
