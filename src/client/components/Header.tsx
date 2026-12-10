import { Bell, ClipboardList, Compass, Fingerprint, LogIn, LogOut, MapPin, ShieldCheck, UserCheck } from 'lucide-react';
import type { UserPublic } from '../../shared/schemas.js';
import type { HealthResponse } from '../api/client.js';

const reclaimLogoUrl = new URL('../assets/reclaim-ai-return-pin.png', import.meta.url).href;

export type ActiveTab = 'dashboard' | 'report' | 'board' | 'matches' | 'admin';

interface HeaderProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  user: UserPublic | null;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
  health: HealthResponse | null;
  unreadCount: number;
  matchCount: number;
  reviewQueueCount: number;
  onOpenNotifications: () => void;
  onOpenAuthModal: () => void;
  onDemoSwitch: (userId: string) => void;
  onLogout: () => void;
}

export function Header(props: HeaderProps) {
  const {
    activeTab,
    onSelectTab,
    user,
    demoUsers,
    demoUsersEnabled,
    health,
    unreadCount,
    matchCount,
    reviewQueueCount,
    onOpenNotifications,
    onOpenAuthModal,
    onDemoSwitch,
    onLogout,
  } = props;

  return (
    <header className="site-header">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <div className="header-inner">
        <button className="brand-home" type="button" aria-label="ReClaim AI home" onClick={() => onSelectTab('dashboard')}>
          <img src={reclaimLogoUrl} width={2172} height={724} alt="" className="brand-logo" />
        </button>

        <div className="header-controls">
          {health?.aiConfigured && (
            <span
              className={`ai-status-pill ${health.aiConfigured ? 'ready' : 'warn'}`}
              title={`Reasoning: ${health.reasoningModel} | Embedding: ${health.embeddingModel} | Storage: ${health.storageMode}`}
            >
              <span className="connection-dot" aria-hidden="true" />
              Matching online
            </span>
          )}

          {demoUsersEnabled && demoUsers.length > 0 && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <span className="sr-only">Switch demo persona</span>
              <select
                aria-label="Switch demo persona"
                className="select"
                style={{ width: 'auto', minWidth: '185px', fontSize: '0.84rem', padding: '0.35rem 0.55rem' }}
                value={user?.id ?? ''}
                onChange={(e) => {
                  if (e.target.value) onDemoSwitch(e.target.value);
                }}
              >
                <option value="">Quick Demo Role...</option>
                {demoUsers.map((du) => (
                  <option key={du.id} value={du.id}>
                    {du.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {user && (
            <button
              type="button"
              className="btn btn-ghost-dark btn-sm"
              onClick={onOpenNotifications}
              aria-label={`Notifications (${unreadCount} unread)`}
            >
              <Bell size={15} aria-hidden="true" />
              <span>Alerts</span>
              {unreadCount > 0 && (
                <span className="badge badge-warn tabular-nums" aria-hidden="true">
                  {unreadCount}
                </span>
              )}
            </button>
          )}

          {user ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <span
                className="ai-status-pill"
                title={user.email}
                style={{ maxWidth: '190px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {user.role === 'steward' ? (
                  <ShieldCheck size={14} aria-hidden="true" />
                ) : (
                  <UserCheck size={14} aria-hidden="true" />
                )}
                {user.name}
              </span>
              <button
                type="button"
                className="btn btn-ghost-dark btn-sm"
                onClick={onLogout}
                aria-label="Sign out"
              >
                <LogOut size={15} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenAuthModal}
            >
              <LogIn size={15} aria-hidden="true" />
              <span>Sign in / Register</span>
            </button>
          )}
        </div>
      </div>

      <nav className="main-nav" aria-label="Primary sections">
        <div className="nav-inner" role="tablist" aria-label="Workspace views">
          <button
            id="tab-dashboard"
            type="button"
            role="tab"
            aria-selected={activeTab === 'dashboard'}
            aria-controls="panel-dashboard"
            className="nav-tab"
            onClick={() => onSelectTab('dashboard')}
          >
            <Compass size={17} aria-hidden="true" /> Dashboard
          </button>
          <button
            id="tab-report"
            type="button"
            role="tab"
            aria-selected={activeTab === 'report'}
            aria-controls="panel-report"
            className="nav-tab"
            onClick={() => onSelectTab('report')}
          >
            <ClipboardList size={17} aria-hidden="true" /> Report Lost / Found
          </button>
          <button
            id="tab-board"
            type="button"
            role="tab"
            aria-selected={activeTab === 'board'}
            aria-controls="panel-board"
            className="nav-tab"
            onClick={() => onSelectTab('board')}
          >
            <MapPin size={17} aria-hidden="true" /> Case Board &amp; Radar
          </button>
          <button
            id="tab-matches"
            type="button"
            role="tab"
            aria-selected={activeTab === 'matches'}
            aria-controls="panel-matches"
            className="nav-tab"
            onClick={() => onSelectTab('matches')}
          >
            <Fingerprint size={17} aria-hidden="true" /> <span>Matches &amp; Recovery</span>
            {matchCount > 0 && (
              <span className="badge badge-info tabular-nums">{matchCount}</span>
            )}
          </button>
          <button
            id="tab-admin"
            type="button"
            role="tab"
            aria-selected={activeTab === 'admin'}
            aria-controls="panel-admin"
            className="nav-tab"
            onClick={() => onSelectTab('admin')}
          >
            <ShieldCheck size={17} aria-hidden="true" /> <span>{user?.role === 'steward' ? 'Admin Review & Audit' : 'Agent Timeline'}</span>
            {user?.role === 'steward' && reviewQueueCount > 0 && (
              <span className="badge badge-warn tabular-nums">{reviewQueueCount}</span>
            )}
          </button>
        </div>
      </nav>
    </header>
  );
}
