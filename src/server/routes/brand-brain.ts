import zlib from "node:zlib";
import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { brandBrainRepo } from "../brand-brain/repo.ts";
import { getBrandBrainIngestionService } from "../brand-brain/ingestion-service.ts";
import { tenancyRepo } from "../auth/tenancy.ts";
import { authenticateRequest } from "../auth/middleware.ts";
import { OrgRole, BrandRole, DocumentFileType } from "../../types/index.ts";
import { DocumentParsers, ParserSecurityError } from "../brand-brain/parsers.ts";
import { fetchWebsitePageSnapshot } from "../brand-brain/website-knowledge.ts";
import { getOmniRouter } from "../omnirouter/router.ts";
import { getAdminSupabaseClient } from "./v3-auth-helper.ts";

export const ALLOWED_UPLOAD_EXTENSIONS = ["pdf", "docx", "xlsx", "csv", "md", "html", "txt"] as const;
export type AllowedUploadExtension = (typeof ALLOWED_UPLOAD_EXTENSIONS)[number];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 } // 25 MB max limit
});

const router = Router();

// Apply Supabase authentication middleware to all brand-brain routes
router.use(authenticateRequest);

// Helper to extract authenticated user and verify tenancy/brand membership
async function resolveAuthContext(req: Request, brandId: string) {
  const ctx = req.securityContext;
  if (!ctx || !ctx.isAuthenticated || !ctx.userId) {
    return { error: "Authentication required", status: 401, user: null, orgRole: null, brandRole: null };
  }

  const userId = ctx.userId;
  if (ctx.isServiceRole) {
    return {
      error: null,
      status: 200,
      user: { id: userId, name: "Service Role" },
      orgRole: "admin" as OrgRole,
      brandRole: "strategist" as BrandRole,
    };
  }

  const canAccess = await tenancyRepo.canAccessBrandAsync(brandId, userId, req.token, ctx.isServiceRole);
  if (!canAccess) {
    return { error: "Forbidden: Not authorized for this brand", status: 403, user: null, orgRole: null, brandRole: null };
  }

  const user = {
    id: userId,
    name: req.user?.fullName || req.user?.email || "Authenticated User"
  };

  try {
    const orgId = await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, ctx.isServiceRole);
    const orgRole: OrgRole = orgId
      ? ((await tenancyRepo.getOrgRoleAsync(orgId, userId, req.token, ctx.isServiceRole)) || "member")
      : "member";
    const brandRole: BrandRole =
      (await tenancyRepo.getBrandRoleAsync(brandId, userId, req.token, ctx.isServiceRole)) || "viewer";

    return { error: null, status: 200, user, orgRole, brandRole };
  } catch {
    return { error: "Forbidden: Not authorized for this brand", status: 403, user: null, orgRole: null, brandRole: null };
  }
}

// 1. Get Brand Brain Core Knowledge
router.get("/:brandId", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const knowledge = await brandBrainRepo.getBrandBrainAsync(brandId, req.token);
    res.json({
      brandId,
      knowledge,
      userPermissions: {
        canEditStrategist: brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"]),
        canEditWriter: brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"]),
        orgRole: auth.orgRole,
        brandRole: auth.brandRole
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to fetch brand brain" });
  }
});

// 2. Update Profile (Strategist only)
router.put("/:brandId/profile", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can update Brand Profile" });
    return;
  }

  try {
    const updated = await brandBrainRepo.updateProfileAsync(brandId, req.body, auth.user, req.token);
    res.json({ profile: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to update profile" });
  }
});

// 3. Products & Services (Strategist & Writer)
router.post("/:brandId/products", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Permission denied to add products" });
    return;
  }

  try {
    const product = await brandBrainRepo.createProductAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ product });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create product" });
  }
});

