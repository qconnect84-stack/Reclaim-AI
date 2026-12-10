import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentDecisionRecord,
  ItemPublicView,
  MatchPublicView,
  NotificationItem,
  UserPublic,
} from '../shared/schemas.js';
import { api, type HealthResponse } from './api/client.js';
import { AuthModal } from './components/AuthModal.js';
import type { MapSearchCenter } from './components/ProximityMap.js';
import { WorkspaceApp } from './components/workspace/WorkspaceApp.js';
import { useEventStream } from './hooks/useEventStream.js';

const reclaimLogo = new URL('./assets/reclaim-ai-logo.png', import.meta.url).href;

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [demoUsers, setDemoUsers] = useState<UserPublic[]>([]);
  const [demoUsersEnabled, setDemoUsersEnabled] = useState(false);
  const [googleLoginEnabled, setGoogleLoginEnabled] = useState(false);
  const [supabaseLoginEnabled, setSupabaseLoginEnabled] = useState(false);
  const [supabaseProviders, setSupabaseProviders] = useState<Array<'google' | 'github'>>([]);
  const [googleLoginMessage, setGoogleLoginMessage] = useState<string | null>(null);

  const [items, setItems] = useState<ItemPublicView[]>([]);
  const [matches, setMatches] = useState<MatchPublicView[]>([]);
  const [adminQueue, setAdminQueue] = useState<MatchPublicView[]>([]);
  const [recentDecisions, setRecentDecisions] = useState<AgentDecisionRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchCenter, setSearchCenter] = useState<MapSearchCenter | null>(null);
  const [searchRadiusKm, setSearchRadiusKm] = useState<number | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | null>(null);

  const refreshItems = useCallback(async () => {
    const res = await api.listItems({
      q: searchQuery.trim() || undefined,
      lat: searchCenter && searchRadiusKm !== null ? searchCenter.lat : undefined,
      lng: searchCenter && searchRadiusKm !== null ? searchCenter.lng : undefined,
      radiusKm: searchCenter && searchRadiusKm !== null ? searchRadiusKm : undefined,
    });
    setItems(res.items);
  }, [searchQuery, searchCenter, searchRadiusKm]);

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
    const url = new URL(window.location.href);
    const googleStatus = url.searchParams.get('google_login');
    const supabaseStatus = url.searchParams.get('supabase_login');
    const buildMessages = (label: string) =>
      new Map([
        ['cancelled', `${label} sign-in was cancelled.`],
        ['unavailable', `${label} sign-in is unavailable. You can sign in with email.`],
        ['retry', `${label} sign-in couldn’t be completed. Please try again.`],
        ['existing_account', 'This email already has an account. Sign in with your existing method.'],
      ]);
    const activeStatus = googleStatus || supabaseStatus;
    if (activeStatus) {
      const label = supabaseStatus ? 'Supabase OAuth' : 'Google';
      const message = buildMessages(label).get(activeStatus);
      if (message) {
        setGoogleLoginMessage(message);
      }
      url.searchParams.delete('google_login');
      url.searchParams.delete('supabase_login');
      window.history.replaceState(window.history.state, '', url);
    }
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
        setGoogleLoginEnabled(Boolean(meRes.googleLoginEnabled));
        setSupabaseLoginEnabled(Boolean(meRes.supabaseLoginEnabled));
        setSupabaseProviders(meRes.supabaseProviders ?? []);
        await refreshUserScopedData(meRes.user);
      } catch {
        setStatusBanner('Unable to reach backend health endpoint.');
      } finally {
        setAuthChecked(true);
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
  }

  async function handleLogout() {
    activeUserIdRef.current = null;
    await api.logout();
    setUser(null);
    setMatches([]);
    setAdminQueue([]);
    setRecentDecisions([]);
    setNotifications([]);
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
    await api.retryItemDetective(itemId);
    await Promise.all([refreshItems(), user ? refreshUserScopedData(user) : Promise.resolve()]);
  }

  if (!authChecked) {
    return (
      <main id="main-content" className="auth-loading-shell">
        <div className="auth-loading-card" role="status" aria-live="polite">
          <img src={reclaimLogo} width={1024} height={341} alt="ReClaim AI" style={{ height: '42px', width: 'auto' }} />
          <p style={{ margin: 0, color: '#334155' }}>Loading workspace session...</p>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <AuthModal
        googleLoginEnabled={googleLoginEnabled}
        supabaseLoginEnabled={supabaseLoginEnabled}
        supabaseProviders={supabaseProviders}
        googleLoginMessage={googleLoginMessage ?? statusBanner}
        open
        standalone
        demoUsers={demoUsers}
        demoUsersEnabled={demoUsersEnabled}
        onClose={() => {
          setGoogleLoginMessage(null);
        }}
        onAuthenticated={(u) => void handleAuthenticated(u)}
      />
    );
  }

  return (
    <WorkspaceApp
      user={user}
      health={health}
      demoUsers={demoUsers}
      demoUsersEnabled={demoUsersEnabled}
      items={items}
      matches={matches}
      notifications={notifications}
      adminQueue={adminQueue}
      decisions={recentDecisions}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      searchCenter={searchCenter}
      searchRadiusKm={searchRadiusKm}
      onSearchCenterChange={setSearchCenter}
      onSearchRadiusChange={setSearchRadiusKm}
      onRefreshItems={() => void refreshItems()}
      onDemoSwitch={handleDemoSwitch}
      onLogout={handleLogout}
      onMarkNotificationRead={handleMarkNotificationRead}
      onRetryDetective={handleRetryDetective}
      onCloseItem={handleCloseItem}
      onReportCreated={() => {
        void refreshItems();
        if (user) void refreshUserScopedData(user);
      }}
      onClaimSubmitted={(createdMatch) => {
        setMatches((prev) => [createdMatch, ...prev.filter((m) => m.id !== createdMatch.id)]);
        void refreshItems();
        if (user) void refreshUserScopedData(user);
      }}
      onMatchUpdated={(updated) => {
        setMatches((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        void refreshItems();
        if (user) void refreshUserScopedData(user);
      }}
    />
  );
}
