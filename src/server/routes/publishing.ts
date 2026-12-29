/**
 * OR-P10 — Publishing API Routes
 *
 * All routes are brand-scoped and authenticated.
 * Credentials are kept server-side only; never returned to client.
 * Role authorization is enforced BEFORE any external WordPress side effects.
 */

import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { tenancyRepo } from "../auth/tenancy.ts";
import { createScopedUserSupabaseClient, getAdminSupabaseClient, isLiveSupabaseConfigured } from "../supabase/client.ts";
import { PublishingService, maskUsername } from "../publishing/service.ts";
import { WordPressClient } from "../publishing/wordpress-client.ts";
import { validateWordPressEndpointUrl, UnsafeCmsEndpointError } from "../publishing/endpoint-security.ts";
import { getArticleRepository } from "../article/repository.ts";
import { serializeDocumentToWordPressHtml } from "../publishing/html-serializer.ts";

export const publishingRouter = Router();
publishingRouter.use(authenticateRequest);

// In-memory demo/local store for integrations when running without live Supabase
interface DemoIntegrationRecord {
  id: string;
  brandId: string;
  organizationId: string;
  websiteId?: string;
  name: string;
  type: "wordpress";
  status: "active" | "inactive" | "error";
  endpointUrl: string;
  username: string;
  maskedUsername: string;
  encryptedPassword: string;
  lastTestedAt?: string;
  lastTestStatus?: "success" | "failed";
  lastTestError?: string;
  createdAt: string;
  updatedAt: string;
}

interface DemoMappingRecord {
  id: string;
  brandId: string;
  organizationId: string;
  articleId: string;
  versionId: string;
  integrationId: string;
  remotePostId: string;
  remoteUrl: string;
  remoteStatus: string;
  lastPublishedAt?: string;
  metadata?: Record<string, unknown>;
}

const demoIntegrations = new Map<string, DemoIntegrationRecord>();
const demoMappings = new Map<string, DemoMappingRecord>();
const demoJobs = new Map<string, { status: string; attempts: number }>();

async function resolveAuth(req: Request, brandId: string) {
  const ctx = req.securityContext;
  if (!ctx?.isAuthenticated || !ctx.userId) {
    return { error: "Authentication required", status: 401 as const };
  }
  const canAccess = await tenancyRepo.canAccessBrandAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  if (!canAccess) {
    return { error: "Forbidden: Not authorized for this brand", status: 403 as const };
  }
  const orgId = await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, ctx.isServiceRole);
  const brandRole = await tenancyRepo.getBrandRoleAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  const orgRole = orgId ? await tenancyRepo.getOrgRoleAsync(orgId, ctx.userId, req.token, ctx.isServiceRole) : null;
  const isOrgAdmin = Boolean(ctx.isServiceRole) || orgRole === "owner" || orgRole === "admin";
  const canManageIntegrations = isOrgAdmin || brandRole === "strategist";
  const canCreateDraft = isOrgAdmin || brandRole === "strategist" || brandRole === "writer";
  const canPublishLive = isOrgAdmin || brandRole === "strategist";

  return {
    error: null,
    status: 200 as const,
    userId: ctx.userId,
    orgId,
    brandRole,
    canManageIntegrations,
    canCreateDraft,
    canPublishLive,
  };
}

