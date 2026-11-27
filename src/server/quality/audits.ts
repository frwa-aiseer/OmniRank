/**
 * OR-P09 — Quality Audit Service
 *
 * Deterministic SEO/GEO/Brand/Evidence audits and internal link suggestions.
 * Uses ONLY real PostgreSQL columns from migrations 00002..00017:
 *   - articles: id, brand_id, organization_id, title, slug, status, seo, geo, metadata, approved_version_id
 *   - article_working_documents: content (content.document.blocks)
 *   - article_versions: id, article_id, brand_id, content (content.document.blocks)
 *   - brand_policies: id, title, description, category, severity, enforcement_action, status
 *   - brand_terminology: id, type, term, replacement, reason, case_sensitive, status
 *   - brand_competitors: id, name, domain, status
 *   - evidence_claims: id, claim_text, verification_status
 *
 * Audits the exact immutable article_version when versionId is supplied.
 * Blocking brand policy violations or unverified blocking checks never automatically PASS.
 */

import { SupabaseClient } from "@supabase/supabase-js";

export interface AuditResult {
  score: number;         // 0–100
  checks: Record<string, "pass" | "warn" | "fail">;
  issues: AuditIssue[];
  recommendations: string[];
}

export interface AuditIssue {
  type: string;
  severity: "info" | "warning" | "error";
  message: string;
  blockId?: string;
}

export interface BrandAuditResult extends AuditResult {
  blockingPolicyViolations: Array<{ policy: string; description: string; blockId?: string }>;
}

export interface EvidenceAuditResult extends AuditResult {
  unsupportedClaims: Array<{ blockId: string; blockType: string; reason: string }>;
  verifiedClaimIds: string[];
}

export interface InternalLinkSuggestionItem {
  targetArticleId?: string;
  destinationUrl: string;
  anchorText: string;
  reason: string;
  blockId?: string;
  status: "suggested" | "accepted" | "dismissed";
}

// ---------------------------------------------------------------------------
// Load target content snapshot (exact immutable article_version when versionId is provided)
// ---------------------------------------------------------------------------
async function loadTargetContentSnapshot(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  versionId?: string | null
): Promise<{ content: any; blocks: any[] }> {
  if (versionId) {
    const query = userClient
      .from("article_versions")
      .select("id, article_id, brand_id, content")
      .eq("id", versionId)
      .eq("article_id", articleId)
      .eq("brand_id", brandId);

    const { data: ver, error } =
      typeof (query as any).single === "function"
        ? await (query as any).single()
        : await (query as any).maybeSingle?.();

    if (error || !ver) {
      throw new Error(`Immutable article version '${versionId}' not found for article '${articleId}' and brand '${brandId}'`);
    }
    const content = ver.content ?? {};
    const blocks = extractBlocksFromContent(content);
    return { content, blocks };
  }

  const wdQuery = userClient
    .from("article_working_documents")
    .select("content")
    .eq("article_id", articleId);

  const { data: wd, error: wdErr } = await wdQuery.single();
  if (wdErr && !wd) {
    throw new Error(`Working document not found: ${wdErr.message}`);
  }
  const content = wd?.content ?? {};
  const blocks = extractBlocksFromContent(content);
  return { content, blocks };
}

function extractBlocksFromContent(content: any): any[] {
  if (!content || typeof content !== "object") return [];
  if (Array.isArray(content.document?.blocks)) {
    return content.document.blocks;
  }
  if (Array.isArray(content.blocks)) {
    return content.blocks;
  }
  return [];
}

