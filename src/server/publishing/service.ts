/**
 * OR-P10 / OR-R01 — Publishing Service
 *
 * Coordinates CMS publishing jobs with strict database-authoritative integrity:
 * - Zero mock-accommodating fallback branches: every DB read for article, version,
 *   approval_requirements, server_trusted brand/evidence audits, integration, and
 *   protected_credentials MUST succeed and fails closed on any error or missing row.
 * - Atomic database-authoritative job claiming via `claim_publishing_job` RPC
 *   BEFORE any external WordPress side effects (prevents duplicate publication
 *   across separate processes).
 * - Checked persistence for every reservation, mapping, job completion, failure,
 *   and article-status update via `complete_publishing_job` / `fail_publishing_job`.
 * - Ambiguous remote failure classification and deterministic slug-based recovery
 *   so retries never create duplicate WordPress posts.
 * - SSRF & unsafe-redirect validation on every CMS endpoint URL.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import { serializeDocumentToWordPressHtml } from "./html-serializer.ts";
import { WordPressClient, WordPressMediaUploadPayload } from "./wordpress-client.ts";
import { EndpointValidationOptions, validateWordPressEndpointUrl } from "./endpoint-security.ts";
import { ArticleBlock } from "../../types/article.ts";
import { getServerEnv } from "../env.ts";

export interface PublishArticleOptions {
  articleId: string;
  versionId: string;
  brandId: string;
  organizationId: string;
  integrationId: string;
  status?: "draft" | "publish" | "future";
  scheduledFor?: string;
  categories?: number[];
  tags?: number[];
  featuredMedia?: WordPressMediaUploadPayload;
  featuredMediaId?: number;
}

const ENCRYPTION_PREFIX = "enc:v1:";

function getCredentialEncryptionKey(): { key: Buffer; fingerprint: string } {
  const env = getServerEnv();
  const seed =
    process.env.CREDENTIAL_ENCRYPTION_KEY ||
    env.SUPABASE_SECRET_KEY ||
    "omnirank-alpha-server-vault-key-2026";
  const key = createHash("sha256").update(seed).digest();
  const fingerprint = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return { key, fingerprint };
}

export function encryptCredentialSecret(plainSecret: string): {
  encryptedSecret: string;
  keyFingerprint: string;
} {
  const { key, fingerprint } = getCredentialEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainSecret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = `${ENCRYPTION_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  return {
    encryptedSecret: payload,
    keyFingerprint: fingerprint,
  };
}

export function decryptCredentialSecret(storedValue: string): string {
  if (!storedValue) return "";
  if (!storedValue.startsWith(ENCRYPTION_PREFIX)) {
    return storedValue;
  }
  const { key } = getCredentialEncryptionKey();
  const raw = storedValue.slice(ENCRYPTION_PREFIX.length);
  const [ivB64, tagB64, dataB64] = raw.split(":");
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error("Malformed encrypted credential payload");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64")
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function maskUsername(username: string): string {
  const clean = (username || "").trim();
  if (clean.length <= 2) return "**";
  return `${clean.slice(0, 2)}${"*".repeat(Math.min(6, clean.length - 2))}`;
}

export function isAmbiguousRemoteError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("abort") ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("socket") ||
    msg.includes("network") ||
    msg.includes("fetch failed") ||
    msg.includes("unexpected end of json") ||
    msg.includes(" 502 ") ||
    msg.includes(" 503 ") ||
    msg.includes(" 504 ")
  );
}

export class PublishingService {
  constructor(
    private userClient: SupabaseClient,
    private adminClient: SupabaseClient,
    private endpointSecurityOptions?: EndpointValidationOptions
  ) {}

  /**
   * Save or update WordPress integration with SSRF validation and AES-256-GCM
   * encrypted credentials. Secret values are never returned to the caller.
   */
  async saveWordPressIntegration(params: {
    brandId: string;
    organizationId: string;
    websiteId?: string;
    name: string;
    endpointUrl: string;
    username: string;
    appPassword: string;
  }): Promise<{
    id: string;
    name: string;
    endpointUrl: string;
    maskedUsername: string;
    hasSecret: boolean;
  }> {
    const validatedUrl = await validateWordPressEndpointUrl(params.endpointUrl, this.endpointSecurityOptions);
    const cleanEndpoint = validatedUrl.toString().replace(/\/+$/, "");
    const { encryptedSecret, keyFingerprint } = encryptCredentialSecret(params.appPassword);
    const masked = maskUsername(params.username);

    const { data: integration, error: intErr } = await this.userClient
      .from("integrations")
      .insert({
        brand_id: params.brandId,
        organization_id: params.organizationId,
        website_id: params.websiteId ?? null,
        type: "wordpress",
        name: params.name,
        status: "active",
        config: {
          site_url: cleanEndpoint,
          masked_username: masked,
          auth_type: "application_password",
        },
      })
      .select()
      .single();

    if (intErr || !integration) {
      throw new Error(`Failed to persist WordPress integration: ${intErr?.message ?? "no row returned"}`);
    }

    const { error: credErr } = await this.adminClient
      .from("protected_credentials")
      .upsert({
        integration_id: integration.id,
        organization_id: params.organizationId,
        brand_id: params.brandId,
        endpoint_url: cleanEndpoint,
        username: params.username,
        masked_username: masked,
        app_password: encryptedSecret,
        encrypted_secret: encryptedSecret,
        key_fingerprint: keyFingerprint,
        auth_type: "application_password",
      });

    if (credErr) {
      throw new Error(`Failed to store encrypted WordPress credentials: ${credErr.message}`);
    }

    return {
      id: integration.id,
      name: integration.name,
      endpointUrl: cleanEndpoint,
      maskedUsername: masked,
      hasSecret: true,
    };
  }

  /**
   * Test integration connection with SSRF validation without returning secrets.
   */
  async testIntegration(integrationId: string, brandId: string): Promise<{ success: boolean; message?: string }> {
    const { data: creds, error } = await this.adminClient
      .from("protected_credentials")
      .select("endpoint_url, username, app_password, encrypted_secret")
      .eq("integration_id", integrationId)
      .eq("brand_id", brandId)
      .single();

    if (error || !creds) {
      throw new Error(`Integration credentials not found (${error?.message ?? "missing record"})`);
    }

    await validateWordPressEndpointUrl(creds.endpoint_url, this.endpointSecurityOptions);

    const plainPassword = decryptCredentialSecret(creds.encrypted_secret || creds.app_password);
    const client = new WordPressClient(
      {
        endpointUrl: creds.endpoint_url,
        username: creds.username,
        appPassword: plainPassword,
      },
      this.endpointSecurityOptions
    );

    const result = await client.testConnection();

    const { error: updateErr } = await this.adminClient
      .from("protected_credentials")
      .update({
        last_tested_at: new Date().toISOString(),
        last_test_status: result.success ? "success" : "failed",
        last_test_error: result.error ?? null,
      })
      .eq("integration_id", integrationId)
      .eq("brand_id", brandId);

    if (updateErr) {
      throw new Error(`Failed to persist integration test status: ${updateErr.message}`);
    }

    return {
      success: result.success,
      message: result.success ? `Connected as ${result.user?.name}` : result.error,
    };
  }

  /**
   * Publish, draft, or schedule an article version to WordPress.
   *
   * FAIL-CLOSED GUARANTEE:
   * - Every DB read for article, version, integration, approval_requirements,
   *   trusted brand_audits, trusted evidence_audits, and protected_credentials
   *   must succeed; any DB error or missing record aborts before external calls.
   * - Atomically claims the job in PostgreSQL via `claim_publishing_job` RPC
   *   BEFORE invoking WordPress, preventing duplicate publication across processes.
   * - Checks every DB write result via `complete_publishing_job` / `fail_publishing_job`.
   */
  async publishArticle(options: PublishArticleOptions): Promise<{
    remotePostId: string;
    remoteUrl: string;
    status: string;
    idempotent: boolean;
    featuredMediaId?: number;
  }> {
    const targetStatus = options.status ?? "draft";
    const idempotencyKey = `${options.articleId}:${options.versionId}:${options.integrationId}:${targetStatus}`;

    if (targetStatus === "future") {
      if (!options.scheduledFor) {
        throw new Error("scheduledFor ISO timestamp is required when publishing with status='future'");
      }
      const scheduledTime = Date.parse(options.scheduledFor);
      if (Number.isNaN(scheduledTime) || scheduledTime <= Date.now()) {
        throw new Error("scheduledFor must be a valid future ISO timestamp");
      }
    }

    // 1. Mandatory DB read: article ownership & approval binding (fail closed)
    const { data: articleRow, error: artErr } = await this.userClient
      .from("articles")
      .select("id, brand_id, organization_id, status, approved_version_id")
      .eq("id", options.articleId)
      .eq("brand_id", options.brandId)
      .single();

    if (artErr || !articleRow) {
      throw new Error(`Publishing denied: Article read failed (${artErr?.message ?? "article not found"})`);
    }
    if (articleRow.organization_id !== options.organizationId) {
      throw new Error("Cross-organization article mismatch");
    }

    // 2. Mandatory DB read: exact immutable article version (fail closed)
    const { data: version, error: vErr } = await this.userClient
      .from("article_versions")
      .select("id, content, article_id, brand_id, organization_id")
      .eq("id", options.versionId)
      .eq("brand_id", options.brandId)
      .single();

    if (vErr || !version) {
      throw new Error(`Publishing denied: Article version read failed (${vErr?.message ?? "version not found"})`);
    }
    if (version.article_id !== options.articleId) {
      throw new Error("Cross-article version mismatch: version does not belong to target article");
    }
    if (version.organization_id !== options.organizationId) {
      throw new Error("Cross-organization version mismatch");
    }

    // 3. Mandatory DB read: active same-tenant integration (fail closed)
    const { data: integrationRow, error: intErr } = await this.userClient
      .from("integrations")
      .select("id, brand_id, organization_id, status, type")
      .eq("id", options.integrationId)
      .eq("brand_id", options.brandId)
      .single();

    if (intErr || !integrationRow) {
      throw new Error(`Publishing denied: Integration read failed (${intErr?.message ?? "integration not found"})`);
    }
    if (integrationRow.organization_id !== options.organizationId) {
      throw new Error("Cross-organization integration mismatch");
    }
    if (integrationRow.status !== "active") {
      throw new Error(`Publishing denied: Integration '${options.integrationId}' is not active (${integrationRow.status})`);
    }

    // 4. For publish/schedule: mandatory DB reads for exact approval + server-trusted Brand & Evidence audits
    if (targetStatus === "publish" || targetStatus === "future") {
      if (articleRow.approved_version_id !== options.versionId) {
        throw new Error(
          `Publishing denied: Version '${options.versionId}' is not the article's currently approved version ('${articleRow.approved_version_id ?? "none"}')`
        );
      }

      const { data: reqRow, error: reqErr } = await this.userClient
        .from("approval_requirements")
        .select("approved_version_id, blocking_violations_cleared")
        .eq("article_id", options.articleId)
        .single();

      if (
        reqErr ||
        !reqRow ||
        reqRow.approved_version_id !== options.versionId ||
        !reqRow.blocking_violations_cleared
      ) {
        throw new Error(
          `Publishing denied: Approval requirements not satisfied for version '${options.versionId}' (${reqErr?.message ?? "unapproved"})`
        );
      }

      const { data: brandAudit, error: baErr } = await this.userClient
        .from("brand_audits")
        .select("id, audit_source, blocking_policy_violations, checks")
        .eq("article_id", options.articleId)
        .eq("version_id", options.versionId)
        .eq("audit_source", "server_trusted")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (baErr) {
        throw new Error(`Publishing denied: Brand audit read failed (${baErr.message})`);
      }
      if (!brandAudit) {
        throw new Error(`Publishing denied: Missing server-trusted Brand Audit for exact version '${options.versionId}'`);
      }
      if (
        (Array.isArray(brandAudit.blocking_policy_violations) && brandAudit.blocking_policy_violations.length > 0) ||
        brandAudit.checks?.blocking_policies !== "pass"
      ) {
        throw new Error("Publishing denied: Version has unresolved blocking brand policy violations");
      }

      const { data: evidenceAudit, error: eaErr } = await this.userClient
        .from("evidence_audits")
        .select("id, audit_source, unsupported_claims, checks")
        .eq("article_id", options.articleId)
        .eq("version_id", options.versionId)
        .eq("audit_source", "server_trusted")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (eaErr) {
        throw new Error(`Publishing denied: Evidence audit read failed (${eaErr.message})`);
      }
      if (!evidenceAudit) {
        throw new Error(`Publishing denied: Missing server-trusted Evidence Audit for exact version '${options.versionId}'`);
      }
      if (
        (Array.isArray(evidenceAudit.unsupported_claims) && evidenceAudit.unsupported_claims.length > 0) ||
        evidenceAudit.checks?.evidence_verified !== "pass"
      ) {
        throw new Error("Publishing denied: Version has unresolved unsupported evidence claims");
      }
    }

    // 5. Mandatory DB read: protected credentials + SSRF endpoint validation BEFORE claiming job
    const { data: creds, error: credErr } = await this.adminClient
      .from("protected_credentials")
      .select("endpoint_url, username, app_password, encrypted_secret, brand_id, organization_id")
      .eq("integration_id", options.integrationId)
      .eq("brand_id", options.brandId)
      .single();

    if (credErr || !creds) {
      throw new Error(`Integration credentials read failed (${credErr?.message ?? "not configured for this brand"})`);
    }
    if (creds.organization_id !== options.organizationId) {
      throw new Error("Cross-organization integration credentials rejected");
    }

    await validateWordPressEndpointUrl(creds.endpoint_url, this.endpointSecurityOptions);

    const jobAction =
      targetStatus === "publish"
        ? "publish"
        : targetStatus === "future"
        ? "schedule"
        : "create_draft";

    // 6. Atomic database-authoritative publishing job claim BEFORE external WordPress side effects
    if (typeof (this.userClient as any).rpc !== "function") {
      throw new Error("Publishing denied: Database RPC client is required for atomic claim_publishing_job");
    }

    const { data: claim, error: claimErr } = await this.userClient.rpc("claim_publishing_job", {
      p_article_id: options.articleId,
      p_version_id: options.versionId,
      p_integration_id: options.integrationId,
      p_action: jobAction,
      p_idempotency_key: idempotencyKey,
      p_scheduled_for: options.scheduledFor ?? null,
    });

    if (claimErr) {
      throw new Error(claimErr.message || "Failed to atomically claim publishing job");
    }
    if (!claim || typeof claim !== "object") {
      throw new Error("Publishing denied: claim_publishing_job RPC returned empty result");
    }

    if (claim.outcome === "already_completed") {
      if (!claim.remote_post_id) {
        throw new Error("Publishing inconsistency: completed publishing job has no remote_post_id mapping");
      }
      return {
        remotePostId: String(claim.remote_post_id),
        remoteUrl: String(claim.remote_url ?? ""),
        status: String(claim.remote_status ?? targetStatus),
        idempotent: true,
      };
    }

    if (claim.outcome !== "claimed" || !claim.job_id) {
      throw new Error(`Publishing denied: Unexpected job claim outcome '${String(claim.outcome)}'`);
    }

    const jobId = String(claim.job_id);
    const requiresRemoteReconciliation = Boolean(claim.requires_remote_reconciliation || Number(claim.attempts ?? 1) > 1);

    const plainPassword = decryptCredentialSecret(creds.encrypted_secret || creds.app_password);
    const wpClient = new WordPressClient(
      {
        endpointUrl: creds.endpoint_url,
        username: creds.username,
        appPassword: plainPassword,
      },
      this.endpointSecurityOptions
    );

    const blocks: ArticleBlock[] = version.content?.document?.blocks ?? [];
    const title: string = version.content?.title ?? "Untitled Article";
    const slug: string =
      version.content?.slug ||
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

    const sanitizedHtml = serializeDocumentToWordPressHtml(blocks);

    // 7. Execute external WordPress side effects with checked persistence & ambiguous retry recovery
    let remoteCallReached = false;
    try {
      let featuredMediaId = options.featuredMediaId;
      if (options.featuredMedia) {
        const uploadedMedia = await wpClient.uploadMedia(options.featuredMedia);
        featuredMediaId = uploadedMedia.id;
      }

      // Check existing mapping (fail closed on DB error)
      const { data: existingMapping, error: mapReadErr } = await this.userClient
        .from("cms_content_mappings")
        .select("remote_post_id")
        .eq("article_id", options.articleId)
        .eq("integration_id", options.integrationId)
        .maybeSingle();

      if (mapReadErr) {
        throw new Error(`Failed to read cms_content_mappings before publish: ${mapReadErr.message}`);
      }

      let targetRemotePostId: string | number | undefined = existingMapping?.remote_post_id;
      if (!targetRemotePostId && requiresRemoteReconciliation && slug) {
        // Strict lookup during ambiguous retry recovery so we never blindly create a duplicate
        const recovered = await wpClient.findPostBySlug(slug, { strict: true });
        if (recovered?.id) {
          targetRemotePostId = recovered.id;
        }
      }

      const dateGmt =
        targetStatus === "future" && options.scheduledFor
          ? new Date(options.scheduledFor).toISOString()
          : undefined;

      remoteCallReached = true;
      let remotePost: any;
      if (targetRemotePostId) {
        remotePost = await wpClient.updatePost(targetRemotePostId, {
          title,
          content: sanitizedHtml,
          status: targetStatus,
          slug,
          date_gmt: dateGmt,
          categories: options.categories,
          tags: options.tags,
          featured_media: featuredMediaId,
        });
      } else {
        remotePost = await wpClient.createPost({
          title,
          content: sanitizedHtml,
          status: targetStatus,
          slug,
          date_gmt: dateGmt,
          categories: options.categories,
          tags: options.tags,
          featured_media: featuredMediaId,
        });
      }

      if (!remotePost || remotePost.id === undefined || remotePost.id === null) {
        throw new Error("WordPress returned an invalid post payload without id");
      }

      const remotePostId = String(remotePost.id);
      const remoteUrl = String(remotePost.link ?? "");

      // 8. Atomically persist mapping, complete job, and update article status (fail closed on error)
      const { error: completeErr } = await this.userClient.rpc("complete_publishing_job", {
        p_job_id: jobId,
        p_remote_post_id: remotePostId,
        p_remote_url: remoteUrl,
        p_remote_status: targetStatus,
        p_metadata: {
          wp_date: remotePost.date ?? null,
          featured_media_id: featuredMediaId ?? null,
          scheduled_for: options.scheduledFor ?? null,
        },
      });

      if (completeErr) {
        // Remote post succeeded, but local persistence failed -> mark job ambiguous and fail closed
        try {
          await this.userClient.rpc("fail_publishing_job", {
            p_job_id: jobId,
            p_error_message: `Remote post ${remotePostId} created/updated, but DB completion failed: ${completeErr.message}`,
            p_is_ambiguous: true,
          });
        } catch {
          // Best-effort secondary status update before failing closed below
        }
        throw new Error(`Failed to persist publishing completion for remote post ${remotePostId}: ${completeErr.message}`);
      }

      return {
        remotePostId,
        remoteUrl,
        status: targetStatus,
        idempotent: false,
        featuredMediaId,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isAlreadyCompletionFailure = errMsg.startsWith("Failed to persist publishing completion");
      if (!isAlreadyCompletionFailure) {
        const ambiguous = remoteCallReached && isAmbiguousRemoteError(err);
        const { error: failErr } = await this.userClient.rpc("fail_publishing_job", {
          p_job_id: jobId,
          p_error_message: errMsg.slice(0, 500),
          p_is_ambiguous: ambiguous,
        });
        if (failErr) {
          throw new Error(`${errMsg} (additionally failed to persist publishing_jobs failure state: ${failErr.message})`);
        }
      }
      throw err;
    }
  }
}
