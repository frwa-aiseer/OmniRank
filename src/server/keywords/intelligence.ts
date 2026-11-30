/**
 * OR-W01 V3.0 — Keyword Intelligence & Competitor Content-Gap Engine
 *
 * Rules:
 * - Source-backed extraction only (topic, references, documents, competitor pages,
 *   Website Knowledge, Brand Brain, and real GSC metrics when connected).
 * - Transparent 100-point opportunity scoring breakdown:
 *     25 Brand Relevance + 20 Search Intent Match + 20 Content Gap +
 *     15 Evidence/Knowledge Strength + 10 Internal Linking Potential + 10 Real GSC Signal.
 * - NEVER fabricates search volume, CPC, or keyword difficulty: explicitly returns
 *   `externalMetricsStatus: "not_available"` unless real GSC rows exist.
 * - Competitor content-gap analysis fetches up to 5 accessible public URLs (SSRF-safe).
 */

import { fetchWebsitePageSnapshot, ExtractedPageSnapshot } from "../brand-brain/website-knowledge.ts";

export type KeywordRole = "primary" | "secondary" | "long_tail" | "question" | "entity";
export type SearchIntent = "informational" | "commercial" | "transactional" | "navigational" | "comparison";

export interface KeywordScoreBreakdown {
  brandRelevance: number;        // 0..25
  searchIntentMatch: number;     // 0..20
  contentGapOpportunity: number; // 0..20
  evidenceStrength: number;      // 0..15
  internalLinking: number;       // 0..10
  realGscSignal: number;         // 0..10 (0 when GSC not connected)
}

export interface KeywordCandidate {
  keyword: string;
  keywordRole: KeywordRole;
  searchIntent: SearchIntent;
  opportunityScore: number;
  scoreBreakdown: KeywordScoreBreakdown;
  sourceProvenance: string[];
  externalMetricsStatus: "not_available" | "gsc_live";
  gscImpressions?: number | null;
  gscClicks?: number | null;
  gscCtr?: number | null;
  gscPosition?: number | null;
  selected: boolean;
}

export interface CompetitorGapSummary {
  analyzedUrls: Array<{
    url: string;
    title: string;
    headingsCount: number;
    wordCount: number;
    status: "analyzed" | "failed";
    error?: string;
  }>;
  sharedTopics: string[];
  missingAnglesForBrand: string[];
  recommendedDifferentiators: string[];
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "will",
  "what", "when", "where", "which", "about", "into", "more", "than", "their",
  "how", "why", "are", "was", "were", "been", "being", "can", "could", "should",
  "would", "best", "guide", "using", "used", "make", "made", "over", "also",
]);

export function classifySearchIntent(phrase: string): SearchIntent {
  const lower = phrase.toLowerCase();
  if (/\b(vs|versus|compare|comparison|alternative|alternatives)\b/.test(lower)) return "comparison";
  if (/\b(buy|pricing|price|cost|demo|trial|subscribe|quote|hire)\b/.test(lower)) return "transactional";
  if (/\b(best|top|review|software|platform|tool|tools|provider|solution)\b/.test(lower)) return "commercial";
  if (/\b(login|docs|documentation|support|status|dashboard)\b/.test(lower)) return "navigational";
  return "informational";
}

function extractNgrams(text: string, minWords = 2, maxWords = 4): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const phrases: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (let len = minWords; len <= maxWords && i + len <= tokens.length; len++) {
      const slice = tokens.slice(i, i + len);
      if (STOP_WORDS.has(slice[0]) || STOP_WORDS.has(slice[slice.length - 1])) continue;
      const nonStop = slice.filter((w) => !STOP_WORDS.has(w));
      if (nonStop.length < 2) continue;
      phrases.push(slice.join(" "));
    }
  }
  return phrases;
}

export async function analyzeCompetitorUrls(
  urls: string[],
  existingBrandTopics: string[]
): Promise<{ snapshots: ExtractedPageSnapshot[]; gapSummary: CompetitorGapSummary }> {
  const cleanUrls = urls.map((u) => u.trim()).filter(Boolean).slice(0, 5);
  const snapshots: ExtractedPageSnapshot[] = [];
  const analyzedUrls: CompetitorGapSummary["analyzedUrls"] = [];

  for (const url of cleanUrls) {
    try {
      const snap = await fetchWebsitePageSnapshot(url);
      snapshots.push(snap);
      analyzedUrls.push({
        url: snap.url,
        title: snap.title,
        headingsCount: snap.headings.length,
        wordCount: snap.wordCount,
        status: "analyzed",
      });
    } catch (e: unknown) {
      analyzedUrls.push({
        url,
        title: url,
        headingsCount: 0,
        wordCount: 0,
        status: "failed",
        error: (e as Error).message || "Unable to fetch competitor URL",
      });
    }
  }

  const brandCorpus = existingBrandTopics.join(" ").toLowerCase();
  const headingFreq = new Map<string, number>();

  for (const snap of snapshots) {
    for (const h of snap.headings) {
      const normalized = h.trim();
      if (normalized.length < 4 || normalized.length > 120) continue;
      headingFreq.set(normalized, (headingFreq.get(normalized) ?? 0) + 1);
    }
  }

  const allHeadings = Array.from(headingFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([h]) => h);

  const sharedTopics = allHeadings.filter((h) => (headingFreq.get(h) ?? 0) >= 2).slice(0, 8);
  const missingAnglesForBrand = allHeadings
    .filter((h) => {
      const tokens = h
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4 && !STOP_WORDS.has(t));
      return tokens.length > 0 && !tokens.some((t) => brandCorpus.includes(t));
    })
    .slice(0, 10);

  const recommendedDifferentiators = [
    "Include first-party verified evidence claims from Brand Brain instead of generic summaries.",
    ...(missingAnglesForBrand.slice(0, 3).map((m) => `Cover uncovered subtopic: "${m}"`)),
  ];

  return {
    snapshots,
    gapSummary: {
      analyzedUrls,
      sharedTopics,
      missingAnglesForBrand,
      recommendedDifferentiators,
    },
  };
}

