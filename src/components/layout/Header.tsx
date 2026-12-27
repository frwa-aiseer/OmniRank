import { useState } from "react";
import { ShieldCheck, Shield, AlertTriangle, Database, XCircle, User, Building, Sparkles, ChevronDown, Plus, Globe, LogOut, DollarSign } from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";

export function Header() {
  const {
    organizations,
    currentOrg,
    setCurrentOrg,
    brands,
    currentBrand,
    setCurrentBrand,
    websites,
    currentWebsite,
    currentUser,
    setCurrentView,
    isLiveSupabase,
    rlsState,
    signOut,
    openCostModal,
  } = useApp();

  const [orgDropdownOpen, setOrgDropdownOpen] = useState(false);
  const [brandDropdownOpen, setBrandDropdownOpen] = useState(false);

  const orgBrands = (brands || []).filter((b) => b && currentOrg?.id && b.organizationId === currentOrg.id);

  const getRlsBadge = () => {
    switch (rlsState) {
      case "RLS Verified":
        return {
          Icon: ShieldCheck,
          label: "Workspace Verified",
          className: "bg-emerald-50 text-emerald-700 border-emerald-200/70",
          title: "Workspace security and tenant isolation are verified.",
        };
      case "RLS Configured":
        return {
          Icon: Shield,
          label: "Workspace Secure",
          className: "bg-sky-50 text-sky-700 border-sky-200/70",
          title: "Workspace isolation and security policies are active.",
        };
      case "Database Not Initialized":
        return {
          Icon: Database,
          label: "Setup Pending",
          className: "bg-amber-50 text-amber-700 border-amber-200/70",
          title: "Workspace setup is pending initialization.",
        };
      case "Verification Required":
        return {
          Icon: AlertTriangle,
          label: "Sign In Required",
          className: "bg-orange-50 text-orange-700 border-orange-200/70",
          title: "Sign in to verify workspace security.",
        };
      case "Security Error":
        return {
          Icon: XCircle,
          label: "Connection Issue",
          className: "bg-rose-50 text-rose-700 border-rose-200/70",
          title: "Unable to verify workspace connection.",
        };
      case "Demo Mode":
      default:
        return {
          Icon: Shield,
          label: "Demo Mode",
          className: "bg-purple-50 text-purple-700 border-purple-200/70",
          title: "Running in local demo mode.",
        };
    }
  };

  const badge = getRlsBadge();
  const BadgeIcon = badge.Icon;

  return (
    <header
      id="omnirank-header"
      className="h-14 bg-white border-b border-neutral-200 px-6 flex items-center justify-between shrink-0 relative z-30"
    >
      {/* Left: Active Organization & Brand Switchers */}
      <div className="flex items-center gap-2 text-xs text-neutral-600">
        {/* Organization Switcher */}
        <div className="relative">
          <button
            id="org-switcher-btn"
            onClick={() => {
              setOrgDropdownOpen(!orgDropdownOpen);
              setBrandDropdownOpen(false);
            }}
            className="flex items-center gap-1.5 font-medium text-neutral-800 hover:bg-neutral-100 px-2 py-1 rounded transition"
          >
            <Building className="w-3.5 h-3.5 text-neutral-500" />
            <span id="header-org-name">{currentOrg?.name || "No Organization"}</span>
            <ChevronDown className="w-3 h-3 text-neutral-400" />
          </button>

          {orgDropdownOpen && (
            <div
              id="org-dropdown-menu"
              className="absolute left-0 mt-1 w-56 bg-white border border-neutral-200 rounded-lg shadow-lg py-1 z-50 text-xs"
            >
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                Organizations
              </div>
              {(organizations || []).map((org) => org && (
                <button
                  key={org.id}
                  onClick={() => {
                    setCurrentOrg(org);
                    setOrgDropdownOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-neutral-50 ${
                    org.id === currentOrg?.id ? "font-semibold text-indigo-600 bg-indigo-50/50" : "text-neutral-700"
                  }`}
                >
                  <span className="truncate">{org.name}</span>
                  {org.id === currentOrg?.id && <span className="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded">Active</span>}
                </button>
              ))}
              <div className="border-t border-neutral-100 mt-1 pt-1">
                <button
                  onClick={() => {
                    setCurrentView("settings");
                    setOrgDropdownOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 text-indigo-600 hover:bg-neutral-50 flex items-center gap-1.5 font-medium"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Manage Organizations</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <span className="text-neutral-300">/</span>

        {/* Brand Switcher */}
        <div className="relative">
          <button
            id="brand-switcher-btn"
            onClick={() => {
              setBrandDropdownOpen(!brandDropdownOpen);
              setOrgDropdownOpen(false);
            }}
            className="flex items-center gap-1.5 font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100/70 px-2.5 py-1 rounded border border-indigo-100 transition"
          >
            <Sparkles className="w-3 h-3 text-indigo-500" />
            <span id="header-brand-name">{currentBrand?.name || "No Brand"}</span>
            <ChevronDown className="w-3 h-3 text-indigo-400" />
          </button>

          {brandDropdownOpen && (
            <div
              id="brand-dropdown-menu"
              className="absolute left-0 mt-1 w-56 bg-white border border-neutral-200 rounded-lg shadow-lg py-1 z-50 text-xs"
            >
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                Brands ({currentOrg?.name || "No Organization"})
              </div>
              {(orgBrands || []).map((b) => b && (
                <button
                  key={b.id}
                  onClick={() => {
                    setCurrentBrand(b);
                    setBrandDropdownOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-neutral-50 ${
                    b.id === currentBrand?.id ? "font-semibold text-indigo-600 bg-indigo-50/50" : "text-neutral-700"
                  }`}
                >
                  <span className="truncate">{b.name}</span>
                  {b.id === currentBrand?.id && <span className="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded">Active</span>}
                </button>
              ))}
              <div className="border-t border-neutral-100 mt-1 pt-1">
                <button
                  onClick={() => {
                    setCurrentView("settings");
                    setBrandDropdownOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 text-indigo-600 hover:bg-neutral-50 flex items-center gap-1.5 font-medium"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Manage Brands</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Website pill if present */}
        {currentWebsite && (
          <>
            <span className="text-neutral-300 hidden sm:inline">/</span>
            <div className="hidden sm:flex items-center gap-1 text-[11px] text-neutral-500 bg-neutral-100 px-2 py-0.5 rounded">
              <Globe className="w-3 h-3 text-neutral-400" />
              <span>{currentWebsite.domain}</span>
            </div>
          </>
        )}
      </div>

      {/* Right: Costing Breakdown, User Role & Workspace Badge */}
      <div className="flex items-center gap-2.5">
        <button
          id="header-costing-btn"
          type="button"
          onClick={() => openCostModal()}
          title="View direct AI/API cost per step and subscription net profit margins"
          className="inline-flex items-center gap-1.5 text-xs font-semibold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 px-2.5 py-1 rounded-lg transition cursor-pointer"
        >
          <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
          <span>Costing &amp; Margin</span>
        </button>

        <button
          onClick={() => setCurrentView("settings")}
          title={badge.title}
          className={`flex items-center gap-1.5 text-xs border px-2 py-1 rounded transition hover:opacity-80 cursor-pointer ${badge.className}`}
        >
          <BadgeIcon className="w-3.5 h-3.5" />
          <span className="font-medium hidden sm:inline">{badge.label}</span>
        </button>

        <button
          id="user-profile-btn"
          onClick={() => setCurrentView("settings")}
          className="flex items-center gap-2 pl-3 border-l border-neutral-200 text-xs hover:opacity-80 transition text-left"
        >
          <div className="w-7 h-7 rounded-full bg-indigo-100 border border-indigo-200 flex items-center justify-center text-indigo-700 font-semibold">
            <User className="w-3.5 h-3.5" />
          </div>
          <div className="hidden md:block">
            <div className="font-medium text-neutral-800 leading-tight">{currentUser?.fullName || "User"}</div>
            <div className="text-[10px] text-neutral-500 capitalize">
              {currentUser?.orgRole || "member"} · {currentUser?.brandRole || "viewer"}
            </div>
          </div>
        </button>

        {isLiveSupabase && (
          <button
            id="user-signout-btn"
            onClick={() => signOut()}
            title="Sign Out"
            className="p-1.5 text-neutral-400 hover:text-rose-600 hover:bg-neutral-100 rounded transition"
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
}