// ---------------------------------------------------------------------------
// 1. List integrations for brand (NEVER returns appPassword or secrets)
// ---------------------------------------------------------------------------
publishingRouter.get("/:brandId/integrations", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    if (!isLiveSupabaseConfigured()) {
      const list = Array.from(demoIntegrations.values())
        .filter((i) => i.brandId === brandId)
        .map((i) => ({
          id: i.id,
          name: i.name,
          type: i.type,
          status: i.status,
          config: {
            site_url: i.endpointUrl,
            masked_username: i.maskedUsername,
            has_secret: true,
            last_tested_at: i.lastTestedAt,
            last_test_status: i.lastTestStatus,
          },
          created_at: i.createdAt,
          updated_at: i.updatedAt,
        }));
      return void res.json({ integrations: list });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    let q = userClient
      .from("integrations")
      .select("id, name, type, status, config, created_at, updated_at")
      .eq("brand_id", brandId);
    if (req.query.all !== "true") {
      q = q.eq("type", "wordpress");
    }
    const { data, error } = await q.order("created_at", { ascending: false });

    if (error) throw error;
    res.json({ integrations: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 2. Register or update WordPress integration (Strategist / Org Admin only)
// ---------------------------------------------------------------------------
publishingRouter.post("/:brandId/integrations/wordpress", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  if (!auth.canManageIntegrations) {
    return void res.status(403).json({
      error: "Forbidden: Only a strategist or organization admin may manage WordPress integrations",
    });
  }

  const { name, endpointUrl, username, appPassword, websiteId, organizationId } = req.body as {
    name: string;
    endpointUrl: string;
    username: string;
    appPassword: string;
    websiteId?: string;
    organizationId?: string;
  };

  if (!endpointUrl || !username || !appPassword) {
    return void res.status(400).json({ error: "endpointUrl, username, and appPassword are required" });
  }

  try {
    const orgId = auth.orgId || organizationId;
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && auth.orgId && organizationId !== auth.orgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    const normalizedEndpointInput = /^https?:\/\//i.test(endpointUrl.trim())
      ? endpointUrl.trim()
      : `https://${endpointUrl.trim()}`;
    const validatedUrl = await validateWordPressEndpointUrl(normalizedEndpointInput);
    const cleanEndpoint = validatedUrl.toString().replace(/\/+$/, "");

    if (!isLiveSupabaseConfigured()) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const masked = maskUsername(username);
      demoIntegrations.set(id, {
        id,
        brandId,
        organizationId: orgId,
        websiteId,
        name: name || "WordPress Site",
        type: "wordpress",
        status: "active",
        endpointUrl: cleanEndpoint,
        username,
        maskedUsername: masked,
        encryptedPassword: appPassword,
        createdAt: now,
        updatedAt: now,
      });
      return void res.json({
        integration: {
          id,
          name: name || "WordPress Site",
          endpointUrl: cleanEndpoint,
          maskedUsername: masked,
          hasSecret: true,
        },
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const adminClient = getAdminSupabaseClient();
    const service = new PublishingService(userClient, adminClient);

    const integration = await service.saveWordPressIntegration({
      brandId,
      organizationId: orgId,
      websiteId,
      name: name || "WordPress Site",
      endpointUrl: cleanEndpoint,
      username,
      appPassword,
    });

    res.json({ integration });
  } catch (err: unknown) {
    const statusCode = err instanceof UnsafeCmsEndpointError || (err as Error).message.includes("SSRF_BLOCKED") ? 400 : 500;
    res.status(statusCode).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 3. Test integration connection
// ---------------------------------------------------------------------------
publishingRouter.post("/:brandId/integrations/:id/test", async (req: Request, res: Response) => {
  const { brandId, id: integrationId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  if (!auth.canManageIntegrations) {
    return void res.status(403).json({
      error: "Forbidden: Only a strategist or organization admin may test WordPress integration credentials",
    });
  }

  try {
    if (!isLiveSupabaseConfigured()) {
      const integ = demoIntegrations.get(integrationId);
      if (!integ || integ.brandId !== brandId) {
        return void res.status(404).json({ error: "Integration not found for this brand" });
      }
      const wp = new WordPressClient({
        endpointUrl: integ.endpointUrl,
        username: integ.username,
        appPassword: integ.encryptedPassword,
      });
      const testRes = await wp.testConnection();
      integ.lastTestedAt = new Date().toISOString();
      integ.lastTestStatus = testRes.success ? "success" : "failed";
      integ.lastTestError = testRes.error;
      return void res.json({
        success: testRes.success,
        message: testRes.success ? `Connected as ${testRes.user?.name}` : testRes.error,
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const adminClient = getAdminSupabaseClient();
    const service = new PublishingService(userClient, adminClient);

    const result = await service.testIntegration(integrationId, brandId);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 3b. Remove a WordPress integration (Strategist / Org Admin only)
// ---------------------------------------------------------------------------
publishingRouter.delete("/:brandId/integrations/:id", async (req: Request, res: Response) => {
  const { brandId, id: integrationId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  if (!auth.canManageIntegrations) {
    return void res.status(403).json({
      error: "Forbidden: Only a strategist or organization admin may remove WordPress integrations",
    });
  }

  try {
    if (!isLiveSupabaseConfigured()) {
      demoIntegrations.delete(integrationId);
      return void res.json({ success: true, deletedId: integrationId });
    }
    const adminClient = getAdminSupabaseClient();
    await adminClient.from("protected_credentials").delete().eq("integration_id", integrationId).eq("brand_id", brandId);
    const userClient = createScopedUserSupabaseClient(req.token);
    const { error } = await userClient.from("integrations").delete().eq("id", integrationId).eq("brand_id", brandId);
    if (error) throw error;
    res.json({ success: true, deletedId: integrationId });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 4. Publish article version to CMS
// ---------------------------------------------------------------------------
publishingRouter.post("/:brandId/articles/:articleId/publish", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  const { versionId, integrationId, status, scheduledFor, categories, organizationId } = req.body as {
    versionId: string;
    integrationId: string;
    status?: "draft" | "publish" | "future";
    scheduledFor?: string;
    categories?: number[];
    organizationId?: string;
  };

  if (!versionId || !integrationId) {
    return void res.status(400).json({ error: "versionId and integrationId are required" });
  }

  const targetStatus = status ?? "draft";
  if (targetStatus === "publish" || targetStatus === "future") {
    if (!auth.canPublishLive) {
      return void res.status(403).json({
        error: "Forbidden: Only a strategist or organization admin may publish or schedule content to WordPress",
      });
    }
  } else if (!auth.canCreateDraft) {
    return void res.status(403).json({
      error: "Forbidden: Viewers and reviewers cannot push drafts to WordPress",
    });
  }

  try {
    const orgId = auth.orgId || organizationId;
    if (!orgId) return void res.status(400).json({ error: "Cannot resolve organizationId" });
    if (organizationId && auth.orgId && organizationId !== auth.orgId) {
      return void res.status(403).json({ error: "Forbidden: Cross-tenant organizationId mismatch" });
    }

    if (!isLiveSupabaseConfigured()) {
      const integ = demoIntegrations.get(integrationId);
      if (!integ || integ.brandId !== brandId) {
        return void res.status(404).json({ error: "Integration not found for this brand" });
      }
      const repo = getArticleRepository(req.token);
      const article = await repo.getArticle(articleId, brandId);
      if (!article) return void res.status(404).json({ error: "Article not found in this brand" });
      const ver = await repo.getVersion(versionId, brandId, articleId);
      if (!ver) return void res.status(404).json({ error: "Version not found for this article" });

      if (
        (targetStatus === "publish" || targetStatus === "future") &&
        article.approvedVersionId !== versionId
      ) {
        return void res.status(403).json({
          error: `Publishing denied: Version '${versionId}' is not the article's approved version`,
        });
      }

      const idempotencyKey = `${articleId}:${versionId}:${integrationId}:${targetStatus}`;
      const existingMapping = demoMappings.get(`${articleId}:${integrationId}`);
      if (demoJobs.get(idempotencyKey)?.status === "completed" && existingMapping) {
        return void res.json({
          success: true,
          remotePostId: existingMapping.remotePostId,
          remoteUrl: existingMapping.remoteUrl,
          status: existingMapping.remoteStatus,
          idempotent: true,
        });
      }

      const wp = new WordPressClient({
        endpointUrl: integ.endpointUrl,
        username: integ.username,
        appPassword: integ.encryptedPassword,
      });

      const html = serializeDocumentToWordPressHtml(ver.content.document.blocks);
      const dateGmt =
        targetStatus === "future" && scheduledFor ? new Date(scheduledFor).toISOString() : undefined;

      const remotePost = existingMapping
        ? await wp.updatePost(existingMapping.remotePostId, {
            title: ver.content.title,
            content: html,
            status: targetStatus,
            slug: ver.content.slug,
            date_gmt: dateGmt,
            categories,
          })
        : await wp.createPost({
            title: ver.content.title,
            content: html,
            status: targetStatus,
            slug: ver.content.slug,
            date_gmt: dateGmt,
            categories,
          });

      const mapping: DemoMappingRecord = {
        id: existingMapping?.id ?? crypto.randomUUID(),
        brandId,
        organizationId: orgId,
        articleId,
        versionId,
        integrationId,
        remotePostId: String(remotePost.id),
        remoteUrl: remotePost.link ?? "",
        remoteStatus: targetStatus,
        lastPublishedAt: targetStatus === "publish" ? new Date().toISOString() : undefined,
      };
      demoMappings.set(`${articleId}:${integrationId}`, mapping);
      demoJobs.set(idempotencyKey, { status: "completed", attempts: 1 });

      if (targetStatus === "publish" || targetStatus === "future") {
        await repo.updateArticleStatus(
          articleId,
          brandId,
          targetStatus === "publish" ? "published" : "scheduled"
        );
      }

      return void res.json({
        success: true,
        remotePostId: mapping.remotePostId,
        remoteUrl: mapping.remoteUrl,
        status: targetStatus,
        idempotent: false,
      });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const adminClient = getAdminSupabaseClient();
    const service = new PublishingService(userClient, adminClient);

    const result = await service.publishArticle({
      articleId,
      versionId,
      brandId,
      organizationId: orgId,
      integrationId,
      status: targetStatus,
      scheduledFor,
      categories,
    });

    res.json({ success: true, ...result });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    const statusCode =
      err instanceof UnsafeCmsEndpointError || msg.includes("SSRF_BLOCKED")
        ? 400
        : msg.includes("Publishing denied") || msg.includes("Forbidden") || msg.includes("Cross-")
        ? 403
        : msg.includes("Concurrent") || msg.includes("CONCURRENT_JOB_IN_PROGRESS")
        ? 409
        : 500;
    res.status(statusCode).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// 5. Get CMS Content Mappings for article
// ---------------------------------------------------------------------------
publishingRouter.get("/:brandId/articles/:articleId/mappings", async (req: Request, res: Response) => {
  const { brandId, articleId } = req.params;
  const auth = await resolveAuth(req, brandId);
  if (auth.error) return void res.status(auth.status).json({ error: auth.error });

  try {
    if (!isLiveSupabaseConfigured()) {
      const list = Array.from(demoMappings.values()).filter(
        (m) => m.brandId === brandId && m.articleId === articleId
      );
      return void res.json({ mappings: list });
    }

    const userClient = createScopedUserSupabaseClient(req.token);
    const { data, error } = await userClient
      .from("cms_content_mappings")
      .select("*")
      .eq("article_id", articleId)
      .eq("brand_id", brandId);

    if (error) throw error;
    res.json({ mappings: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