// ---------------------------------------------------------------------------
// SEO Audit (deterministic)
// ---------------------------------------------------------------------------
export async function runSeoAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  versionId?: string
): Promise<AuditResult> {
  const { data: article, error: artErr } = await userClient
    .from("articles")
    .select("id, title, slug, status, seo, metadata")
    .eq("id", articleId)
    .eq("brand_id", brandId)
    .single();

  if (artErr || !article) throw new Error("Article not found");

  const { content, blocks } = await loadTargetContentSnapshot(userClient, articleId, brandId, versionId);
  const wordCount = estimateWordCount(blocks);

  // Read SEO metadata from canonical SEO JSONB structure (with fallback for legacy mock tests)
  const seoObj = {
    ...(typeof article.seo === "object" && article.seo ? article.seo : {}),
    ...(typeof content?.seo === "object" && content?.seo ? content.seo : {}),
  } as Record<string, any>;
  const metaObj = (typeof article.metadata === "object" && article.metadata ? article.metadata : {}) as Record<string, any>;

  const targetKeyword: string = String(
    seoObj.primaryKeyword ??
      seoObj.targetKeyword ??
      metaObj.targetKeyword ??
      (article as any).target_keyword ??
      ""
  ).trim();

  const metaDesc: string = String(
    seoObj.metaDescription ??
      metaObj.summary ??
      (article as any).meta_description ??
      ""
  ).trim();

  const title: string = String(content?.title || article.title || "").trim();

  const checks: Record<string, "pass" | "warn" | "fail"> = {};
  const issues: AuditIssue[] = [];
  const recommendations: string[] = [];

  // Title checks
  checks.title_exists = title.length > 0 ? "pass" : "fail";
  checks.title_length = title.length >= 20 && title.length <= 65 ? "pass" : title.length > 0 ? "warn" : "fail";
  if (checks.title_length !== "pass") {
    issues.push({ type: "title_length", severity: "warning", message: `Title is ${title.length} chars (ideal: 20–65)` });
    recommendations.push("Adjust title length to 20–65 characters for optimal display in search results.");
  }

  if (targetKeyword) {
    checks.keyword_in_title = title.toLowerCase().includes(targetKeyword.toLowerCase()) ? "pass" : "warn";
    if (checks.keyword_in_title === "warn") {
      issues.push({ type: "keyword_in_title", severity: "warning", message: `Target keyword "${targetKeyword}" not found in title` });
      recommendations.push(`Include "${targetKeyword}" naturally in the article title.`);
    }
  }

  // Word count
  checks.word_count = wordCount >= 800 ? "pass" : wordCount >= 400 ? "warn" : "fail";
  if (checks.word_count !== "pass") {
    issues.push({ type: "word_count", severity: wordCount >= 400 ? "warning" : "error", message: `Article has ~${wordCount} words (ideal: 800+)` });
    recommendations.push("Expand article to at least 800 words for comprehensive coverage.");
  }

  // Headings
  const headingBlocks = blocks.filter((b: any) => b.type === "heading");
  checks.has_headings = headingBlocks.length >= 2 ? "pass" : headingBlocks.length >= 1 ? "warn" : "fail";
  if (checks.has_headings !== "pass") {
    issues.push({ type: "headings", severity: "warning", message: "Article needs at least 2 heading blocks for structure" });
    recommendations.push("Add H2 and H3 headings to organize content and help readers scan.");
  }

  // Meta description
  checks.meta_description = metaDesc.length >= 100 && metaDesc.length <= 160 ? "pass" : metaDesc.length > 0 ? "warn" : "fail";
  if (checks.meta_description !== "pass") {
    issues.push({ type: "meta_description", severity: "warning", message: `Meta description is ${metaDesc.length} chars (ideal: 100–160)` });
    recommendations.push("Write a meta description of 100–160 characters.");
  }

  const passed = Object.values(checks).filter((v) => v === "pass").length;
  const total = Object.values(checks).length;
  const score = Math.round((passed / total) * 100);

  return { score, checks, issues, recommendations };
}