router.put("/:brandId/products/:productId", async (req: Request, res: Response) => {
  const { brandId, productId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Permission denied to update products" });
    return;
  }

  try {
    const product = await brandBrainRepo.updateProductAsync(brandId, productId, req.body, auth.user, req.token);
    res.json({ product });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

router.post("/:brandId/products/:productId/archive", async (req: Request, res: Response) => {
  const { brandId, productId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can archive products" });
    return;
  }

  try {
    const product = await brandBrainRepo.toggleArchiveProductAsync(brandId, productId, auth.user, req.token);
    res.json({ product });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

// 4. Audiences (Strategist only)
router.post("/:brandId/audiences", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can create audience personas" });
    return;
  }

  try {
    const audience = await brandBrainRepo.createAudienceAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ audience });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create audience" });
  }
});

router.put("/:brandId/audiences/:audienceId", async (req: Request, res: Response) => {
  const { brandId, audienceId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can update audience personas" });
    return;
  }

  try {
    const audience = await brandBrainRepo.updateAudienceAsync(brandId, audienceId, req.body, auth.user, req.token);
    res.json({ audience });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

router.post("/:brandId/audiences/:audienceId/archive", async (req: Request, res: Response) => {
  const { brandId, audienceId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can archive audiences" });
    return;
  }

  try {
    const audience = await brandBrainRepo.toggleArchiveAudienceAsync(brandId, audienceId, auth.user, req.token);
    res.json({ audience });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

// 5. Voice Profile & Examples
router.put("/:brandId/voice", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can adjust Voice profile settings" });
    return;
  }

  try {
    const voiceProfile = await brandBrainRepo.updateVoiceProfileAsync(brandId, req.body, auth.user, req.token);
    res.json({ voiceProfile });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to update voice profile" });
  }
});

router.post(["/:brandId/voice/examples", "/:brandId/voice-examples"], async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Permission denied to add voice examples" });
    return;
  }

  try {
    const example = await brandBrainRepo.createVoiceExampleAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ example });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create voice example" });
  }
});

router.delete(["/:brandId/voice/examples/:exampleId", "/:brandId/voice-examples/:exampleId"], async (req: Request, res: Response) => {
  const { brandId, exampleId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists can delete voice examples" });
    return;
  }

  try {
    const success = await brandBrainRepo.deleteVoiceExampleAsync(brandId, exampleId, auth.user, req.token);
    res.json({ success });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to delete voice example" });
  }
});

// 6. Terminology
router.post("/:brandId/terminology", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Permission denied to add terminology" });
    return;
  }

  try {
    const term = await brandBrainRepo.createTerminologyAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ term });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create terminology" });
  }
});

router.delete("/:brandId/terminology/:termId", async (req: Request, res: Response) => {
  const { brandId, termId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Permission denied to delete terminology" });
    return;
  }

  try {
    const success = await brandBrainRepo.deleteTerminologyAsync(brandId, termId, auth.user, req.token);
    res.json({ success });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

// 7. Policies (suggestion, warning, blocking)
router.post("/:brandId/policies", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can define Brand Policies" });
    return;
  }

  try {
    const policy = await brandBrainRepo.createPolicyAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ policy });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create policy" });
  }
});

