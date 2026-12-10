import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Search } from 'lucide-react';
import { ITEM_CATEGORIES } from '../shared/constants.js';
import type {
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
  NotificationItem,
  UserPublic,
} from '../shared/schemas.js';
import { api, type HealthResponse } from './api/client.js';
import { AuthModal } from './components/AuthModal.js';
import { Header, type ActiveTab } from './components/Header.js';
import { ItemCard } from './components/ItemCard.js';
import { MatchCasePanel } from './components/MatchCasePanel.js';
import { NotificationDrawer } from './components/NotificationDrawer.js';
import { ProximityMap } from './components/ProximityMap.js';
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
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const [latestReportedItem, setLatestReportedItem] = useState<ItemPublicView | null>(null);
  const [isProcessingReport, setIsProcessingReport] = useState(false);

  const [filterType, setFilterType] = useState<ItemType | ''>('');
  const [filterCategory, setFilterCategory] = useState<ItemCategory | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMapItemId, setSelectedMapItemId] = useState<string | null>(null);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const refreshItems = useCallback(async () => {
    const res = await api.listItems({
      type: filterType || undefined,
      category: filterCategory || undefined,
      q: searchQuery.trim() || undefined,
    });
    setItems(res.items);
  }, [filterType, filterCategory, searchQuery]);

  const refreshUserScopedData = useCallback(async (loggedInUser: UserPublic | null) => {
    if (!loggedInUser) {
      setMatches([]);
      setNotifications([]);
      return;
    }
    const [mRes, nRes] = await Promise.all([api.listMatches(), api.listNotifications()]);
    setMatches(mRes.matches);
    setNotifications(nRes.notifications);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [hRes, meRes] = await Promise.all([api.getHealth(), api.getMe()]);
        setHealth(hRes);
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

  useEventStream(Boolean(user), {
    onNotification: (n: NotificationItem) => {
      setNotifications((prev) => [n, ...prev.filter((x) => x.id !== n.id)]);
    },
    onMatchUpdated: () => {
      if (user) void refreshUserScopedData(user);
    },
    onItemUpdated: () => {
      void refreshItems();
    },
  });

  async function handleDemoSwitch(userId: string) {
    const res = await api.demoLogin(userId);
    setUser(res.user);
    await Promise.all([refreshItems(), refreshUserScopedData(res.user)]);
    setStatusBanner(`Signed in as ${res.user.name}.`);
  }

  async function handleLogout() {
    await api.logout();
    setUser(null);
    setMatches([]);
    setNotifications([]);
    await refreshItems();
  }

  async function handleAuthenticated(nextUser: UserPublic) {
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

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div>
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        user={user}
        demoUsers={demoUsers}
        demoUsersEnabled={demoUsersEnabled}
        health={health}
        unreadCount={unreadCount}
        matchCount={matches.length}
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
                <strong>GEMINI_API_KEY is not configured.</strong> Set <code>GEMINI_API_KEY</code> on the server to enable live multimodal Gemini AI extraction, embeddings, matching, and verification.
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
            <ReportForm
              user={user}
              aiConfigured={health?.aiConfigured ?? false}
              onRequireAuth={() => setAuthModalOpen(true)}
              onProcessingChange={setIsProcessingReport}
              onSubmitted={(result) => {
                setLatestReportedItem(result.item);
                void refreshItems();
                if (user) void refreshUserScopedData(user);
                if (result.matchesCreated.length > 0) {
                  setStatusBanner(
                    `Detective Agent found ${result.matchesCreated.length} potential match(es) for "${result.item.title}"! Switch to Matches & Recovery to verify ownership.`,
                  );
                } else {
                  setStatusBanner(
                    `Report "${result.item.title}" indexed with multimodal Gemini embeddings and queued for autonomous matching.`,
                  );
                }
              }}
            />

            <WorkflowStepper
              trace={latestReportedItem?.workflowTrace ?? null}
              isProcessing={isProcessingReport}
              title={
                latestReportedItem
                  ? `Live Trace: ${latestReportedItem.title}`
                  : '7-Stage Agentic Detective Pipeline'
              }
            />
          </section>
        )}

        {activeTab === 'board' && (
          <section id="panel-board" role="tabpanel" aria-labelledby="tab-board">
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
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <input
                      id="board-search"
                      type="search"
                      className="input"
                      placeholder="Search title, color, brand, location..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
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
                    highlighted={item.id === selectedMapItemId}
                    canClose={Boolean(
                      user && (user.id === item.reporterId || user.role === 'steward'),
                    )}
                    onCloseItem={(id) => void handleCloseItem(id)}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'matches' && (
          <section id="panel-matches" role="tabpanel" aria-labelledby="tab-matches">
            {!user ? (
              <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
                <h3>Sign in to view your matches &amp; verification cases</h3>
                <p className="field-help" style={{ marginBottom: '1rem' }}>
                  Ownership verification questions and 6-digit recovery PINs are strictly scoped to authenticated reporters.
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
                  When the Matching &amp; Ranking Agent connects a Lost report with a Found report, your verification case appears here automatically.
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
      </main>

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
    </div>
  );
}