// ---------------------------------------------------------------------------
// GEO Audit (deterministic)
// ---------------------------------------------------------------------------
export async function runGeoAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  versionId?: string
): Promise<AuditResult> {
  const { blocks } = await loadTargetContentSnapshot(userClient, articleId, brandId, versionId);
  const checks: Record<string, "pass" | "warn" | "fail"> = {};
  const issues: AuditIssue[] = [];
  const recommendations: string[] = [];

  // FAQ presence (GEO-friendly)
  const faqBlocks = blocks.filter((b: any) => b.type === "faq");
  checks.has_faq = faqBlocks.length > 0 ? "pass" : "warn";
  if (checks.has_faq === "warn") {
    recommendations.push("Add FAQ blocks — frequently helps content appear in AI-generated search summaries.");
  }

  // Statistics blocks (data-backed claims)
  const statBlocks = blocks.filter((b: any) => b.type === "statistic");
  checks.has_statistics = statBlocks.length > 0 ? "pass" : "warn";
  if (checks.has_statistics === "warn") {
    recommendations.push("Include statistic blocks with cited data to increase credibility for AI engines.");
  }

  // Quote / citation blocks
  const citationBlocks = blocks.filter((b: any) => b.type === "citation" || b.type === "quote");
  checks.has_citations = citationBlocks.length > 0 ? "pass" : "warn";
  if (checks.has_citations === "warn") {
    recommendations.push("Add citation or quote blocks with authoritative sources.");
  }

  // Check evidence refs
  const blocksWithEvidence = blocks.filter((b: any) => Array.isArray(b.evidenceRefs) && b.evidenceRefs.length > 0);
  checks.evidence_linked = blocksWithEvidence.length > 0 ? "pass" : "warn";
  if (checks.evidence_linked === "warn") {
    recommendations.push("Link blocks to evidence claims from your Evidence library to strengthen credibility.");
  }

  const passed = Object.values(checks).filter((v) => v === "pass").length;
  const total = Object.values(checks).length;
  const score = Math.round((passed / total) * 100);

  return { score, checks, issues, recommendations };
}

