import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from "react";
import {
  AppView,
  Organization,
  Brand,
  Website,
  UserProfile,
  OrganizationMember,
  BrandMember,
  OrgRole,
  BrandRole,
  ArticleDocument,
  OpportunitySignal,
  GrowthMetrics,
} from "../types/index.ts";
import {
  CanonicalAppView,
  NavigationState,
  DEFAULT_AUTHENTICATED_NAV,
  resolveCanonicalDestination,
  parseUrlToNavState,
  serializeNavStateToUrl,
  saveUserNavState,
  loadUserNavState,
  clearUserNavState,
} from "../lib/navigation/router.ts";
import { supabase } from "../lib/supabase/client.ts";
import { isLiveBrowserSupabaseConfigured } from "../lib/env.ts";

import { UpgradeLimitInfo } from "../components/common/UpgradePlanModal.tsx";

export interface TeamInviteResult {
  addedDirectly: boolean;
  inviteUrl?: string;
  message: string;
  invitation?: {
    id: string;
    email: string;
    orgRole?: string;
    brandRole?: string | null;
    inviteUrl?: string;
    createdAt: string;
  };
}

interface AppContextType {
  currentView: CanonicalAppView;
  navState: NavigationState;
  setCurrentView: (view: AppView) => void;
  navigate: (target: Partial<Omit<NavigationState, "view">> & { view?: AppView }) => void;
  organizations: Organization[];
  currentOrg: Organization;
  setCurrentOrg: (org: Organization) => void;
  createOrg: (name: string, slug: string) => Promise<Organization>;
  deleteOrg: (orgId: string) => Promise<void>;
  brands: Brand[];
  currentBrand: Brand;
  setCurrentBrand: (brand: Brand) => void;
  createBrand: (name: string, slug: string, primaryDomain: string, industry?: string) => Promise<Brand>;
  deleteBrand: (brandId: string) => Promise<void>;
  websites: Website[];
  currentWebsite: Website | null;
  setCurrentWebsite: (website: Website | null) => void;
  createWebsite: (domain: string, sitemapUrl?: string) => Promise<Website>;
  deleteWebsite: (websiteId: string) => Promise<void>;
  currentUser: UserProfile;
  setCurrentUserRole: (orgRole: OrgRole, brandRole: BrandRole) => void;
  orgMembers: OrganizationMember[];
  brandMembers: BrandMember[];
  addOrgMember: (email: string, role: OrgRole) => Promise<TeamInviteResult>;
  removeOrgMember: (memberId: string) => Promise<void>;
  addBrandMember: (email: string, role: BrandRole) => Promise<TeamInviteResult>;
  removeBrandMember: (memberId: string) => Promise<void>;
  openCostModal: (articleId?: string, articleTitle?: string) => void;
  closeCostModal: () => void;
  costModalState: { isOpen: boolean; articleId?: string; articleTitle?: string };
  upgradeModalInfo: UpgradeLimitInfo | null;
  showUpgradeModal: (info: UpgradeLimitInfo) => void;
  closeUpgradeModal: () => void;
  articles: ArticleDocument[];
  createArticle: (data: Omit<ArticleDocument, "id" | "brandId" | "createdAt" | "updatedAt">) => Promise<ArticleDocument>;
  updateArticle: (articleId: string, updates: Partial<ArticleDocument>) => Promise<void>;
  deleteArticle: (articleId: string) => Promise<void>;
  opportunities: OpportunitySignal[];
  createOpportunity: (data: Omit<OpportunitySignal, "id" | "brandId" | "createdAt">) => Promise<OpportunitySignal>;
  deleteOpportunity: (opportunityId: string) => Promise<void>;
  growthMetrics: GrowthMetrics;
  updateGrowthMetrics: (metrics: Partial<GrowthMetrics>) => void;
  connectSearchConsole: (propertyUrl: string) => void;
  disconnectSearchConsole: () => void;
  isAuthenticated: boolean;
  isLiveSupabase: boolean;
  rlsState: "Demo Mode" | "Database Not Initialized" | "RLS Configured" | "RLS Verified" | "Verification Required" | "Security Error";
  refreshRlsStatus: () => Promise<void>;
  signOut: () => Promise<void>;
  loadDemoWorkspace: () => void;
}

const defaultUser: UserProfile = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "alex@omnirank.ai",
  fullName: "Alex Rivera",
  orgRole: "owner",
  brandRole: "strategist",
};

const initialOrgs: Organization[] = [
  {
    id: "11111111-1111-4000-8000-111111111111",
    name: "Acme Growth Media",
    slug: "acme-growth-media",
    createdBy: defaultUser.id,
    createdAt: "2026-01-15T08:00:00Z",
  },
];

const initialBrands: Brand[] = [
  {
    id: "33333333-3333-4000-8000-333333333331",
    organizationId: "11111111-1111-4000-8000-111111111111",
    name: "Acme Cloud",
    slug: "acme-cloud",
    primaryDomain: "acmecloud.io",
    industry: "B2B SaaS / DevOps",
    createdAt: "2026-01-15T08:30:00Z",
  },
  {
    id: "33333333-3333-4000-8000-333333333332",
    organizationId: "11111111-1111-4000-8000-111111111111",
    name: "Acme Security",
    slug: "acme-security",
    primaryDomain: "acmesec.com",
    industry: "Cybersecurity",
    createdAt: "2026-02-01T09:00:00Z",
  },
];

