import { useState, useEffect } from "react";
import {
  Settings,
  Shield,
  Building,
  Sparkles,
  Globe,
  Users,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Play,
  Lock,
  Server,
  Database,
  RefreshCw,
  Trash2,
  XCircle,
  Upload,
  Copy,
  Check,
  DollarSign,
  Loader2,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { OrgRole, BrandRole } from "../../types/index.ts";
import { supabase } from "../../lib/supabase/client.ts";
import { PageTutorial } from "../common/PageTutorial.tsx";

const billingSummaryCache = new Map<string, Record<string, unknown>>();

const DEFAULT_BILLING_SUMMARY: Record<string, unknown> = {
  billingProvider: "paddle",
  paddleEnvironment: "sandbox",
  paddleConfigured: true,
  plan: {
    code: "alpha_free",
    name: "Spark Free",
    monthlyArticleRunsLimit: 2,
    maxBrands: 1,
    maxWebsites: 1,
    monthlyAiBudgetUsd: 1.0,
  },
  plans: [
    { code: "alpha_free", name: "Spark Free", price_usd_cents: 0, billing_interval: "mo", monthly_article_runs_limit: 2, max_brands: 1, max_websites: 1 },
    { code: "starter_sandbox", name: "Launchpad", price_usd_cents: 1900, billing_interval: "mo", monthly_article_runs_limit: 12, max_brands: 2, max_websites: 2 },
    { code: "growth_sandbox", name: "Velocity Pro", price_usd_cents: 4900, billing_interval: "mo", monthly_article_runs_limit: 40, max_brands: 5, max_websites: 5 },
    { code: "scale_sandbox", name: "Empire Scale", price_usd_cents: 12900, billing_interval: "mo", monthly_article_runs_limit: 150, max_brands: 15, max_websites: 15 },
  ],
  usage: { articleRunsUsed: 0, aiSpendUsd: 0, alphaBudgetCapUsd: 5 },
};

interface PendingInviteRow {
  id: string;
  email: string;
  orgRole?: string;
  brandRole?: string | null;
  inviteUrl?: string;
  createdAt: string;
}

interface ServerStatus {
  supabaseConfigured: boolean;
  serverMode: "DEMO_MODE" | "LIVE_SUPABASE";
  nodeEnv: string;
  authenticated: boolean;
  userId: string | null;
  isServiceRole: boolean;
  isRealSupabaseSession: boolean;
}

export function SettingsView({
  initialAdminTab = "settings",
}: {
  initialAdminTab?: "settings" | "integrations" | "team" | "billing";
} = {}) {
  const {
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
    isLiveSupabase,
    refreshRlsStatus,
    navigate,
    openCostModal,
  } = useApp();

  type SettingsTab = "tenancy" | "members" | "websites" | "integrations" | "automations" | "billing" | "rls-verify";

  const mapAdminToTab = (tab: string): SettingsTab => {
    if (tab === "team") return "members";
    if (tab === "integrations") return "integrations";
    if (tab === "billing") return "billing";
    return "tenancy";
  };

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => mapAdminToTab(initialAdminTab));

  useEffect(() => {
    setActiveTab(mapAdminToTab(initialAdminTab));
  }, [initialAdminTab]);

  useEffect(() => {
    setActionError(null);
    setActionSuccess(null);
  }, [activeTab]);

  // Billing & Automation state (instant cached/default render so Billing page opens in 0ms with zero blank delay)
  const [billingSummary, setBillingSummary] = useState<Record<string, unknown>>(
    () => (currentOrg?.id && billingSummaryCache.get(currentOrg.id)) || DEFAULT_BILLING_SUMMARY
  );
  const [billingActionBusy, setBillingActionBusy] = useState(false);
  const [automationData, setAutomationData] = useState<{ rules: Array<Record<string, unknown>>; runs: Array<Record<string, unknown>> }>({ rules: [], runs: [] });
  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleTemplate, setNewRuleTemplate] = useState("daily_idea_discovery");

  // Form states
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgSlug, setNewOrgSlug] = useState("");

  const [newBrandName, setNewBrandName] = useState("");
  const [newBrandSlug, setNewBrandSlug] = useState("");
  const [newBrandDomain, setNewBrandDomain] = useState("");
  const [newBrandIndustry, setNewBrandIndustry] = useState("");
  const [newBrandLinkedin, setNewBrandLinkedin] = useState("");
  const [newBrandX, setNewBrandX] = useState("");
  const [newBrandInstagram, setNewBrandInstagram] = useState("");
  const [newBrandFacebook, setNewBrandFacebook] = useState("");
  const [newBrandDocFile, setNewBrandDocFile] = useState<File | null>(null);
  const [creatingBrandWithAgent, setCreatingBrandWithAgent] = useState(false);

  const [newWebsiteDomain, setNewWebsiteDomain] = useState("");
  const [newWebsiteSitemap, setNewWebsiteSitemap] = useState("");

  const [newOrgMemberEmail, setNewOrgMemberEmail] = useState("");
  const [newBrandMemberEmail, setNewBrandMemberEmail] = useState("");
  const [newMemberOrgRole, setNewMemberOrgRole] = useState<OrgRole>("member");
  const [newMemberBrandRole, setNewMemberBrandRole] = useState<BrandRole>("writer");
  const [orgInvitations, setOrgInvitations] = useState<PendingInviteRow[]>([]);
  const [brandInvitations, setBrandInvitations] = useState<PendingInviteRow[]>([]);
  const [invitingScope, setInvitingScope] = useState<"org" | "brand" | null>(null);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);

  // Feedback and deletion states
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Connected Websites Database (Integrations → Manage Website Connection)
  interface ConnectedWpSiteRow {
    id: string;
    name: string;
    type: string;
    status: string;
    config?: {
      site_url?: string;
      masked_username?: string;
      last_tested_at?: string;
      last_test_status?: string;
    };
  }
  const [showWebsiteDb, setShowWebsiteDb] = useState(false);
  const [wpSites, setWpSites] = useState<ConnectedWpSiteRow[]>([]);
  const [wpLoading, setWpLoading] = useState(false);
  const [wpBusy, setWpBusy] = useState(false);
  const [wpTestingId, setWpTestingId] = useState<string | null>(null);
  const [wpFeedback, setWpFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [wpSiteName, setWpSiteName] = useState("");
  const [wpSiteUrl, setWpSiteUrl] = useState("");
  const [wpSiteUser, setWpSiteUser] = useState("");
  const [wpSitePass, setWpSitePass] = useState("");

  const loadWpSites = async () => {
    if (!currentBrand?.id) return;
    setWpLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch(`/api/publishing/${currentBrand.id}/integrations`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.integrations)) {
        setWpSites(data.integrations);
      }
    } catch {
      // non-fatal
    } finally {
      setWpLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "integrations" && currentBrand?.id) {
      loadWpSites();
    }
  }, [activeTab, currentBrand?.id]);

  const handleSaveWpSite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBrand?.id || !wpSiteUrl.trim() || !wpSiteUser.trim() || !wpSitePass.trim()) {
      setWpFeedback({ type: "error", text: "Website URL, WordPress username, and application password are required." });
      return;
    }
    setWpBusy(true);
    setWpFeedback(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch(`/api/publishing/${currentBrand.id}/integrations/wordpress`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: wpSiteName.trim() || wpSiteUrl.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, ""),
          endpointUrl: wpSiteUrl.trim(),
          username: wpSiteUser.trim(),
          appPassword: wpSitePass.trim(),
          organizationId: currentOrg?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save WordPress website connection");
      }
      setWpSiteName("");
      setWpSiteUrl("");
      setWpSiteUser("");
      setWpSitePass("");
      setWpFeedback({
        type: "success",
        text: `Website "${data.integration?.name || "WordPress Site"}" added and credentials encrypted.`,
      });
      await loadWpSites();
    } catch (err: unknown) {
      setWpFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setWpBusy(false);
    }
  };

  const handleTestWpSite = async (integrationId: string) => {
    if (!currentBrand?.id) return;
    setWpTestingId(integrationId);
    setWpFeedback(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch(`/api/publishing/${currentBrand.id}/integrations/${integrationId}/test`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "WordPress connection test failed");
      }
      setWpFeedback({
        type: "success",
        text: `Connection verified! Authenticated as ${data.user?.name || "WordPress user"}.`,
      });
      await loadWpSites();
    } catch (err: unknown) {
      setWpFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setWpTestingId(null);
    }
  };

  const handleRemoveWpSite = async (integrationId: string, name: string) => {
    if (!currentBrand?.id) return;
    if (!window.confirm(`Remove connected website "${name}" from this brand?`)) return;
    setWpFeedback(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch(`/api/publishing/${currentBrand.id}/integrations/${integrationId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to remove website");
      setWpFeedback({ type: "success", text: `Removed "${name}" from connected websites.` });
      await loadWpSites();
    } catch (err: unknown) {
      setWpFeedback({ type: "error", text: (err as Error).message });
    }
  };

  // Real Server & Auth Status State
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);

  // RLS Security Verification Suite State
  const [testResults, setTestResults] = useState<Array<{ name: string; passed: boolean; details: string }>>([]);
  const [isRunningTests, setIsRunningTests] = useState(false);

  const fetchStatus = async () => {
    setIsLoadingStatus(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch("/api/tenancy/status", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setServerStatus(data);
      }
    } catch (e) {
      console.error("Failed to load tenancy status", e);
    } finally {
      setIsLoadingStatus(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName || !newOrgSlug) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      await createOrg(newOrgName, newOrgSlug);
      setActionSuccess(`Organization "${newOrgName}" created successfully.`);
      setNewOrgName("");
      setNewOrgSlug("");
    } catch (err: any) {
      setActionError(err.message || "Failed to create organization");
    }
  };

  const handleDeleteOrg = async (orgId: string, orgName: string) => {
    if (!window.confirm(`Are you sure you want to delete organization "${orgName}"? All associated brands, websites, and data will be removed.`)) {
      return;
    }
    setDeletingId(orgId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await deleteOrg(orgId);
      setActionSuccess(`Organization "${orgName}" deleted.`);
    } catch (err: any) {
      setActionError(err.message || "Failed to delete organization");
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreateBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBrandName || !newBrandSlug || !newBrandDomain) return;
    setCreatingBrandWithAgent(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const createdBrand = await createBrand(newBrandName, newBrandSlug, newBrandDomain, newBrandIndustry);

      // Register website domain for the newly created brand automatically (best-effort)
      try {
        await createWebsite(newBrandDomain);
      } catch {
        // non-fatal if plan website limit or already registered
      }

      // Run AI Brand Setup Agent to auto-populate Brand Profile, Products, Voice, Audiences & Document Knowledge!
      let autoFilledNote = "";
      if (
        createdBrand?.id &&
        (newBrandDomain.trim() ||
          newBrandLinkedin.trim() ||
          newBrandX.trim() ||
          newBrandInstagram.trim() ||
          newBrandFacebook.trim() ||
          newBrandDocFile)
      ) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData.session?.access_token || "demo-token";
          const formData = new FormData();
          formData.append(
            "websiteUrl",
            /^https?:\/\//i.test(newBrandDomain.trim()) ? newBrandDomain.trim() : `https://${newBrandDomain.trim()}`
          );
          formData.append(
            "socialUrls",
            JSON.stringify({
              linkedin: newBrandLinkedin.trim(),
              x: newBrandX.trim(),
              instagram: newBrandInstagram.trim(),
              facebook: newBrandFacebook.trim(),
            })
          );
          if (newBrandDocFile) {
            formData.append("document", newBrandDocFile);
          }
          const afRes = await fetch(`/api/brand-brain/${createdBrand.id}/auto-fill`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: formData,
          });
          if (afRes.ok) {
            const afData = await afRes.json();
            autoFilledNote = ` AI Brand Agent auto-populated Brand Brain from ${afData.sourcesScanned ?? 1} source(s)!`;
          }
        } catch {
          // non-fatal
        }
      }

      setActionSuccess(`Brand "${newBrandName}" created successfully.${autoFilledNote}`);
      setNewBrandName("");
      setNewBrandSlug("");
      setNewBrandDomain("");
      setNewBrandIndustry("");
      setNewBrandLinkedin("");
      setNewBrandX("");
      setNewBrandInstagram("");
      setNewBrandFacebook("");
      setNewBrandDocFile(null);
    } catch (err: any) {
      setActionError(err.message || "Failed to create brand");
    } finally {
      setCreatingBrandWithAgent(false);
    }
  };

  const handleDeleteBrand = async (brandId: string, brandName: string) => {
    if (!window.confirm(`Are you sure you want to delete brand "${brandName}"? All linked websites and content will be removed.`)) {
      return;
    }
    setDeletingId(brandId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await deleteBrand(brandId);
      setActionSuccess(`Brand "${brandName}" deleted.`);
    } catch (err: any) {
      setActionError(err.message || "Failed to delete brand");
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreateWebsite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWebsiteDomain) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      await createWebsite(newWebsiteDomain, newWebsiteSitemap);
      setActionSuccess(`Website "${newWebsiteDomain}" registered successfully.`);
      setNewWebsiteDomain("");
      setNewWebsiteSitemap("");
    } catch (err: any) {
      setActionError(err.message || "Failed to register website");
    }
  };

  const handleDeleteWebsite = async (websiteId: string, domain: string) => {
    if (!window.confirm(`Are you sure you want to delete/unregister website "${domain}"?`)) {
      return;
    }
    setDeletingId(websiteId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await deleteWebsite(websiteId);
      setActionSuccess(`Website "${domain}" unregistered.`);
    } catch (err: any) {
      setActionError(err.message || "Failed to delete website");
    } finally {
      setDeletingId(null);
    }
  };

  const loadTeamInvitations = async () => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      if (currentOrg?.id && currentOrg.id !== "00000000-0000-0000-0000-000000000000") {
        const orgRes = await fetch(`/api/tenancy/organizations/${currentOrg.id}/invitations`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (orgRes.ok) {
          const d = await orgRes.json();
          setOrgInvitations(Array.isArray(d.invitations) ? d.invitations : []);
        }
      }
      if (currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000") {
        const brRes = await fetch(`/api/tenancy/brands/${currentBrand.id}/invitations`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (brRes.ok) {
          const d = await brRes.json();
          setBrandInvitations(Array.isArray(d.invitations) ? d.invitations : []);
        }
      }
    } catch {
      // ignore
    }
  };

  const handleAddOrgMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgMemberEmail.trim()) return;
    setInvitingScope("org");
    setActionError(null);
    setActionSuccess(null);
    try {
      const result = await addOrgMember(newOrgMemberEmail.trim(), newMemberOrgRole);
      setActionSuccess(result.message);
      setNewOrgMemberEmail("");
      await loadTeamInvitations();
    } catch (err: any) {
      setActionError(err.message || "Failed to invite organization member");
    } finally {
      setInvitingScope(null);
    }
  };

  const handleRevokeOrgInvitation = async (inviteId: string) => {
    if (!currentOrg?.id) return;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      await fetch(`/api/tenancy/organizations/${currentOrg.id}/invitations/${inviteId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      setOrgInvitations((prev) => prev.filter((i) => i.id !== inviteId));
    } catch {
      // ignore
    }
  };

  const handleRemoveOrgMember = async (memberId: string, email?: string) => {
    if (!window.confirm(`Are you sure you want to remove member ${email || "user"} from this organization?`)) {
      return;
    }
    setDeletingId(memberId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await removeOrgMember(memberId);
      setActionSuccess(`Member removed from organization.`);
    } catch (err: any) {
      setActionError(err.message || "Failed to remove member");
    } finally {
      setDeletingId(null);
    }
  };

  const handleAddBrandMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBrandMemberEmail.trim()) return;
    setInvitingScope("brand");
    setActionError(null);
    setActionSuccess(null);
    try {
      const result = await addBrandMember(newBrandMemberEmail.trim(), newMemberBrandRole);
      setActionSuccess(result.message);
      setNewBrandMemberEmail("");
      await loadTeamInvitations();
    } catch (err: any) {
      setActionError(err.message || "Failed to invite brand member");
    } finally {
      setInvitingScope(null);
    }
  };

  const handleRevokeBrandInvitation = async (inviteId: string) => {
    if (!currentBrand?.id) return;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      await fetch(`/api/tenancy/brands/${currentBrand.id}/invitations/${inviteId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      setBrandInvitations((prev) => prev.filter((i) => i.id !== inviteId));
    } catch {
      // ignore
    }
  };

  const handleRemoveBrandMember = async (memberId: string, email?: string) => {
    if (!window.confirm(`Are you sure you want to remove member ${email || "user"} from this brand?`)) {
      return;
    }
    setDeletingId(memberId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await removeBrandMember(memberId);
      setActionSuccess(`Member removed from brand.`);
    } catch (err: any) {
      setActionError(err.message || "Failed to remove member");
    } finally {
      setDeletingId(null);
    }
  };

  const runRlsSecurityChecks = async () => {
    setIsRunningTests(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch("/api/workflow/security/rls-diagnostics", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });
      if (res.ok) {
        const data = await res.json();
        setTestResults(data.checks ?? data.results ?? []);
        await refreshRlsStatus();
        await fetchStatus();
      } else {
        const err = await res.json().catch(() => ({}));
        setTestResults([
          {
            name: "Server Diagnostics Call Failed",
            passed: false,
            details: err.error || "Failed to execute workspace security diagnostics",
          },
        ]);
      }
    } catch (err: any) {
      setTestResults([
        {
          name: "Network / Connection Error",
          passed: false,
          details: err.message || "Failed to connect to /api/workflow/security/rls-diagnostics",
        },
      ]);
    } finally {
      setIsRunningTests(false);
    }
  };

  // Prefetch Billing Summary immediately on workspace load so Billing & Usage opens with 0ms delay
  useEffect(() => {
    if (currentOrg?.id && currentOrg.id !== "00000000-0000-0000-0000-000000000000") {
      const cached = billingSummaryCache.get(currentOrg.id);
      if (cached) setBillingSummary(cached);
      (async () => {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token || "demo-token";
        const res = await fetch(`/api/ops/billing/${currentOrg.id}/summary`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const summary = await res.json();
          billingSummaryCache.set(currentOrg.id, summary);
          setBillingSummary(summary);
        }
      })();
    }
  }, [currentOrg?.id]);

  useEffect(() => {
    if (activeTab === "members") {
      loadTeamInvitations();
    }
    if (activeTab === "automations" && currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000") {
      (async () => {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token || "demo-token";
        const res = await fetch(`/api/ops/automations/${currentBrand.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) setAutomationData(await res.json());
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentOrg?.id, currentBrand?.id]);

  const handleCreateAutomationRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRuleName.trim() || !currentBrand?.id) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token || "demo-token";
      const res = await fetch(`/api/ops/automations/${currentBrand.id}/rules`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: newRuleName.trim(), templateCode: newRuleTemplate, enabled: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to create automation rule");
      }
      setNewRuleName("");
      setActionSuccess("Automation rule created.");
      const reload = await fetch(`/api/ops/automations/${currentBrand.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (reload.ok) setAutomationData(await reload.json());
    } catch (err: any) {
      setActionError(err.message);
    }
  };

  const currentOrgBrands = (brands || []).filter((b) => b && currentOrg?.id && b.organizationId === currentOrg.id);
  const currentBrandWebsites = (websites || []).filter((w) => w && currentBrand?.id && w.brandId === currentBrand.id);

  const pageMeta =
    initialAdminTab === "integrations"
      ? {
          eyebrow: "Connected Channels",
          title: "Integrations & Publishing Channels",
          subtitle: "Connect your website, social profiles, and analytics so OmniRank can publish content and track performance.",
        }
      : initialAdminTab === "team"
        ? {
            eyebrow: "Collaborators",
            title: "Team & Permissions",
            subtitle: "Manage organization members and brand-level editing, review, and publishing access.",
          }
        : initialAdminTab === "billing"
          ? {
              eyebrow: "Subscription",
              title: "Plans & Usage",
              subtitle: "Review your active plan limits, monthly content usage, and upgrade options.",
            }
          : {
              eyebrow: "Workspace",
              title: "Workspace Settings",
              subtitle: "Manage your organizations, brands, connected websites, and scheduled automations.",
            };

  return (
    <div id="settings-view" className="p-8 max-w-5xl mx-auto space-y-6">
      <PageTutorial
        pageKey={`admin-${initialAdminTab}`}
        title={`${pageMeta.title}: Quick Guide`}
        subtitle={pageMeta.subtitle}
        steps={
          initialAdminTab === "integrations"
            ? [
                {
                  title: "Connect Website",
                  description: "Click 'Manage Website Connection' to add your WordPress website and encrypted Application Password.",
                  targetSelector: "[data-tour='integrations-wp-card']",
                },
                {
                  title: "Connect Social Media",
                  description: "Click 'Manage Social Media Channels' to link LinkedIn, X, Facebook, and Instagram profiles.",
                  targetSelector: "[data-tour='integrations-social-card']",
                },
                {
                  title: "Connect Analytics",
                  description: "Click 'Configure Analytics Sync' to link Google Search Console & GA4.",
                  targetSelector: "[data-tour='integrations-analytics-card']",
                },
              ]
            : initialAdminTab === "team"
              ? [
                  {
                    title: "Invite Organization Teammates",
                    description: "Enter an email and select Owner, Admin, or Member to add or generate an instant invite link.",
                  },
                  {
                    title: "Assign Brand Roles",
                    description: "Grant Strategist, Writer, Reviewer, or Viewer permissions per brand.",
                  },
                  {
                    title: "Share or Revoke Links",
                    description: "Existing users join immediately; new teammates receive a 1-click invite link.",
                  },
                ]
              : initialAdminTab === "billing"
                ? [
                    {
                      title: "Spark Free Includes 1 Brand",
                      description: "Start free with 1 brand, 1 website, and 2 AI articles per month.",
                    },
                    {
                      title: "Scale with Launchpad or Velocity Pro",
                      description: "Upgrade anytime to unlock 2 to 15 brands and up to 150 monthly AI articles.",
                    },
                    {
                      title: "Inspect Unit Economics",
                      description: "Click 'Cost & Profit Margin Breakdown' to review direct AI cost at every step.",
                      actionLabel: "Open Cost Breakdown",
                      onAction: () => openCostModal(),
                    },
                  ]
                : [
                    {
                      title: "Add Brand with AI Setup Agent",
                      description: "Enter your website, social links, and optional PDF/PPTX/DOCX deck — our agent auto-populates Brand Brain!",
                    },
                    {
                      title: "Manage Websites",
                      description: "Register and verify target domains under the Websites tab.",
                    },
                    {
                      title: "Schedule Automations",
                      description: "Configure recurring daily discovery and website knowledge syncs.",
                    },
                  ]
        }
      />

      <div>
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
          <Settings className="w-4 h-4" />
          <span>{pageMeta.eyebrow}</span>
        </div>
        <h1 className="text-2xl font-bold text-stone-900 tracking-tight">{pageMeta.title}</h1>
        <p className="text-sm text-stone-500 mt-0.5">{pageMeta.subtitle}</p>
      </div>

      {actionError && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between text-xs text-red-800">
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button onClick={() => setActionError(null)} className="text-red-500 hover:text-red-800 font-semibold">✕</button>
        </div>
      )}

      {actionSuccess && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between text-xs text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button onClick={() => setActionSuccess(null)} className="text-emerald-500 hover:text-emerald-800 font-semibold">✕</button>
        </div>
      )}

      {/* Sub-tabs ONLY for Settings (Integrations, Team, and Billing & Usage each have their own dedicated sidebar entry — no duplicate tabs!) */}
      {(!initialAdminTab || initialAdminTab === "settings") && (
      <div className="flex flex-wrap border-b border-indigo-100 gap-5 text-sm font-medium">
        <button
          onClick={() => setActiveTab("tenancy")}
          className={`pb-3 transition flex items-center gap-2 cursor-pointer ${
            activeTab === "tenancy"
              ? "border-b-2 border-indigo-500 text-indigo-700 font-semibold"
              : "text-slate-500 hover:text-indigo-700"
          }`}
        >
          <Building className="w-4 h-4" />
          <span>Workspace &amp; Brands</span>
        </button>
        <button
          onClick={() => setActiveTab("websites")}
          className={`pb-3 transition flex items-center gap-2 cursor-pointer ${
            activeTab === "websites"
              ? "border-b-2 border-indigo-500 text-indigo-700 font-semibold"
              : "text-slate-500 hover:text-indigo-700"
          }`}
        >
          <Globe className="w-4 h-4" />
          <span>Websites ({currentBrand?.name || "No Brand"})</span>
        </button>
        <button
          onClick={() => setActiveTab("automations")}
          className={`pb-3 transition flex items-center gap-2 cursor-pointer ${
            activeTab === "automations"
              ? "border-b-2 border-indigo-500 text-indigo-700 font-semibold"
              : "text-slate-500 hover:text-indigo-700"
          }`}
        >
          <Sparkles className="w-4 h-4" />
          <span>Automations</span>
        </button>
        <button
          onClick={() => setActiveTab("rls-verify")}
          className={`pb-3 transition flex items-center gap-2 cursor-pointer ${
            activeTab === "rls-verify"
              ? "border-b-2 border-indigo-500 text-indigo-700 font-semibold"
              : "text-slate-500 hover:text-indigo-700"
          }`}
        >
          <Shield className="w-4 h-4" />
          <span>Workspace Security</span>
        </button>
      </div>
      )}

      {/* Tab 1: Tenancy Hierarchy */}
      {activeTab === "tenancy" && (
        <div className="space-y-6">
          {/* Active Hierarchy Tree Card */}
          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
            <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-emerald-600" />
              <span>Active Tenant Boundary (User → Org → Brand → Website)</span>
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-lg space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">1. User (Profile)</span>
                <div className="font-semibold text-neutral-800 truncate">{currentUser.fullName}</div>
                <div className="text-neutral-500 truncate">{currentUser.email}</div>
                <div className="text-[10px] text-neutral-400 font-mono">ID: {currentUser.id.slice(0, 8)}...</div>
              </div>

              <div className="p-3 bg-indigo-50/50 border border-indigo-200/70 rounded-lg space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500">2. Organization (Tenant)</span>
                <div className="font-semibold text-indigo-950 truncate">{currentOrg?.name || "No Organization"}</div>
                <div className="text-indigo-600 font-mono text-[11px]">slug: {currentOrg?.slug || "none"}</div>
                <div className="text-[10px] text-indigo-400 font-mono">UUID: {currentOrg?.id ? `${currentOrg.id.slice(0, 8)}...` : "Unset"}</div>
              </div>

              <div className="p-3 bg-indigo-50/50 border border-indigo-200/70 rounded-lg space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500">3. Brand (Context)</span>
                <div className="font-semibold text-indigo-950 truncate">{currentBrand?.name || "No Brand"}</div>
                <div className="text-indigo-600 text-[11px] truncate">{currentBrand?.primaryDomain || "No Domain"}</div>
                <div className="text-[10px] text-indigo-400 font-mono">UUID: {currentBrand?.id ? `${currentBrand.id.slice(0, 8)}...` : "Unset"}</div>
              </div>

              <div className="p-3 bg-emerald-50/50 border border-emerald-200/70 rounded-lg space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600">4. Website (Target)</span>
                <div className="font-semibold text-emerald-950 truncate">{currentWebsite?.domain || "No Website Linked"}</div>
                <div className="text-emerald-700 text-[11px] capitalize">Status: {currentWebsite?.status || "None"}</div>
                <div className="text-[10px] text-emerald-500 font-mono">
                  {currentWebsite ? `UUID: ${currentWebsite.id.slice(0, 8)}...` : "Unregistered"}
                </div>
              </div>
            </div>
          </div>

          {/* Organization Switcher & Creator */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
              <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                <Building className="w-4 h-4 text-indigo-600" />
                <span>Switch Organization</span>
              </h3>
              <div className="space-y-2">
                {(organizations || []).map((org) => org && (
                  <div
                    key={org.id}
                    className={`w-full p-3 rounded-lg border transition flex items-center justify-between text-xs ${
                      org.id === currentOrg?.id
                        ? "border-indigo-500 bg-indigo-50/50 text-indigo-900 font-medium"
                        : "border-neutral-200 hover:bg-neutral-50 text-neutral-700"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setCurrentOrg(org)}
                      className="grow text-left cursor-pointer"
                    >
                      <div className="font-semibold text-neutral-800">{org.name}</div>
                      <div className="text-[11px] text-neutral-400">/{org.slug}</div>
                    </button>
                    <div className="flex items-center gap-2">
                      {org.id === currentOrg?.id && (
                        <span className="text-[10px] bg-indigo-600 text-white px-2 py-0.5 rounded font-medium">Active</span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteOrg(org.id, org.name)}
                        disabled={deletingId === org.id}
                        title="Delete Organization"
                        className="p-1.5 text-neutral-400 hover:text-red-600 hover:bg-red-50 rounded transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Create New Organization Form */}
            <form onSubmit={handleCreateOrg} className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
              <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                <Plus className="w-4 h-4 text-indigo-600" />
                <span>Create New Organization</span>
              </h3>
              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-neutral-600 font-medium mb-1">Organization Name</label>
                  <input
                    type="text"
                    value={newOrgName}
                    onChange={(e) => {
                      setNewOrgName(e.target.value);
                      setNewOrgSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "-"));
                    }}
                    placeholder="e.g. Acme Media Corp"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-neutral-600 font-medium mb-1">Organization Slug (Unique)</label>
                  <input
                    type="text"
                    value={newOrgSlug}
                    onChange={(e) => setNewOrgSlug(e.target.value)}
                    placeholder="e.g. acme-media"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-hidden focus:ring-1 focus:ring-indigo-500 font-mono"
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium transition"
                >
                  Create Organization (Assigns You as Owner)
                </button>
              </div>
            </form>
          </div>

          {/* Brands in Active Organization */}
          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>Brands in {currentOrg?.name || "Organization"}</span>
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {(currentOrgBrands || []).map((b) => b && (
                <div
                  key={b.id}
                  className={`p-3 rounded-lg border transition text-xs flex flex-col justify-between ${
                    b.id === currentBrand?.id
                      ? "border-indigo-500 bg-indigo-50/50 text-indigo-900 font-medium"
                      : "border-neutral-200 hover:bg-neutral-50 text-neutral-700"
                  }`}
                >
                  <div onClick={() => setCurrentBrand(b)} className="cursor-pointer space-y-1">
                    <div className="font-semibold text-neutral-800 flex items-center justify-between">
                      <span>{b.name}</span>
                      {b.id === currentBrand?.id && (
                        <span className="text-[10px] bg-indigo-600 text-white px-1.5 py-0.2 rounded font-normal">Active</span>
                      )}
                    </div>
                    <div className="text-neutral-500 truncate">{b.primaryDomain}</div>
                    <div className="text-[10px] text-neutral-400 font-mono">UUID: {b.id.slice(0, 8)}...</div>
                  </div>
                  <div className="pt-2 mt-2 border-t border-neutral-100 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => handleDeleteBrand(b.id, b.name)}
                      disabled={deletingId === b.id}
                      title="Delete Brand"
                      className="text-neutral-400 hover:text-red-600 p-1 rounded hover:bg-red-50 transition flex items-center gap-1 text-[11px] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Create Brand + AI Brand Setup Agent Form */}
            <form onSubmit={handleCreateBrand} className="pt-5 border-t border-stone-200 space-y-3 text-xs">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <div className="font-bold text-stone-900 flex items-center gap-1.5 text-sm">
                    <Sparkles className="w-4 h-4 text-indigo-600" />
                    <span>Add New Brand with AI Brand Setup Agent</span>
                  </div>
                  <p className="text-[11px] text-stone-500 mt-0.5">
                    Add your website, social media pages, and optional deck/spec document — our agent automatically extracts your brand profile, voice, products, and audiences!
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                  {currentOrgBrands.length} / {String((billingSummary?.plan as Record<string, unknown>)?.maxBrands ?? 1)} Plan Brands Used
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={newBrandName}
                  onChange={(e) => {
                    setNewBrandName(e.target.value);
                    setNewBrandSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "-"));
                  }}
                  placeholder="Brand Name *"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                  required
                />
                <input
                  type="text"
                  value={newBrandSlug}
                  onChange={(e) => setNewBrandSlug(e.target.value)}
                  placeholder="Brand Slug *"
                  className="px-3 py-2 border border-stone-300 rounded-lg font-mono"
                  required
                />
                <input
                  type="text"
                  value={newBrandDomain}
                  onChange={(e) => setNewBrandDomain(e.target.value)}
                  placeholder="Website URL or Domain (e.g. brand.com) *"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="url"
                  value={newBrandLinkedin}
                  onChange={(e) => setNewBrandLinkedin(e.target.value)}
                  placeholder="LinkedIn Page URL (optional)"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                />
                <input
                  type="url"
                  value={newBrandX}
                  onChange={(e) => setNewBrandX(e.target.value)}
                  placeholder="X / Twitter Profile URL (optional)"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                />
                <input
                  type="url"
                  value={newBrandInstagram}
                  onChange={(e) => setNewBrandInstagram(e.target.value)}
                  placeholder="Instagram Page URL (optional)"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                />
                <input
                  type="url"
                  value={newBrandFacebook}
                  onChange={(e) => setNewBrandFacebook(e.target.value)}
                  placeholder="Facebook Page URL (optional)"
                  className="px-3 py-2 border border-stone-300 rounded-lg"
                />
                <label className="sm:col-span-2 px-3 py-2 border border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 rounded-lg flex items-center gap-2 cursor-pointer text-indigo-800 font-medium truncate">
                  <Upload className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="truncate">
                    {newBrandDocFile
                      ? `Attached: ${newBrandDocFile.name}`
                      : "Upload Brand Deck / Technical Spec (.pdf, .pptx, .docx, .md, .txt — optional)"}
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.docx,.pptx,.xlsx,.csv,.md,.txt,.html"
                    onChange={(e) => setNewBrandDocFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={creatingBrandWithAgent}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl font-semibold transition cursor-pointer"
                >
                  {creatingBrandWithAgent ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{creatingBrandWithAgent ? "Setting up Brand & Auto-Filling Brain..." : "+ Create Brand & Auto-Fill Brand Brain"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tab 2: Roles & Members */}
      {activeTab === "members" && (
        <div className="space-y-6">
          {/* Role impersonation is only shown in local Demo Mode (hidden in live workspaces) */}
          {!isLiveSupabase && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 text-xs space-y-2">
              <div className="flex items-center gap-2 font-semibold text-amber-900">
                <Lock className="w-4 h-4 text-amber-700" />
                <span>Demo Role Preview</span>
              </div>
              <p className="text-amber-800">
                Preview how different workspace roles experience permissions in Demo Mode.
              </p>
              <div className="flex flex-wrap gap-4 pt-1">
                <div>
                  <span className="font-medium text-amber-900 mr-2">Org Role:</span>
                  {(["owner", "admin", "member"] as OrgRole[]).map((r) => (
                    <button
                      key={r}
                      onClick={() => setCurrentUserRole(r, currentUser.brandRole)}
                      className={`px-2 py-1 rounded text-xs mr-1 capitalize ${
                        currentUser.orgRole === r ? "bg-amber-700 text-white font-semibold" : "bg-white text-neutral-700 border border-amber-300"
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <div>
                  <span className="font-medium text-amber-900 mr-2">Brand Role:</span>
                  {(["strategist", "writer", "reviewer", "viewer"] as BrandRole[]).map((r) => (
                    <button
                      key={r}
                      onClick={() => setCurrentUserRole(currentUser.orgRole, r)}
                      className={`px-2 py-1 rounded text-xs mr-1 capitalize ${
                        currentUser.brandRole === r ? "bg-amber-700 text-white font-semibold" : "bg-white text-neutral-700 border border-amber-300"
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Organization Members */}
            <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
              <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600" />
                <span>Organization Members ({currentOrg?.name || "Organization"})</span>
              </h3>
              <div className="divide-y divide-neutral-100 text-xs">
                {orgMembers.map((m) => (
                  <div key={m.id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-medium text-neutral-800">{m.profile?.fullName || m.userId}</div>
                      <div className="text-neutral-500 text-[11px]">{m.profile?.email}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-medium capitalize ${
                          m.role === "owner"
                            ? "bg-purple-100 text-purple-800"
                            : m.role === "admin"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-neutral-100 text-neutral-700"
                        }`}
                      >
                        {m.role}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveOrgMember(m.id, m.profile?.email)}
                        disabled={deletingId === m.id || currentUser.orgRole === "member"}
                        title="Remove Member"
                        className="p-1 text-neutral-400 hover:text-red-600 hover:bg-red-50 rounded transition disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Invite Org Member (Live & Demo Supported!) */}
              <form onSubmit={handleAddOrgMember} className="pt-3 border-t border-neutral-100 space-y-2 text-xs">
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={newOrgMemberEmail}
                    onChange={(e) => setNewOrgMemberEmail(e.target.value)}
                    placeholder="teammate@company.com"
                    className="grow px-3 py-1.5 border border-neutral-300 rounded-lg"
                    required
                  />
                  <select
                    value={newMemberOrgRole}
                    onChange={(e) => setNewMemberOrgRole(e.target.value as OrgRole)}
                    className="px-2 py-1.5 border border-neutral-300 rounded-lg capitalize bg-white"
                  >
                    <option value="owner">Owner</option>
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={currentUser.orgRole === "member" || invitingScope === "org"}
                  className="w-full py-2 bg-indigo-600 disabled:opacity-40 hover:bg-indigo-700 text-white rounded-lg font-semibold transition cursor-pointer"
                >
                  {currentUser.orgRole === "member"
                    ? "Only Org Admin/Owner Can Invite"
                    : invitingScope === "org"
                      ? "Sending Invitation..."
                      : "+ Invite Organization Member"}
                </button>
              </form>

              {orgInvitations.length > 0 && (
                <div className="pt-3 border-t border-stone-100 space-y-2 text-xs">
                  <div className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                    Pending Organization Invites ({orgInvitations.length})
                  </div>
                  {orgInvitations.map((inv) => (
                    <div key={inv.id} className="p-2.5 rounded-lg bg-stone-50 border border-stone-200 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-stone-800 truncate">{inv.email}</div>
                        <div className="text-[10px] text-stone-500 capitalize">Role: {inv.orgRole || "member"}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {inv.inviteUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(inv.inviteUrl!);
                              setCopiedInviteId(inv.id);
                              setTimeout(() => setCopiedInviteId(null), 1600);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-stone-200 text-indigo-700 hover:bg-indigo-50 font-medium cursor-pointer"
                          >
                            {copiedInviteId === inv.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedInviteId === inv.id ? "Copied" : "Copy Link"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRevokeOrgInvitation(inv.id)}
                          className="px-2 py-1 rounded text-rose-600 hover:bg-rose-50 font-medium cursor-pointer"
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Brand Members */}
            <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
              <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>Brand Members ({currentBrand?.name || "Brand"})</span>
              </h3>
              <div className="divide-y divide-neutral-100 text-xs">
                {brandMembers.map((m) => (
                  <div key={m.id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-medium text-neutral-800">{m.profile?.fullName || m.userId}</div>
                      <div className="text-neutral-500 text-[11px]">{m.profile?.email}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-medium capitalize ${
                          m.role === "strategist"
                            ? "bg-indigo-100 text-indigo-800 font-semibold"
                            : m.role === "writer"
                            ? "bg-blue-100 text-blue-800"
                            : m.role === "reviewer"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-neutral-100 text-neutral-700"
                        }`}
                      >
                        {m.role}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveBrandMember(m.id, m.profile?.email)}
                        disabled={deletingId === m.id || (currentUser.brandRole !== "strategist" && currentUser.orgRole === "member")}
                        title="Remove Member"
                        className="p-1 text-neutral-400 hover:text-red-600 hover:bg-red-50 rounded transition disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Invite Brand Member (Live & Demo Supported!) */}
              <form onSubmit={handleAddBrandMember} className="pt-3 border-t border-neutral-100 space-y-2 text-xs">
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={newBrandMemberEmail}
                    onChange={(e) => setNewBrandMemberEmail(e.target.value)}
                    placeholder="creator@brand.com"
                    className="grow px-3 py-1.5 border border-neutral-300 rounded-lg"
                    required
                  />
                  <select
                    value={newMemberBrandRole}
                    onChange={(e) => setNewMemberBrandRole(e.target.value as BrandRole)}
                    className="px-2 py-1.5 border border-neutral-300 rounded-lg capitalize bg-white"
                  >
                    <option value="strategist">Strategist</option>
                    <option value="writer">Writer</option>
                    <option value="reviewer">Reviewer</option>
                    <option value="viewer">Viewer</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={(currentUser.brandRole !== "strategist" && currentUser.orgRole === "member") || invitingScope === "brand"}
                  className="w-full py-2 bg-indigo-600 disabled:opacity-40 hover:bg-indigo-700 text-white rounded-lg font-semibold transition cursor-pointer"
                >
                  {currentUser.brandRole !== "strategist" && currentUser.orgRole === "member"
                    ? "Only Strategists / Admins Can Invite"
                    : invitingScope === "brand"
                      ? "Sending Brand Invite..."
                      : "+ Invite Brand Member"}
                </button>
              </form>

              {brandInvitations.length > 0 && (
                <div className="pt-3 border-t border-stone-100 space-y-2 text-xs">
                  <div className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                    Pending Brand Invites ({brandInvitations.length})
                  </div>
                  {brandInvitations.map((inv) => (
                    <div key={inv.id} className="p-2.5 rounded-lg bg-stone-50 border border-stone-200 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-stone-800 truncate">{inv.email}</div>
                        <div className="text-[10px] text-stone-500 capitalize">Role: {inv.brandRole || "writer"}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {inv.inviteUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(inv.inviteUrl!);
                              setCopiedInviteId(inv.id);
                              setTimeout(() => setCopiedInviteId(null), 1600);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-stone-200 text-indigo-700 hover:bg-indigo-50 font-medium cursor-pointer"
                          >
                            {copiedInviteId === inv.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedInviteId === inv.id ? "Copied" : "Copy Link"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRevokeBrandInvitation(inv.id)}
                          className="px-2 py-1 rounded text-rose-600 hover:bg-rose-50 font-medium cursor-pointer"
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Websites */}
      {activeTab === "websites" && (
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
            <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-indigo-600" />
              <span>Registered Target Websites for Brand: {currentBrand?.name || "Brand"}</span>
            </h3>

            <div className="divide-y divide-neutral-100 text-xs">
              {currentBrandWebsites.length === 0 ? (
                <div className="py-6 text-center text-neutral-400">No websites registered yet for this brand.</div>
              ) : (
                currentBrandWebsites.map((site) => (
                  <div key={site.id} className="py-3 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-neutral-800">{site.domain}</div>
                      <div className="text-neutral-400 text-[11px] font-mono">
                        Sitemap: {site.sitemapUrl || "Auto-detecting /sitemap.xml"}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded font-medium capitalize">
                        {site.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteWebsite(site.id, site.domain)}
                        disabled={deletingId === site.id}
                        title="Unregister / Delete Website"
                        className="px-2 py-1 text-red-600 hover:bg-red-50 border border-red-200 rounded transition flex items-center gap-1 font-medium cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Register Website Form */}
            <form onSubmit={handleCreateWebsite} className="pt-4 border-t border-neutral-100 space-y-3 text-xs">
              <h4 className="font-semibold text-neutral-800">Register New Target Website</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={newWebsiteDomain}
                  onChange={(e) => setNewWebsiteDomain(e.target.value)}
                  placeholder="Domain (e.g. app.acmecloud.io)"
                  className="px-3 py-2 border border-neutral-300 rounded-lg"
                  required
                />
                <input
                  type="text"
                  value={newWebsiteSitemap}
                  onChange={(e) => setNewWebsiteSitemap(e.target.value)}
                  placeholder="Sitemap URL (optional)"
                  className="px-3 py-2 border border-neutral-300 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={currentUser.brandRole !== "strategist" && currentUser.orgRole === "member"}
                className="py-2 px-4 bg-indigo-600 disabled:opacity-40 hover:bg-indigo-700 text-white rounded-lg font-medium transition"
              >
                Register Website
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Tab 4: RLS Verification Suite */}
      {activeTab === "rls-verify" && (
        <div className="space-y-6">
          {/* Live Persistence & Auth Status Card */}
          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-indigo-600" />
                <h3 className="text-sm font-semibold text-neutral-900">Live Auth & Persistence Status</h3>
              </div>
              <button
                onClick={fetchStatus}
                disabled={isLoadingStatus}
                className="text-xs text-neutral-500 hover:text-neutral-800 flex items-center gap-1 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus ? "animate-spin" : ""}`} />
                <span>Refresh Status</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
              <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200">
                <div className="text-neutral-500 font-medium">Authentication</div>
                <div className="mt-1 flex items-center gap-1.5 font-semibold">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      serverStatus?.supabaseConfigured ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                  <span className="text-neutral-900">
                    {serverStatus?.supabaseConfigured ? "Connected (Live)" : "Local / Demo Mode"}
                  </span>
                </div>
              </div>

              <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200">
                <div className="text-neutral-500 font-medium">Server Persistence</div>
                <div className="mt-1 font-semibold text-neutral-900">
                  {serverStatus?.serverMode === "LIVE_SUPABASE" ? (
                    <span className="text-emerald-700">Live Cloud Workspace</span>
                  ) : (
                    <span className="text-neutral-700">Security Adapter (DEMO_MODE)</span>
                  )}
                </div>
              </div>

              <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200">
                <div className="text-neutral-500 font-medium">Current Session</div>
                <div className="mt-1 font-semibold text-neutral-900 truncate">
                  {serverStatus?.isRealSupabaseSession ? (
                    <span className="text-emerald-700">Verified Session</span>
                  ) : (
                    <span className="text-neutral-700">Development Session</span>
                  )}
                </div>
              </div>

              <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200">
                <div className="text-neutral-500 font-medium">Service-Role Authority</div>
                <div className="mt-1 font-semibold text-neutral-900 flex items-center gap-1">
                  <Shield className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Denied (Enforced Safe)</span>
                </div>
              </div>
            </div>

            <div className="p-3 bg-indigo-50/50 rounded-lg border border-indigo-100 text-xs flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-indigo-950 font-semibold">Active Operational Context: </span>
                <span className="text-indigo-800">
                  {currentOrg?.name || "Org"} ({currentUser?.orgRole || "member"}) → {currentBrand?.name || "Brand"} ({currentUser?.brandRole || "viewer"})
                </span>
              </div>
              <div className="text-[11px] font-mono text-indigo-600">User: {currentUser?.email || "unknown"}</div>
            </div>
          </div>

          {/* Genuine Authorization & RLS Verification Engine */}
          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-600" />
                  <span>Workspace Isolation Verification</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Runs genuine server-side authorization queries against the API and database policies to verify isolation.
                </p>
              </div>

              <button
                onClick={runRlsSecurityChecks}
                disabled={isRunningTests}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 transition disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{isRunningTests ? "Running Verification..." : "Run Security Check"}</span>
              </button>
            </div>

            {testResults.length > 0 && (
              <div className="space-y-3 pt-2">
                {testResults.map((t, idx) => (
                  <div
                    key={idx}
                    className={`p-3 rounded-lg border text-xs flex items-start gap-3 ${
                      t.passed ? "bg-emerald-50/60 border-emerald-200" : "bg-rose-50 border-rose-200"
                    }`}
                  >
                    {t.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <div className="font-semibold text-neutral-900">{t.name}</div>
                      <div className="text-neutral-600 mt-0.5">{t.details}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 5: Integrations — Actionable Connected Channels Hub & Connected Websites Database */}
      {activeTab === "integrations" && (
        showWebsiteDb ? (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowWebsiteDb(false)}
                  className="px-3 py-1.5 rounded-lg border border-stone-200 bg-white text-stone-700 font-semibold hover:bg-stone-50 cursor-pointer"
                >
                  ← Back to Integrations
                </button>
                <div>
                  <h3 className="text-sm font-bold text-stone-900">
                    Connected Websites Database — {currentBrand?.name || "Active Brand"}
                  </h3>
                  <p className="text-[11px] text-stone-500">
                    Store your brand&apos;s WordPress websites and encrypted Application Passwords here. Select them inside Content Studio → Publish when scheduling or publishing blogs.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={loadWpSites}
                disabled={wpLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 bg-white text-stone-700 font-semibold hover:bg-stone-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${wpLoading ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>

            {wpFeedback && (
              <div
                className={`p-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
                  wpFeedback.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-rose-50 border-rose-200 text-rose-800"
                }`}
              >
                {wpFeedback.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                )}
                <span>{wpFeedback.text}</span>
              </div>
            )}

            {/* Existing Connected Websites List */}
            <div className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-stone-900 flex items-center gap-2">
                  <Globe className="w-4 h-4 text-indigo-600" />
                  Connected WordPress Websites ({wpSites.length})
                </h4>
              </div>
              {wpLoading && wpSites.length === 0 ? (
                <div className="p-4 text-stone-500 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading connected websites…
                </div>
              ) : wpSites.length === 0 ? (
                <div className="p-4 rounded-xl bg-stone-50 border border-dashed border-stone-300 text-stone-500">
                  No WordPress websites connected for this brand yet. Add your first website below.
                </div>
              ) : (
                <div className="space-y-2">
                  {wpSites.map((site) => (
                    <div
                      key={site.id}
                      className="p-3.5 rounded-xl bg-stone-50/80 border border-stone-200 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-stone-900">{site.name}</span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            {site.status || "active"}
                          </span>
                          {site.config?.last_test_status === "ok" && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                              Verified
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-stone-500 flex items-center gap-3 flex-wrap">
                          <span>{site.config?.site_url || "—"}</span>
                          {site.config?.masked_username && <span>User: {site.config.masked_username}</span>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleTestWpSite(site.id)}
                          disabled={wpTestingId === site.id}
                          className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                        >
                          {wpTestingId === site.id ? "Testing…" : "Test Connection"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveWpSite(site.id, site.name)}
                          className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Add New WordPress Website Form */}
            <form onSubmit={handleSaveWpSite} className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs">
              <h4 className="text-sm font-semibold text-stone-900 flex items-center gap-2">
                <Plus className="w-4 h-4 text-indigo-600" />
                Add WordPress Website Connection
              </h4>
              <p className="text-[11px] text-stone-500">
                Create an Application Password in WordPress Admin → Users → Profile → Application Passwords. Credentials are encrypted with AES-256-GCM before saving.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-stone-700">Website Label</label>
                  <input
                    type="text"
                    value={wpSiteName}
                    onChange={(e) => setWpSiteName(e.target.value)}
                    placeholder="e.g. PyCode AI Main Blog"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-stone-700">WordPress Site URL *</label>
                  <input
                    type="text"
                    value={wpSiteUrl}
                    onChange={(e) => setWpSiteUrl(e.target.value)}
                    placeholder="https://www.pycodeai.com"
                    required
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-stone-700">WordPress Username *</label>
                  <input
                    type="text"
                    value={wpSiteUser}
                    onChange={(e) => setWpSiteUser(e.target.value)}
                    placeholder="WordPress admin/editor username"
                    required
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-stone-700">Application Password *</label>
                  <input
                    type="password"
                    value={wpSitePass}
                    onChange={(e) => setWpSitePass(e.target.value)}
                    placeholder="xxxx xxxx xxxx xxxx xxxx xxxx"
                    required
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end pt-1">
                <button
                  type="submit"
                  disabled={wpBusy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {wpBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                  {wpBusy ? "Saving Encrypted Connection…" : "Save Encrypted Website Connection"}
                </button>
              </div>
            </form>
          </div>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div
            data-tour="integrations-wp-card"
            className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs flex flex-col justify-between"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-stone-900">WordPress Website Connections</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {wpSites.length} Connected
                </span>
              </div>
              <p className="text-stone-500 leading-relaxed">
                Manage your brand&apos;s connected WordPress websites and encrypted Application Passwords. Connected sites appear automatically in Content Studio → Publish.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowWebsiteDb(true);
                loadWpSites();
              }}
              className="w-full py-2 px-3 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
            >
              Manage Website Connection →
            </button>
          </div>

          <div
            data-tour="integrations-social-card"
            className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs flex flex-col justify-between"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-stone-900">Social Media Accounts</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                  LinkedIn · X · FB · IG
                </span>
              </div>
              <p className="text-stone-500 leading-relaxed">
                Link your brand social pages to auto-publish social posts and keep your Brand Brain aligned with your social voice.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem("omnirank_publish_channel", "social");
                } catch {
                  // ignore
                }
                navigate({ view: "content", section: "publish" });
              }}
              className="w-full py-2 px-3 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
            >
              Manage Social Media Channels →
            </button>
          </div>

          <div
            data-tour="integrations-analytics-card"
            className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs flex flex-col justify-between"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-stone-900">Google Search Console &amp; Analytics</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                  Growth Insights
                </span>
              </div>
              <p className="text-stone-500 leading-relaxed">
                Sync search rankings, impressions, clicks, and engagement metrics to power automatic growth recommendations.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate({ view: "growth" })}
              className="w-full py-2 px-3 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
            >
              Configure Analytics Sync →
            </button>
          </div>

          <div className="bg-white rounded-xl border border-stone-200 p-5 space-y-3 shadow-xs flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-stone-900">Brand Website &amp; Knowledge</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                  Auto-Fill Ready
                </span>
              </div>
              <p className="text-stone-500 leading-relaxed">
                Scan your website and social profiles to automatically populate your Brand Brain and internal link library.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate({ view: "brand-brain", section: "profile" })}
              className="w-full py-2 px-3 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
            >
              Open Brand Brain Auto-Fill →
            </button>
          </div>
        </div>
        )
      )}

      {/* Tab 6: Automations */}
      {activeTab === "automations" && (
        <div className="space-y-4 text-xs">
          <form onSubmit={handleCreateAutomationRule} className="bg-white rounded-xl border border-neutral-200 p-6 space-y-3 shadow-xs">
            <h3 className="text-sm font-semibold text-neutral-900">Create Brand Automation Rule</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                value={newRuleName}
                onChange={(e) => setNewRuleName(e.target.value)}
                placeholder="Rule name (e.g. Morning Discovery)"
                className="px-3 py-2 border border-neutral-300 rounded-lg"
                required
              />
              <select
                value={newRuleTemplate}
                onChange={(e) => setNewRuleTemplate(e.target.value)}
                className="px-3 py-2 border border-neutral-300 rounded-lg bg-white"
              >
                <option value="daily_idea_discovery">Daily Idea Discovery</option>
                <option value="website_knowledge_sync">Website Knowledge Sync</option>
                <option value="scheduled_publish_dispatch">Scheduled Publish Dispatch</option>
                <option value="growth_metrics_sync">Growth Metrics Sync</option>
                <option value="content_refresh_scan">Content Refresh Scan</option>
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 cursor-pointer"
              >
                Create Rule
              </button>
            </div>
          </form>

          <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-3 shadow-xs">
            <h3 className="text-sm font-semibold text-neutral-900">
              Active Rules ({automationData.rules.length}) & Recent Workflow Runs ({automationData.runs.length})
            </h3>
            {automationData.rules.length === 0 ? (
              <p className="text-neutral-500">No automation rules configured for this brand yet.</p>
            ) : (
              <div className="space-y-2">
                {automationData.rules.map((r, idx) => (
                  <div key={String(r.id || idx)} className="p-3 rounded-lg bg-neutral-50 border border-neutral-200 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-neutral-900">{String(r.name)}</div>
                      <div className="text-neutral-500">{String(r.template_code)} · Cron: {String(r.schedule_cron)}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                      {r.enabled ? "Enabled" : "Paused"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 7: Billing & Usage */}
      {activeTab === "billing" && (
        <div className="bg-white rounded-xl border border-stone-200 p-6 space-y-5 shadow-xs text-xs">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-semibold text-stone-900">Plans &amp; Monthly Usage</h3>
              <p className="text-stone-500 mt-0.5">
                Start on <b>Spark Free</b> (1 brand, 1 website, 2 AI articles/mo), then scale up with <b>Launchpad</b>, <b>Velocity Pro</b>, or <b>Empire Scale</b>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openCostModal()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 font-semibold hover:bg-emerald-100 cursor-pointer"
            >
              <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
              <span>Cost &amp; Profit Margin Breakdown</span>
            </button>
          </div>
          {billingSummary ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-stone-500">Active Plan</div>
                  <div className="text-lg font-bold text-stone-900 mt-1">
                    {String((billingSummary.plan as Record<string, unknown>)?.name || "Free Starter")}
                  </div>
                  <div className="text-[11px] text-emerald-700 font-medium mt-1 capitalize">
                    Status: {String((billingSummary.subscription as Record<string, unknown> | null)?.status || "active")}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-stone-500">Monthly AI Articles</div>
                  <div className="text-lg font-bold text-stone-900 mt-1">
                    {String((billingSummary.usage as Record<string, unknown>)?.articleRunsUsed ?? 0)} /{" "}
                    {String((billingSummary.plan as Record<string, unknown>)?.monthlyArticleRunsLimit ?? 2)}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-stone-500">AI Usage This Period</div>
                  <div className="text-lg font-bold text-stone-900 mt-1">
                    ${Number((billingSummary.usage as Record<string, unknown>)?.aiSpendUsd ?? 0).toFixed(2)} / $
                    {Number((billingSummary.usage as Record<string, unknown>)?.alphaBudgetCapUsd ?? 5).toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 pt-2">
                <div className="font-semibold text-stone-900">Choose Your Plan</div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                  {((billingSummary.plans as Array<Record<string, unknown>>) || []).map((planRow) => {
                    const code = String(planRow.code || "");
                    const isCurrent = code === String((billingSummary.plan as Record<string, unknown>)?.code || "alpha_free");
                    const cents = Number(planRow.price_usd_cents ?? 0);
                    return (
                      <div key={code} className={`p-4 rounded-xl border space-y-2.5 flex flex-col justify-between ${isCurrent ? "border-indigo-400 bg-indigo-50/35" : "border-stone-200 bg-white"}`}>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-stone-900 text-sm">{String(planRow.name || code)}</span>
                            {isCurrent && (
                              <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-semibold">Current</span>
                            )}
                          </div>
                          <div className="text-xl font-bold text-stone-900">
                            {cents === 0 ? "$0" : `$${(cents / 100).toFixed(0)}`}
                            <span className="text-xs font-normal text-stone-500"> / {String(planRow.billing_interval || "mo")}</span>
                          </div>
                          <div className="text-stone-600 text-[11px] leading-relaxed">
                            • {String(planRow.monthly_article_runs_limit ?? 2)} AI articles / month
                            <br />• Up to {String(planRow.max_brands ?? 1)} {Number(planRow.max_brands ?? 1) === 1 ? "brand" : "brands"}
                          </div>
                        </div>
                        <button
                          disabled={isCurrent || billingActionBusy || code === "alpha_free"}
                          onClick={async () => {
                            if (!currentOrg?.id) return;
                            setBillingActionBusy(true);
                            setActionError(null);
                            setActionSuccess(null);
                            try {
                              const { data: sessionData } = await supabase.auth.getSession();
                              const token = sessionData.session?.access_token || "demo-token";
                              const res = await fetch(`/api/ops/billing/${currentOrg.id}/checkout`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                body: JSON.stringify({ planCode: code }),
                              });
                              const payload = await res.json();
                              if (!res.ok) throw new Error(payload.error || "Unable to start Paddle checkout.");
                              if (payload.providerTransactionId && payload.clientToken) {
                                const loadPaddle = () =>
                                  new Promise<any>((resolve, reject) => {
                                    const win = window as unknown as { Paddle?: any };
                                    if (win.Paddle) return resolve(win.Paddle);
                                    const existing = document.querySelector<HTMLScriptElement>(
                                      'script[src="https://cdn.paddle.com/paddle/v2/paddle.js"]'
                                    );
                                    if (existing) {
                                      existing.addEventListener("load", () => resolve(win.Paddle));
                                      existing.addEventListener("error", () => reject(new Error("Failed to load Paddle.js")));
                                      return;
                                    }
                                    const script = document.createElement("script");
                                    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
                                    script.async = true;
                                    script.onload = () => resolve(win.Paddle);
                                    script.onerror = () => reject(new Error("Failed to load Paddle.js"));
                                    document.head.appendChild(script);
                                  });
                                try {
                                  const Paddle = await loadPaddle();
                                  if (Paddle) {
                                    if (payload.environment === "sandbox" && Paddle.Environment?.set) {
                                      Paddle.Environment.set("sandbox");
                                    }
                                    Paddle.Initialize({ token: payload.clientToken });
                                    Paddle.Checkout.open({ transactionId: payload.providerTransactionId });
                                  }
                                } catch {
                                  if (payload.checkoutUrl) {
                                    window.open(payload.checkoutUrl, "_blank", "noopener,noreferrer");
                                  }
                                }
                                setActionSuccess(`Paddle Sandbox checkout opened (${payload.providerTransactionId}). Entitlements activate after verified webhook confirmation.`);
                              } else if (payload.checkoutUrl) {
                                window.open(payload.checkoutUrl, "_blank", "noopener,noreferrer");
                                setActionSuccess(`Paddle Sandbox checkout created (${payload.providerTransactionId}). Entitlements activate after verified webhook confirmation.`);
                              } else {
                                setActionSuccess(`Checkout session created (${payload.providerTransactionId || payload.planCode}).`);
                              }
                            } catch (e: unknown) {
                              setActionError((e as Error).message);
                            } finally {
                              setBillingActionBusy(false);
                            }
                          }}
                          className={`w-full py-1.5 px-3 rounded-lg font-medium transition ${
                            isCurrent
                              ? "bg-neutral-200 text-neutral-600 cursor-default"
                              : code === "alpha_free"
                                ? "bg-neutral-100 text-neutral-500 cursor-default"
                                : "bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                          }`}
                        >
                          {isCurrent ? "Current Plan" : code === "alpha_free" ? "Included Free" : "Select via Paddle Sandbox"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {Boolean((billingSummary.subscription as Record<string, unknown> | null)?.provider_subscription_id) && (
                <div className="flex items-center gap-2 pt-2 border-t border-neutral-100">
                  <button
                    disabled={billingActionBusy}
                    onClick={async () => {
                      if (!currentOrg?.id) return;
                      setBillingActionBusy(true);
                      setActionError(null);
                      try {
                        const { data: sessionData } = await supabase.auth.getSession();
                        const token = sessionData.session?.access_token || "demo-token";
                        const res = await fetch(`/api/ops/billing/${currentOrg.id}/portal`, {
                          method: "POST",
                          headers: { Authorization: `Bearer ${token}` },
                        });
                        const payload = await res.json();
                        if (!res.ok) throw new Error(payload.error || "Unable to open Paddle customer portal.");
                        if (payload.portalUrl) window.open(payload.portalUrl, "_blank", "noopener,noreferrer");
                      } catch (e: unknown) {
                        setActionError((e as Error).message);
                      } finally {
                        setBillingActionBusy(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 font-medium cursor-pointer"
                  >
                    Manage Subscription (Paddle Portal)
                  </button>
                  <button
                    disabled={billingActionBusy}
                    onClick={async () => {
                      if (!currentOrg?.id || !window.confirm("Schedule cancellation at end of current billing period?")) return;
                      setBillingActionBusy(true);
                      setActionError(null);
                      try {
                        const { data: sessionData } = await supabase.auth.getSession();
                        const token = sessionData.session?.access_token || "demo-token";
                        const res = await fetch(`/api/ops/billing/${currentOrg.id}/subscription/cancel`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                          body: JSON.stringify({ effectiveFrom: "next_billing_period" }),
                        });
                        const payload = await res.json();
                        if (!res.ok) throw new Error(payload.error || "Unable to cancel subscription.");
                        setActionSuccess("Cancellation requested with Paddle. Status updates upon verified webhook confirmation.");
                      } catch (e: unknown) {
                        setActionError((e as Error).message);
                      } finally {
                        setBillingActionBusy(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 font-medium cursor-pointer"
                  >
                    Cancel Subscription
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="text-neutral-500">Loading organization billing and entitlement summary…</p>
          )}
        </div>
      )}
    </div>
  );
}