router.put("/:brandId/policies/:policyId", async (req: Request, res: Response) => {
  const { brandId, policyId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can update Brand Policies" });
    return;
  }

  try {
    const policy = await brandBrainRepo.updatePolicyAsync(brandId, policyId, req.body, auth.user, req.token);
    res.json({ policy });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

router.post("/:brandId/policies/:policyId/archive", async (req: Request, res: Response) => {
  const { brandId, policyId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can archive policies" });
    return;
  }

  try {
    const policy = await brandBrainRepo.toggleArchivePolicyAsync(brandId, policyId, auth.user, req.token);
    res.json({ policy });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

// 8. Competitors
router.post("/:brandId/competitors", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can add competitors" });
    return;
  }

  try {
    const competitor = await brandBrainRepo.createCompetitorAsync(brandId, req.body, auth.user, req.token);
    res.status(201).json({ competitor });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create competitor" });
  }
});

router.put("/:brandId/competitors/:competitorId", async (req: Request, res: Response) => {
  const { brandId, competitorId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can update competitors" });
    return;
  }

  try {
    const competitor = await brandBrainRepo.updateCompetitorAsync(brandId, competitorId, req.body, auth.user, req.token);
    res.json({ competitor });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

router.post("/:brandId/competitors/:competitorId/archive", async (req: Request, res: Response) => {
  const { brandId, competitorId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can archive competitors" });
    return;
  }

  try {
    const competitor = await brandBrainRepo.toggleArchiveCompetitorAsync(brandId, competitorId, auth.user, req.token);
    res.json({ competitor });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
  }
});

// ==========================================
// Ingestion & Semantic Knowledge Base Routes (OR-P04 & OR-G04B)
// ==========================================

// Multipart Binary File Upload (PDF, DOCX, XLSX, CSV, MD, TXT, HTML)
router.post(
  "/:brandId/upload",
  (req: Request, res: Response, next: NextFunction) => {
    upload.single("file")(req, res, (err: any) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          res.status(400).json({ error: "File exceeds 25 MB maximum upload limit." });
          return;
        }
        res.status(400).json({ error: err.message || "File upload error" });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response) => {
    const { brandId } = req.params;
    const auth = await resolveAuthContext(req, brandId);
    if (auth.error || !auth.user) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
      res.status(403).json({ error: "Only Strategists and Writers can ingest content into Brand Brain" });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "No file was uploaded in the 'file' field" });
      return;
    }

    const rawBuffer = req.file.buffer;
    const fileName = req.file.originalname || "";
    const ext = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() : "";

    if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.includes(ext as any)) {
      res.status(400).json({
        error: `Unsupported file extension '${ext || "unknown"}'. Allowed upload formats: PDF, DOCX, XLSX, CSV, MD, HTML, TXT.`
      });
      return;
    }

    const fileType = ext as DocumentFileType;
    const sourceName = req.body.sourceName || fileName.replace(/\.[^/.]+$/, "");
    const trustLevel = req.body.trustLevel;
    const classification = req.body.classification;

    try {
      const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
      const result = await ingestion.ingestContent(
        {
          brandId,
          sourceType: "file_upload",
          sourceName,
          fileType,
          fileName,
          fileBufferOrText: rawBuffer,
          trustLevel,
          classification
        },
        auth.user,
        { accessToken: req.token, isServiceRole: req.securityContext?.isServiceRole }
      );

      await brandBrainRepo.logAuditAsync(
        brandId,
        auth.user,
        "profile",
        result.document.id,
        "create",
        `Uploaded binary file '${fileName}' (${result.chunks.length} chunks, ${result.evidenceClaims.length} claims).`,
        {
          isDuplicate: result.isDuplicate,
          fileType,
          fileSizeBytes: req.file.size
        },
        req.token
      );

      res.json(result);
    } catch (err: any) {
      if (err instanceof ParserSecurityError || err.message?.includes("Unsupported file")) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: err.message || "Binary file upload failed" });
    }
  }
);

// Ingest Content (File upload, website crawl, manual note, spreadsheet)
router.post("/:brandId/ingest", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Only Strategists and Writers can ingest content into Brand Brain" });
    return;
  }

  try {
    const {
      sourceType,
      sourceName,
      sourceUrl,
      fileType,
      fileName,
      content,
      fileBufferOrText,
      trustLevel,
      classification,
      metadata
    } = req.body;

    const allowedUploadExtensions = ["pdf", "docx", "xlsx", "csv", "md", "html", "txt"] as const;
    const allowedIngestTypes = [...allowedUploadExtensions, "note"];

    let resolvedFileType: DocumentFileType;
    if (fileType) {
      const normalized = String(fileType).toLowerCase();
      if (!allowedIngestTypes.includes(normalized as any)) {
        res.status(400).json({
          error: `Unsupported file type '${fileType}'. Allowed formats: PDF, DOCX, XLSX, CSV, MD, HTML, TXT.`
        });
        return;
      }
      resolvedFileType = normalized as DocumentFileType;
    } else if (fileName && fileName.includes(".")) {
      const ext = fileName.split(".").pop()?.toLowerCase();
      if (!ext || !allowedUploadExtensions.includes(ext as any)) {
        res.status(400).json({
          error: `Unsupported file extension '${ext || "unknown"}'. Allowed formats: PDF, DOCX, XLSX, CSV, MD, HTML, TXT.`
        });
        return;
      }
      resolvedFileType = ext as DocumentFileType;
    } else if (sourceType === "website") {
      resolvedFileType = "html";
    } else if (sourceType === "manual_note") {
      resolvedFileType = "note";
    } else if (sourceType === "file_upload") {
      res.status(400).json({
        error: "Missing or unsupported file format for upload. Allowed formats: PDF, DOCX, XLSX, CSV, MD, HTML, TXT."
      });
      return;
    } else {
      resolvedFileType = "txt";
    }

    const payload = content || fileBufferOrText || "";
    if (!payload && !sourceUrl) {
      res.status(400).json({ error: "Content or sourceUrl is required for ingestion" });
      return;
    }

    // Preserve 25 MB server-side limit
    const payloadBytes = Buffer.isBuffer(payload)
      ? payload.length
      : typeof payload === "string"
      ? Buffer.byteLength(payload, "utf-8")
      : 0;
    if (payloadBytes > 25 * 1024 * 1024) {
      res.status(400).json({ error: "Payload exceeds 25 MB maximum upload limit." });
      return;
    }

    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const result = await ingestion.ingestContent(
      {
        brandId,
        sourceType: sourceType || "file_upload",
        sourceName: sourceName || fileName || "Uploaded Knowledge Document",
        sourceUrl,
        fileType: resolvedFileType,
        fileName,
        fileBufferOrText: payload,
        trustLevel,
        classification,
        metadata
      },
      auth.user,
      { accessToken: req.token, isServiceRole: req.securityContext?.isServiceRole }
    );

    await brandBrainRepo.logAuditAsync(
      brandId,
      auth.user,
      "profile",
      result.document.id,
      "create",
      `Ingested document '${result.document.title}' (${result.chunks.length} chunks, ${result.evidenceClaims.length} evidence candidates).`,
      {
        isDuplicate: result.isDuplicate,
        hasUntrustedDirectives: result.document.hasUntrustedDirectives,
        trustLevel: result.document.trustLevel,
        classification: result.document.classification
      },
      req.token
    );

    res.json(result);
  } catch (err: any) {
    if (
      err instanceof ParserSecurityError ||
      err.name === "ParserSecurityError" ||
      err.message?.includes("Unsupported file") ||
      err.message?.includes("exceeds 25 MB") ||
      err.message?.includes("Security rejection") ||
      err.message?.includes("Invalid")
    ) {
      res.status(400).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err.message || "Failed to ingest content" });
  }
});

