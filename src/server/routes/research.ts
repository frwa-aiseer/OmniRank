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

export const researchRouter = Router();
researchRouter.use(authenticateRequest);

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
  return void res.status(500).json({ error: message });
}

async function resolveOrgId(req: Request, brandId: string): Promise<string | null> {
  if (req.body?.orgId && typeof req.body.orgId === "string") {
    return req.body.orgId;
  }
  return tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    res.json(
      await getResearchRepositoryForRequest(req.token).updateQuestion(req.params.id, req.params.brandId, req.body)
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    const orgId = await resolveOrgId(req, req.params.brandId);
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId for brand" });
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
  const auth = await resolveAuth(req, req.params.brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });
  try {
    await getResearchRepositoryForRequest(req.token).reviewBrief(req.params.id, req.body.status, req.body.notes);
    res.json({ success: true });
  } catch (err: unknown) {
    handleResearchError(res, err);
  }
});