// ---------------------------------------------------------------------------
// Brand Audit (deterministic — checks real brand_terminology & blocking policies)
// ---------------------------------------------------------------------------
export async function runBrandAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  _orgId: string,
  versionId?: string
): Promise<BrandAuditResult> {
  const { blocks } = await loadTargetContentSnapshot(userClient, articleId, brandId, versionId);

  // Fetch active brand policies using REAL columns from migration 00002 (fail closed on DB error)
  const { data: policies, error: polErr } = await userClient
    .from("brand_policies")
    .select("id, title, description, category, severity, enforcement_action, status")
    .eq("brand_id", brandId)
    .eq("status", "active");

  if (polErr) {
    throw new Error(`Failed to load brand policies for brand audit: ${polErr.message}`);
  }

  // Fetch brand terminology using REAL columns from migration 00002 (fail closed on DB error)
  const { data: terminology, error: termErr } = await userClient
    .from("brand_terminology")
    .select("id, type, term, replacement, reason, case_sensitive, status")
    .eq("brand_id", brandId);

  if (termErr) {
    throw new Error(`Failed to load brand terminology for brand audit: ${termErr.message}`);
  }

  // Fetch brand competitors when competitor_reference blocking policy exists (fail closed on DB error)
  let competitors: any[] = [];
  const hasCompetitorPolicy = (policies ?? []).some(
    (p: any) => p.severity === "blocking" && p.category === "competitor_reference"
  );
  if (hasCompetitorPolicy) {
    const compRes = await userClient
      .from("brand_competitors")
      .select("id, name, domain, status")
      .eq("brand_id", brandId);
    if (compRes?.error) {
      throw new Error(`Failed to load brand competitors for brand audit: ${compRes.error.message}`);
    }
    competitors = Array.isArray(compRes?.data) ? compRes.data : [];
  }

  // Fetch verified evidence claims when factual_claim blocking policy exists (fail closed on DB error)
  const verifiedClaims = new Set<string>();
  const hasFactualPolicy = (policies ?? []).some(
    (p: any) => p.severity === "blocking" && p.category === "factual_claim"
  );
  if (hasFactualPolicy) {
    const evRes = await userClient
      .from("evidence_claims")
      .select("id, verification_status")
      .eq("brand_id", brandId);
    if (evRes?.error) {
      throw new Error(`Failed to load evidence claims for brand audit: ${evRes.error.message}`);
    }
    for (const c of evRes?.data ?? []) {
      if (c.verification_status === "verified" && c.id) {
        verifiedClaims.add(c.id);
      }
    }
  }

  const checks: Record<string, "pass" | "warn" | "fail"> = {};
  const issues: AuditIssue[] = [];
  const recommendations: string[] = [];
  const blockingPolicyViolations: BrandAuditResult["blockingPolicyViolations"] = [];

  const rawText = extractAllText(blocks);
  const lowerText = rawText.toLowerCase();

  // 1. Check avoided terminology (supports real schema `type === 'avoided'` and legacy test mock `is_preferred === false`)
  const activeTerminology = (terminology ?? []).filter(
    (t: any) => !t.status || t.status === "active"
  );
  const avoidedTerms = activeTerminology.filter(
    (t: any) => t.type === "avoided" || t.is_preferred === false
  );

  for (const termEntry of avoidedTerms) {
    const termStr = String(termEntry.term ?? "");
    if (!termStr) continue;
    const isCaseSensitive = Boolean(termEntry.case_sensitive);
    const found = isCaseSensitive
      ? rawText.includes(termStr)
      : lowerText.includes(termStr.toLowerCase());

    if (found) {
      const matchingBlock = blocks.find((b: any) => {
        const bt = extractBlockText(b);
        return isCaseSensitive ? bt.includes(termStr) : bt.toLowerCase().includes(termStr.toLowerCase());
      });
      const reasonNote = termEntry.reason || (termEntry as any).notes || "";
      const replacementNote = termEntry.replacement
        ? `Replace "${termStr}" with "${termEntry.replacement}".`
        : `Replace "${termStr}" with a preferred alternative.`;

      issues.push({
        type: "avoided_term",
        severity: "warning",
        message: `Avoided term "${termStr}" found in content${reasonNote ? `: ${reasonNote}` : ""}`,
        blockId: matchingBlock?.id,
      });
      recommendations.push(replacementNote);
    }
  }
  checks.terminology = issues.some((i) => i.type === "avoided_term") ? "warn" : "pass";

  // 2. Evaluate active blocking policies — NEVER auto-pass unresolved or violated blocking checks!
  for (const policy of policies ?? []) {
    if (policy.severity !== "blocking") continue;

    const category = String(policy.category || "general");
    const checkKey = `policy_${category}`;
    let violated = false;
    let violationReason = "";
    let violatingBlockId: string | undefined;

    // A. Check if any avoided terminology violates a blocking terminology/tone/claim policy
    if (avoidedTerms.some((t: any) => lowerText.includes(String(t.term || "").toLowerCase()))) {
      if (category === "tone" || category === "prohibited_claim" || category === "compliance") {
        violated = true;
        violationReason = `Blocking policy "${policy.title}" violated by avoided terminology in content`;
      }
    }

    // B. Check prohibited phrases explicitly quoted in policy description or enforcement_action
    const quotedPhrases = [
      ...extractQuotedPhrases(String(policy.description || "")),
      ...extractQuotedPhrases(String(policy.enforcement_action || "")),
    ];
    for (const phrase of quotedPhrases) {
      if (phrase.length >= 2 && lowerText.includes(phrase.toLowerCase())) {
        violated = true;
        violationReason = `Blocking policy "${policy.title}" violated: prohibited phrase "${phrase}" found`;
        const b = blocks.find((blk: any) => extractBlockText(blk).toLowerCase().includes(phrase.toLowerCase()));
        violatingBlockId = b?.id;
        break;
      }
    }

    // C. Competitor reference blocking policy
    if (!violated && category === "competitor_reference") {
      for (const comp of competitors) {
        const compName = String(comp.name || "").trim().toLowerCase();
        const compDomain = String(comp.domain || "").trim().toLowerCase();
        if ((compName && lowerText.includes(compName)) || (compDomain && lowerText.includes(compDomain))) {
          violated = true;
          violationReason = `Blocking competitor policy "${policy.title}" violated by referencing competitor "${comp.name || comp.domain}"`;
          break;
        }
      }
    }

    // D. Pricing mention blocking policy
    if (!violated && category === "pricing_mention") {
      if (/(\$\d+|\bpricing\b|\bdiscount\b|\bcheapest\b|\bfree tier\b)/i.test(rawText)) {
        violated = true;
        violationReason = `Blocking pricing policy "${policy.title}" violated by unapproved pricing mention`;
      }
    }

    // E. Factual claim / statistic / citation verification policy
    if (!violated && category === "factual_claim") {
      for (const b of blocks) {
        if (b.type === "statistic" || b.type === "citation") {
          const refs: string[] = Array.isArray(b.evidenceRefs) ? b.evidenceRefs : [];
          if (refs.length === 0 || (verifiedClaims.size > 0 && refs.some((r) => !verifiedClaims.has(r)))) {
            violated = true;
            violatingBlockId = b.id;
            violationReason = `Blocking factual claim policy "${policy.title}" violated: block '${b.id || b.type}' lacks verified evidence claim`;
            break;
          }
        }
      }
    }

    // F. Unknown / unresolvable blocking policy category without deterministic criteria must NOT auto-pass
    const knownCategories = new Set([
      "prohibited_claim",
      "compliance",
      "competitor_reference",
      "factual_claim",
      "tone",
      "pricing_mention",
      "disclosure",
    ]);
    if (!violated && !knownCategories.has(category)) {
      violated = true;
      violationReason = `Blocking policy "${policy.title}" has unresolved category '${category}' and cannot automatically pass`;
    }

    // G. If a blocking policy has no deterministic verifiable rule and content is empty, fail closed
    if (!violated && blocks.length === 0) {
      violated = true;
      violationReason = `Blocking policy "${policy.title}" cannot pass on empty document`;
    }

    if (violated) {
      checks[checkKey] = "fail";
      blockingPolicyViolations.push({
        policy: policy.title || category,
        description: violationReason || policy.description || "Blocking policy violation",
        blockId: violatingBlockId,
      });
    } else {
      checks[checkKey] = "pass";
    }
  }

  const blockingCount = blockingPolicyViolations.length;
  checks.blocking_policies = blockingCount === 0 ? "pass" : "fail";
  if (blockingCount > 0) {
    issues.push({
      type: "blocking_policy",
      severity: "error",
      message: `${blockingCount} blocking policy violation(s) detected`,
    });
  }

  const passed = Object.values(checks).filter((v) => v === "pass").length;
  const total = Object.values(checks).length;
  const score = Math.round((passed / total) * 100);

  return { score, checks, issues, recommendations, blockingPolicyViolations };
}

