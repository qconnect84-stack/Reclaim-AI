import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Bell,
  Fingerprint,
  Headphones,
  KeyRound,
  MapPin,
  PackageCheck,
  Search,
  WalletCards,
} from 'lucide-react';
import type {
  ItemPublicView,
  MatchPublicView,
  UserPublic,
  WorkflowTraceStep,
} from '../../shared/schemas.js';
import { api } from '../api/client.js';
import { MissingProductOnboarding } from './MissingProductOnboarding.js';
import { WorkflowStepper } from './WorkflowStepper.js';

interface DashboardViewProps {
  user: UserPublic;
  items: ItemPublicView[];
  matches: MatchPublicView[];
  unreadCount: number;
  aiConfigured: boolean;
  signedUploadsEnabled: boolean;
  latestReportedItem: ItemPublicView | null;
  isProcessingReport: boolean;
  onProcessingChange: (processing: boolean) => void;
  onReportFoundItem: () => void;
  onOpenBoardWithQuery: (query?: string) => void;
  onOpenMatches: () => void;
  onOpenNotifications: () => void;
  onOnboardingCompleted: (result: {
    item: ItemPublicView;
    matchesCreated: MatchPublicView[];
  }) => void;
}

export function DashboardView({
  user,
  items,
  matches,
  unreadCount,
  aiConfigured,
  signedUploadsEnabled,
  latestReportedItem,
  isProcessingReport,
  onProcessingChange,
  onReportFoundItem,
  onOpenBoardWithQuery,
  onOpenMatches,
  onOpenNotifications,
  onOnboardingCompleted,
}: DashboardViewProps) {
  const [queryInput, setQueryInput] = useState('');
  const [queryError, setQueryError] = useState<string | null>(null);
  const [activeOnboardingQuery, setActiveOnboardingQuery] = useState<string | null>(null);
  const [matchedFoundItems, setMatchedFoundItems] = useState<ItemPublicView[]>([]);
  const [searchingMatches, setSearchingMatches] = useState(false);

  const foundItems = items.filter((item) => item.type === 'found' && item.status !== 'closed');
  const firstName = user.name.trim().split(/\s+/)[0] || user.name;
  const trace: WorkflowTraceStep[] | null = latestReportedItem?.workflowTrace ?? null;

  async function handleQuerySubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = queryInput.trim();
    if (trimmed.length < 2) {
      setQueryError('Enter at least 2 characters describing your missing product.');
      return;
    }

    setQueryError(null);
    setActiveOnboardingQuery(trimmed);
    setSearchingMatches(true);
    try {
      const res = await api.listItems({ type: 'found', q: trimmed });
      setMatchedFoundItems(res.items);
    } catch {
      setMatchedFoundItems([]);
    } finally {
      setSearchingMatches(false);
    }
  }

  return (
    <section
      id="panel-dashboard"
      role="tabpanel"
      aria-labelledby="tab-dashboard"
      className="dashboard-stack"
    >
      <div className="recovery-hero dashboard-hero">
        <div className="recovery-hero-copy">
          <span className="recovery-kicker">
            <span /> Signed in as {user.name}
          </span>
          <h1>Welcome back, {firstName}. What went missing?</h1>
          <p>
            Enter a product name, model, or detail below to check turned-in items and launch guided Missing Product Onboarding.
          </p>

          <form
            className="dashboard-query-card"
            onSubmit={(e) => void handleQuerySubmit(e)}
            noValidate
          >
            <label htmlFor="dashboard-missing-query" className="field-label">
              Search or describe your missing product
            </label>
            <div className="dashboard-query-row">
              <input
                id="dashboard-missing-query"
                type="search"
                className="input"
                value={queryInput}
                onChange={(e) => {
                  setQueryInput(e.target.value);
                  if (queryError) setQueryError(null);
                }}
                placeholder="e.g. Sony WH-1000XM5 Headphones, leather wallet, silver keys..."
              />
              <button type="submit" className="btn btn-primary dashboard-query-submit">
                <Search size={16} aria-hidden="true" />
                <span>Search &amp; Start Onboarding</span>
              </button>
            </div>
            {queryError && (
              <p className="dashboard-query-error" role="alert">
                {queryError}
              </p>
            )}
          </form>

          <div className="hero-actions">
            <button
              type="button"
              className="hero-link"
              onClick={onReportFoundItem}
            >
              <PackageCheck size={16} aria-hidden="true" />
              <span>I found someone&apos;s item</span>
            </button>
            <button
              type="button"
              className="hero-link hero-link-outline"
              onClick={() => onOpenBoardWithQuery()}
            >
              <MapPin size={16} aria-hidden="true" />
              <span>Browse Case Board</span>
            </button>
          </div>
        </div>

        <div className="tracking-scene" aria-hidden="true">
          <div className="tracking-plane"><i /><i /><i /><i className="tracking-pulse" /></div>
          <div className="tracking-beam" />
          <div className="tracking-pin"><div className="tracking-pin-face"><MapPin size={54} strokeWidth={1.55} /></div></div>
          <span className="tracking-chip tracking-chip-keys"><KeyRound size={24} /></span>
          <span className="tracking-chip tracking-chip-audio"><Headphones size={23} /></span>
          <span className="tracking-chip tracking-chip-wallet"><WalletCards size={24} /></span>
          <span className="tracking-point tracking-point-left" /><span className="tracking-point tracking-point-right" />
        </div>
      </div>

      <div className="dashboard-metrics" aria-label="Workspace overview metrics">
        <div className="card dashboard-metric-card">
          <span className="dashboard-metric-label">
            <MapPin size={16} aria-hidden="true" /> Public Reports
          </span>
          <strong className="dashboard-metric-value tabular-nums">{items.length}</strong>
          <button type="button" className="btn btn-sm" onClick={() => onOpenBoardWithQuery()}>
            <span>Open Case Board</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="card dashboard-metric-card">
          <span className="dashboard-metric-label">
            <Fingerprint size={16} aria-hidden="true" /> Active Match Cases
          </span>
          <strong className="dashboard-metric-value tabular-nums">{matches.length}</strong>
          <button type="button" className="btn btn-sm" onClick={onOpenMatches}>
            <span>View Matches</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="card dashboard-metric-card">
          <span className="dashboard-metric-label">
            <Bell size={16} aria-hidden="true" /> Unread Alerts
          </span>
          <strong className="dashboard-metric-value tabular-nums">{unreadCount}</strong>
          <button type="button" className="btn btn-sm" onClick={onOpenNotifications}>
            <span>Open Alerts</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {activeOnboardingQuery !== null ? (
        <MissingProductOnboarding
          initialQuery={activeOnboardingQuery}
          matchedFoundItems={matchedFoundItems}
          searchingMatches={searchingMatches}
          user={user}
          aiConfigured={aiConfigured}
          signedUploadsEnabled={signedUploadsEnabled}
          onInspectMatchesOnBoard={(q) => onOpenBoardWithQuery(q)}
          onCancel={() => {
            setActiveOnboardingQuery(null);
            setMatchedFoundItems([]);
          }}
          onProcessingChange={onProcessingChange}
          onCompleted={(result) => {
            setActiveOnboardingQuery(null);
            setMatchedFoundItems([]);
            setQueryInput('');
            onOnboardingCompleted(result);
          }}
        />
      ) : (
        <div className="grid-2 dashboard-lower-grid">
          <section className="card" aria-labelledby="recent-found-heading">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
              <div>
                <h2 id="recent-found-heading" style={{ margin: 0, fontSize: '1.15rem' }}>
                  Recently Turned-In Items
                </h2>
                <p className="field-help" style={{ margin: '0.15rem 0 0' }}>
                  Submit a missing product query above to check these &amp; launch onboarding.
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => onOpenBoardWithQuery()}>
                <span>View All</span>
              </button>
            </div>

            {foundItems.length === 0 ? (
              <p className="field-help">
                No active found items yet. Submit your missing product query above so our Detective Agent monitors incoming reports automatically.
              </p>
            ) : (
              <ul className="onboarding-found-list">
                {foundItems.slice(0, 4).map((found) => (
                  <li key={found.id} className="onboarding-found-item">
                    <div>
                      <strong>{found.title}</strong>
                      <span className="field-help" style={{ display: 'block' }}>
                        {found.location.placeName}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onOpenBoardWithQuery(found.title)}
                    >
                      Check
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div>
            {(latestReportedItem || isProcessingReport) ? (
              <WorkflowStepper
                trace={trace}
                isProcessing={isProcessingReport}
                title={
                  latestReportedItem
                    ? `Latest Onboarding Trace: ${latestReportedItem.title}`
                    : 'Onboarding Agent Activity'
                }
              />
            ) : (
              <section className="card report-privacy" aria-label="How missing product onboarding works">
                <h2 style={{ marginTop: 0 }}>How Query Onboarding Works</h2>
                <ol className="recovery-steps">
                  <li>
                    <Search size={18} aria-hidden="true" />
                    <span>
                      <strong>1. Submit your product query</strong>
                      <small>Instantly scans turned-in found reports nearby.</small>
                    </span>
                  </li>
                  <li>
                    <Fingerprint size={18} aria-hidden="true" />
                    <span>
                      <strong>2. Guided details &amp; private proof</strong>
                      <small>Keep serials and proof clues hidden from public view.</small>
                    </span>
                  </li>
                  <li>
                    <MapPin size={18} aria-hidden="true" />
                    <span>
                      <strong>3. Pin location &amp; start AI matching</strong>
                      <small>Our 6-agent pipeline matches and protects recovery.</small>
                    </span>
                  </li>
                </ol>
              </section>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
