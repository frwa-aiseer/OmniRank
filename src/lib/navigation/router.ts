/**
 * OR-W01 V3.0 — URL & Session Navigation Router
 *
 * Guarantees:
 * - Default landing workspace for new authenticated sessions is `content` (section: `pipeline`).
 * - Exact URL-based routing with browser Back/Forward (`popstate`) support.
 * - Legacy deep-link redirects (`/home`, `/opportunities`, `/research`, `/calendar`,
 *   `/evidence`, `/competitors`, `/automations`) map cleanly without broken links.
 * - User-scoped persistence preserves workspace, brand, subsection, and active
 *   article/idea across page reloads and NEVER resets on tab switch or token refresh.
 */

export type CanonicalAppView =
  | "content"
  | "overview"
  | "brand-brain"
  | "growth"
  | "integrations"
  | "settings"
  | "team"
  | "billing"
  | "auth";

export type LegacyAppView =
  | "home"
  | "opportunities"
  | "research"
  | "calendar"
  | "evidence"
  | "competitors"
  | "automations"
  | "site-renewal";

export type AnyAppView = CanonicalAppView | LegacyAppView;

export type ContentStudioSection = "pipeline" | "create" | "optimize" | "publish";
export type BrandBrainSection = "profile" | "knowledge" | "audience" | "guidelines";

export interface NavigationState {
  view: CanonicalAppView;
  section?: string;
  articleId?: string;
  ideaId?: string;
  brandId?: string;
  orgId?: string;
}

export const DEFAULT_AUTHENTICATED_NAV: NavigationState = {
  view: "content",
  section: "pipeline",
};

const CANONICAL_VIEWS: ReadonlySet<string> = new Set<CanonicalAppView>([
  "content",
  "overview",
  "brand-brain",
  "growth",
  "integrations",
  "settings",
  "team",
  "billing",
  "auth",
]);

/**
 * Resolves any canonical or legacy view name into its canonical V3.0 destination.
 */
export function resolveCanonicalDestination(
  view: AnyAppView | string,
  overrides?: Partial<Omit<NavigationState, "view">>
): NavigationState {
  const normalized = (view || "").trim().toLowerCase().replace(/^\/+/, "");

  switch (normalized) {
    case "home":
      return { view: "overview", ...overrides };
    case "opportunities":
      return { view: "content", section: overrides?.section ?? "pipeline", ...overrides };
    case "research":
      return { view: "content", section: overrides?.section ?? "create", ...overrides };
    case "calendar":
      return { view: "content", section: overrides?.section ?? "publish", ...overrides };
    case "evidence":
      return { view: "brand-brain", section: overrides?.section ?? "knowledge", ...overrides };
    case "competitors":
      return { view: "brand-brain", section: overrides?.section ?? "audience", ...overrides };
    case "automations":
      return { view: "settings", section: overrides?.section ?? "automations", ...overrides };
    case "site-renewal":
      return { view: "growth", section: overrides?.section ?? "renewal", ...overrides };
    case "content":
      return { view: "content", section: overrides?.section ?? "pipeline", ...overrides };
    case "brand-brain":
      return { view: "brand-brain", section: overrides?.section ?? "profile", ...overrides };
    default:
      if (CANONICAL_VIEWS.has(normalized)) {
        return { view: normalized as CanonicalAppView, ...overrides };
      }
      return { ...DEFAULT_AUTHENTICATED_NAV, ...overrides };
  }
}

/**
 * Parses a browser pathname + search string into a canonical NavigationState.
 * Returns null when the URL is root (`/`) so callers can fall back to saved state or default.
 */
export function parseUrlToNavState(pathname: string, search = ""): NavigationState | null {
  const cleanPath = (pathname || "/").replace(/^\/+|\/+$/g, "");
  const params = new URLSearchParams(search || "");

  const overrides: Partial<Omit<NavigationState, "view">> = {};
  const section = params.get("section");
  const articleId = params.get("articleId");
  const ideaId = params.get("ideaId");
  const brandId = params.get("brandId");
  const orgId = params.get("orgId");

  if (section) overrides.section = section;
  if (articleId) overrides.articleId = articleId;
  if (ideaId) overrides.ideaId = ideaId;
  if (brandId) overrides.brandId = brandId;
  if (orgId) overrides.orgId = orgId;

  if (!cleanPath) {
    if (Object.keys(overrides).length === 0) return null;
    return { ...DEFAULT_AUTHENTICATED_NAV, ...overrides };
  }

  const [firstSegment, secondSegment] = cleanPath.split("/");
  if (secondSegment && !overrides.section) {
    overrides.section = secondSegment;
  }

  return resolveCanonicalDestination(firstSegment, overrides);
}

/**
 * Serializes a NavigationState into a clean relative URL path + query string.
 */
export function serializeNavStateToUrl(state: NavigationState): string {
  if (state.view === "auth") return "/auth";
  const path = `/${state.view}`;
  const params = new URLSearchParams();
  if (state.section) params.set("section", state.section);
  if (state.articleId) params.set("articleId", state.articleId);
  if (state.ideaId) params.set("ideaId", state.ideaId);
  if (state.brandId) params.set("brandId", state.brandId);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

const STORAGE_PREFIX = "omnirank_nav_v3_";

export function saveUserNavState(userId: string, state: NavigationState): void {
  if (!userId || state.view === "auth") return;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(`${STORAGE_PREFIX}${userId}`, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota or SSR errors
  }
}

export function loadUserNavState(userId: string): NavigationState | null {
  if (!userId) return null;
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NavigationState>;
    if (!parsed || typeof parsed.view !== "string" || parsed.view === "auth") {
      return null;
    }
    return resolveCanonicalDestination(parsed.view, {
      section: parsed.section,
      articleId: parsed.articleId,
      ideaId: parsed.ideaId,
      brandId: parsed.brandId,
      orgId: parsed.orgId,
    });
  } catch {
    return null;
  }
}

export function clearUserNavState(userId?: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (userId) {
      localStorage.removeItem(`${STORAGE_PREFIX}${userId}`);
    }
  } catch {
    // Ignore storage errors
  }
}