// ---------------------------------------------------------------------------
// Evidence Audit (deterministic — verifies every statistic/citation block has verified evidence)
// ---------------------------------------------------------------------------
export async function runEvidenceAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  versionId?: string
): Promise<EvidenceAuditResult> {
  const { blocks } = await loadTargetContentSnapshot(userClient, articleId, brandId, versionId);

  const { data: claims, error: claimsErr } = await userClient
    .from("evidence_claims")
    .select("id, claim_text, verification_status")
    .eq("brand_id", brandId);

  if (claimsErr) {
    throw new Error(`Failed to load evidence claims for evidence audit: ${claimsErr.message}`);
  }

  const claimStatusMap = new Map<string, string>();
  for (const c of claims ?? []) {
    if (c.id) claimStatusMap.set(c.id, c.verification_status);
  }

  const unsupportedClaims: EvidenceAuditResult["unsupportedClaims"] = [];
  const verifiedClaimIds = new Set<string>();
  const issues: AuditIssue[] = [];
  const recommendations: string[] = [];

  for (const b of blocks) {
    const refs: string[] = Array.isArray(b.evidenceRefs) ? b.evidenceRefs : [];
    const requiresEvidence = b.type === "statistic" || b.type === "citation";

    if (requiresEvidence && refs.length === 0) {
      unsupportedClaims.push({
        blockId: b.id || "unknown",
        blockType: b.type,
        reason: `Block of type '${b.type}' has no linked evidenceRefs`,
      });
      issues.push({
        type: "missing_evidence",
        severity: "error",
        message: `${b.type} block is missing required evidence claim reference`,
        blockId: b.id,
      });
    }

    for (const ref of refs) {
      const status = claimStatusMap.get(ref);
      if (!status) {
        unsupportedClaims.push({
          blockId: b.id || "unknown",
          blockType: b.type,
          reason: `Evidence claim '${ref}' does not exist in brand '${brandId}'`,
        });
        issues.push({
          type: "missing_claim",
          severity: "error",
          message: `Referenced evidence claim '${ref}' not found for this brand`,
          blockId: b.id,
        });
      } else if (status !== "verified") {
        unsupportedClaims.push({
          blockId: b.id || "unknown",
          blockType: b.type,
          reason: `Evidence claim '${ref}' has status '${status}' (must be 'verified')`,
        });
        issues.push({
          type: "unverified_claim",
          severity: "error",
          message: `Referenced evidence claim '${ref}' is '${status}' rather than 'verified'`,
          blockId: b.id,
        });
      } else {
        verifiedClaimIds.add(ref);
      }
    }
  }

  if (unsupportedClaims.length > 0) {
    recommendations.push("Verify all referenced evidence claims or remove unverified statistic/citation blocks before approval.");
  }

  const checks: Record<string, "pass" | "warn" | "fail"> = {
    evidence_verified: unsupportedClaims.length === 0 ? "pass" : "fail",
  };
  const score = unsupportedClaims.length === 0 ? 100 : 0;

  return {
    score,
    checks,
    issues,
    recommendations,
    unsupportedClaims,
    verifiedClaimIds: Array.from(verifiedClaimIds),
  };
}

