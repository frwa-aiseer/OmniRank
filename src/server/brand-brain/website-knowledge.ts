/**
 * OR-W01 V3.0 — Website Knowledge Engine
 *
 * Imports and incrementally syncs brand website pages (sitemap, manual URL, WordPress sync)
 * into `public.website_pages` with SSRF protection, content fingerprinting, page classification,
 * and intelligent internal link candidate scoring.
 */

import crypto from "node:crypto";
import { validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";

export type WebsitePageType =
  | "homepage"
  | "product"
  | "service"
  | "article"
  | "docs"
  | "case_study"
  | "pricing"
  | "landing"
  | "other";

export interface WebsitePageRecord {
  id: string;
  organizationId: string;
  brandId: string;
  websiteId?: string | null;
  url: string;
  canonicalUrl?: string | null;
  title: string;
  metaDescription: string;
  headings: string[];
  topicSummary: string;
  pageType: WebsitePageType;
  contentFingerprint: string;
  wordCount: number;
  linkEligible: boolean;
  excludedByUser: boolean;
  sourceMethod: "sitemap" | "manual_url" | "wordpress_sync" | "crawl";
  lastSyncedAt: string;
}

export interface ExtractedPageSnapshot {
  url: string;
  canonicalUrl: string | null;
  title: string;
  metaDescription: string;
  headings: string[];
  topicSummary: string;
  pageType: WebsitePageType;
  contentFingerprint: string;
  wordCount: number;
}

export function classifyWebsitePage(url: string, title: string, headings: string[]): WebsitePageType {
  let pathname = "/";
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    pathname = url.toLowerCase();
  }
  const combined = `${pathname} ${title.toLowerCase()} ${headings.join(" ").toLowerCase()}`;

  if (pathname === "/" || pathname === "" || pathname === "/index.html") return "homepage";
  if (pathname.includes("/pricing") || pathname.includes("/plans")) return "pricing";
  if (pathname.includes("/docs") || pathname.includes("/documentation") || pathname.includes("/api")) return "docs";
  if (pathname.includes("/case-stud") || pathname.includes("/customer")) return "case_study";
  if (pathname.includes("/product") || pathname.includes("/feature") || pathname.includes("/platform")) return "product";
  if (pathname.includes("/service") || pathname.includes("/solution") || pathname.includes("/consulting")) return "service";
  if (
    pathname.includes("/blog") ||
    pathname.includes("/article") ||
    pathname.includes("/guide") ||
    pathname.includes("/news") ||
    combined.includes("how to ")
  ) {
    return "article";
  }
  if (pathname.split("/").filter(Boolean).length === 1) return "landing";
  return "other";
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseHtmlPageSnapshot(url: string, html: string): ExtractedPageSnapshot {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] || "").replace(/\s+/g, " ").trim() || url;

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const metaDescription = (metaDescMatch?.[1] || "").trim();

  const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
  const canonicalUrl = canonicalMatch?.[1]?.trim() || null;

  const headings: string[] = [];
  const headingRegex = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(html)) !== null && headings.length < 25) {
    const text = stripHtmlToText(match[1]);
    if (text) headings.push(text);
  }

  const plainText = stripHtmlToText(html);
  const words = plainText ? plainText.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const topicSummary = metaDescription || words.slice(0, 45).join(" ");
  const contentFingerprint = crypto
    .createHash("sha256")
    .update(`${title}|${metaDescription}|${headings.join("|")}|${words.slice(0, 300).join(" ")}`)
    .digest("hex");

  const pageType = classifyWebsitePage(url, title, headings);

  return {
    url,
    canonicalUrl,
    title,
    metaDescription,
    headings,
    topicSummary,
    pageType,
    contentFingerprint,
    wordCount,
  };
}

/**
 * Fetches a public web page safely (SSRF-validated) and extracts structured page metadata.
 * Fails closed on private/metadata IPs, non-HTTP(S) schemes, or unreachable endpoints.
 */
export async function fetchWebsitePageSnapshot(
  rawUrl: string,
  timeoutMs = 10000
): Promise<ExtractedPageSnapshot> {
  const validated = await validateWordPressEndpointUrl(rawUrl, { allowLocalWordPress: false });
  const normalizedUrl = validated.toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(normalizedUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "OmniRank-WebsiteKnowledge/3.0 (+https://omnirank.ai)",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch URL (HTTP ${res.status})`);
    }
    const html = await res.text();
    if (!html.trim()) {
      throw new Error("Fetched page returned empty content");
    }
    return parseHtmlPageSnapshot(normalizedUrl, html.slice(0, 500_000));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parses URLs from an XML sitemap (<loc>...</loc>) up to maxUrls.
 */
export function parseSitemapUrls(xml: string, maxUrls = 50): string[] {
  const urls: string[] = [];
  const locRegex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = locRegex.exec(xml)) !== null && urls.length < maxUrls) {
    const candidate = match[1].trim();
    if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
      if (!urls.includes(candidate)) urls.push(candidate);
    }
  }
  return urls;
}

export interface InternalLinkSuggestion {
  websitePageId?: string;
  targetUrl: string;
  anchorText: string;
  placementSection: string;
  rationale: string;
  relevanceScore: number;
}

/**
 * Scores eligible Website Knowledge pages for intelligent internal linking inside a target article.
 * Never suggests excluded or link-ineligible pages, and never suggests linking to the same URL.
 */
export function suggestInternalLinksFromPages(
  pages: WebsitePageRecord[],
  params: {
    topic: string;
    keywords: string[];
    sectionHeadings?: string[];
    excludeUrl?: string;
    maxSuggestions?: number;
  }
): InternalLinkSuggestion[] {
  const max = params.maxSuggestions ?? 6;
  const queryTokens = new Set(
    `${params.topic} ${params.keywords.join(" ")}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3)
  );

  const scored = pages
    .filter((p) => p.linkEligible && !p.excludedByUser)
    .filter((p) => !params.excludeUrl || p.url !== params.excludeUrl)
    .map((page) => {
      const haystack = `${page.title} ${page.metaDescription} ${page.topicSummary} ${page.headings.join(" ")}`.toLowerCase();
      let matches = 0;
      for (const token of queryTokens) {
        if (haystack.includes(token)) matches += 1;
      }
      const tokenRatio = queryTokens.size > 0 ? matches / queryTokens.size : 0;
      const typeBoost =
        page.pageType === "product" || page.pageType === "service" || page.pageType === "case_study"
          ? 18
          : page.pageType === "article" || page.pageType === "docs"
          ? 12
          : 5;
      const relevanceScore = Math.min(100, Math.round(tokenRatio * 82 + typeBoost));

      // Choose best matching section heading if provided
      const bestSection =
        (params.sectionHeadings ?? []).find((h) =>
          h
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .some((w) => w.length >= 4 && haystack.includes(w))
        ) || (params.sectionHeadings?.[0] ?? "Body");

      return {
        websitePageId: page.id,
        targetUrl: page.canonicalUrl || page.url,
        anchorText: page.title.slice(0, 80),
        placementSection: bestSection,
        rationale: `Matches ${matches} topic term(s) on ${page.pageType.replace("_", " ")} page.`,
        relevanceScore,
      };
    })
    .filter((s) => s.relevanceScore >= 20)
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, max);

  return scored;
}
