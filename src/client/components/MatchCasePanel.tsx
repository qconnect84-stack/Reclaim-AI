import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCheck2,
  KeyRound,
  Lock,
  MapPin,
  Navigation,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { MapContainer, Marker, Popup, TileLayer } from 'react-leaflet';
import type {
  ClaimantAnswerItem,
  GeoLocation,
  MatchPublicView,
  RecoveryLocation,
  UserPublic,
} from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';
import { LocationPicker } from './LocationPicker.js';
import {
  buildOsmDirectionsUrl,
  OSM_ATTRIBUTION,
  OSM_TILE_URL,
  RECOVERY_MEETUP_ICON,
} from './leafletIcons.js';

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
  const isClaimant = currentUser.id === match.claimantUserId;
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

  const [evidenceText, setEvidenceText] = useState('');
  const [serialLast4, setSerialLast4] = useState('');

  const [meetupInput, setMeetupInput] = useState(
    match.safeMeetupSuggestion || `Security Desk near ${match.foundItem.location.placeName}`,
  );
  const [customizeRecoveryMap, setCustomizeRecoveryMap] = useState(false);
  const [recoveryGeo, setRecoveryGeo] = useState<GeoLocation>(() => ({
    placeName:
      match.privateRecoveryLocation?.placeName ||
      match.safeMeetupSuggestion ||
      `Security Desk near ${match.foundItem.location.placeName}`,
    zone: match.foundItem.location.zone,
    lat: match.privateRecoveryLocation?.lat ?? match.foundItem.location.lat,
    lng: match.privateRecoveryLocation?.lng ?? match.foundItem.location.lng,
    radiusMeters: 50,
  }));
  const [recoveryInstructions, setRecoveryInstructions] = useState(
    match.privateRecoveryLocation?.instructions ||
      'Meet at staffed reception/security desk during campus hours and verify 6-digit handover PIN.',
  );
  const [adminNotes, setAdminNotes] = useState('');
  const [moreEvidencePrompt, setMoreEvidencePrompt] = useState('');
  const [pinInput, setPinInput] = useState('');

  const [showAudit, setShowAudit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canAnswerVerification =
    isClaimant &&
    match.status !== 'recovered' &&
    match.status !== 'dismissed' &&
    match.status !== 'approved_for_recovery';

  const verificationScore = match.verificationEvaluation?.overallScore ?? null;
  const requiresStewardReview =
    match.conflictDetected ||
    match.ambiguityDetected ||
    match.fraudRisk === 'high' ||
    match.status === 'manual_review_required' ||
    match.resolutionStatus === 'unresolved_manual_review';

  async function handleSubmitAnswers(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload: ClaimantAnswerItem[] = match.verificationQuestions.map((q) => ({
      questionId: q.id,
      answer: (answers[q.id] ?? '').trim(),
    }));

    if (payload.some((a) => a.answer.length === 0)) {
      setError('Please answer every private verification question before submitting.');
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

  async function handleSubmitEvidence(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (evidenceText.trim().length < 5) {
      setError('Please enter at least 5 characters of distinguishing evidence.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.submitAdditionalEvidence(match.id, {
        evidenceText: evidenceText.trim(),
        serialLast4: serialLast4.trim() || undefined,
      });
      onMatchUpdated(res.match);
      setEvidenceText('');
      setSerialLast4('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit additional evidence.');
    } finally {
      setBusy(false);
    }
  }

  function buildRecoveryLocationPayload(): RecoveryLocation | undefined {
    const placeName = (customizeRecoveryMap ? recoveryGeo.placeName : meetupInput).trim();
    if (!placeName || placeName.length < 2) return undefined;
    return {
      placeName,
      address: recoveryGeo.zone?.trim() ?? '',
      lat: recoveryGeo.lat,
      lng: recoveryGeo.lng,
      instructions: recoveryInstructions.trim(),
    };
  }

  async function handleFinderReview(approve: boolean, requestMoreEvidence?: boolean) {
    setError(null);
    setBusy(true);
    try {
      const recoveryLoc = approve ? buildRecoveryLocationPayload() : undefined;
      const res = await api.reviewMatch(match.id, {
        approve,
        safeMeetupSuggestion: (recoveryLoc?.placeName || meetupInput.trim()) || undefined,
        privateRecoveryLocation: recoveryLoc,
        reviewerNotes: adminNotes.trim() || undefined,
        requestMoreEvidencePrompt: requestMoreEvidence
          ? moreEvidencePrompt.trim() ||
            'Please provide serial tail or specific scratch/custom marking proof.'
          : undefined,
      });
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review update failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminDecision(decision: 'approve' | 'reject' | 'request_evidence') {
    setError(null);
    const noteText =
      adminNotes.trim() ||
      (decision === 'approve'
        ? 'Verified ownership evidence during human-in-the-loop steward review.'
        : decision === 'reject'
          ? 'Claim rejected after manual disambiguation review.'
          : moreEvidencePrompt.trim() || 'Additional distinguishing evidence requested.');

    setBusy(true);
    try {
      const recoveryLoc = decision === 'approve' ? buildRecoveryLocationPayload() : undefined;
      const res = await api.submitAdminDecision(match.id, {
        decision,
        notes: noteText,
        safeMeetupSuggestion: (recoveryLoc?.placeName || meetupInput.trim()) || undefined,
        privateRecoveryLocation: recoveryLoc,
        evidencePrompt: moreEvidencePrompt.trim() || undefined,
      });
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Admin decision failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRenewCode() {
    setError(null);
    setBusy(true);
    try {
      const recoveryLoc = buildRecoveryLocationPayload();
      const res = await api.renewHandoverCode(match.id, {
        safeMeetupSuggestion: (recoveryLoc?.placeName || meetupInput.trim()) || undefined,
        privateRecoveryLocation: recoveryLoc,
      });
      onMatchUpdated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to renew handover PIN.');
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
      setError(err instanceof ApiError ? err.message : 'Recovery handover code check failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card" aria-labelledby={`match-title-${match.id}`}>
      {/* Header */}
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
            Case Investigation: {match.lostItem.title} ↔ {match.foundItem.title}
          </h3>
          <p className="field-help">
            Lost by {match.lostItem.reporterName} · Found by {match.foundItem.reporterName}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="badge badge-info tabular-nums">
            Product Similarity {pct(match.scores.productSimilarity)}
          </span>
          <span className="badge badge-neutral tabular-nums">
            Identity Confidence {pct(match.scores.identityConfidence)}
          </span>
          <span
            className={`badge ${
              match.status === 'recovered' ||
              match.status === 'verification_passed' ||
              match.status === 'approved_for_recovery'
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

      {/* Disambiguation, Conflict, Manual Review & Fraud Alerts */}
      {match.conflictDetected && (
        <div className="banner-alert warning" role="alert">
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
            <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>Multiple Claimant Conflict Detected</strong>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
                {match.manualReviewReason || 'Multiple claimants matched this identical found item. Steward/Admin human verification is required.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {match.ambiguityDetected && !match.conflictDetected && (
        <div className="banner-alert warning" role="alert">
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
            <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>Competing Identical Items — Additional Evidence Requested</strong>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
                {match.ambiguityReason}
              </p>
            </div>
          </div>
        </div>
      )}

      {match.status === 'manual_review_required' && !match.conflictDetected && (
        <div className="banner-alert warning" role="alert">
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
            <ShieldAlert size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>Marked Unresolved — Escalated to Human Manual Review</strong>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
                {match.manualReviewReason || 'Insufficient evidence to confirm ownership automatically.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {match.fraudRisk !== 'low' && (
        <div className="banner-alert error" role="alert">
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
            <ShieldAlert size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <strong>Fraud Guard: {match.fraudRisk.toUpperCase()} RISK</strong>
              <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem', fontSize: '0.85rem' }}>
                {match.fraudSignals.map((sig, idx) => (
                  <li key={idx}>{sig}</li>
                ))}
              </ul>
            </div>
          </div>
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

      {/* Explainable Score Breakdown */}
      <div
        style={{
          padding: '0.75rem',
          borderRadius: '8px',
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          marginBottom: '0.9rem',
        }}
      >
        <div style={{ fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.5rem', color: '#0f172a' }}>
          Explainable Scoring: Product Similarity vs. Identity Disambiguation vs. Ownership Proof
        </div>
        <div className="score-grid">
          <div className="score-tile">
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569' }}>
              Visual Product Match (Not Proof)
            </div>
            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {pct(match.scores.visualSimilarity)}
            </div>
            <div className="score-bar-track">
              <div className="score-bar-fill" style={{ width: pct(match.scores.visualSimilarity) }} />
            </div>
          </div>

          <div className="score-tile">
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569' }}>
              Semantic / Embedding
            </div>
            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {pct(match.scores.semanticSimilarity)}
            </div>
            <div className="field-help tabular-nums">Cosine {match.scores.embeddingCosine.toFixed(2)}</div>
          </div>

          <div className="score-tile">
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569' }}>
              Identity Disambiguation
            </div>
            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {pct(match.scores.identityConfidence)}
            </div>
            <div className="field-help">
              Serial: {match.scores.serialMatchStatus.replace(/_/g, ' ')}
            </div>
          </div>

          <div className="score-tile">
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569' }}>
              Geo &amp; Time Alignment
            </div>
            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {pct((match.scores.locationScore + match.scores.temporalScore) / 2)}
            </div>
            <div className="field-help tabular-nums">
              {match.scores.distanceKm.toFixed(2)} km · Δ{match.scores.timeDeltaHours}h
            </div>
          </div>

          <div className="score-tile">
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#065f46' }}>
              Ownership Verification
            </div>
            <div className="tabular-nums" style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {verificationScore !== null ? pct(verificationScore) : 'Pending'}
            </div>
            <div className="field-help">{match.resolutionStatus.replace(/_/g, ' ')}</div>
          </div>
        </div>
      </div>

      {/* Detective Reasoning */}
      <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#f8fafc', border: '1px solid #cbd5e1', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '0.88rem' }}>03 — Detective Agent Reasoning:</strong>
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

      {/* Additional Evidence Request & Submission */}
      {(match.additionalEvidenceRequested ||
        match.additionalEvidenceEntries.length > 0 ||
        isClaimant) && (
        <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '0.85rem', marginBottom: '0.9rem' }}>
          <h4 style={{ margin: '0 0 0.45rem', fontSize: '0.96rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <FileCheck2 size={16} aria-hidden="true" />
            <span>Additional Disambiguating Evidence</span>
          </h4>

          {match.additionalEvidencePrompt && (
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.85rem', color: '#92400e', fontWeight: 600 }}>
              Requested: {match.additionalEvidencePrompt}
            </p>
          )}

          {match.additionalEvidenceEntries.length > 0 && (
            <div className="form-stack" style={{ gap: '0.5rem', marginBottom: '0.75rem' }}>
              {match.additionalEvidenceEntries.map((ev) => (
                <div
                  key={ev.id}
                  style={{ padding: '0.6rem', borderRadius: '8px', background: '#eff6ff', border: '1px solid #93c5fd', fontSize: '0.84rem' }}
                >
                  <div>
                    <strong>{ev.submittedByName} ({new Date(ev.submittedAt).toLocaleString()}):</strong>{' '}
                    {ev.evidenceText}
                  </div>
                  {(ev.serialLast4Private || ev.serialLast4) && (
                    <div className="field-help">
                      Serial tail provided:{' '}
                      {ev.serialLast4Private
                        ? `${ev.serialLast4Private} (private reviewer view)`
                        : ev.serialLast4}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {canAnswerVerification && (
            <form className="form-stack" onSubmit={(e) => void handleSubmitEvidence(e)} style={{ gap: '0.6rem' }}>
              <div className="form-row-2">
                <div className="field-group">
                  <label htmlFor={`ev-notes-${match.id}`} className="field-label">
                    Additional identifying proof (receipt, scratch placement, custom marks)
                  </label>
                  <input
                    id={`ev-notes-${match.id}`}
                    type="text"
                    className="input"
                    value={evidenceText}
                    onChange={(e) => setEvidenceText(e.target.value)}
                    placeholder="Describe scratch location, custom sticker, or purchase proof..."
                  />
                </div>
                <div className="field-group">
                  <label htmlFor={`ev-serial-${match.id}`} className="field-label">
                    Serial / IMEI last 4+ characters (optional blind check)
                  </label>
                  <input
                    id={`ev-serial-${match.id}`}
                    type="text"
                    className="input"
                    value={serialLast4}
                    onChange={(e) => setSerialLast4(e.target.value)}
                    placeholder="e.g. 9421"
                  />
                </div>
              </div>
              <button type="submit" className="btn btn-sm" disabled={busy} style={{ alignSelf: 'flex-start' }}>
                <span>Submit Additional Evidence</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* Stage 5: Category-Specific Private Verification Questions */}
      <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '0.9rem', marginBottom: '0.9rem' }}>
        <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.98rem' }}>
          05 — Category-Specific Private Ownership Verification ({match.foundItem.category})
        </h4>

        {canAnswerVerification ? (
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
                  placeholder="Enter your answer from private ownership knowledge..."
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

      {/* AI Verification Evaluation */}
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
              05 — Verification Judge: {pct(match.verificationEvaluation.overallScore)} (
              {match.verificationEvaluation.confidence} confidence)
              {match.verificationEvaluation.insufficientEvidence ? ' · Insufficient Evidence' : ''}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '0.88rem' }}>
            {match.verificationEvaluation.summaryRationale}
          </p>
        </div>
      )}

      {/* Human-in-the-Loop Finder or Admin/Steward Review */}
      {(isFinder || isSteward) &&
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
            <h4 style={{ margin: '0 0 0.45rem', fontSize: '0.96rem' }}>
              Human-in-the-Loop Ownership Review
              {requiresStewardReview ? ' (Steward / Admin Decision Required)' : ''}
            </h4>
            {requiresStewardReview && !isSteward && (
              <p className="field-error" style={{ marginBottom: '0.6rem' }}>
                This case has competing claims, insufficient evidence, or a fraud alert. Only a Steward/Admin can approve recovery.
              </p>
            )}
            <div className="form-row-2" style={{ marginBottom: '0.65rem' }}>
              <div className="field-group">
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
              <div className="field-group">
                <label htmlFor={`admin-notes-${match.id}`} className="field-label">
                  Human review audit notes
                </label>
                <input
                  id={`admin-notes-${match.id}`}
                  type="text"
                  className="input"
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  placeholder="Reason recorded to auditable decision log..."
                />
              </div>
            </div>
            <div className="field-group" style={{ marginBottom: '0.65rem' }}>
              <label htmlFor={`more-ev-prompt-${match.id}`} className="field-label">
                Additional evidence prompt (optional)
              </label>
              <input
                id={`more-ev-prompt-${match.id}`}
                type="text"
                className="input"
                value={moreEvidencePrompt}
                onChange={(e) => setMoreEvidencePrompt(e.target.value)}
                placeholder="Ask for serial tail, purchase proof, or concealed marking..."
              />
            </div>

            <div style={{ marginBottom: '0.75rem' }}>
              <button
                type="button"
                className="btn btn-sm"
                aria-expanded={customizeRecoveryMap}
                onClick={() => setCustomizeRecoveryMap((v) => !v)}
              >
                <MapPin size={14} aria-hidden="true" />
                <span>
                  {customizeRecoveryMap
                    ? 'Hide Verified Recovery Map Picker'
                    : 'Set Private Verified Recovery Coordinates (OpenStreetMap)'}
                </span>
              </button>
              {customizeRecoveryMap && (
                <div style={{ marginTop: '0.6rem' }}>
                  <LocationPicker
                    value={recoveryGeo}
                    onChange={(next) => {
                      setRecoveryGeo(next);
                      setMeetupInput(next.placeName);
                    }}
                    hidePrivacyControls={true}
                    legendTitle="Private Verified Recovery Location (Revealed Only After Approval)"
                  />
                  <div className="field-group" style={{ marginTop: '0.5rem' }}>
                    <label htmlFor={`recovery-instr-${match.id}`} className="field-label">
                      Private handoff instructions (shown only to verified owner &amp; finder)
                    </label>
                    <input
                      id={`recovery-instr-${match.id}`}
                      type="text"
                      className="input"
                      maxLength={300}
                      value={recoveryInstructions}
                      onChange={(e) => setRecoveryInstructions(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>

            {isSteward ? (
              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-success btn-sm"
                  disabled={busy}
                  onClick={() => void handleAdminDecision('approve')}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  <span>Admin Approve &amp; Issue Single-Use Code</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleAdminDecision('request_evidence')}
                >
                  <span>Request Additional Evidence</span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => void handleAdminDecision('reject')}
                >
                  <XCircle size={15} aria-hidden="true" />
                  <span>Reject Claim</span>
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-success btn-sm"
                  disabled={busy || requiresStewardReview || match.claimantAnswers.length === 0}
                  onClick={() => void handleFinderReview(true)}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  <span>Approve &amp; Issue Recovery PIN</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleFinderReview(false, true)}
                >
                  <span>Request Additional Evidence</span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => void handleFinderReview(false)}
                >
                  <XCircle size={15} aria-hidden="true" />
                  <span>Dismiss Match</span>
                </button>
              </div>
            )}
          </div>
        )}

      {match.status !== 'approved_for_recovery' &&
        match.status !== 'recovered' &&
        match.status !== 'dismissed' && (
          <p className="field-help" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', marginBottom: '0.75rem' }}>
            <Lock size={13} aria-hidden="true" />
            <span>
              Private recovery coordinates &amp; exact handoff instructions stay hidden until ownership verification is approved.
            </span>
          </p>
        )}

      {/* Single-Use Secure Handover Code Exchange & Private Verified Recovery Map */}
      {(match.status === 'approved_for_recovery' || match.status === 'recovered') &&
        match.privateRecoveryLocation && (
          <div
            style={{
              padding: '0.85rem',
              borderRadius: '10px',
              border: '1px solid #93c5fd',
              background: '#eff6ff',
              marginBottom: '0.85rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem',
                marginBottom: '0.5rem',
              }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#1e3a8a', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <MapPin size={15} aria-hidden="true" />
                  <span>Private Verified Recovery Location: {match.privateRecoveryLocation.placeName}</span>
                </div>
                <p style={{ margin: '0.15rem 0 0', fontSize: '0.82rem', color: '#334155' }}>
                  Coordinates: {match.privateRecoveryLocation.lat.toFixed(5)},{' '}
                  {match.privateRecoveryLocation.lng.toFixed(5)}
                  {match.privateRecoveryLocation.address
                    ? ` · ${match.privateRecoveryLocation.address}`
                    : ''}
                </p>
                {match.privateRecoveryLocation.instructions && (
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: '#1e3a8a' }}>
                    {match.privateRecoveryLocation.instructions}
                  </p>
                )}
              </div>
              <a
                href={buildOsmDirectionsUrl(
                  match.privateRecoveryLocation.lat,
                  match.privateRecoveryLocation.lng,
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-primary"
              >
                <Navigation size={13} aria-hidden="true" />
                <span>Open in OpenStreetMap</span>
              </a>
            </div>
            <div
              className="reclaim-map-frame"
              role="region"
              aria-label={`Private verified recovery location map for ${match.privateRecoveryLocation.placeName}`}
            >
              <MapContainer
                center={[
                  match.privateRecoveryLocation.lat,
                  match.privateRecoveryLocation.lng,
                ]}
                zoom={17}
                scrollWheelZoom={false}
                className="reclaim-leaflet-recovery"
              >
                <TileLayer
                  url={OSM_TILE_URL}
                  attribution={OSM_ATTRIBUTION}
                  maxZoom={19}
                  updateWhenIdle={true}
                />
                <Marker
                  position={[
                    match.privateRecoveryLocation.lat,
                    match.privateRecoveryLocation.lng,
                  ]}
                  icon={RECOVERY_MEETUP_ICON}
                >
                  <Popup>
                    <div style={{ fontSize: '0.82rem' }}>
                      <strong>Verified Handoff Point</strong>
                      <div>{match.privateRecoveryLocation.placeName}</div>
                      {match.privateRecoveryLocation.instructions && (
                        <div>{match.privateRecoveryLocation.instructions}</div>
                      )}
                    </div>
                  </Popup>
                </Marker>
              </MapContainer>
            </div>
          </div>
        )}

      {match.status === 'approved_for_recovery' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '0.9rem' }}>
          {match.recoveryCodeExpired ? (
            <div className="banner-alert warning" role="alert" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.55rem' }}>
              <div>
                <strong>Single-Use Recovery PIN Expired:</strong> The 48-hour recovery window elapsed without handoff completion. Renew the code to issue a fresh single-use PIN (retaining approved ownership).
              </div>
              {(isFinder || isSteward) ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => void handleRenewCode()}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  <span>{busy ? 'Renewing PIN...' : 'Renew Single-Use Handover Code'}</span>
                </button>
              ) : (
                <p className="field-help" style={{ margin: 0 }}>
                  Ask the finder or campus steward to click Renew Single-Use Handover Code.
                </p>
              )}
            </div>
          ) : (
            <>
              {match.recoveryClaimPin && isClaimant && (
                <div className="pin-box" role="region" aria-label="Your private recovery handoff PIN">
                  <div style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                    Your Single-Use Recovery PIN (show ONLY to finder/steward at meetup)
                  </div>
                  <div className="pin-digits tabular-nums">{match.recoveryClaimPin}</div>
                  <div style={{ fontSize: '0.82rem', color: '#cbd5e1' }}>
                    Meetup point: {match.safeMeetupSuggestion} · Single-use only · Expires{' '}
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
                    Enter the owner&apos;s single-use 6-digit Recovery PIN at {match.safeMeetupSuggestion}.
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
            </>
          )}
        </div>
      )}

      {match.status === 'recovered' && (
        <div className="banner-alert info" role="status">
          <span>
            <strong>Item Successfully Reclaimed</strong>{' '}
            {match.recoveredAt ? `on ${new Date(match.recoveredAt).toLocaleString()}` : ''} (single-use handover code consumed).
          </span>
        </div>
      )}

      {/* Auditable Agent Decision History */}
      <div style={{ borderTop: '1px solid #cbd5e1', paddingTop: '0.75rem' }}>
        <button
          type="button"
          className="btn btn-sm"
          aria-expanded={showAudit}
          onClick={() => setShowAudit((v) => !v)}
        >
          {showAudit ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <span>Auditable Agent Decision History ({match.decisionHistory.length})</span>
        </button>

        {showAudit && (
          <ol style={{ margin: '0.65rem 0 0', paddingLeft: '1.25rem', fontSize: '0.83rem', color: '#334155' }}>
            {match.decisionHistory.map((entry) => (
              <li key={entry.id} style={{ marginBottom: '0.5rem' }}>
                <div>
                  <strong>{entry.agentName}</strong> · <code>{entry.action}</code> →{' '}
                  <span className="badge badge-neutral">{entry.outcome}</span>{' '}
                  <span className="field-help tabular-nums">
                    ({new Date(entry.createdAt).toLocaleString()})
                  </span>
                </div>
                <div>{entry.reasoning}</div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </article>
  );
}