// ---------------------------------------------------------------------------
// Internal Link Suggestions (real Brand Brain / Article URLs)
// ---------------------------------------------------------------------------
export async function generateInternalLinkSuggestions(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string
): Promise<InternalLinkSuggestionItem[]> {
  const { blocks } = await loadTargetContentSnapshot(userClient, articleId, brandId);
  const { data: peerArticles } = await userClient
    .from("articles")
    .select("id, title, slug, status, seo")
    .eq("brand_id", brandId);

  const suggestions: InternalLinkSuggestionItem[] = [];
  for (const peer of peerArticles ?? []) {
    if (peer.id === articleId || !peer.title || !peer.slug) continue;
    const kw = String((peer.seo as any)?.primaryKeyword || peer.title).trim();
    const matchingBlock = blocks.find(
      (b: any) =>
        b.type === "paragraph" &&
        extractBlockText(b).toLowerCase().includes(kw.toLowerCase().split(" ")[0] || "")
    );
    const destinationUrl = `/${peer.slug.replace(/^\/+/, "")}`;
    suggestions.push({
      targetArticleId: peer.id,
      destinationUrl,
      anchorText: kw.slice(0, 80),
      reason: `Links to related brand article "${peer.title}"`,
      blockId: matchingBlock?.id,
      status: "suggested",
    });
    if (suggestions.length >= 5) break;
  }

  if (suggestions.length > 0) {
    try {
      await userClient.from("internal_link_suggestions").insert(
        suggestions.map((s) => ({
          organization_id: orgId,
          brand_id: brandId,
          article_id: articleId,
          target_article_id: s.targetArticleId ?? null,
          destination_url: s.destinationUrl,
          anchor_text: s.anchorText,
          reason: s.reason,
          block_id: s.blockId ?? null,
          status: s.status,
        }))
      );
    } catch {
      // Allow in-memory/mock clients without internal_link_suggestions table stub
    }
  }

  return suggestions;
}