const initialWebsites: Website[] = [
  {
    id: "55555555-5555-4000-8000-555555555551",
    organizationId: "11111111-1111-4000-8000-111111111111",
    brandId: "33333333-3333-4000-8000-333333333331",
    domain: "acmecloud.io",
    sitemapUrl: "https://acmecloud.io/sitemap.xml",
    status: "active",
    createdAt: "2026-01-15T09:00:00Z",
  },
  {
    id: "55555555-5555-4000-8000-555555555552",
    organizationId: "11111111-1111-4000-8000-111111111111",
    brandId: "33333333-3333-4000-8000-333333333332",
    domain: "acmesec.com",
    sitemapUrl: "https://acmesec.com/sitemap.xml",
    status: "active",
    createdAt: "2026-02-01T09:30:00Z",
  },
];

const initialOrgMembers: OrganizationMember[] = [
  {
    id: "om-01",
    organizationId: "11111111-1111-4000-8000-111111111111",
    userId: defaultUser.id,
    role: "owner",
    createdAt: "2026-01-15T08:00:00Z",
    profile: {
      id: defaultUser.id,
      email: defaultUser.email,
      fullName: defaultUser.fullName,
      createdAt: "2026-01-15T08:00:00Z",
      updatedAt: "2026-01-15T08:00:00Z",
    },
  },
];

const initialBrandMembers: BrandMember[] = [
  {
    id: "bm-01",
    brandId: "33333333-3333-4000-8000-333333333331",
    userId: defaultUser.id,
    role: "strategist",
    createdAt: "2026-01-15T08:30:00Z",
    profile: {
      id: defaultUser.id,
      email: defaultUser.email,
      fullName: defaultUser.fullName,
      createdAt: "2026-01-15T08:00:00Z",
      updatedAt: "2026-01-15T08:00:00Z",
    },
  },
];

const placeholderEmptyOrg: Organization = {
  id: "00000000-0000-0000-0000-000000000000",
  name: "No Organization",
  slug: "no-org",
  createdAt: new Date().toISOString(),
};

const placeholderEmptyBrand: Brand = {
  id: "00000000-0000-0000-0000-000000000000",
  organizationId: "00000000-0000-0000-0000-000000000000",
  name: "No Brand",
  slug: "no-brand",
  primaryDomain: "",
  createdAt: new Date().toISOString(),
};

const AppContext = createContext<AppContextType | undefined>(undefined);