// Semantic Vector Search with Brand Isolation Guarantee
router.post("/:brandId/search", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const { query, topK, minSimilarity } = req.body;
    if (!query) {
      res.status(400).json({ error: "Search query is required" });
      return;
    }

    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const results = await ingestion.searchBrandKnowledge(
      brandId,
      query,
      topK || 5,
      minSimilarity !== undefined ? minSimilarity : 0.15,
      undefined,
      { accessToken: req.token, isServiceRole: req.securityContext?.isServiceRole }
    );

    res.json({ results, query, brandId });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to search brand knowledge" });
  }
});

// Get Knowledge Sources (Database-backed)
router.get("/:brandId/sources", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const sources = await ingestion.getSourcesAsync(brandId, {
      accessToken: req.token,
      isServiceRole: req.securityContext?.isServiceRole
    });
    res.json({ sources });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to fetch sources" });
  }
});

// Get Knowledge Documents (Database-backed)
router.get("/:brandId/documents", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const documents = await ingestion.getDocumentsAsync(brandId, {
      accessToken: req.token,
      isServiceRole: req.securityContext?.isServiceRole
    });
    res.json({ documents });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to fetch documents" });
  }
});

// Delete Knowledge Document
router.delete("/:brandId/documents/:documentId", async (req: Request, res: Response) => {
  const { brandId, documentId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist"])) {
    res.status(403).json({ error: "Only Strategists and Admins can delete documents" });
    return;
  }

  try {
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const success = await ingestion.deleteDocument(brandId, documentId, {
      accessToken: req.token,
      isServiceRole: req.securityContext?.isServiceRole
    });
    if (!success) {
      res.status(404).json({ error: "Document not found" });
      return;
    }

    await brandBrainRepo.logAuditAsync(
      brandId,
      auth.user,
      "profile",
      documentId,
      "delete",
      `Deleted knowledge document ${documentId}`,
      {},
      req.token
    );

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to delete document" });
  }
});