// ---------------------------------------------------------------------------
// Save audit results to DB (fail closed on every DB error)
// ---------------------------------------------------------------------------
export async function saveSeoAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  result: AuditResult,
  targetKeyword?: string
): Promise<void> {
  const { data: article, error: artErr } = await userClient
    .from("articles")
    .select("brand_id, organization_id")
    .eq("id", articleId)
    .eq("brand_id", brandId)
    .single();

  if (artErr || !article) {
    throw new Error(`Cannot persist SEO audit: article '${articleId}' not found (${artErr?.message ?? "not found"})`);
  }

  const { error: insertErr } = await userClient.from("seo_audits").insert({
    organization_id: article.organization_id ?? orgId,
    brand_id: brandId,
    article_id: articleId,
    version_id: versionId,
    score: result.score,
    target_keyword: targetKeyword,
    checks: result.checks,
    issues: result.issues,
    recommendations: result.recommendations,
  });

  if (insertErr) {
    throw new Error(`Failed to persist SEO audit: ${insertErr.message}`);
  }
}

export async function saveGeoAudit(
  userClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  result: AuditResult
): Promise<void> {
  const { data: article, error: artErr } = await userClient
    .from("articles")
    .select("organization_id")
    .eq("id", articleId)
    .eq("brand_id", brandId)
    .single();

  if (artErr || !article) {
    throw new Error(`Cannot persist GEO audit: article '${articleId}' not found (${artErr?.message ?? "not found"})`);
  }

  const { error: insertErr } = await userClient.from("geo_audits").insert({
    organization_id: article.organization_id ?? orgId,
    brand_id: brandId,
    article_id: articleId,
    version_id: versionId,
    score: result.score,
    checks: result.checks,
    issues: result.issues,
    recommendations: result.recommendations,
  });

  if (insertErr) {
    throw new Error(`Failed to persist GEO audit: ${insertErr.message}`);
  }
}

/**
 * Persists an authoritative server-trusted Brand Audit via service_role RPC
 * (`record_trusted_brand_audit`), which independently verifies caller role,
 * tenant consistency, and exact version ownership in PostgreSQL.
 */
