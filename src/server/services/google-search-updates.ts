/**
 * Live Google Search Central Blog Updates Service
 *
 * Fetches the official Google Search Central Blog Atom/RSS feed
 * (https://developers.google.com/search/blog/feeds/posts/default) with a 6-hour
 * in-memory cache and graceful fallback to verified official Google Search Central
 * Blog documentation links so OmniRank's guidelines, writing prompts, and Site Renewal
 * bot continuously evolve with Google's latest ranking and AI Search updates.
 */

export interface GoogleSearchUpdateItem {
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
  rankingTakeaway: string;
}

export interface GoogleSearchUpdatesPayload {
  source: "live_google_search_blog" | "verified_official_fallback";
  feedUrl: string;
  fetchedAt: string;
  updates: GoogleSearchUpdateItem[];
}

const GOOGLE_SEARCH_BLOG_FEED_URL = "https://developers.google.com/search/blog/feeds/posts/default";
const GOOGLE_SEARCH_BLOG_HOME_URL = "https://developers.google.com/search/blog";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

const VERIFIED_FALLBACK_UPDATES: GoogleSearchUpdateItem[] = [
  {
    title: "Succeeding in AI Search (Google Search Central Blog)",
    url: "https://developers.google.com/search/blog/2025/05/succeeding-in-ai-search",
    publishedAt: "2025-05-21",
    summary: "Focus on unique, non-commodity people-first content with direct answers, clear structure, and supporting visuals.",
    rankingTakeaway: "Lead with a crisp Direct Answer at the start of the blog, back claims with original experience, and include structured tables/visuals.",
  },
  {
    title: "Creating Helpful, Reliable, People-First Content",
    url: "https://developers.google.com/search/docs/fundamentals/creating-helpful-content",
    publishedAt: "2025-03-01",
    summary: "Google's core ranking systems prioritize content demonstrating first-hand expertise, accuracy, and complete topic coverage.",
    rankingTakeaway: "Refresh aging pages with current examples, remove fluff, and ensure every heading answers real reader intent.",
  },
  {
    title: "Google Search Core Updates & Content Quality Guidance",
    url: "https://developers.google.com/search/updates/core-updates",
    publishedAt: "2025-03-13",
    summary: "Core updates reward genuinely useful, up-to-date pages and demote stale or thin content that fails to satisfy search intent.",
    rankingTakeaway: "Audit older URLs losing impressions/clicks, update outdated sections, and strengthen contextual internal linking.",
  },
  {
    title: "Google Search Central Blog — Latest Announcements",
    url: GOOGLE_SEARCH_BLOG_HOME_URL,
    publishedAt: "2025-06-01",
    summary: "Official Google Search Central Blog covering algorithm updates, structured data, crawling, and AI Overviews.",
    rankingTakeaway: "Align headings, Direct Answer lead, schema/structured comparisons, and crawlable internal links with current Google standards.",
  },
];

let cachedUpdates: { expiresAt: number; payload: GoogleSearchUpdatesPayload } | null = null;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveTakeaway(title: string, summary: string): string {
  const text = `${title} ${summary}`.toLowerCase();
  if (/ai|overview|mode|llm|generative/.test(text)) {
    return "Place a concise Direct Answer at the start of the blog with clear entity structure and verifiable facts for AI Search.";
  }
  if (/core update|ranking|helpful|spam/.test(text)) {
    return "Prioritize people-first depth, remove outdated/thin sections, and refresh older posts with concrete takeaways.";
  }
  if (/structured data|schema|rich result|snippet/.test(text)) {
    return "Use clean H2/H3 hierarchy, comparison tables, and clear direct-answer blocks for rich snippets.";
  }
  if (/crawl|index|sitemap|canonical|link/.test(text)) {
    return "Strengthen contextual internal links between related brand pages and keep canonical URLs clean.";
  }
  return "Apply this latest Google Search Central update by keeping content fresh, direct-answer-first, and deeply useful.";
}

function parseAtomOrRssFeed(xml: string): GoogleSearchUpdateItem[] {
  const items: GoogleSearchUpdateItem[] = [];
  const entryRegex = /<(?:entry|item)\b[^>]*>([\s\S]*?)<\/(?:entry|item)>/gi;
  let match: RegExpExecArray | null;

  while ((match = entryRegex.exec(xml)) !== null && items.length < 5) {
    const block = match[1];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkHrefMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)
      || block.match(/<link[^>]*href=["']([^"']+)["']/i)
      || block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const dateMatch =
      block.match(/<published[^>]*>([\s\S]*?)<\/published>/i) ||
      block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) ||
      block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    const summaryMatch =
      block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) ||
      block.match(/<description[^>]*>([\s\S]*?)<\/description>/i);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : "";
    const url = linkHrefMatch ? decodeXmlEntities(linkHrefMatch[1]) : GOOGLE_SEARCH_BLOG_HOME_URL;
    const rawDate = dateMatch ? decodeXmlEntities(dateMatch[1]) : "";
    const summary = summaryMatch ? decodeXmlEntities(summaryMatch[1]).slice(0, 220) : "";

    if (title && /^https?:\/\//i.test(url)) {
      const parsedDate = rawDate ? new Date(rawDate) : null;
      const publishedAt =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toISOString().slice(0, 10)
          : new Date().toISOString().slice(0, 10);
      items.push({
        title,
        url,
        publishedAt,
        summary: summary || "Official Google Search Central Blog update.",
        rankingTakeaway: deriveTakeaway(title, summary),
      });
    }
  }
  return items;
}

export async function fetchGoogleSearchUpdates(forceRefresh = false): Promise<GoogleSearchUpdatesPayload> {
  if (!forceRefresh && cachedUpdates && cachedUpdates.expiresAt > Date.now()) {
    return cachedUpdates.payload;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(GOOGLE_SEARCH_BLOG_FEED_URL, {
      headers: {
        Accept: "application/atom+xml, application/rss+xml, application/xml, text/xml",
        "User-Agent": "OmniRank-Guidelines-Bot/1.0",
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (res.ok) {
      const xml = await res.text();
      const parsed = parseAtomOrRssFeed(xml);
      if (parsed.length > 0) {
        const payload: GoogleSearchUpdatesPayload = {
          source: "live_google_search_blog",
          feedUrl: GOOGLE_SEARCH_BLOG_HOME_URL,
          fetchedAt: new Date().toISOString(),
          updates: parsed,
        };
        cachedUpdates = { expiresAt: Date.now() + CACHE_TTL_MS, payload };
        return payload;
      }
    }
  } catch {
    // Graceful fallback below
  }

  const fallbackPayload: GoogleSearchUpdatesPayload = {
    source: "verified_official_fallback",
    feedUrl: GOOGLE_SEARCH_BLOG_HOME_URL,
    fetchedAt: new Date().toISOString(),
    updates: VERIFIED_FALLBACK_UPDATES,
  };
  cachedUpdates = { expiresAt: Date.now() + 30 * 60 * 1000, payload: fallbackPayload };
  return fallbackPayload;
}
