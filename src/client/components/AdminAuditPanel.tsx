import { History, ShieldCheck } from 'lucide-react';
import type { AgentDecisionRecord, MatchPublicView, UserPublic } from '../../shared/schemas.js';
import { MatchCasePanel } from './MatchCasePanel.js';

interface AdminAuditPanelProps {
  user: UserPublic | null;
  reviewQueue: MatchPublicView[];
  decisions: AgentDecisionRecord[];
  onRequireAuth: () => void;
  onMatchUpdated: (updated: MatchPublicView) => void;
}

export function AdminAuditPanel({
  user,
  reviewQueue,
  decisions,
  onRequireAuth,
  onMatchUpdated,
}: AdminAuditPanelProps) {
  if (!user) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
        <h3>Sign in to view the Agent Activity Timeline</h3>
        <p className="field-help" style={{ marginBottom: '1rem' }}>
          Auditable agent decisions and human-in-the-loop steward reviews require authentication.
        </p>
        <button type="button" className="btn btn-primary" onClick={onRequireAuth}>
          Sign in / Choose Demo Role
        </button>
      </div>
    );
  }

  return (
    <div className="form-stack">
      {user.role === 'steward' && (
        <section aria-labelledby="admin-queue-heading">
          <div className="card" style={{ marginBottom: '1rem' }}>
            <h2
              id="admin-queue-heading"
              style={{ margin: 0, fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}
            >
              <ShieldCheck size={18} aria-hidden="true" />
              <span>Human-in-the-Loop Steward Review Queue ({reviewQueue.length})</span>
            </h2>
            <p className="field-help" style={{ marginTop: '0.25rem' }}>
              Unresolved claims, competing identical-item matches, multiple-claimant conflicts, and fraud alerts routed here before recovery approval.
            </p>
          </div>

          {reviewQueue.length === 0 ? (
            <div className="card">
              <p className="field-help">No unresolved conflicts or manual review cases right now.</p>
            </div>
          ) : (
            <div className="form-stack">
              {reviewQueue.map((m) => (
                <MatchCasePanel
                  key={`admin-${m.id}`}
                  match={m}
                  currentUser={user}
                  onMatchUpdated={onMatchUpdated}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <section className="card" aria-labelledby="audit-timeline-heading">
        <h2
          id="audit-timeline-heading"
          style={{ margin: '0 0 0.75rem', fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}
        >
          <History size={18} aria-hidden="true" />
          <span>Auditable Agent Activity Timeline</span>
        </h2>

        {decisions.length === 0 ? (
          <p className="field-help">No agent decisions recorded yet for your account.</p>
        ) : (
          <ul
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '0.55rem',
            }}
          >
            {decisions.map((d) => (
              <li
                key={d.id}
                style={{
                  padding: '0.7rem 0.85rem',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
                  <strong>
                    {d.agentName} · {d.action}
                  </strong>
                  <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                    <span
                      className={`badge ${
                        d.outcome === 'blocked' || d.outcome === 'rejected'
                          ? 'badge-lost'
                          : d.outcome === 'escalated' || d.outcome === 'flagged'
                            ? 'badge-warn'
                            : 'badge-found'
                      }`}
                    >
                      {d.outcome}
                    </span>
                    <span className="field-help tabular-nums">
                      {new Date(d.createdAt).toLocaleString()}
                    </span>
                  </div>
                </div>
                <p style={{ margin: '0.3rem 0 0', fontSize: '0.86rem', color: '#334155' }}>
                  {d.reasoning}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
