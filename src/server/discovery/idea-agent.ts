/**
 * OR-W01 V3.0 — Idea Discovery Agent
 *
 * Supports:
 * 1. Manual acquisition:
 *    - URL-only ingestion (auto-retrieves real title/summary via SSRF-safe fetch; fails honestly on bad URLs)
 *    - Multi-URL + document notes + first-party original ideas
 * 2. Automated brand-scoped discovery:
 *    - Parses public RSS/Atom feeds (SSRF-safe), deduplicates by fingerprint,
 *      enforces daily_limit (default 2/day), scores against Brand Brain & past human feedback.
 */

import crypto from "node:crypto";
import { fetchWebsitePageSnapshot } from "../brand-brain/website-knowledge.ts";
import { safeDiscoveryUrl, type SourceFamily } from "../../shared/discovery-routing.ts";
import { validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";

export interface DiscoveredIdeaCandidate {
  fingerprint: string;
  title: string;
  summary: string;
  rationale: string;
  targetKeyword: string | null;
  sourceUrls: string[];
  publishedAt?: string;
  sourceFamily?: {label:string;stage:"primary"|"fallback"};
  acquisitionMode: "manual_url" | "manual_multi_source" | "first_party_original" | "automated_feed";
  priorityScore: number;
  confidenceScore: number;
  scoreExplanation: {
    brandFit: number;
    feedbackAdjustment: number;
    freshness: number;
    sourceQuality: number;
  };
}

export interface FeedbackSignal {
  decision: "accepted" | "rejected" | "edited" | "promoted";
  topicTags: string[];
}

export interface BrandDiscoveryContext {
  brandName: string;
  industry?: string;
  mission?: string;
  products: string[];
  audiences: string[];
  excludedTopics?: string[];
  feedbackHistory?: FeedbackSignal[];
}

export function buildIdeaFingerprint(brandId: string, titleOrUrl: string): string {
  return crypto
    .createHash("sha256")
    .update(`${brandId}:${titleOrUrl.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}

export function scoreIdeaAgainstBrand(
  title: string,
  summary: string,
  ctx: BrandDiscoveryContext,
  sourceCount: number
): {
  priorityScore: number;
  confidenceScore: number;
  explanation: DiscoveredIdeaCandidate["scoreExplanation"];
} {
  const haystack = `${title} ${summary}`.toLowerCase();

  // Check excluded topics first
  const excluded = (ctx.excludedTopics ?? []).map((t) => t.toLowerCase().trim()).filter(Boolean);
  const isExcluded = excluded.some((t) => haystack.includes(t));

  // Brand fit terms
  const brandTerms = [
    ctx.brandName,
    ctx.industry || "",
    ctx.mission || "",
    ...ctx.products,
    ...ctx.audiences,
  ]
    .join(" ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);

  const uniqueTerms = Array.from(new Set(brandTerms));
  const matchedBrandTerms = uniqueTerms.filter((t) => haystack.includes(t)).length;
  const brandFit = isExcluded
    ? 5
    : Math.min(45, 18 + Math.round((matchedBrandTerms / Math.max(1, Math.min(uniqueTerms.length, 10))) * 27));

  // Brand-specific human feedback learning
  let feedbackAdjustment = 0;
  for (const fb of ctx.feedbackHistory ?? []) {
    const tagMatch = fb.topicTags.some((tag) => tag.trim() && haystack.includes(tag.toLowerCase().trim()));
    if (!tagMatch) continue;
    if (fb.decision === "accepted" || fb.decision === "promoted") feedbackAdjustment += 6;
    if (fb.decision === "rejected") feedbackAdjustment -= 10;
  }
  feedbackAdjustment = Math.max(-20, Math.min(20, feedbackAdjustment));

  const freshness = 15;
  const sourceQuality = Math.min(20, sourceCount > 0 ? 10 + sourceCount * 5 : 10);

  const priorityScore = Math.max(0, Math.min(100, brandFit + freshness + sourceQuality + feedbackAdjustment));
  const confidenceScore = Math.max(30, Math.min(95, 50 + sourceCount * 15 + (matchedBrandTerms > 0 ? 15 : 0)));

  return {
    priorityScore,
    confidenceScore,
    explanation: {
      brandFit,
      feedbackAdjustment,
      freshness,
      sourceQuality,
    },
  };
}

/**
 * Ingests a manual idea from a single URL, multiple URLs + notes, or a first-party original prompt.
 * Never fabricates page titles if a URL is invalid or unreachable.
 */
export async function ingestManualIdea(params: {
  brandId: string;
  title?: string;
  notes?: string;
  urls?: string[];
  targetKeyword?: string;
  brandContext: BrandDiscoveryContext;
}): Promise<DiscoveredIdeaCandidate> {
  const cleanUrls = (params.urls ?? []).map((u) => u.trim()).filter(Boolean);

  if (cleanUrls.length === 0 && !params.title?.trim() && !params.notes?.trim()) {
    throw new Error("Provide at least a title, notes, or a valid source URL.");
  }

  const fetchedSnapshots = [];
  for (const url of cleanUrls.slice(0, 5)) {
    const snap = await fetchWebsitePageSnapshot(url);
    fetchedSnapshots.push(snap);
  }

  const resolvedTitle =
    params.title?.trim() ||
    fetchedSnapshots[0]?.title ||
    (params.notes?.trim().slice(0, 90) ?? "");

  if (!resolvedTitle) {
    throw new Error("Unable to derive a title from the provided inputs.");
  }

  const summaryParts = [
    params.notes?.trim(),
    ...fetchedSnapshots.map((s) => s.metaDescription || s.topicSummary),
  ].filter(Boolean);
  const summary = summaryParts.join(" ").slice(0, 600) || `Content idea for ${params.brandContext.brandName}: ${resolvedTitle}`;

  const acquisitionMode: DiscoveredIdeaCandidate["acquisitionMode"] =
    cleanUrls.length === 0
      ? "first_party_original"
      : cleanUrls.length === 1 && !params.notes?.trim()
      ? "manual_url"
      : "manual_multi_source";

  const scored = scoreIdeaAgainstBrand(resolvedTitle, summary, params.brandContext, fetchedSnapshots.length);

  return {
    fingerprint: buildIdeaFingerprint(params.brandId, cleanUrls[0] || resolvedTitle),
    title: resolvedTitle,
    summary,
    rationale: `Acquired via ${acquisitionMode.replace(/_/g, " ")} (${fetchedSnapshots.length} verified URL source(s)). Brand fit ${scored.explanation.brandFit}/45, feedback adjustment ${scored.explanation.feedbackAdjustment >= 0 ? "+" : ""}${scored.explanation.feedbackAdjustment}.`,
    targetKeyword: params.targetKeyword?.trim() || null,
    sourceUrls: fetchedSnapshots.map((s) => s.url),
    acquisitionMode,
    priorityScore: scored.priorityScore,
    confidenceScore: scored.confidenceScore,
    scoreExplanation: scored.explanation,
  };
}

export interface ParsedFeedItem {
  title: string;
  link: string;
  summary: string;
  publishedAt?: string;
}

/**
 * Parses standard RSS 2.0 (<item>) and Atom (<entry>) XML feeds.
 */
export function parseRssOrAtomFeed(xml: string, maxItems = 15): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];

  const extractTag = (block: string, tag: string): string => {
    const m = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, "i"));
    return (m?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  };

  // RSS <item>
  const rssRegex = /<item[\s>]([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = rssRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const title = extractTag(block, "title");
    const link = extractTag(block, "link");
    const summary = extractTag(block, "description") || extractTag(block, "summary");
    const publishedAt = extractTag(block, "pubDate") || undefined;
    if (title && link) items.push({ title, link, summary, publishedAt });
  }

  // Atom <entry>
  if (items.length === 0) {
    const atomRegex = /<entry[\s>]([\s\S]*?)<\/entry>/gi;
    while ((match = atomRegex.exec(xml)) !== null && items.length < maxItems) {
      const block = match[1];
      const title = extractTag(block, "title");
      const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i);
      const link = hrefMatch?.[1]?.trim() || extractTag(block, "link");
      const summary = extractTag(block, "summary") || extractTag(block, "content");
      const publishedAt = extractTag(block, "published") || undefined;
      if (title && link) items.push({ title, link, summary, publishedAt });
    }
  }

  return items;
}

async function readBoundedFeed(res:Response,maxBytes=1_000_000):Promise<string>{
  if(Number(res.headers.get("content-length")||0)>maxBytes)throw Error("Feed response is too large");
  if(!res.body)return "";
  const reader=res.body.getReader();const decoder=new TextDecoder();let bytes=0,text="";
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      bytes+=value.byteLength;if(bytes>maxBytes){await reader.cancel();throw Error("Feed response is too large");}
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  }finally{reader.releaseLock();}
}

/**
 * Fetches configured RSS/Atom feeds safely (SSRF-validated), deduplicates against
 * existing fingerprints, scores against Brand Brain & feedback, and returns top `dailyLimit`.
 */
export async function runAutomatedFeedDiscovery(params: {
  brandId: string;
  feedUrls: string[];
  dailyLimit: number;
  existingFingerprints: ReadonlySet<string>;
  brandContext: BrandDiscoveryContext;
  freshness?: { maxAgeDays: number; asOf: string };
  routing?: {topicFilters:string[];excludedTopics:string[];families:SourceFamily[]};
}): Promise<{ candidates: DiscoveredIdeaCandidate[]; errors: Array<{ feedUrl: string; error: string }>; freshnessExcluded: number; feedsChecked: number; routingExcluded:number }> {
  const candidates: DiscoveredIdeaCandidate[] = [];
  const errors: Array<{ feedUrl: string; error: string }> = [];
  const seen = new Set<string>(params.existingFingerprints);
  let freshnessExcluded = 0;
  let feedsChecked = 0;
  let routingExcluded = 0;
  const asOf = params.freshness ? Date.parse(params.freshness.asOf) : 0;
  if (params.freshness && (!Number.isFinite(asOf) || !Number.isInteger(params.freshness.maxAgeDays) || params.freshness.maxAgeDays < 1)) throw new Error("Invalid freshness policy");

  for (const rawFeedUrl of params.feedUrls.slice(0, 10)) {
    try {
      if(params.routing&&!safeDiscoveryUrl(rawFeedUrl))throw Error("Invalid configured feed");
      const validated = await validateWordPressEndpointUrl(rawFeedUrl, { allowLocalWordPress: false });
      const normalizedFeedUrl = validated.toString();
      const res = await fetch(normalizedFeedUrl, {
        headers: { "User-Agent": "OmniRank-IdeaDiscovery/3.0" },
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
      if (!res.ok) {
        errors.push({ feedUrl: rawFeedUrl, error: `HTTP ${res.status}` });
        continue;
      }
      const xml = await readBoundedFeed(res);
      const feedItems = parseRssOrAtomFeed(xml, 10);
      feedsChecked += 1;
      for (const item of feedItems) {
        const published = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
        if (params.freshness && (!Number.isFinite(published) || published > asOf || published < asOf - params.freshness.maxAgeDays * 86_400_000)) {
          freshnessExcluded += 1;
          continue;
        }
        const family=params.routing?.families.find(f=>f.feedUrls.includes(rawFeedUrl));
        let link=item.link;
        if(params.routing){
          const normalized=safeDiscoveryUrl(link,true);
          const haystack=(item.title+" "+item.summary).normalize("NFKC").toLowerCase();
          const matches=(t:string)=>haystack.includes(t.normalize("NFKC").toLowerCase());
          if(!normalized||!family||!params.routing.topicFilters.some(matches)||params.routing.excludedTopics.some(matches)){
            routingExcluded++;continue;
          }
          link=normalized;
        }
        const fp = buildIdeaFingerprint(params.brandId, link || item.title);
        if (seen.has(fp)) continue;
        seen.add(fp);

        const scored = scoreIdeaAgainstBrand(item.title, item.summary, params.brandContext, 1);
        candidates.push({
          fingerprint: fp,
          title: item.title,
          summary: item.summary.slice(0, 500) || `Discovered from ${normalizedFeedUrl}`,
          rationale: `Automated discovery from ${normalizedFeedUrl}. Brand fit ${scored.explanation.brandFit}/45, feedback ${scored.explanation.feedbackAdjustment >= 0 ? "+" : ""}${scored.explanation.feedbackAdjustment}.`,
          targetKeyword: null,
          sourceUrls: [link],
          ...(family?{sourceFamily:{label:family.label,stage:family.stage}}:{}),
          ...(Number.isFinite(published) ? { publishedAt: new Date(published).toISOString() } : {}),
          acquisitionMode: "automated_feed",
          priorityScore: scored.priorityScore,
          confidenceScore: scored.confidenceScore,
          scoreExplanation: scored.explanation,
        });
      }
    } catch (e: unknown) {
      errors.push({ feedUrl: rawFeedUrl, error: (e as Error).message || "Feed fetch failed" });
    }
  }

  const ranked = candidates
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, Math.max(1, Math.min(10, params.dailyLimit)));

  return { candidates: ranked, errors, freshnessExcluded, feedsChecked, routingExcluded };
}
