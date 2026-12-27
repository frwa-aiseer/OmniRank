import { useApp } from "../../context/AppContext.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Header } from "./Header.tsx";
import { HomeView } from "../views/HomeView.tsx";
import { ContentView } from "../views/ContentView.tsx";
import { GrowthView } from "../views/GrowthView.tsx";
import { BrandBrainView } from "../views/BrandBrainView.tsx";
import { SettingsView } from "../views/SettingsView.tsx";
import { AuthView } from "../views/AuthView.tsx";
import { OnboardingWizard } from "../views/OnboardingWizard.tsx";
import { UpgradePlanModal } from "../common/UpgradePlanModal.tsx";
import { CostBreakdownModal } from "../common/CostBreakdownModal.tsx";

export function Shell() {
  const {
    currentView,
    navState,
    navigate,
    loadDemoWorkspace,
    isLiveSupabase,
    isAuthenticated,
    organizations,
    currentOrg,
    currentBrand,
    costModalState,
    closeCostModal,
    upgradeModalInfo,
    closeUpgradeModal,
  } = useApp();

  if (currentView === "auth") {
    return (
      <AuthView
        onSuccess={() => navigate({ view: "content", section: "pipeline" })}
        onExploreDemo={() => loadDemoWorkspace()}
      />
    );
  }

  // First-time authenticated live customer with no organization yet enters resumable Onboarding Wizard
  if (isLiveSupabase && isAuthenticated && organizations.length === 0) {
    return (
      <OnboardingWizard
        onComplete={() => {
          window.location.href = "/content?section=pipeline";
        }}
      />
    );
  }

  const isContentView = currentView === "content" || !["overview", "brand-brain", "growth", "integrations", "team", "billing", "settings"].includes(currentView);

  const renderNonContentView = () => {
    switch (currentView) {
      case "overview":
        return <HomeView />;
      case "brand-brain":
        return <BrandBrainView />;
      case "growth":
        return <GrowthView />;
      case "integrations":
        return <SettingsView initialAdminTab="integrations" />;
      case "team":
        return <SettingsView initialAdminTab="team" />;
      case "billing":
        return <SettingsView initialAdminTab="billing" />;
      case "settings":
        return <SettingsView initialAdminTab="settings" />;
      default:
        return null;
    }
  };

  return (
    <div
      id="omnirank-root"
      className="flex h-screen w-screen overflow-hidden bg-[#fafaf9] font-sans antialiased text-stone-900"
    >
      <Sidebar />
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        <Header />
        {/* Engaging Top Shimmer Bar on every page/tab transition */}
        <div
          key={`shimmer-${currentView}-${navState.section || ""}`}
          className="h-0.5 w-full bg-gradient-to-r from-indigo-500 via-emerald-500 to-sky-500 omni-top-shimmer shrink-0 pointer-events-none"
        />
        <main className="flex-1 overflow-y-auto bg-[#fafaf9] relative">
          {/* Keep ContentView permanently mounted without a changing key so Floating Editor persists across ALL tabs! */}
          <ContentView isBackgroundView={!isContentView} />
          {!isContentView && (
            <div key={currentView} className="h-full omni-page-enter">
              {renderNonContentView()}
            </div>
          )}
        </main>
      </div>

      {/* Global Plan Upgrade Modal (when Spark Free 1-Brand / 1-Website limit is reached) */}
      <UpgradePlanModal
        info={upgradeModalInfo}
        onClose={closeUpgradeModal}
        onGoToBilling={() => navigate({ view: "billing" })}
      />

      {/* Global Direct Cost & Net Profit Margin Breakdown Drawer */}
      <CostBreakdownModal
        isOpen={costModalState.isOpen}
        onClose={closeCostModal}
        organizationId={currentOrg?.id || ""}
        brandId={currentBrand?.id}
        articleId={costModalState.articleId}
        articleTitle={costModalState.articleTitle}
        isLiveSupabase={isLiveSupabase}
      />
    </div>
  );
}