// Get Chunks (Database-backed)
router.get("/:brandId/chunks", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const documentId = req.query.documentId as string | undefined;
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const chunks = await ingestion.getChunksAsync(brandId, documentId, {
      accessToken: req.token,
      isServiceRole: req.securityContext?.isServiceRole
    });
    res.json({ chunks });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to fetch chunks" });
  }
});

// Get Evidence Claims & Sources (Database-backed)
router.get("/:brandId/evidence", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  try {
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const [claims, sources] = await Promise.all([
      ingestion.getEvidenceClaimsAsync(brandId, {
        accessToken: req.token,
        isServiceRole: req.securityContext?.isServiceRole
      }),
      ingestion.getEvidenceSourcesAsync(brandId, {
        accessToken: req.token,
        isServiceRole: req.securityContext?.isServiceRole
      })
    ]);
    res.json({ claims, sources });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to fetch evidence" });
  }
});

// Verify / Reject Evidence Claim (Database-backed, with real authenticated reviewer provenance)
router.put("/:brandId/evidence/:claimId/status", async (req: Request, res: Response) => {
  const { brandId, claimId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "reviewer"])) {
    res.status(403).json({ error: "Only Strategists, Reviewers, and Admins can verify or reject evidence claims" });
    return;
  }

  const { status } = req.body;
  if (!["unverified", "verified", "disputed", "rejected"].includes(status)) {
    res.status(400).json({ error: "Invalid verification status" });
    return;
  }

  try {
    const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
    const updated = await ingestion.verifyClaimAsync(brandId, claimId, status, auth.user.id, {
      accessToken: req.token,
      isServiceRole: req.securityContext?.isServiceRole
    });

    await brandBrainRepo.logAuditAsync(
      brandId,
      auth.user,
      "policy",
      claimId,
      "update",
      `Updated evidence claim status to '${status}': "${updated.claimText.slice(0, 50)}..."`,
      { status, verifiedBy: auth.user.id },
      req.token
    );

    res.json({ claim: updated });
  } catch (err: any) {
    res.status(404).json({ error: err.message || "Failed to update evidence claim" });
  }
});

// Auto-Fill Brand Brain from Website URL + Social Media Pages
async function fetchPublicPageSnapshot(rawUrl: string): Promise<{ url: string; title: string; description: string; snippet: string } | null> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const snap = await fetchWebsitePageSnapshot(normalized);
    return {
      url: snap.url,
      title: snap.title,
      description: snap.metaDescription || "",
      snippet: snap.topicSummary || snap.headings.join(" · ") || "",
    };
  } catch {
    try {
      return { url: normalized, title: new URL(normalized).hostname, description: "", snippet: "" };
    } catch {
      return null;
    }
  }
}

