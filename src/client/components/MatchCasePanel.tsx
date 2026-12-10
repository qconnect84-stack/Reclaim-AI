import { useState, type FormEvent } from 'react';
import { CheckCircle2, KeyRound, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import type { ClaimantAnswerItem, MatchPublicView, UserPublic } from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';

interface MatchCasePanelProps {
  match: MatchPublicView;
  currentUser: UserPublic;
  onMatchUpdated: (updated: MatchPublicView) => void;
}

function pct(val: number): string {
  return `${Math.round(val * 100)}%`;
}

export function MatchCasePanel({
  match,
  currentUser,
  onMatchUpdated,
}: MatchCasePanelProps) {
  const isClaimant = currentUser.id === match.lostItem.reporterId;
  const isFinder = currentUser.id === match.foundItem.reporterId;
  const isSteward = currentUser.role === 'steward';

  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const q of match.verificationQuestions) {
      const prev = match.claimantAnswers.find((a) => a.questionId === q.id);
      initial[q.id] = prev?.answer ?? '';
    }
    return initial;
  });
  const [meetupInput, setMeetupInput] = useState(
    match.safeMeetupSuggestion || `Security Desk near ${match.foundItem.location.placeName}`,
  );
  const [pinInput, setPinInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmitAnswers(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload: ClaimantAnswerItem[] = match.verificationQuestions.map((q) => ({
      questionId: q.id,
      answer: (answers[q.id] ?? '').trim(),
    }));

    if (payload.some((a) => a.answer.length === 0)) {
      setError('Please answer every verification question before submitting.');
      return;
    }

    setBusy(true);
    try {
      const res = await api.submitVerification(match.id, payload);
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to evaluate verification.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReview(approve: boolean) {
    setError(null);
    setBusy(true);
    try {
      const res = await api.reviewMatch(match.id, {
        approve,
        safeMeetupSuggestion: meetupInput.trim() || undefined,
      });
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review update failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteRecovery(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.completeRecovery(match.id, {
        pin: pinInput.trim(),
      });
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Recovery PIN check failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card" aria-labelledby={`match-title-${match.id}`}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '0.85rem',
        }}
      >
        <div>
          <h3 id={`match-title-${match.id}`} style={{ margin: 0, fontSize: '1.1rem' }}>
            Case Match: {match.lostItem.title} ↔ {match.foundItem.title}
          </h3>
          <p className="field-help">
            Lost by {match.lostItem.reporterName} · Found by {match.foundItem.reporterName}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
          <span className="badge badge-info tabular-nums">
            Match {pct(match.scores.overall)}
          </span>
          <span
            className={`badge ${
              match.status === 'recovered' || match.status === 'verification_passed' || match.status === 'approved_for_recovery'
                ? 'badge-found'
                : match.status === 'verification_failed' || match.status === 'dismissed'
                  ? 'badge-lost'
                  : 'badge-warn'
            }`}
          >
            {match.status.replace(/_/g, ' ')}
          </span>
        </div>
      </div>

      {error && (
        <div className="banner-alert error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {/* Side-by-side item summaries */}
      <div className="form-row-2" style={{ marginBottom: '1rem' }}>
        <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #fca5a5', background: '#fef2f2' }}>
          <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#991b1b', marginBottom: '0.35rem' }}>
            LOST REPORT · {match.lostItem.location.placeName}
          </div>
          {match.lostItem.imageUrl && (
            <img
              src={match.lostItem.imageUrl}
              alt={`Lost item: ${match.lostItem.title}`}
              className="item-thumb"
              style={{ height: '120px', marginBottom: '0.45rem' }}
            />
          )}
          <p style={{ margin: 0, fontSize: '0.86rem' }}>{match.lostItem.description}</p>
        </div>

        <div style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #6ee7b7', background: '#ecfdf5' }}>
          <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#065f46', marginBottom: '0.35rem' }}>
            FOUND REPORT · {match.foundItem.location.placeName}
          </div>
          {match.foundItem.imageUrl && (
            <img
              src={match.foundItem.imageUrl}
              alt={`Found item: ${match.foundItem.title}`}
              className="item-thumb"
              style={{ height: '120px', marginBottom: '0.45rem' }}
            />
          )}
          <p style={{ margin: 0, fontSize: '0.86rem' }}>{match.foundItem.description}</p>
        </div>
      </div>

      {/* 4-signal Score Breakdown */}
      <div className="score-grid" style={{ marginBottom: '0.9rem' }}>
        <div className="score-tile">
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>Visual Match (35%)</div>
          <div className="tabular-nums" style={{ fontSize: '1.1rem', fontWeight: 800 }}>
            {pct(match.scores.visualSimilarity)}
          </div>
          <div className="score-bar-track">
            <div className="score-bar-fill" style={{ width: pct(match.scores.visualSimilarity) }} />
          </div>
        </div>

        <div className="score-tile">
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>Semantic / Embed (30%)</div>
          <div className="tabular-nums" style={{ fontSize: '1.1rem', fontWeight: 800 }}>
            {pct(match.scores.semanticSimilarity)}
          </div>
          <div className="field-help tabular-nums">Cosine {match.scores.embeddingCosine.toFixed(2)}</div>
        </div>

        <div className="score-tile">
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>Location (20%)</div>
          <div className="tabular-nums" style={{ fontSize: '1.1rem', fontWeight: 800 }}>
            {pct(match.scores.locationScore)}
          </div>
          <div className="field-help tabular-nums">{match.scores.distanceKm.toFixed(2)} km apart</div>
        </div>

        <div className="score-tile">
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>Timestamp (15%)</div>
          <div className="tabular-nums" style={{ fontSize: '1.1rem', fontWeight: 800 }}>
            {pct(match.scores.temporalScore)}
          </div>
          <div className="field-help tabular-nums">
            Δ {match.scores.timeDeltaHours >= 0 ? '+' : ''}{match.scores.timeDeltaHours}h{' '}
            {match.scores.temporalDirectionValid ? '(plausible)' : '(early)'}
          </div>
        </div>
      </div>

      <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#f8fafc', border: '1px solid #cbd5e1', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '0.88rem' }}>Detective Agent Rationale:</strong>
        <p style={{ margin: '0.25rem 0 0.45rem', fontSize: '0.88rem', color: '#334155' }}>
          {match.detectiveReasoning}
        </p>
        {match.sharedTraits.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
            {match.sharedTraits.map((trait) => (
              <span key={trait} className="badge badge-found">
                ✓ {trait}
              </span>
            ))}
          </div>
        )}
        {match.discrepancies.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.35rem' }}>
            {match.discrepancies.map((d) => (
              <span key={d} className="badge badge-warn">
                ! {d}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Stage 5: Private Ownership Verification Questions */}
      <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '0.9rem', marginBottom: '0.9rem' }}>
        <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.98rem' }}>
          Private Ownership Verification Challenge
        </h4>

        {isClaimant &&
        (match.status === 'verification_pending' ||
          match.status === 'verification_failed' ||
          match.status === 'verification_passed') ? (
          <form className="form-stack" onSubmit={(e) => void handleSubmitAnswers(e)}>
            {match.verificationQuestions.map((q, idx) => (
              <div key={q.id} className="field-group">
                <label htmlFor={`vq-${match.id}-${q.id}`} className="field-label">
                  Q{idx + 1}. {q.prompt}
                </label>
                {q.hint && <p className="field-help">Hint: {q.hint}</p>}
                <input
                  id={`vq-${match.id}-${q.id}`}
                  type="text"
                  className="input"
                  required
                  value={answers[q.id] ?? ''}
                  onChange={(e) =>
                    setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                  }
                  placeholder="Enter your answer from personal knowledge of the item..."
                />
              </div>
            ))}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <ShieldCheck size={16} aria-hidden="true" />
              <span>{busy ? 'Evaluating Answers...' : 'Submit Ownership Verification'}</span>
            </button>
          </form>
        ) : (
          <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.88rem' }}>
            {match.verificationQuestions.map((q) => {
              const ans = match.claimantAnswers.find((a) => a.questionId === q.id);
              return (
                <li key={q.id} style={{ marginBottom: '0.45rem' }}>
                  <strong>{q.prompt}</strong>
                  <div style={{ color: '#334155' }}>
                    Claimant answer: {ans ? ans.answer : <em>Awaiting claimant response</em>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* AI Verification Evaluation Score */}
      {match.verificationEvaluation && (
        <div
          className={`banner-alert ${match.verificationEvaluation.passed ? 'info' : 'warning'}`}
          style={{ marginBottom: '0.9rem', flexDirection: 'column', gap: '0.4rem' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700 }}>
            {match.verificationEvaluation.passed ? (
              <CheckCircle2 size={18} aria-hidden="true" />
            ) : (
              <ShieldAlert size={18} aria-hidden="true" />
            )}
            <span className="tabular-nums">
              AI Verification Judge: {pct(match.verificationEvaluation.overallScore)} (
              {match.verificationEvaluation.confidence} confidence)
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '0.88rem' }}>
            {match.verificationEvaluation.summaryRationale}
          </p>
        </div>
      )}

      {/* Stage 7a: Finder / Steward Ownership Review */}
      {(isFinder || isSteward) &&
        match.claimantAnswers.length > 0 &&
        match.status !== 'approved_for_recovery' &&
        match.status !== 'recovered' &&
        match.status !== 'dismissed' && (
          <div
            style={{
              padding: '0.85rem',
              borderRadius: '10px',
              background: '#f8fafc',
              border: '1px solid #94a3b8',
              marginBottom: '0.9rem',
            }}
          >
            <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.96rem' }}>
              Finder / Steward Ownership Review
            </h4>
            <div className="field-group" style={{ marginBottom: '0.65rem' }}>
              <label htmlFor={`meetup-${match.id}`} className="field-label">
                Safe public handoff location
              </label>
              <input
                id={`meetup-${match.id}`}
                type="text"
                className="input"
                value={meetupInput}
                onChange={(e) => setMeetupInput(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-success"
                disabled={busy}
                onClick={() => void handleReview(true)}
              >
                <KeyRound size={15} aria-hidden="true" />
                <span>Approve &amp; Issue Recovery PIN</span>
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void handleReview(false)}
              >
                <XCircle size={15} aria-hidden="true" />
                <span>Dismiss Match</span>
              </button>
            </div>
          </div>
        )}

      {/* Stage 7b: Approved for Recovery — Claimant sees PIN; Finder verifies PIN */}
      {match.status === 'approved_for_recovery' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {match.recoveryClaimPin && isClaimant && (
            <div className="pin-box" role="region" aria-label="Your private recovery handoff PIN">
              <div style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                Your Private Recovery PIN (show this ONLY to the finder at meetup)
              </div>
              <div className="pin-digits tabular-nums">{match.recoveryClaimPin}</div>
              <div style={{ fontSize: '0.82rem', color: '#cbd5e1' }}>
                Meetup point: {match.safeMeetupSuggestion} · Expires{' '}
                {match.recoveryExpiresAt ? new Date(match.recoveryExpiresAt).toLocaleString() : ''}
              </div>
            </div>
          )}

          {(isFinder || isSteward) && (
            <form
              className="form-stack"
              onSubmit={(e) => void handleCompleteRecovery(e)}
              style={{
                padding: '0.85rem',
                borderRadius: '10px',
                border: '1px solid #047857',
                background: '#ecfdf5',
              }}
            >
              <h4 style={{ margin: 0, fontSize: '0.96rem', color: '#065f46' }}>
                Complete Physical Handoff
              </h4>
              <p style={{ margin: 0, fontSize: '0.84rem', color: '#065f46' }}>
                Ask the owner for their 6-digit Recovery PIN at {match.safeMeetupSuggestion}.
              </p>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <label htmlFor={`pin-verify-${match.id}`} className="sr-only">
                  Enter 6-digit claimant recovery PIN
                </label>
                <input
                  id={`pin-verify-${match.id}`}
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  required
                  className="input tabular-nums"
                  style={{ maxWidth: '180px', fontWeight: 700, letterSpacing: '0.16em' }}
                  placeholder="6-digit PIN"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                />
                <button type="submit" className="btn btn-success" disabled={busy}>
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>{busy ? 'Verifying PIN...' : 'Verify PIN & Complete Recovery'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {match.status === 'recovered' && (
        <div className="banner-alert info" role="status">
          <span>
            <strong>Case Closed — Item Recovered</strong>{' '}
            {match.recoveredAt ? `on ${new Date(match.recoveredAt).toLocaleString()}` : ''}.
          </span>
        </div>
      )}
    </article>
  );
}