export interface DiscoveredWebKeyword {
  keyword: string;
  provenance: string;
}

/**
 * Free-first permitted topic-based public web keyword discovery.
 * Queries public Wikipedia OpenSearch & DuckDuckGo autocomplete endpoints over HTTPS
 * (never scraping restricted SERPs and never fabricating volume/CPC/difficulty).
 */
export async function discoverTopicWebKeywords(
  topic: string,
  timeoutMs = 4000
): Promise<DiscoveredWebKeyword[]> {
  const cleanTopic = topic.trim();
  if (cleanTopic.length < 3) return [];

  const discovered: DiscoveredWebKeyword[] = [];
  const seen = new Set<string>();
  const pushItem = (raw: string, provenance: string) => {
    const normalized = raw
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (normalized.length < 3 || normalized.length > 85 || seen.has(normalized)) return;
    seen.add(normalized);
    discovered.push({ keyword: normalized, provenance });
  };

  await Promise.allSettled([
    (async () => {
      const wikiUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
        cleanTopic
      )}&limit=8&namespace=0&format=json`;
      const res = await fetch(wikiUrl, {
        headers: { Accept: "application/json", "User-Agent": "OmniRankKeywordDiscovery/3.2" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return;
      const json = (await res.json()) as unknown[];
      const titles = Array.isArray(json?.[1]) ? (json[1] as unknown[]) : [];
      for (const t of titles) {
        if (typeof t === "string") pushItem(t, "web_topic_discovery:wikipedia_opensearch");
      }
    })(),
    (async () => {
      const ddgUrl = `https://duckduckgo.com/ac/?q=${encodeURIComponent(cleanTopic)}&type=list`;
      const res = await fetch(ddgUrl, {
        headers: { Accept: "application/json", "User-Agent": "OmniRankKeywordDiscovery/3.2" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return;
      const json = (await res.json()) as unknown;
      if (Array.isArray(json)) {
        const list = Array.isArray(json[1]) ? (json[1] as unknown[]) : json;
        for (const entry of list) {
          if (typeof entry === "string") pushItem(entry, "web_topic_discovery:ddg_autocomplete");
          else if (entry && typeof entry === "object" && typeof (entry as { phrase?: string }).phrase === "string") {
            pushItem((entry as { phrase: string }).phrase, "web_topic_discovery:ddg_autocomplete");
          }
        }
      }
    })(),
  ]);

  return discovered.slice(0, 12);
}

export interface GenerateKeywordIntelligenceInput {
  topic: string;
  seedKeywords?: string[];
  brandTerms: string[];
  websitePageTitles: string[];
  evidenceTexts: string[];
  referenceTexts?: string[];
  referenceDocuments?: Array<{ id: string; title: string; text: string }>;
  webDiscoveredKeywords?: DiscoveredWebKeyword[];
  competitorSnapshots?: ExtractedPageSnapshot[];
  gscRows?: Array<{
    query: string;
    impressions: number;
    clicks: number;
    ctr: number;
    avgPosition: number;
  }>;
}

/**
 * Generates a source-backed, transparently scored keyword set (never fabricating external SEO metrics).
 */
export function buildKeywordIntelligenceSet(input: GenerateKeywordIntelligenceInput): KeywordCandidate[] {
  const candidateSources = new Map<string, Set<string>>();

  const addCandidate = (kw: string, provenance: string) => {
    const clean = kw.trim().toLowerCase().replace(/\s+/g, " ");
    if (clean.length < 3 || clean.length > 90) return;
    const set = candidateSources.get(clean) ?? new Set<string>();
    set.add(provenance);
    candidateSources.set(clean, set);
  };

  // 1. Topic & explicit seeds
  addCandidate(input.topic, "topic");
  for (const seed of input.seedKeywords ?? []) {
    addCandidate(seed, "user_seed");
  }

  // 2. Permitted public web topic discovery signals
  for (const webKw of input.webDiscoveredKeywords ?? []) {
    addCandidate(webKw.keyword, webKw.provenance || "web_topic_discovery");
  }

  // 3. Question variants grounded in the topic
  const coreTopic = input.topic.trim().toLowerCase();
  if (coreTopic.length >= 4 && coreTopic.length <= 60) {
    addCandidate(`how to ${coreTopic}`, "topic_question_pattern");
    addCandidate(`what is ${coreTopic}`, "topic_question_pattern");
    addCandidate(`${coreTopic} best practices`, "topic_long_tail_pattern");
  }

  // 4. Extract from reference documents (with exact document ID provenance), reference texts & competitor headings
  for (const doc of input.referenceDocuments ?? []) {
    for (const ng of extractNgrams(`${doc.title} ${doc.text}`, 2, 3).slice(0, 15)) {
      addCandidate(ng, `reference_document:${doc.id}`);
    }
  }
  for (const ref of input.referenceTexts ?? []) {
    for (const ng of extractNgrams(ref, 2, 3).slice(0, 20)) {
      addCandidate(ng, "reference_document");
    }
  }
  for (const comp of input.competitorSnapshots ?? []) {
    for (const heading of comp.headings.slice(0, 12)) {
      for (const ng of extractNgrams(heading, 2, 3).slice(0, 5)) {
        addCandidate(ng, `competitor:${comp.url}`);
      }
    }
  }

  // 4. Real GSC queries when connected
  const gscMap = new Map<string, NonNullable<GenerateKeywordIntelligenceInput["gscRows"]>[number]>();
  for (const row of input.gscRows ?? []) {
    const q = row.query.trim().toLowerCase();
    if (!q) continue;
    gscMap.set(q, row);
    addCandidate(q, "gsc_live");
  }

  const brandCorpus = input.brandTerms.join(" ").toLowerCase();
  const websiteCorpus = input.websitePageTitles.join(" ").toLowerCase();
  const evidenceCorpus = input.evidenceTexts.join(" ").toLowerCase();

  const items: KeywordCandidate[] = [];
  for (const [kw, provenanceSet] of candidateSources.entries()) {
    const tokens = kw.split(/\s+/).filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
    const topicTokens = coreTopic.split(/\s+/).filter((t) => t.length >= 3 && !STOP_WORDS.has(t));

    // Transparent 100-pt scoring
    const brandMatches = tokens.filter((t) => brandCorpus.includes(t)).length;
    const topicMatches = tokens.filter((t) => topicTokens.includes(t)).length;
    const brandRelevance = Math.min(25, 10 + brandMatches * 5 + topicMatches * 4);

    const intent = classifySearchIntent(kw);
    const searchIntentMatch =
      intent === "commercial" || intent === "comparison"
        ? 18
        : intent === "transactional"
        ? 20
        : 15;

    const alreadyCoveredOnSite = tokens.length > 0 && tokens.every((t) => websiteCorpus.includes(t));
    const contentGapOpportunity = alreadyCoveredOnSite ? 8 : 18;

    const evidenceMatches = tokens.filter((t) => evidenceCorpus.includes(t)).length;
    const evidenceStrength = Math.min(15, 5 + evidenceMatches * 5);

    const sitePartialMatch = tokens.some((t) => websiteCorpus.includes(t));
    const internalLinking = sitePartialMatch ? 9 : 4;

    const gsc = gscMap.get(kw);
    const realGscSignal = gsc ? Math.min(10, gsc.impressions > 100 ? 10 : gsc.impressions > 10 ? 6 : 3) : 0;

    const opportunityScore =
      brandRelevance +
      searchIntentMatch +
      contentGapOpportunity +
      evidenceStrength +
      internalLinking +
      realGscSignal;

    const isQuestion = /^(how|what|why|when|where|which|can|should)\b/.test(kw);
    const wordCount = kw.split(/\s+/).length;
    const keywordRole: KeywordRole =
      kw === coreTopic
        ? "primary"
        : isQuestion
        ? "question"
        : wordCount >= 4
        ? "long_tail"
        : provenanceSet.has("user_seed") || wordCount <= 2
        ? "secondary"
        : "entity";

    items.push({
      keyword: kw,
      keywordRole,
      searchIntent: intent,
      opportunityScore: Math.min(100, opportunityScore),
      scoreBreakdown: {
        brandRelevance,
        searchIntentMatch,
        contentGapOpportunity,
        evidenceStrength,
        internalLinking,
        realGscSignal,
      },
      sourceProvenance: Array.from(provenanceSet),
      externalMetricsStatus: gsc ? "gsc_live" : "not_available",
      gscImpressions: gsc?.impressions ?? null,
      gscClicks: gsc?.clicks ?? null,
      gscCtr: gsc?.ctr ?? null,
      gscPosition: gsc?.avgPosition ?? null,
      selected: keywordRole === "primary" || opportunityScore >= 60,
    });
  }

  return items
    .sort((a, b) => {
      if (a.keywordRole === "primary" && b.keywordRole !== "primary") return -1;
      if (b.keywordRole === "primary" && a.keywordRole !== "primary") return 1;
      return b.opportunityScore - a.opportunityScore;
    })
    .slice(0, 25);
}