// Extract slide text from PPTX presentation (ZIP local file headers for ppt/slides/slide*.xml)
function extractPptxSlideText(buf: Buffer): string {
  const texts: string[] = [];
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const entryName = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) break;
    if (/^ppt\/slides\/slide\d+\.xml$/i.test(entryName) && compSize > 0) {
      try {
        const compBuf = buf.subarray(dataStart, dataEnd);
        const xmlBuf = method === 8 ? zlib.inflateRawSync(compBuf) : method === 0 ? compBuf : null;
        if (xmlBuf) {
          const xml = xmlBuf.toString("utf8");
          const matches = xml.match(/<a:t[^>]*>([^<]+)<\/a:t>/g) || [];
          const slideText = matches
            .map((m) => m.replace(/<[^>]+>/g, "").trim())
            .filter(Boolean)
            .join(" ");
          if (slideText) texts.push(slideText);
        }
      } catch {
        // skip unreadable slide
      }
    }
    offset = dataEnd;
  }
  return texts.join("\n\n");
}

router.post("/:brandId/auto-fill", upload.single("document"), async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const auth = await resolveAuthContext(req, brandId);
  if (auth.error || !auth.user) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if (!brandBrainRepo.checkPermission(auth.orgRole!, auth.brandRole!, ["strategist", "writer"])) {
    res.status(403).json({ error: "Only Strategists and Writers can auto-fill Brand Brain" });
    return;
  }

  try {
    const body = (req.body ?? {}) as {
      websiteUrl?: string;
      socialUrls?: Record<string, string> | string;
      documentText?: string;
      documentName?: string;
    };
    const websiteUrl = String(body.websiteUrl || "").trim();
    let socialUrlsObj: Record<string, string> = {};
    if (typeof body.socialUrls === "string" && body.socialUrls.trim()) {
      try {
        socialUrlsObj = JSON.parse(body.socialUrls);
      } catch {
        socialUrlsObj = {};
      }
    } else if (body.socialUrls && typeof body.socialUrls === "object") {
      socialUrlsObj = body.socialUrls;
    }

    const socialEntries = Object.entries(socialUrlsObj)
      .map(([platform, url]) => [platform, String(url || "").trim()] as const)
      .filter(([, url]) => Boolean(url));

    // Extract text from optional uploaded technical/presentation document (.pdf, .docx, .pptx, .xlsx, .csv, .md, .txt, .html)
    let extractedDocText = String(body.documentText || "").trim();
    let uploadedDocName = String(body.documentName || "").trim();
    let documentIngested = false;

    if (req.file && req.file.buffer && req.file.size > 0) {
      uploadedDocName = req.file.originalname || "Brand Document";
      const ext = (uploadedDocName.split(".").pop() || "txt").toLowerCase();
      if (ext === "pptx") {
        extractedDocText = extractPptxSlideText(req.file.buffer);
      } else if (["pdf", "docx", "xlsx", "csv", "md", "html", "txt"].includes(ext)) {
        try {
          const parsed = await DocumentParsers.parseAsync(req.file.buffer, ext as DocumentFileType, uploadedDocName);
          extractedDocText = parsed.extractedText || "";
        } catch {
          extractedDocText = req.file.buffer.toString("utf8").slice(0, 8000);
        }
      } else {
        extractedDocText = req.file.buffer.toString("utf8").slice(0, 8000);
      }

      // Also persist the uploaded document into Brand Brain Knowledge Base!
      if (extractedDocText.trim()) {
        try {
          const ingestion = getBrandBrainIngestionService(req.token, req.securityContext?.isServiceRole);
          const safeFileType: DocumentFileType = ["pdf", "docx", "xlsx", "csv", "md", "html", "txt"].includes(ext)
            ? (ext as DocumentFileType)
            : "txt";
          await ingestion.ingestContent(
            {
              brandId,
              sourceType: "file_upload",
              sourceName: uploadedDocName,
              fileName: uploadedDocName,
              fileType: safeFileType,
              fileBufferOrText: safeFileType === "txt" ? extractedDocText : req.file.buffer,
              trustLevel: "brand_authoritative",
              classification: "product_doc",
            },
            auth.user,
            { accessToken: req.token, isServiceRole: req.securityContext?.isServiceRole }
          );
          documentIngested = true;
        } catch {
          // Non-fatal if ingestion duplicate or skipped
        }
      }
    }

    if (!websiteUrl && socialEntries.length === 0 && !extractedDocText) {
      res.status(400).json({ error: "Please provide at least your Website URL, a Social Media page URL, or a Brand Document." });
      return;
    }

    // Also probe common high-signal subpages (/about) when websiteUrl is provided
    const subTargets: Array<{ label: string; url: string }> = [];
    if (websiteUrl) {
      subTargets.push({ label: "website_home", url: websiteUrl });
      try {
        const u = new URL(/^https?:\/\//i.test(websiteUrl) ? websiteUrl : `https://${websiteUrl}`);
        if (u.pathname === "/" || u.pathname === "") {
          subTargets.push({ label: "website_about", url: `${u.origin}/about` });
        }
      } catch {
        // ignore invalid subpage URL
      }
    }
    for (const [platform, url] of socialEntries) {
      subTargets.push({ label: platform, url });
    }

    const snapshots = (
      await Promise.all(
        subTargets.map(async (t) => {
          const snap = await fetchPublicPageSnapshot(t.url);
          return snap ? { ...snap, label: t.label } : null;
        })
      )
    ).filter((s): s is NonNullable<typeof s> => Boolean(s));

    const combinedParts = snapshots.map(
      (s) => `[${s.label.toUpperCase()} — ${s.url}]\nTitle: ${s.title}\nDescription: ${s.description}\nContent: ${s.snippet.slice(0, 1400)}`
    );
    if (extractedDocText) {
      combinedParts.push(`[UPLOADED BRAND DOCUMENT — ${uploadedDocName || "Spec/Presentation"}]\n${extractedDocText.slice(0, 3500)}`);
    }
    const combinedContext = combinedParts.join("\n\n");

    const primarySnap = snapshots[0];
    let extracted: {
      mission: string;
      positioningStatement: string;
      targetMarket: string;
      valueProposition: string;
      toneKeywords: string[];
      voiceArchetype: string;
      products: Array<{ name: string; description: string; category: string }>;
      audiences: Array<{ name: string; roleTitle: string; painPoints: string[]; goals: string[] }>;
    } = {
      mission: primarySnap?.description || `Deliver high-impact solutions and trusted insights through ${primarySnap?.title || "our brand"}.`,
      positioningStatement: `${primarySnap?.title || "Our brand"} helps customers achieve measurable results with clear expertise and practical solutions.`,
      targetMarket: "Growth-focused businesses and decision makers",
      valueProposition: primarySnap?.description || `Actionable products, guidance, and services from ${primarySnap?.title || "our brand"}.`,
      toneKeywords: ["Clear", "Authoritative", "Helpful", "Modern"],
      voiceArchetype: "Trusted Advisor",
      products: primarySnap?.title
        ? [{ name: `${primarySnap.title} Core Offering`, description: primarySnap.description || "Primary product/service offering detected from brand website.", category: "Core" }]
        : [],
      audiences: [
        {
          name: "Primary Customers",
          roleTitle: "Decision Makers & Practitioners",
          painPoints: ["Finding reliable solutions quickly", "Comparing options with confidence"],
          goals: ["Save time", "Achieve measurable business outcomes"],
        },
      ],
    };

    let directCostUsd = 0;
    try {
      const routerInstance = getOmniRouter(getAdminSupabaseClient());
      const orgId = await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, req.securityContext?.isServiceRole);
      const aiRes = await routerInstance.route({
        taskCode: "brand_extraction",
        quality: "economy",
        allowPaidFallback: true,
        context: {
          organizationId: orgId || brandId,
          brandId,
          userId: auth.user.id,
        },
        systemPrompt:
          "You extract structured Brand Brain profiles from public website, social pages, and uploaded brand documents/presentations. Return ONLY valid JSON with keys: mission (string), positioningStatement (string), targetMarket (string), valueProposition (string), toneKeywords (string[] of 3-5 words), voiceArchetype (string), products (array of 1-3 {name, description, category}), audiences (array of 1-3 {name, roleTitle, painPoints: string[], goals: string[]}). Never include markdown fences.",
        userPrompt: `Analyze these brand sources and return the JSON Brand Brain profile:\n\n${combinedContext}`,
      });
      directCostUsd = Number(aiRes.costUsd ?? 0);
      const raw = String(aiRes.text || "").trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        extracted = {
          mission: String(parsed.mission || extracted.mission),
          positioningStatement: String(parsed.positioningStatement || extracted.positioningStatement),
          targetMarket: String(parsed.targetMarket || extracted.targetMarket),
          valueProposition: String(parsed.valueProposition || extracted.valueProposition),
          toneKeywords: Array.isArray(parsed.toneKeywords) && parsed.toneKeywords.length > 0 ? parsed.toneKeywords.slice(0, 6).map(String) : extracted.toneKeywords,
          voiceArchetype: String(parsed.voiceArchetype || extracted.voiceArchetype),
          products: Array.isArray(parsed.products) ? parsed.products.slice(0, 3) : extracted.products,
          audiences: Array.isArray(parsed.audiences) ? parsed.audiences.slice(0, 3) : extracted.audiences,
        };
      }
    } catch {
      // Deterministic extraction fallback already populated
    }

    const updatedProfile = await brandBrainRepo.updateProfileAsync(
      brandId,
      {
        mission: extracted.mission,
        positioningStatement: extracted.positioningStatement,
        targetMarket: extracted.targetMarket,
        valueProposition: extracted.valueProposition,
        toneKeywords: extracted.toneKeywords,
      },
      auth.user,
      req.token
    );

    await brandBrainRepo.updateVoiceProfileAsync(
      brandId,
      {
        archetype: extracted.voiceArchetype,
      },
      auth.user,
      req.token
    );

    const existingKnowledge = await brandBrainRepo.getBrandBrainAsync(brandId, req.token);
    const existingProdNames = new Set((existingKnowledge.products || []).map((p) => p.name.toLowerCase()));
    let productsAdded = 0;
    for (const p of extracted.products) {
      if (p?.name && !existingProdNames.has(String(p.name).toLowerCase())) {
        await brandBrainRepo.createProductAsync(
          brandId,
          {
            name: String(p.name).slice(0, 120),
            category: String(p.category || "Core").slice(0, 80),
            valueProposition: String(p.description || "").slice(0, 500),
            keyFeatures: [],
            targetAudience: extracted.targetMarket.slice(0, 120),
            status: "active",
          },
          auth.user,
          req.token
        );
        productsAdded += 1;
      }
    }

    const existingAudNames = new Set((existingKnowledge.audiences || []).map((a) => a.name.toLowerCase()));
    let audiencesAdded = 0;
    for (const a of extracted.audiences) {
      if (a?.name && !existingAudNames.has(String(a.name).toLowerCase())) {
        await brandBrainRepo.createAudienceAsync(
          brandId,
          {
            name: String(a.name).slice(0, 120),
            jobTitle: String(a.roleTitle || "Decision Maker").slice(0, 120),
            painPoints: Array.isArray(a.painPoints) ? a.painPoints.slice(0, 4).map(String) : [],
            goals: Array.isArray(a.goals) ? a.goals.slice(0, 4).map(String) : [],
            objections: [],
            preferredChannels: socialEntries.map(([platform]) => platform),
            status: "active",
          },
          auth.user,
          req.token
        );
        audiencesAdded += 1;
      }
    }

    res.json({
      success: true,
      sourcesScanned: snapshots.length + (extractedDocText ? 1 : 0),
      documentIngested,
      productsAdded,
      audiencesAdded,
      directCostUsd,
      profile: updatedProfile,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to auto-fill Brand Brain" });
  }
});

export default router;