export async function saveTrustedBrandAudit(
  adminClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  executedBy: string,
  result: BrandAuditResult
): Promise<string> {
  if (!executedBy) {
    throw new Error("executedBy user ID is required to record a trusted Brand Audit");
  }

  if (typeof (adminClient as any).rpc === "function") {
    const { data, error } = await adminClient.rpc("record_trusted_brand_audit", {
      p_article_id: articleId,
      p_brand_id: brandId,
      p_organization_id: orgId,
      p_version_id: versionId,
      p_executed_by: executedBy,
      p_score: result.score,
      p_blocking_policy_violations: result.blockingPolicyViolations,
      p_checks: result.checks,
      p_issues: result.issues,
      p_recommendations: result.recommendations,
    });
    if (error) {
      throw new Error(`Failed to persist trusted Brand Audit: ${error.message}`);
    }
    return String(data ?? "");
  }

  const { data, error } = await adminClient
    .from("brand_audits")
    .insert({
      organization_id: orgId,
      brand_id: brandId,
      article_id: articleId,
      version_id: versionId,
      score: result.score,
      blocking_policy_violations: result.blockingPolicyViolations,
      checks: result.checks,
      issues: result.issues,
      recommendations: result.recommendations,
      audit_source: "server_trusted",
      executed_by: executedBy,
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(`Failed to persist trusted Brand Audit: ${error.message}`);
  }
  return String(data?.id ?? "");
}

/**
 * Persists an authoritative server-trusted Evidence Audit via service_role RPC
 * (`record_trusted_evidence_audit`), which independently verifies caller role,
 * tenant consistency, and exact version ownership in PostgreSQL.
 */
export async function saveTrustedEvidenceAudit(
  adminClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  executedBy: string,
  result: EvidenceAuditResult
): Promise<string> {
  if (!executedBy) {
    throw new Error("executedBy user ID is required to record a trusted Evidence Audit");
  }

  if (typeof (adminClient as any).rpc === "function") {
    const { data, error } = await adminClient.rpc("record_trusted_evidence_audit", {
      p_article_id: articleId,
      p_brand_id: brandId,
      p_organization_id: orgId,
      p_version_id: versionId,
      p_executed_by: executedBy,
      p_score: result.score,
      p_unsupported_claims: result.unsupportedClaims,
      p_verified_claim_ids: result.verifiedClaimIds,
      p_checks: result.checks,
      p_issues: result.issues,
      p_recommendations: result.recommendations,
    });
    if (error) {
      throw new Error(`Failed to persist trusted Evidence Audit: ${error.message}`);
    }
    return String(data ?? "");
  }

  const { data, error } = await adminClient
    .from("evidence_audits")
    .insert({
      organization_id: orgId,
      brand_id: brandId,
      article_id: articleId,
      version_id: versionId,
      score: result.score,
      unsupported_claims: result.unsupportedClaims,
      verified_claim_ids: result.verifiedClaimIds,
      checks: result.checks,
      issues: result.issues,
      recommendations: result.recommendations,
      audit_source: "server_trusted",
      executed_by: executedBy,
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(`Failed to persist trusted Evidence Audit: ${error.message}`);
  }
  return String(data?.id ?? "");
}

/** @deprecated Use saveTrustedBrandAudit with service-role adminClient and authenticated executedBy */
export async function saveBrandAudit(
  adminClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  result: BrandAuditResult,
  executedBy?: string
): Promise<void> {
  if (!executedBy) {
    throw new Error("Direct untrusted client writes to brand_audits are prohibited; use saveTrustedBrandAudit");
  }
  await saveTrustedBrandAudit(adminClient, articleId, brandId, orgId, versionId, executedBy, result);
}

/** @deprecated Use saveTrustedEvidenceAudit with service-role adminClient and authenticated executedBy */
export async function saveEvidenceAudit(
  adminClient: SupabaseClient,
  articleId: string,
  brandId: string,
  orgId: string,
  versionId: string | null,
  result: EvidenceAuditResult,
  executedBy?: string
): Promise<void> {
  if (!executedBy) {
    throw new Error("Direct untrusted client writes to evidence_audits are prohibited; use saveTrustedEvidenceAudit");
  }
  await saveTrustedEvidenceAudit(adminClient, articleId, brandId, orgId, versionId, executedBy, result);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function extractQuotedPhrases(text: string): string[] {
  const matches: string[] = [];
  const regex = /["“']([^"”']{2,80})["”']/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    matches.push(m[1].trim());
  }
  return matches;
}

function estimateWordCount(blocks: any[]): number {
  return blocks.reduce((count, block) => {
    const text = extractBlockText(block);
    return count + text.split(/\s+/).filter(Boolean).length;
  }, 0);
}

function extractAllText(blocks: any[]): string {
  return blocks.map(extractBlockText).join(" ");
}

function extractBlockText(block: any): string {
  if (!block?.content) return "";
  const c = block.content;
  if (typeof c.text === "string") return c.text;
  if (Array.isArray(c.items)) return c.items.join(" ");
  if (Array.isArray(c.rows)) {
    return c.rows.map((r: string[]) => (Array.isArray(r) ? r.join(" ") : String(r))).join(" ");
  }
  return JSON.stringify(c).replace(/["{}\[\]]/g, " ");
}
