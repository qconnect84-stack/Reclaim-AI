import {
  Bell,
  Clock,
  FilePlus2,
  LogOut,
  Radar,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { UserPublic } from '../../../shared/schemas.js';

const reclaimLogo = new URL('../../assets/reclaim-ai-logo.png', import.meta.url).href;

export type WorkspaceTab = 'report' | 'radar' | 'matches' | 'timeline';

interface WorkspaceHeaderProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  user: UserPublic;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
  aiConfigured: boolean;
  caseCount: number;
  matchCount: number;
  unreadCount: number;
  reviewQueueCount: number;
  onOpenNotifications: () => void;
  onDemoSwitch: (userId: string) => void;
  onLogout: () => void;
}

export function WorkspaceHeader({
  activeTab,
  onSelectTab,
  user,
  demoUsers,
  demoUsersEnabled,
  aiConfigured,
  caseCount,
  matchCount,
  unreadCount,
  reviewQueueCount,
  onOpenNotifications,
  onDemoSwitch,
  onLogout,
}: WorkspaceHeaderProps) {
  return (
    <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md border-b border-forest-950/8">
      <a href="#workspace-main" className="skip-link">
        Skip to main content
      </a>

      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        {/* Primary Bar */}
        <div className="h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            id="brand-home-btn"
            onClick={() => onSelectTab('report')}
            aria-label="ReClaim AI home"
            className="flex items-center gap-2 group text-left shrink-0"
          >
            <img
              src={reclaimLogo}
              width={1024}
              height={341}
              alt="ReClaim AI"
              className="h-9 sm:h-10 w-auto object-contain transition-transform duration-300 group-hover:scale-[1.02]"
            />
          </button>

          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap justify-end">
            <div className="hidden md:inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200/80 text-xs font-medium text-emerald-800">
              <span className="relative w-2 h-2 rounded-full bg-emerald-500 live-dot" aria-hidden="true" />
              <span>{aiConfigured ? 'Matching online' : 'Matching offline'}</span>
            </div>

            {demoUsersEnabled && demoUsers.length > 0 && (
              <select
                id="demo-role-select"
                aria-label="Switch demo persona"
                value={user.id}
                onChange={(e) => {
                  if (e.target.value) onDemoSwitch(e.target.value);
                }}
                className="bg-alabaster-50 hover:bg-white text-forest-900 text-xs font-medium rounded-full px-3.5 py-1.5 border border-forest-950/15 focus:outline-none focus:border-forest-700 cursor-pointer transition-colors"
              >
                {demoUsers.map((du) => (
                  <option key={du.id} value={du.id}>
                    {du.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={onOpenNotifications}
              aria-label={`Notifications (${unreadCount} unread)`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-alabaster-50 hover:bg-white border border-forest-950/15 text-forest-900 text-xs font-medium transition-colors"
            >
              <Bell className="w-3.5 h-3.5 text-forest-800" aria-hidden="true" />
              <span className="hidden sm:inline">Alerts</span>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-gold-200 text-forest-950 text-[10px] font-mono tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            <span
              className="hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-alabaster-100 border border-forest-950/10 text-xs font-medium text-forest-950"
              title={user.email}
            >
              {user.role === 'steward' ? (
                <ShieldCheck className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
              ) : (
                <UserCheck className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
              )}
              <span>{user.name}</span>
            </span>

            <button
              id="open-auth-btn"
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              className="magnetic-btn inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-1.5 rounded-full bg-forest-900 text-alabaster-50 text-xs font-medium hover:bg-forest-800 transition-colors shadow-sm"
            >
              <LogOut className="w-3.5 h-3.5 text-gold-300" aria-hidden="true" />
              <span id="auth-btn-label">Sign out</span>
            </button>
          </div>
        </div>

        {/* Workspace Tab Bar (Exact 4 Tabs) */}
        <nav
          className="flex items-center gap-1.5 sm:gap-2 py-2.5 overflow-x-auto no-scrollbar border-t border-forest-950/5"
          aria-label="ReClaim AI Workspace"
        >
          <div role="tablist" aria-label="ReClaim AI Workspace Views" className="flex items-center gap-1.5 sm:gap-2">
            <button
              id="tab-report"
              type="button"
              role="tab"
              aria-selected={activeTab === 'report'}
              aria-controls="view-report"
              onClick={() => onSelectTab('report')}
              className={`workspace-tab inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                activeTab === 'report'
                  ? 'bg-emerald-50/90 text-forest-900 border border-forest-900/15 shadow-2xs'
                  : 'text-forest-900/80 hover:text-forest-950 hover:bg-alabaster-100 border border-transparent'
              }`}
            >
              <FilePlus2 className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
              <span>Report Lost / Found</span>
            </button>

            <button
              id="tab-radar"
              type="button"
              role="tab"
              aria-selected={activeTab === 'radar'}
              aria-controls="view-radar"
              onClick={() => onSelectTab('radar')}
              className={`workspace-tab inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                activeTab === 'radar'
                  ? 'bg-emerald-50/90 text-forest-900 border border-forest-900/15 shadow-2xs'
                  : 'text-forest-900/80 hover:text-forest-950 hover:bg-alabaster-100 border border-transparent'
              }`}
            >
              <Radar className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Case Board &amp; Radar</span>
              <span
                id="tab-case-count"
                className="px-1.5 py-0.2 rounded-full bg-forest-900/10 text-[10px] font-mono text-forest-900 tabular-nums"
              >
                {caseCount}
              </span>
            </button>

            <button
              id="tab-matches"
              type="button"
              role="tab"
              aria-selected={activeTab === 'matches'}
              aria-controls="view-matches"
              onClick={() => onSelectTab('matches')}
              className={`workspace-tab inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                activeTab === 'matches'
                  ? 'bg-emerald-50/90 text-forest-900 border border-forest-900/15 shadow-2xs'
                  : 'text-forest-900/80 hover:text-forest-950 hover:bg-alabaster-100 border border-transparent'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Matches &amp; Recovery</span>
              {matchCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-gold-200 text-[10px] font-mono text-forest-950 tabular-nums">
                  {matchCount}
                </span>
              )}
            </button>

            <button
              id="tab-timeline"
              type="button"
              role="tab"
              aria-selected={activeTab === 'timeline'}
              aria-controls="view-timeline"
              onClick={() => onSelectTab('timeline')}
              className={`workspace-tab inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                activeTab === 'timeline'
                  ? 'bg-emerald-50/90 text-forest-900 border border-forest-900/15 shadow-2xs'
                  : 'text-forest-900/80 hover:text-forest-950 hover:bg-alabaster-100 border border-transparent'
              }`}
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {user.role === 'steward' ? 'Agent Timeline & Audit' : 'Agent Timeline'}
              </span>
              {user.role === 'steward' && reviewQueueCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-100 text-[10px] font-mono text-amber-900 tabular-nums">
                  {reviewQueueCount}
                </span>
              )}
            </button>
          </div>
        </nav>
      </div>
    </header>
  );
}