export function AppProvider({ children }: { children: ReactNode }) {
  const isLiveSupabase = isLiveBrowserSupabaseConfigured();
  const [costModalState, setCostModalState] = useState<{ isOpen: boolean; articleId?: string; articleTitle?: string }>({
    isOpen: false,
  });
  const [upgradeModalInfo, setUpgradeModalInfo] = useState<UpgradeLimitInfo | null>(null);

  const openCostModal = useCallback((articleId?: string, articleTitle?: string) => {
    setCostModalState({ isOpen: true, articleId, articleTitle });
  }, []);
  const closeCostModal = useCallback(() => {
    setCostModalState({ isOpen: false });
  }, []);
  const showUpgradeModal = useCallback((info: UpgradeLimitInfo) => {
    setUpgradeModalInfo(info);
  }, []);
  const closeUpgradeModal = useCallback(() => {
    setUpgradeModalInfo(null);
  }, []);

  const initialNavFromUrl =
    typeof window !== "undefined"
      ? parseUrlToNavState(window.location.pathname, window.location.search)
      : null;

  const [navState, setNavState] = useState<NavigationState>(() => {
    if (isLiveSupabase) {
      return { view: "auth" };
    }
    return initialNavFromUrl ?? DEFAULT_AUTHENTICATED_NAV;
  });
  const currentView: CanonicalAppView = navState.view;

  // Refs to prevent stale closures in Supabase auth listeners (fixes tab-switch reset bug)
  const navStateRef = useRef<NavigationState>(navState);
  navStateRef.current = navState;
  const authenticatedUserIdRef = useRef<string | null>(isLiveSupabase ? null : defaultUser.id);
  const currentOrgRef = useRef<Organization>(isLiveSupabase ? placeholderEmptyOrg : initialOrgs[0]);
  const currentBrandRef = useRef<Brand>(isLiveSupabase ? placeholderEmptyBrand : initialBrands[0]);

  const [organizations, setOrganizations] = useState<Organization[]>(isLiveSupabase ? [] : initialOrgs);
  const [currentOrg, setCurrentOrg] = useState<Organization>(isLiveSupabase ? placeholderEmptyOrg : initialOrgs[0]);
  currentOrgRef.current = currentOrg;

  const [brands, setBrands] = useState<Brand[]>(isLiveSupabase ? [] : initialBrands);
  const [currentBrand, setCurrentBrand] = useState<Brand>(isLiveSupabase ? placeholderEmptyBrand : initialBrands[0]);
  currentBrandRef.current = currentBrand;

  const navigate = useCallback(
    (target: Partial<Omit<NavigationState, "view">> & { view?: AppView }) => {
      const prev = navStateRef.current;
      const next = target.view
        ? resolveCanonicalDestination(target.view, {
            section: target.section,
            articleId: target.articleId,
            ideaId: target.ideaId,
            brandId: target.brandId ?? (currentBrandRef.current?.id !== placeholderEmptyBrand.id ? currentBrandRef.current?.id : prev.brandId),
            orgId: target.orgId ?? (currentOrgRef.current?.id !== placeholderEmptyOrg.id ? currentOrgRef.current?.id : prev.orgId),
          })
        : {
            ...prev,
            ...target,
            view: prev.view,
          };

      setNavState(next);
      navStateRef.current = next;

      if (typeof window !== "undefined" && next.view !== "auth") {
        const nextUrl = serializeNavStateToUrl(next);
        if (window.location.pathname + window.location.search !== nextUrl) {
          window.history.pushState(next, "", nextUrl);
        }
      }
      if (authenticatedUserIdRef.current && next.view !== "auth") {
        saveUserNavState(authenticatedUserIdRef.current, next);
      }
    },
    []
  );

  const setCurrentView = useCallback(
    (view: AppView) => {
      if (view === "auth") {
        setNavState({ view: "auth" });
        navStateRef.current = { view: "auth" };
        return;
      }
      navigate({ view });
    },
    [navigate]
  );

  // Sync browser Back/Forward (popstate) without resetting state
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      if (!authenticatedUserIdRef.current && isLiveSupabase) return;
      const parsed = parseUrlToNavState(window.location.pathname, window.location.search);
      const next = parsed ?? DEFAULT_AUTHENTICATED_NAV;
      setNavState(next);
      navStateRef.current = next;
      if (authenticatedUserIdRef.current && next.view !== "auth") {
        saveUserNavState(authenticatedUserIdRef.current, next);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isLiveSupabase]);

  const [websites, setWebsites] = useState<Website[]>(isLiveSupabase ? [] : initialWebsites);
  const [currentWebsite, setCurrentWebsite] = useState<Website | null>(isLiveSupabase ? null : initialWebsites[0]);

  const [currentUser, setCurrentUser] = useState<UserProfile>(
    isLiveSupabase
      ? {
          id: "",
          email: "",
          fullName: "Guest",
          orgRole: "member",
          brandRole: "viewer",
        }
      : defaultUser
  );

  const [orgMembers, setOrgMembers] = useState<OrganizationMember[]>(isLiveSupabase ? [] : initialOrgMembers);
  const [brandMembers, setBrandMembers] = useState<BrandMember[]>(isLiveSupabase ? [] : initialBrandMembers);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(!isLiveSupabase);
  const [rlsState, setRlsState] = useState<"Demo Mode" | "Database Not Initialized" | "RLS Configured" | "RLS Verified" | "Verification Required" | "Security Error">(
    isLiveSupabase ? "Database Not Initialized" : "Demo Mode"
  );

  const refreshRlsStatus = async (tokenOverride?: string) => {
    try {
      let token = tokenOverride;
      if (!token) {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData.session?.access_token;
      }
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch("/api/tenancy/status", { headers });
      if (res.ok) {
        const data = await res.json();
        if (data.rlsState) {
          setRlsState(data.rlsState);
        }
      }
    } catch {
      setRlsState(isLiveSupabase ? "Security Error" : "Demo Mode");
    }
  };

  // Content, Opportunities, and Growth state per brand
  const [articles, setArticles] = useState<ArticleDocument[]>([]);
  const [opportunities, setOpportunities] = useState<OpportunitySignal[]>([]);
  const [growthMetrics, setGrowthMetrics] = useState<GrowthMetrics>({
    impressions: 0,
    clicks: 0,
    avgCtr: 0,
    impressionsDeltaPct: 0,
    clicksDeltaPct: 0,
    ctrDeltaPct: 0,
    isConnected: false,
  });

  // Load brand-scoped articles, opportunities, and growth metrics
  useEffect(() => {
    if (!currentBrand?.id || currentBrand.id === placeholderEmptyBrand.id) {
      setArticles([]);
      setOpportunities([]);
      setGrowthMetrics({
        impressions: 0,
        clicks: 0,
        avgCtr: 0,
        impressionsDeltaPct: 0,
        clicksDeltaPct: 0,
        ctrDeltaPct: 0,
        isConnected: false,
      });
      return;
    }

    try {
      const savedArticles = localStorage.getItem(`omnirank_articles_${currentBrand.id}`);
      if (savedArticles) {
        setArticles(JSON.parse(savedArticles));
      } else {
        setArticles([]);
      }

      const savedOpps = localStorage.getItem(`omnirank_opps_${currentBrand.id}`);
      if (savedOpps) {
        setOpportunities(JSON.parse(savedOpps));
      } else {
        setOpportunities([]);
      }

      const savedGrowth = localStorage.getItem(`omnirank_growth_${currentBrand.id}`);
      if (savedGrowth) {
        setGrowthMetrics(JSON.parse(savedGrowth));
      } else {
        setGrowthMetrics({
          impressions: 0,
          clicks: 0,
          avgCtr: 0,
          impressionsDeltaPct: 0,
          clicksDeltaPct: 0,
          ctrDeltaPct: 0,
          isConnected: false,
        });
      }
    } catch {
      setArticles([]);
      setOpportunities([]);
      setGrowthMetrics({
        impressions: 0,
        clicks: 0,
        avgCtr: 0,
        impressionsDeltaPct: 0,
        clicksDeltaPct: 0,
        ctrDeltaPct: 0,
        isConnected: false,
      });
    }
  }, [currentBrand?.id]);

  const createArticle = async (
    data: Omit<ArticleDocument, "id" | "brandId" | "createdAt" | "updatedAt">
  ): Promise<ArticleDocument> => {
    const newArticle: ArticleDocument = {
      ...data,
      id: crypto.randomUUID(),
      brandId: currentBrand.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [newArticle, ...articles];
    setArticles(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_articles_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
    return newArticle;
  };

  const updateArticle = async (articleId: string, updates: Partial<ArticleDocument>): Promise<void> => {
    const updated = articles.map((a) =>
      a.id === articleId ? { ...a, ...updates, updatedAt: new Date().toISOString() } : a
    );
    setArticles(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_articles_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  const deleteArticle = async (articleId: string): Promise<void> => {
    const updated = articles.filter((a) => a.id !== articleId);
    setArticles(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_articles_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  const createOpportunity = async (
    data: Omit<OpportunitySignal, "id" | "brandId" | "createdAt">
  ): Promise<OpportunitySignal> => {
    const newOpp: OpportunitySignal = {
      ...data,
      id: crypto.randomUUID(),
      brandId: currentBrand.id,
      createdAt: new Date().toISOString(),
    };
    const updated = [newOpp, ...opportunities];
    setOpportunities(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_opps_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
    return newOpp;
  };

  const deleteOpportunity = async (opportunityId: string): Promise<void> => {
    const updated = opportunities.filter((o) => o.id !== opportunityId);
    setOpportunities(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_opps_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  const updateGrowthMetrics = (metrics: Partial<GrowthMetrics>) => {
    const updated = { ...growthMetrics, ...metrics };
    setGrowthMetrics(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_growth_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  const connectSearchConsole = (propertyUrl: string) => {
    const updated: GrowthMetrics = {
      ...growthMetrics,
      isConnected: true,
      connectedProperty: propertyUrl,
      lastSyncedAt: new Date().toISOString(),
    };
    setGrowthMetrics(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_growth_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  const disconnectSearchConsole = () => {
    const updated: GrowthMetrics = {
      impressions: 0,
      clicks: 0,
      avgCtr: 0,
      impressionsDeltaPct: 0,
      clicksDeltaPct: 0,
      ctrDeltaPct: 0,
      isConnected: false,
    };
    setGrowthMetrics(updated);
    if (currentBrand?.id && currentBrand.id !== placeholderEmptyBrand.id) {
      try {
        localStorage.setItem(`omnirank_growth_${currentBrand.id}`, JSON.stringify(updated));
      } catch {}
    }
  };

  // Sync session and live tenancy when live Supabase is configured
  useEffect(() => {
    if (!isLiveSupabase) return;

    let isMounted = true;

    async function loadRolesAndMembers(orgId?: string, brandId?: string, token?: string) {
      if (!token) return;
      try {
        if (orgId && orgId !== placeholderEmptyOrg.id) {
          const memRes = await fetch(`/api/tenancy/organizations/${orgId}/members`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (memRes.ok) {
            const data = await memRes.json();
            if (isMounted && Array.isArray(data.members)) {
              setOrgMembers(data.members);
            }
          }
        } else if (isMounted) {
          setOrgMembers([]);
        }

        if (brandId && brandId !== placeholderEmptyBrand.id) {
          const bmRes = await fetch(`/api/tenancy/brands/${brandId}/members`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (bmRes.ok) {
            const data = await bmRes.json();
            if (isMounted && Array.isArray(data.members)) {
              setBrandMembers(data.members);
            }
          }
        } else if (isMounted) {
          setBrandMembers([]);
        }

        const rolesQuery = new URLSearchParams();
        if (orgId && orgId !== placeholderEmptyOrg.id) rolesQuery.set("orgId", orgId);
        if (brandId && brandId !== placeholderEmptyBrand.id) rolesQuery.set("brandId", brandId);

        const rolesRes = await fetch(`/api/tenancy/roles?${rolesQuery.toString()}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (rolesRes.ok) {
          const rolesData = await rolesRes.json();
          if (isMounted) {
            setCurrentUser((prev) => ({
              ...prev,
              orgRole: rolesData.orgRole || "member",
              brandRole: rolesData.brandRole || "viewer",
            }));
          }
        }
      } catch (e) {
        console.error("Error loading live roles and members", e);
      }
    }

    async function initAuth() {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData.session;

        if (!session?.user) {
          if (isMounted) {
            authenticatedUserIdRef.current = null;
            setIsAuthenticated(false);
            setNavState({ view: "auth" });
            navStateRef.current = { view: "auth" };
          }
          await refreshRlsStatus();
          return;
        }

        const isSameAlreadyAuthenticatedUser =
          authenticatedUserIdRef.current === session.user.id &&
          navStateRef.current.view !== "auth";

        authenticatedUserIdRef.current = session.user.id;

        if (isMounted) {
          setIsAuthenticated(true);
          const userMeta = session.user.user_metadata || {};
          setCurrentUser((prev) => ({
            ...prev,
            id: session.user.id,
            email: session.user.email || "",
            fullName: userMeta.full_name || session.user.email?.split("@")[0] || "User",
          }));

          // Only resolve initial landing destination when transitioning out of "auth".
          // NEVER reset navigation or editor state on focus / tab switch / token refresh!
          if (navStateRef.current.view === "auth") {
            const urlDest =
              typeof window !== "undefined"
                ? parseUrlToNavState(window.location.pathname, window.location.search)
                : null;
            const savedDest = loadUserNavState(session.user.id);
            const restored =
              (urlDest && urlDest.view !== "auth" ? urlDest : null) ??
              savedDest ??
              DEFAULT_AUTHENTICATED_NAV;
            setNavState(restored);
            navStateRef.current = restored;
            if (typeof window !== "undefined") {
              const targetUrl = serializeNavStateToUrl(restored);
              if (window.location.pathname + window.location.search !== targetUrl) {
                window.history.replaceState(restored, "", targetUrl);
              }
            }
          }
        }

        // If this is a tab-switch/focus re-emission for the same user who already has tenancy loaded,
        // skip overwriting currentOrg/currentBrand so we never lose active workspace context.
        if (
          isSameAlreadyAuthenticatedUser &&
          currentOrgRef.current?.id &&
          currentOrgRef.current.id !== placeholderEmptyOrg.id
        ) {
          return;
        }

        // Fetch user's real organizations from live backend
        const orgRes = await fetch("/api/tenancy/organizations", {
          headers: {
            Authorization: `Bearer ${session.access_token}`,
          },
        });

        if (!orgRes.ok) return;
        const { organizations: userOrgs } = await orgRes.json();

        if (isMounted && Array.isArray(userOrgs)) {
          if (userOrgs.length > 0) {
            setOrganizations(userOrgs);
            const savedNav = loadUserNavState(session.user.id);
            const preferredOrgId = navStateRef.current.orgId || savedNav?.orgId || currentOrgRef.current?.id;
            const activeOrg =
              userOrgs.find((o: Organization) => o.id === preferredOrgId) || userOrgs[0];
            setCurrentOrg(activeOrg);
            currentOrgRef.current = activeOrg;

            // Fetch brands for active organization
            const brandsRes = await fetch(`/api/tenancy/organizations/${activeOrg.id}/brands`, {
              headers: {
                Authorization: `Bearer ${session.access_token}`,
              },
            });

            let activeBrand = placeholderEmptyBrand;
            if (brandsRes.ok) {
              const { brands: orgBrands } = await brandsRes.json();
              if (Array.isArray(orgBrands) && orgBrands.length > 0) {
                setBrands(orgBrands);
                const preferredBrandId =
                  navStateRef.current.brandId || savedNav?.brandId || currentBrandRef.current?.id;
                activeBrand =
                  orgBrands.find((b: Brand) => b.id === preferredBrandId) || orgBrands[0];
                setCurrentBrand(activeBrand);
                currentBrandRef.current = activeBrand;

                // Fetch websites for active brand
                const webRes = await fetch(`/api/tenancy/brands/${activeBrand.id}/websites`, {
                  headers: {
                    Authorization: `Bearer ${session.access_token}`,
                  },
                });
                if (webRes.ok) {
                  const { websites: brandWebsites } = await webRes.json();
                  if (Array.isArray(brandWebsites)) {
                    setWebsites(brandWebsites);
                    setCurrentWebsite(brandWebsites[0] || null);
                  }
                }
              } else {
                setBrands([]);
                setCurrentBrand(placeholderEmptyBrand);
                setWebsites([]);
                setCurrentWebsite(null);
              }
            }

            // Load real roles and real members from PostgreSQL
            await loadRolesAndMembers(activeOrg.id, activeBrand.id, session.access_token);
          } else {
            // Live user with 0 orgs yet
            setOrganizations([]);
            setCurrentOrg(placeholderEmptyOrg);
            setBrands([]);
            setCurrentBrand(placeholderEmptyBrand);
            setWebsites([]);
            setCurrentWebsite(null);
            setOrgMembers([]);
            setBrandMembers([]);
          }
        }

        await refreshRlsStatus(session.access_token);
      } catch {
        // Leave in unauthenticated state
      }
    }

    initAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        if (isMounted) {
          clearUserNavState(authenticatedUserIdRef.current ?? undefined);
          authenticatedUserIdRef.current = null;
          setIsAuthenticated(false);
          setNavState({ view: "auth" });
          navStateRef.current = { view: "auth" };
          setOrganizations([]);
          setCurrentOrg(placeholderEmptyOrg);
          setBrands([]);
          setCurrentBrand(placeholderEmptyBrand);
          setWebsites([]);
          setCurrentWebsite(null);
          setCurrentUser({
            id: "",
            email: "",
            fullName: "Guest",
            orgRole: "member",
            brandRole: "viewer",
          });
          setOrgMembers([]);
          setBrandMembers([]);
        }
        refreshRlsStatus();
      } else if (event === "SIGNED_IN") {
        // Ignore redundant SIGNED_IN fired by Supabase on browser tab focus if same user is already loaded
        if (
          session?.user?.id &&
          authenticatedUserIdRef.current === session.user.id &&
          navStateRef.current.view !== "auth"
        ) {
          return;
        }
        initAuth();
      }
      // TOKEN_REFRESHED intentionally does NOT reset navigation, org, brand, or editor state!
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [isLiveSupabase]);

  // Load brands dynamically when switching organizations in live mode
  useEffect(() => {
    if (!isLiveSupabase || !isAuthenticated) return;
    const orgId = currentOrg?.id;
    if (!orgId || orgId === placeholderEmptyOrg.id) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token || cancelled) return;
        const brandsRes = await fetch(`/api/tenancy/organizations/${orgId}/brands`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!brandsRes.ok || cancelled) return;
        const { brands: orgBrands } = await brandsRes.json();
        if (!Array.isArray(orgBrands) || cancelled) return;
        setBrands((prev) => {
          const otherOrgs = (prev || []).filter((b) => b && b.organizationId !== orgId);
          return [...otherOrgs, ...orgBrands];
        });
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentOrg?.id, isLiveSupabase, isAuthenticated]);

  // Load websites dynamically when switching brands in live mode
  useEffect(() => {
    if (!isLiveSupabase || !isAuthenticated) return;
    const brandId = currentBrand?.id;
    if (!brandId || brandId === placeholderEmptyBrand.id) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token || cancelled) return;
        const webRes = await fetch(`/api/tenancy/brands/${brandId}/websites`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!webRes.ok || cancelled) return;
        const { websites: brandWebsites } = await webRes.json();
        if (!Array.isArray(brandWebsites) || cancelled) return;
        setWebsites((prev) => {
          const otherBrands = (prev || []).filter((w) => w && w.brandId !== brandId);
          return [...otherBrands, ...brandWebsites];
        });
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentBrand?.id, isLiveSupabase, isAuthenticated]);

  // Auto-switch active brand when organization changes
  useEffect(() => {
    if (!currentOrg?.id) return;
    const orgBrands = (brands || []).filter((b) => b && b.organizationId === currentOrg.id);
    if (orgBrands.length > 0) {
      if (!orgBrands.some((b) => b?.id === currentBrand?.id)) {
        const preferred = navStateRef.current.brandId;
        const match = orgBrands.find((b) => b.id === preferred) || orgBrands[0];
        setCurrentBrand(match);
      }
    } else if (!currentBrand || currentBrand.id !== placeholderEmptyBrand.id) {
      setCurrentBrand(placeholderEmptyBrand);
    }
  }, [currentOrg?.id, brands, currentBrand?.id]);

  // Persist active org/brand selection in URL & saved user navigation state across reloads
  const lastTrackedBrandIdRef = useRef<string | null>(null);
  useEffect(() => {
    const activeBrandId = currentBrand?.id;
    const activeOrgId = currentOrg?.id;
    if (
      !activeBrandId ||
      activeBrandId === placeholderEmptyBrand.id ||
      !activeOrgId ||
      activeOrgId === placeholderEmptyOrg.id
    ) {
      return;
    }
    const prevTracked = lastTrackedBrandIdRef.current;
    lastTrackedBrandIdRef.current = activeBrandId;
    const prevNav = navStateRef.current;
    if (prevNav.view === "auth") return;

    const switchedBetweenRealBrands = Boolean(prevTracked && prevTracked !== activeBrandId);
    const nextNav: NavigationState = {
      ...prevNav,
      orgId: activeOrgId,
      brandId: activeBrandId,
      articleId: switchedBetweenRealBrands ? undefined : prevNav.articleId,
    };
    if (
      nextNav.orgId !== prevNav.orgId ||
      nextNav.brandId !== prevNav.brandId ||
      nextNav.articleId !== prevNav.articleId
    ) {
      setNavState(nextNav);
      navStateRef.current = nextNav;
      if (typeof window !== "undefined") {
        const nextUrl = serializeNavStateToUrl(nextNav);
        if (window.location.pathname + window.location.search !== nextUrl) {
          window.history.replaceState(nextNav, "", nextUrl);
        }
      }
      if (authenticatedUserIdRef.current) {
        saveUserNavState(authenticatedUserIdRef.current, nextNav);
      }
    }
  }, [currentBrand?.id, currentOrg?.id]);

  // Auto-switch website when brand changes
  useEffect(() => {
    if (!currentBrand?.id) {
      setCurrentWebsite(null);
      return;
    }
    const brandWebsites = (websites || []).filter((w) => w && w.brandId === currentBrand.id);
    setCurrentWebsite(brandWebsites.length > 0 ? brandWebsites[0] : null);
  }, [currentBrand?.id, websites]);

  // Sync real live roles and members when active organization or brand changes
  useEffect(() => {
    if (!isLiveSupabase || !isAuthenticated) return;
    async function syncActiveRolesAndMembers() {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) return;

      const orgId = currentOrg?.id;
      const brandId = currentBrand?.id;

      if (orgId && orgId !== placeholderEmptyOrg.id) {
        try {
          const memRes = await fetch(`/api/tenancy/organizations/${orgId}/members`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (memRes.ok) {
            const mData = await memRes.json();
            if (Array.isArray(mData.members)) setOrgMembers(mData.members);
          }
        } catch {}
      }

      if (brandId && brandId !== placeholderEmptyBrand.id) {
        try {
          const bmRes = await fetch(`/api/tenancy/brands/${brandId}/members`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (bmRes.ok) {
            const bmData = await bmRes.json();
            if (Array.isArray(bmData.members)) setBrandMembers(bmData.members);
          }
        } catch {}
      }

      const rolesQuery = new URLSearchParams();
      if (orgId && orgId !== placeholderEmptyOrg.id) rolesQuery.set("orgId", orgId);
      if (brandId && brandId !== placeholderEmptyBrand.id) rolesQuery.set("brandId", brandId);

      try {
        const rolesRes = await fetch(`/api/tenancy/roles?${rolesQuery.toString()}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (rolesRes.ok) {
          const rData = await rolesRes.json();
          setCurrentUser((prev) => ({
            ...prev,
            orgRole: rData.orgRole || "member",
            brandRole: rData.brandRole || "viewer",
          }));
        }
      } catch {}
    }

    syncActiveRolesAndMembers();
  }, [currentOrg?.id, currentBrand?.id, isLiveSupabase, isAuthenticated]);

  const signOut = async () => {
    clearUserNavState(authenticatedUserIdRef.current ?? undefined);
    authenticatedUserIdRef.current = null;
    if (isLiveSupabase) {
      await supabase.auth.signOut();
    }
    setIsAuthenticated(false);
    setNavState({ view: "auth" });
    navStateRef.current = { view: "auth" };
  };

  const loadDemoWorkspace = () => {
    authenticatedUserIdRef.current = defaultUser.id;
    setOrganizations(initialOrgs);
    setCurrentOrg(initialOrgs[0]);
    setBrands(initialBrands);
    setCurrentBrand(initialBrands[0]);
    setWebsites(initialWebsites);
    setCurrentWebsite(initialWebsites[0] || null);
    setCurrentUser(defaultUser);
    navigate({ view: "content", section: "pipeline", brandId: initialBrands[0].id, orgId: initialOrgs[0].id });
  };

  const createOrg = async (name: string, slug: string): Promise<Organization> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch("/api/tenancy/organizations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name, slug }),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to create organization (${res.status})`);
      }
      const data = await res.json();
      const organization: Organization = data.organization || data.org;
      if (!organization) {
        throw new Error("Invalid organization data received from server");
      }
      setOrganizations((prev) => [...prev.filter((o) => o?.id !== organization.id), organization]);
      setCurrentOrg(organization);
      return organization;
    }

    const newOrg: Organization = {
      id: crypto.randomUUID(),
      name,
      slug,
      createdBy: currentUser.id,
      createdAt: new Date().toISOString(),
    };
    setOrganizations((prev) => [...prev, newOrg]);
    setCurrentOrg(newOrg);
    return newOrg;
  };

  const deleteOrg = async (orgId: string): Promise<void> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/organizations/${orgId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to delete organization (${res.status})`);
      }
    }

    const remainingOrgs = organizations.filter((o) => o.id !== orgId);
    setOrganizations(remainingOrgs);
    if (currentOrg?.id === orgId) {
      const nextOrg = remainingOrgs[0] || placeholderEmptyOrg;
      setCurrentOrg(nextOrg);
      const remainingBrands = brands.filter((b) => b.organizationId === nextOrg.id);
      setBrands(remainingBrands);
      const nextBrand = remainingBrands[0] || placeholderEmptyBrand;
      setCurrentBrand(nextBrand);
    }
  };

  const createBrand = async (name: string, slug: string, primaryDomain: string, industry?: string): Promise<Brand> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const orgId = currentOrg?.id || placeholderEmptyOrg.id;
      const res = await fetch(`/api/tenancy/organizations/${orgId}/brands`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name, slug, primaryDomain, industry }),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        if (res.status === 402 || errorData.code === "PLAN_LIMIT_REACHED") {
          showUpgradeModal({
            limitType: "brand",
            currentCount: Number(errorData.currentCount ?? brands.filter((b) => b.organizationId === orgId).length),
            maxAllowed: Number(errorData.maxAllowed ?? 1),
            currentPlanName: String(errorData.currentPlanName || "Spark Free"),
            suggestedPlanCode: String(errorData.suggestedPlanCode || "starter_sandbox"),
            suggestedPlanName: String(errorData.suggestedPlanName || "Launchpad"),
            message: errorData.error,
          });
        }
        throw new Error(errorData.error || `Failed to create brand (${res.status})`);
      }
      const data = await res.json();
      const brand: Brand = data.brand;
      if (!brand) {
        throw new Error("Invalid brand data received from server");
      }
      setBrands((prev) => [...prev.filter((b) => b?.id !== brand.id), brand]);
      setCurrentBrand(brand);
      return brand;
    }

    const orgId = currentOrg?.id || placeholderEmptyOrg.id;
    const orgBrands = brands.filter((b) => b.organizationId === orgId);
    if (orgBrands.length >= 1) {
      const msg = "Your Spark Free plan includes 1 brand workspace. Upgrade to Launchpad or Velocity Pro to add more brands.";
      showUpgradeModal({
        limitType: "brand",
        currentCount: orgBrands.length,
        maxAllowed: 1,
        currentPlanName: "Spark Free",
        suggestedPlanCode: "starter_sandbox",
        suggestedPlanName: "Launchpad",
        message: msg,
      });
      throw new Error(msg);
    }

    const newBrand: Brand = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      name,
      slug,
      primaryDomain,
      industry,
      createdAt: new Date().toISOString(),
    };
    setBrands((prev) => [...prev, newBrand]);
    setCurrentBrand(newBrand);
    return newBrand;
  };

  const deleteBrand = async (brandId: string): Promise<void> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/brands/${brandId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to delete brand (${res.status})`);
      }
    }

    const remainingBrands = brands.filter((b) => b.id !== brandId);
    setBrands(remainingBrands);
    setWebsites((prev) => prev.filter((w) => w.brandId !== brandId));
    if (currentBrand?.id === brandId) {
      const nextBrand = remainingBrands.find((b) => b.organizationId === currentOrg?.id) || remainingBrands[0] || placeholderEmptyBrand;
      setCurrentBrand(nextBrand);
    }
  };

  const createWebsite = async (domain: string, sitemapUrl?: string): Promise<Website> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const brandId = currentBrand?.id || placeholderEmptyBrand.id;
      const res = await fetch(`/api/tenancy/brands/${brandId}/websites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ domain, sitemapUrl }),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        if (res.status === 402 || errorData.code === "PLAN_LIMIT_REACHED") {
          showUpgradeModal({
            limitType: "website",
            currentCount: Number(errorData.currentCount ?? websites.filter((w) => w.organizationId === currentOrg?.id).length),
            maxAllowed: Number(errorData.maxAllowed ?? 1),
            currentPlanName: String(errorData.currentPlanName || "Spark Free"),
            suggestedPlanCode: String(errorData.suggestedPlanCode || "starter_sandbox"),
            suggestedPlanName: String(errorData.suggestedPlanName || "Launchpad"),
            message: errorData.error,
          });
        }
        throw new Error(errorData.error || `Failed to register website (${res.status})`);
      }
      const data = await res.json();
      const website: Website = data.website;
      if (!website) {
        throw new Error("Invalid website data received from server");
      }
      setWebsites((prev) => [...prev.filter((w) => w?.id !== website.id), website]);
      setCurrentWebsite(website);
      return website;
    }

    const orgId = currentOrg?.id || placeholderEmptyOrg.id;
    const orgWebsites = websites.filter((w) => w.organizationId === orgId);
    if (orgWebsites.length >= 1) {
      const msg = "Your Spark Free plan includes 1 registered website. Upgrade to Launchpad or Velocity Pro to connect more websites.";
      showUpgradeModal({
        limitType: "website",
        currentCount: orgWebsites.length,
        maxAllowed: 1,
        currentPlanName: "Spark Free",
        suggestedPlanCode: "starter_sandbox",
        suggestedPlanName: "Launchpad",
        message: msg,
      });
      throw new Error(msg);
    }

    const newWebsite: Website = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      brandId: currentBrand?.id || placeholderEmptyBrand.id,
      domain,
      sitemapUrl,
      status: "active",
      createdAt: new Date().toISOString(),
    };
    setWebsites((prev) => [...prev, newWebsite]);
    setCurrentWebsite(newWebsite);
    return newWebsite;
  };

  const deleteWebsite = async (websiteId: string): Promise<void> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/websites/${websiteId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to delete website (${res.status})`);
      }
    }

    const remainingWebsites = websites.filter((w) => w.id !== websiteId);
    setWebsites(remainingWebsites);
    if (currentWebsite?.id === websiteId) {
      const nextWebsite = remainingWebsites.find((w) => w.brandId === currentBrand?.id) || null;
      setCurrentWebsite(nextWebsite);
    }
  };

  const setCurrentUserRole = (orgRole: OrgRole, brandRole: BrandRole) => {
    setCurrentUser((prev) => ({
      ...prev,
      orgRole,
      brandRole,
    }));
  };

  const addOrgMember = async (email: string, role: OrgRole): Promise<TeamInviteResult> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/organizations/${currentOrg?.id}/invitations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email, role }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to invite member (${res.status})`);
      }
      if (data.addedDirectly && data.member) {
        setOrgMembers((prev) => [...prev.filter((m) => m.id !== data.member.id), data.member]);
      }
      return {
        addedDirectly: Boolean(data.addedDirectly),
        inviteUrl: data.inviteUrl,
        invitation: data.invitation,
        message: data.message || `Invitation sent to ${email}.`,
      };
    }
    const newMember: OrganizationMember = {
      id: crypto.randomUUID(),
      organizationId: currentOrg.id,
      userId: crypto.randomUUID(),
      role,
      createdAt: new Date().toISOString(),
      profile: {
        id: crypto.randomUUID(),
        email,
        fullName: email.split("@")[0],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    };
    setOrgMembers((prev) => [...prev, newMember]);
    return {
      addedDirectly: true,
      message: `${email} added to organization as ${role}.`,
    };
  };

  const removeOrgMember = async (memberId: string): Promise<void> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/organizations/${currentOrg?.id}/members/${memberId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to remove member (${res.status})`);
      }
    }

    setOrgMembers((prev) => prev.filter((m) => m.id !== memberId));
  };

  const addBrandMember = async (email: string, role: BrandRole): Promise<TeamInviteResult> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/brands/${currentBrand?.id}/invitations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email, role }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to invite brand member (${res.status})`);
      }
      if (data.addedDirectly && data.member) {
        setBrandMembers((prev) => [...prev.filter((m) => m.id !== data.member.id), data.member]);
      }
      return {
        addedDirectly: Boolean(data.addedDirectly),
        inviteUrl: data.inviteUrl,
        invitation: data.invitation,
        message: data.message || `Brand invitation sent to ${email}.`,
      };
    }
    const newMember: BrandMember = {
      id: crypto.randomUUID(),
      brandId: currentBrand.id,
      userId: crypto.randomUUID(),
      role,
      createdAt: new Date().toISOString(),
      profile: {
        id: crypto.randomUUID(),
        email,
        fullName: email.split("@")[0],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    };
    setBrandMembers((prev) => [...prev, newMember]);
    return {
      addedDirectly: true,
      message: `${email} added to brand as ${role}.`,
    };
  };

  const removeBrandMember = async (memberId: string): Promise<void> => {
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/tenancy/brands/${currentBrand?.id}/members/${memberId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to remove brand member (${res.status})`);
      }
    }

    setBrandMembers((prev) => prev.filter((m) => m.id !== memberId));
  };

  return (
    <AppContext.Provider
      value={{
        currentView,
        navState,
        setCurrentView,
        navigate,
        organizations,
        currentOrg,
        setCurrentOrg,
        createOrg,
        deleteOrg,
        brands,
        currentBrand,
        setCurrentBrand,
        createBrand,
        deleteBrand,
        websites,
        currentWebsite,
        setCurrentWebsite,
        createWebsite,
        deleteWebsite,
        currentUser,
        setCurrentUserRole,
        orgMembers,
        brandMembers,
        addOrgMember,
        removeOrgMember,
        addBrandMember,
        removeBrandMember,
        articles,
        createArticle,
        updateArticle,
        deleteArticle,
        opportunities,
        createOpportunity,
        deleteOpportunity,
        growthMetrics,
        updateGrowthMetrics,
        connectSearchConsole,
        disconnectSearchConsole,
        isAuthenticated,
        isLiveSupabase,
        rlsState,
        refreshRlsStatus,
        signOut,
        loadDemoWorkspace,
        openCostModal,
        closeCostModal,
        costModalState,
        upgradeModalInfo,
        showUpgradeModal,
        closeUpgradeModal,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used within an AppProvider");
  }
  return context;
}
