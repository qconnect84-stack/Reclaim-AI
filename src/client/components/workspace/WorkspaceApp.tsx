import { useCallback, useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import { CheckCircle2 } from 'lucide-react';
import type {
  AgentDecisionRecord,
  ItemPublicView,
  MatchPublicView,
  NotificationItem,
  UserPublic,
} from '../../../shared/schemas.js';
import type { HealthResponse } from '../../api/client.js';
import { AdminAuditPanel } from '../AdminAuditPanel.js';
import { MatchCasePanel } from '../MatchCasePanel.js';
import { NotificationDrawer } from '../NotificationDrawer.js';
import type { MapSearchCenter } from '../ProximityMap.js';
import { CaseInspectModal } from './CaseInspectModal.js';
import { CaseRadarTab } from './CaseRadarTab.js';
import { ReportWorkspaceTab } from './ReportWorkspaceTab.js';
import { WorkspaceHeader, type WorkspaceTab } from './WorkspaceHeader.js';

const reclaimLogo = new URL('../../assets/reclaim-ai-logo.png', import.meta.url).href;

interface WorkspaceAppProps {
  user: UserPublic;
  health: HealthResponse | null;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
  items: ItemPublicView[];
  matches: MatchPublicView[];
  notifications: NotificationItem[];
  adminQueue: MatchPublicView[];
  decisions: AgentDecisionRecord[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  searchCenter: MapSearchCenter | null;
  searchRadiusKm: number | null;
  onSearchCenterChange: (center: MapSearchCenter | null) => void;
  onSearchRadiusChange: (radiusKm: number | null) => void;
  onRefreshItems: () => void;
  onDemoSwitch: (userId: string) => Promise<void>;
  onLogout: () => Promise<void>;
  onMarkNotificationRead: (id: string) => Promise<void>;
  onRetryDetective: (itemId: string) => Promise<void>;
  onCloseItem: (itemId: string) => Promise<void>;
  onReportCreated: (result: { item: ItemPublicView; matchesCreated: MatchPublicView[] }) => void;
  onClaimSubmitted: (match: MatchPublicView) => void;
  onMatchUpdated: (updated: MatchPublicView) => void;
}

export function WorkspaceApp({
  user,
  health,
  demoUsers,
  demoUsersEnabled,
  items,
  matches,
  notifications,
  adminQueue,
  decisions,
  searchQuery,
  onSearchQueryChange,
  searchCenter,
  searchRadiusKm,
  onSearchCenterChange,
  onSearchRadiusChange,
  onRefreshItems,
  onDemoSwitch,
  onLogout,
  onMarkNotificationRead,
  onRetryDetective,
  onCloseItem,
  onReportCreated,
  onClaimSubmitted,
  onMatchUpdated,
}: WorkspaceAppProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('report');
  const [selectedInspectItem, setSelectedInspectItem] = useState<ItemPublicView | null>(null);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [scrollProgressPct, setScrollProgressPct] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let lenis: Lenis | null = null;
    let rafId = 0;

    if (!prefersReducedMotion) {
      lenis = new Lenis({ duration: 1.05, smoothWheel: true });
      const raf = (time: number) => {
        lenis?.raf(time);
        rafId = window.requestAnimationFrame(raf);
      };
      rafId = window.requestAnimationFrame(raf);
    }

    const onScroll = () => {
      const h = document.documentElement.scrollHeight - window.innerHeight;
      const p = h > 0 ? Math.min(Math.max(window.scrollY / h, 0), 1) : 0;
      setScrollProgressPct(p * 100);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      lenis?.destroy();
    };
  }, []);

  function handleSelectTab(tab: WorkspaceTab) {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const inspectedMatch = selectedInspectItem
    ? matches.find(
        (m) => m.lostItemId === selectedInspectItem.id || m.foundItemId === selectedInspectItem.id,
      ) ?? null
    : null;

  return (
    <>
      <div id="app-shell" className="reclaim-workspace-shell">
      <div
        id="scroll-progress"
        aria-hidden="true"
        style={{ width: `${scrollProgressPct.toFixed(1)}%` }}
      />

      <WorkspaceHeader
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        user={user}
        demoUsers={demoUsers}
        demoUsersEnabled={demoUsersEnabled}
        aiConfigured={health?.aiConfigured ?? false}
        caseCount={items.length}
        matchCount={matches.length}
        unreadCount={unreadCount}
        reviewQueueCount={adminQueue.length}
        onOpenNotifications={() => setNotifDrawerOpen(true)}
        onDemoSwitch={(id) => {
          void onDemoSwitch(id).then(() => {
            const nextUser = demoUsers.find((du) => du.id === id);
            if (nextUser) showToast(`Signed in as ${nextUser.name}.`);
          });
        }}
        onLogout={() => void onLogout()}
      />

      <main
        id="workspace-main"
        className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-7 sm:py-9 space-y-8"
      >
        {activeTab === 'report' && (
          <ReportWorkspaceTab
            user={user}
            demoUsersEnabled={demoUsersEnabled}
            aiConfigured={health?.aiConfigured ?? false}
            signedUploadsEnabled={health?.signedUploadsEnabled ?? false}
            onBrowseReports={() => handleSelectTab('radar')}
            onOpenMatchCase={() => handleSelectTab('matches')}
            onReportCreated={onReportCreated}
            onShowToast={showToast}
          />
        )}

        {activeTab === 'radar' && (
          <CaseRadarTab
            items={items}
            matches={matches}
            searchQuery={searchQuery}
            onSearchQueryChange={onSearchQueryChange}
            searchCenter={searchCenter}
            searchRadiusKm={searchRadiusKm}
            onSearchCenterChange={onSearchCenterChange}
            onSearchRadiusChange={onSearchRadiusChange}
            onRefreshItems={onRefreshItems}
            onInspectItem={setSelectedInspectItem}
          />
        )}

        {activeTab === 'matches' && (
          <div id="view-matches" role="tabpanel" aria-labelledby="tab-matches" className="space-y-6">
            <div>
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-forest-800">
                Ownership Verification
              </p>
              <h1 className="font-serif text-4xl text-forest-950 mt-1">Matches &amp; Recovery</h1>
              <p className="text-xs text-forest-900/75 mt-1">
                Compare candidate overlaps and verify sealed serial tails before releasing an item.
              </p>
            </div>

            {matches.length === 0 ? (
              <div className="bg-white rounded-3xl border border-forest-950/8 p-10 text-center space-y-2 shadow-xs">
                <h2 className="font-serif text-2xl text-forest-950">
                  No active match cases for {user.name}
                </h2>
                <p className="text-xs text-forest-900/75">
                  When the Matching &amp; Detective Agents connect a Lost report with a Found report, your verification case appears here automatically.
                </p>
              </div>
            ) : (
              <div id="matches-list" className="space-y-5">
                {matches.map((match) => (
                  <MatchCasePanel
                    key={match.id}
                    match={match}
                    currentUser={user}
                    onMatchUpdated={onMatchUpdated}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'timeline' && (
          <div id="view-timeline" role="tabpanel" aria-labelledby="tab-timeline" className="space-y-6">
            <div>
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-forest-800">
                Detective Telemetry
              </p>
              <h1 className="font-serif text-4xl text-forest-950 mt-1">Agent Timeline</h1>
            </div>
            <div className="bg-white rounded-3xl border border-forest-950/8 p-6 sm:p-8 shadow-sm">
              <AdminAuditPanel
                user={user}
                reviewQueue={adminQueue}
                decisions={decisions}
                onRequireAuth={() => void onLogout()}
                onMatchUpdated={onMatchUpdated}
              />
            </div>
          </div>
        )}
      </main>

        <footer className="border-t border-forest-950/8 bg-white/70 py-6 px-4 sm:px-6 mt-auto">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
            <img
              src={reclaimLogo}
              width={1024}
              height={341}
              alt="ReClaim AI"
              className="h-7 w-auto object-contain"
            />
            <p className="text-xs text-forest-900/75 text-center sm:text-right">
              Privacy-first geospatial &amp; multimodal item recovery.
            </p>
          </div>
        </footer>
      </div>

      <CaseInspectModal
        item={selectedInspectItem}
        relatedMatch={inspectedMatch}
        user={user}
        onClose={() => setSelectedInspectItem(null)}
        onOpenMatches={() => {
          setSelectedInspectItem(null);
          handleSelectTab('matches');
        }}
        onClaimCreated={(match) => {
          setSelectedInspectItem(null);
          onClaimSubmitted(match);
          handleSelectTab('matches');
        }}
        onRetryDetective={onRetryDetective}
        onCloseItem={onCloseItem}
        onShowToast={showToast}
      />

      <NotificationDrawer
        open={notifDrawerOpen}
        notifications={notifications}
        onClose={() => setNotifDrawerOpen(false)}
        onMarkRead={(id) => void onMarkNotificationRead(id)}
        onOpenMatch={() => handleSelectTab('matches')}
      />

      {toastMessage && (
        <div
          id="toast"
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 bg-forest-950 text-alabaster-50 px-4 py-3 rounded-2xl text-xs border border-gold-300/30 shadow-xl flex items-center gap-2.5 max-w-sm"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
          <span id="toast-message">{toastMessage}</span>
        </div>
      )}
    </>
  );
}
