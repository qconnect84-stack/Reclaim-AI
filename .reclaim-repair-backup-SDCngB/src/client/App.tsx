import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, ClipboardList, Fingerprint, Headphones, KeyRound, MapPin, RefreshCw, Search, ShieldCheck, WalletCards } from 'lucide-react';
import { ITEM_CATEGORIES } from '../shared/constants.js';
import type {
  AgentDecisionRecord,
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
  NotificationItem,
  UserPublic,
} from '../shared/schemas.js';
import { api, type HealthResponse } from './api/client.js';
import { AdminAuditPanel } from './components/AdminAuditPanel.js';
import { AuthModal } from './components/AuthModal.js';
import { Header, type ActiveTab } from './components/Header.js';
import { ItemCard } from './components/ItemCard.js';
import { MatchCasePanel } from './components/MatchCasePanel.js';
import { NotificationDrawer } from './components/NotificationDrawer.js';
import { ProximityMap, type MapSearchCenter } from './components/ProximityMap.js';
import { ReportForm } from './components/ReportForm.js';
import { WorkflowStepper } from './components/WorkflowStepper.js';
import { useEventStream } from './hooks/useEventStream.js';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('report');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [demoUsers, setDemoUsers] = useState<UserPublic[]>([]);
  const [demoUsersEnabled, setDemoUsersEnabled] = useState(false);

  const [items, setItems] = useState<ItemPublicView[]>([]);
  const [matches, setMatches] = useState<MatchPublicView[]>([]);
  const [adminQueue, setAdminQueue] = useState<MatchPublicView[]>([]);
  const [recentDecisions, setRecentDecisions] = useState<AgentDecisionRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const [latestReportedItem, setLatestReportedItem] = useState<ItemPublicView | null>(null);
  const [isProcessingReport, setIsProcessingReport] = useState(false);

  const [filterType, setFilterType] = useState<ItemType | ''>('');
  const [filterCategory, setFilterCategory] = useState<ItemCategory | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCenter, setSearchCenter] = useState<MapSearchCenter | null>(null);
  const [searchRadiusKm, setSearchRadiusKm] = useState<number | null>(null);
  const [selectedMapItemId, setSelectedMapItemId] = useState<string | null>(null);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | null>(null);

  const refreshItems = useCallback(async () => {
    const res = await api.listItems({
      type: filterType || undefined,
      category: filterCategory || undefined,
      q: searchQuery.trim() || undefined,
      lat: searchCenter && searchRadiusKm !== null ? searchCenter.lat : undefined,
      lng: searchCenter && searchRadiusKm !== null ? searchCenter.lng : undefined,
      radiusKm: searchCenter && searchRadiusKm !== null ? searchRadiusKm : undefined,
    });
    setItems(res.items);
  }, [filterType, filterCategory, searchQuery, searchCenter, searchRadiusKm]);

  const refreshUserScopedData = useCallback(async (loggedInUser: UserPublic | null) => {
    if (!loggedInUser) {
      setMatches([]);
      setAdminQueue([]);
      setRecentDecisions([]);
      setNotifications([]);
      return;
    }

    const requestUserId = loggedInUser.id;
    const [mRes, nRes, auditRes, qRes] = await Promise.all([
      api.listMatches(),
      api.syncNotifications(),
      api.getAuditTimeline(),
      loggedInUser.role === 'steward' ? api.getAdminReviewQueue() : Promise.resolve(null),
    ]);

    // R08: Ignore stale async responses if the signed-in persona changed mid-flight.
    if (activeUserIdRef.current !== requestUserId) {
      return;
    }

    setMatches(mRes.matches);
    setNotifications(nRes.notifications);
    setRecentDecisions(auditRes.decisions);
    setAdminQueue(qRes ? qRes.queue : []);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [hRes, meRes] = await Promise.all([api.getHealth(), api.getMe()]);
        setHealth(hRes);
        activeUserIdRef.current = meRes.user?.id ?? null;
        setUser(meRes.user);
        setDemoUsers(meRes.demoUsers);
        setDemoUsersEnabled(meRes.demoUsersEnabled);
        await refreshUserScopedData(meRes.user);
      } catch {
        setStatusBanner('Unable to reach backend health endpoint.');
      }
    })();
  }, [refreshUserScopedData]);

  useEffect(() => {
    void refreshItems();
  }, [refreshItems]);

  useEventStream(user?.id ?? null, {
    realtimeMode: health?.realtimeMode ?? 'sse',
    onNotification: (n: NotificationItem) => {
      if (!user || n.userId !== user.id) return;
      setNotifications((prev) => [n, ...prev.filter((x) => x.id !== n.id)]);
    },
    onMatchUpdated: () => {
      if (user) void refreshUserScopedData(user);
    },
    onItemUpdated: () => {
      void refreshItems();
    },
    onSync: () => {
      void refreshItems();
      if (user) void refreshUserScopedData(user);
    },
  });

  async function handleDemoSwitch(userId: string) {
    activeUserIdRef.current = userId;
    setMatches([]);
    setAdminQueue([]);
    setRecentDecisions([]);
    setNotifications([]);
    const res = await api.demoLogin(userId);
    activeUserIdRef.current = res.user.id;
    setUser(res.user);
    await Promise.all([refreshItems(), refreshUserScopedData(res.user)]);
    setStatusBanner(`Signed in as ${res.user.name}.`);
  }

  async function handleLogout() {
    activeUserIdRef.current = null;
    await api.logout();
    setUser(null);
    setMatches([]);
    setAdminQueue([]);
    setRecentDecisions([]);
    setNotifications([]);
    if (activeTab === 'admin') setActiveTab('report');
    await refreshItems();
  }

  async function handleAuthenticated(nextUser: UserPublic) {
    activeUserIdRef.current = nextUser.id;
    setMatches([]);
    setAdminQueue([]);
    setRecentDecisions([]);
    setNotifications([]);
    setUser(nextUser);
    await Promise.all([refreshItems(), refreshUserScopedData(nextUser)]);
  }

  async function handleMarkNotificationRead(id: string) {
    await api.markNotificationRead(id);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  }

  async function handleCloseItem(itemId: string) {
    await api.closeItem(itemId);
    await refreshItems();
  }

  async function handleRetryDetective(itemId: string) {
    const res = await api.retryItemDetective(itemId);
    setLatestReportedItem(res.item);
    await Promise.all([refreshItems(), user ? refreshUserScopedData(user) : Promise.resolve()]);
    setStatusBanner(
      res.matchesCreated.length > 0
        ? `Retry succeeded! Detective Agent found ${res.matchesCreated.length} potential match(es) for "${res.item.title}".`
        : `Retry completed: "${res.item.title}" is now indexed and actively scanning.`,
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <>
      <div id="app-shell">
        <Header
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          user={user}
          demoUsers={demoUsers}
          demoUsersEnabled={demoUsersEnabled}
          health={health}
          unreadCount={unreadCount}
          matchCount={matches.length}
          reviewQueueCount={adminQueue.length}
          onOpenNotifications={() => setNotifDrawerOpen(true)}
          onOpenAuthModal={() => setAuthModalOpen(true)}
          onDemoSwitch={(id) => void handleDemoSwitch(id)}
          onLogout={() => void handleLogout()}
        />

      <main id="main-content" className="main-container">
        {health && !health.aiConfigured && (
          <div className="banner-alert warning" role="alert">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
              <AlertTriangle size={18} aria-hidden="true" />
              <span>
                <strong>Report matching is offline.</strong> You can still browse existing reports.
              </span>
            </div>
          </div>
        )}

        {statusBanner && (
          <div className="banner-alert info" role="status" aria-live="polite">
            <span>{statusBanner}</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setStatusBanner(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'report' && (
          <section
            id="panel-report"
            role="tabpanel"
            aria-labelledby="tab-report"
            className="grid-2"
          >
            <div className="recovery-hero">
              <div className="recovery-hero-copy">
                <span className="recovery-kicker"><span /> Lost and found</span>
                <h1>What if lost didn’t mean gone?</h1>
                <p>Report a lost or found item, compare the details, and verify ownership before it changes hands.</p>
                <div className="hero-actions">
                  <a className="hero-link" href="#report-form-heading">Start a report <ArrowRight size={16} aria-hidden="true" /></a>
                  <button type="button" className="hero-link hero-link-outline" onClick={() => setActiveTab('board')}>
                    Browse reports
                  </button>
                </div>
              </div>
              <div className="tracking-scene" aria-hidden="true">
                <div className="tracking-plane"><i/><i/><i/><i className="tracking-pulse" /></div>
                <div className="tracking-beam" />
                <div className="tracking-pin"><div className="tracking-pin-face"><MapPin size={54} strokeWidth={1.55} /></div></div>
                <span className="tracking-chip tracking-chip-keys"><KeyRound size={24} /></span>
                <span className="tracking-chip tracking-chip-audio"><Headphones size={23} /></span>
                <span className="tracking-chip tracking-chip-wallet"><WalletCards size={24} /></span>
                <span className="tracking-point tracking-point-left" /><span className="tracking-point tracking-point-right" />
              </div>
            </div>
            <ReportForm
              showSampleTemplates={demoUsersEnabled}
              user={user}
              aiConfigured={health?.aiConfigured ?? false}
              signedUploadsEnabled={health?.signedUploadsEnabled ?? false}
              onRequireAuth={() => setAuthModalOpen(true)}
              onProcessingChange={setIsProcessingReport}
              onSubmitted={(result) => {
                setLatestReportedItem(result.item);
                void refreshItems();
                if (user) void refreshUserScopedData(user);
                if (result.item.processingStatus !== 'ready') {
                  setStatusBanner(
                    `Report "${result.item.title}" was saved safely, but AI processing encountered a temporary error. Open Browse Reports to click Retry AI Processing.`,
                  );
                } else if (result.matchesCreated.length > 0) {
                  setStatusBanner(
                    `Detective Agent found ${result.matchesCreated.length} potential match(es) for "${result.item.title}"! Switch to Matches & Recovery to inspect disambiguation & verification.`,
                  );
                } else {
                  setStatusBanner(
                    `Report "${result.item.title}" fingerprinted and indexed with multimodal Gemini embeddings.`,
                  );
                }
              }}
            />

            <aside className="report-aside" aria-label="Report help and activity">
              <section className="card recovery-guide" aria-label="How recovery works">
                <h2>How recovery works</h2>
                <ol className="recovery-steps">
                  <li><ClipboardList size={19} aria-hidden="true" /><span><strong>Report an item</strong><small>Add a description and location.</small></span></li>
                  <li><Fingerprint size={19} aria-hidden="true" /><span><strong>Review possible matches</strong><small>Check the details that set items apart.</small></span></li>
                  <li><ShieldCheck size={19} aria-hidden="true" /><span><strong>Verify and collect</strong><small>Confirm ownership before handoff.</small></span></li>
                </ol>
              </section>
              <section className="card report-privacy">
                <ShieldCheck size={22} aria-hidden="true" />
                <h2>Keep proof private</h2>
                <p>Put serial numbers, receipts and hidden markings in the private ownership section. Keep them out of the public description and photo.</p>
              </section>
              {(latestReportedItem || isProcessingReport) && (
                <WorkflowStepper
                  trace={latestReportedItem?.workflowTrace ?? null}
                  isProcessing={isProcessingReport}
                  title={latestReportedItem ? `Report activity: ${latestReportedItem.title}` : 'Report activity'}
                />
              )}
            </aside>
          </section>
        )}

        {activeTab === 'board' && (
          <section id="panel-board" role="tabpanel" aria-labelledby="tab-board">
            <div className="view-heading"><h1>Browse reports</h1><p>Search by item or explore reports near a location.</p></div>
            <div className="card" style={{ marginBottom: '1rem' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.65rem',
                  alignItems: 'end',
                }}
              >
                <div className="field-group" style={{ flex: '1 1 220px' }}>
                  <label htmlFor="board-search" className="field-label">
                    Search reports
                  </label>
                  <input
                    id="board-search"
                    type="search"
                    className="input"
                    placeholder="Try ‘black backpack’ or ‘library’"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>

                <div className="field-group" style={{ minWidth: '140px' }}>
                  <label htmlFor="board-type" className="field-label">
                    Type
                  </label>
                  <select
                    id="board-type"
                    className="select"
                    value={filterType}
                    onChange={(e) => setFilterType(e.target.value as ItemType | '')}
                  >
                    <option value="">All reports</option>
                    <option value="lost">Lost</option>
                    <option value="found">Found</option>
                  </select>
                </div>

                <div className="field-group" style={{ minWidth: '185px' }}>
                  <label htmlFor="board-category" className="field-label">
                    Category
                  </label>
                  <select
                    id="board-category"
                    className="select"
                    value={filterCategory}
                    onChange={(e) => setFilterCategory(e.target.value as ItemCategory | '')}
                  >
                    <option value="">All categories</option>
                    {ITEM_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  className="btn"
                  onClick={() => void refreshItems()}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            <ProximityMap
              items={items}
              selectedItemId={selectedMapItemId}
              onSelectItem={setSelectedMapItemId}
              searchCenter={searchCenter}
              searchRadiusKm={searchRadiusKm}
              onSearchCenterChange={setSearchCenter}
              onSearchRadiusChange={setSearchRadiusKm}
            />

            {items.length === 0 ? (
              <div className="card" style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
                <Search size={28} aria-hidden="true" style={{ color: '#475569' }} />
                <h3 style={{ marginBottom: '0.35rem' }}>No Lost or Found reports yet</h3>
                <p className="field-help">
                  Submit a Lost or Found report in the first tab to launch the ReClaim AI Detective workflow.
                </p>
              </div>
            ) : (
              <div className="grid-cards">
                {items.map((item) => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    currentUser={user}
                    highlighted={item.id === selectedMapItemId}
                    canClose={Boolean(
                      user && (user.id === item.reporterId || user.role === 'steward'),
                    )}
                    onCloseItem={(id) => void handleCloseItem(id)}
                    onRetryDetective={(id) => handleRetryDetective(id)}
                    onClaimCreated={() => {
                      if (user) void refreshUserScopedData(user);
                      void refreshItems();
                      setActiveTab('matches');
                      setStatusBanner('Ownership claim created. Check Matches & Recovery.');
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'matches' && (
          <section id="panel-matches" role="tabpanel" aria-labelledby="tab-matches">
            <div className="view-heading"><h1>Matches &amp; recovery</h1><p>Review possible matches, verify ownership and arrange a handoff.</p></div>
            {!user ? (
              <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
                <h3>Sign in to view your matches &amp; verification cases</h3>
                <p className="field-help" style={{ marginBottom: '1rem' }}>
                  Ownership verification questions and single-use recovery codes are strictly scoped to authenticated reporters.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setAuthModalOpen(true)}
                >
                  Sign in / Choose Demo Role
                </button>
              </div>
            ) : matches.length === 0 ? (
              <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
                <h3>No active match cases for {user.name}</h3>
                <p className="field-help">
                  When the Matching &amp; Detective Agents connect a Lost report with a Found report, your verification case appears here automatically.
                </p>
              </div>
            ) : (
              <div className="form-stack">
                {matches.map((match) => (
                  <MatchCasePanel
                    key={match.id}
                    match={match}
                    currentUser={user}
                    onMatchUpdated={(updated) => {
                      setMatches((prev) =>
                        prev.map((m) => (m.id === updated.id ? updated : m)),
                      );
                      void refreshItems();
                      if (user) void refreshUserScopedData(user);
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'admin' && (
          <section id="panel-admin" role="tabpanel" aria-labelledby="tab-admin">
            <AdminAuditPanel
              user={user}
              reviewQueue={adminQueue}
              decisions={recentDecisions}
              onRequireAuth={() => setAuthModalOpen(true)}
              onMatchUpdated={(updated) => {
                setMatches((prev) =>
                  prev.map((m) => (m.id === updated.id ? updated : m)),
                );
                void refreshItems();
                if (user) void refreshUserScopedData(user);
              }}
            />
          </section>
        )}
      </main>
      </div>

      <AuthModal
        open={authModalOpen}
        demoUsers={demoUsers}
        demoUsersEnabled={demoUsersEnabled}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(u) => void handleAuthenticated(u)}
      />

      <NotificationDrawer
        open={notifDrawerOpen}
        notifications={notifications}
        onClose={() => setNotifDrawerOpen(false)}
        onMarkRead={(id) => void handleMarkNotificationRead(id)}
        onOpenMatch={() => setActiveTab('matches')}
      />
    </>
  );
}
