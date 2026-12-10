import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  ChevronDown,
  ChevronUp,
  Fingerprint,
  HandHelping,
  KeyRound,
  Lock,
  MapPin,
  RefreshCw,
  Shield,
  Tag,
} from 'lucide-react';
import { formatDistanceKm } from '../../shared/geo.js';
import type { ItemPublicView, UserPublic } from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';
import { WorkflowStepper } from './WorkflowStepper.js';

interface ItemCardProps {
  item: ItemPublicView;
  currentUser: UserPublic | null;
  highlighted?: boolean;
  canClose: boolean;
  onCloseItem: (itemId: string) => void;
  onRetryDetective?: (itemId: string) => void | Promise<void>;
  onClaimCreated: () => void;
}

export function ItemCard({
  item,
  currentUser,
  highlighted = false,
  canClose,
  onCloseItem,
  onRetryDetective,
  onClaimCreated,
}: ItemCardProps) {
  const [showTrace, setShowTrace] = useState(false);
  const [showClaimBox, setShowClaimBox] = useState(false);
  const [claimDesc, setClaimDesc] = useState('');
  const [claimSerial, setClaimSerial] = useState('');
  const [claimSerialIsTailOnly, setClaimSerialIsTailOnly] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const canClaimDirectly =
    Boolean(currentUser) &&
    item.type === 'found' &&
    item.reporterId !== currentUser?.id &&
    item.status !== 'recovered' &&
    item.status !== 'closed';

  const microWear = item.extracted?.microWear;
  const wearTags = microWear
    ? [
        ...microWear.scratches.map((s) => `Scratch: ${s}`),
        ...microWear.dents.map((d) => `Dent: ${d}`),
        ...microWear.stickers.map((st) => `Sticker: ${st}`),
        ...microWear.customMarkings.map((cm) => `Marking: ${cm}`),
      ]
    : [];

  async function handleDirectClaim(e: FormEvent) {
    e.preventDefault();
    setClaimError(null);
    setClaiming(true);
    try {
      await api.claimFoundItem(item.id, {
        description: claimDesc.trim(),
        privateSerialNumber: claimSerial.trim() || undefined,
        serialIsTailOnly: claimSerialIsTailOnly,
      });
      setShowClaimBox(false);
      setClaimDesc('');
      setClaimSerial('');
      setClaimSerialIsTailOnly(false);
      onClaimCreated();
    } catch (err) {
      setClaimError(err instanceof ApiError ? err.message : 'Claim submission failed.');
    } finally {
      setClaiming(false);
    }
  }

  return (
    <article
      className="card"
      style={{
        borderColor: highlighted ? '#2563eb' : undefined,
        boxShadow: highlighted ? '0 0 0 2px rgba(37, 99, 235, 0.2)' : undefined,
        display: 'flex',
        flexDirection: 'column',
        gap: '0.75rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span className={`badge ${item.type === 'lost' ? 'badge-lost' : 'badge-found'}`}>
            {item.type.toUpperCase()}
          </span>
          <span className="badge badge-neutral">{item.status.replace(/_/g, ' ')}</span>
          {item.processingStatus !== 'ready' && (
            <span className="badge badge-warn">
              <AlertTriangle size={12} aria-hidden="true" />
              <span>
                {item.processingStatus === 'perception_failed'
                  ? 'AI Extraction Retry Needed'
                  : 'Matching Retry Needed'}
              </span>
            </span>
          )}
          {item.fingerprint && (
            <span className="badge badge-info" title={`Digital Fingerprint ${item.fingerprint.fingerprintId}`}>
              <Fingerprint size={12} aria-hidden="true" />
              <span>{item.fingerprint.fingerprintId}</span>
            </span>
          )}
        </div>
        <span className="field-help">{item.reporterName}</span>
      </div>

      {item.imageUrl && (
        <img
          src={item.imageUrl}
          alt={item.extracted?.visualSummary || `${item.type} item: ${item.title}`}
          className="item-thumb"
          loading="lazy"
        />
      )}

      <div>
        <h3 style={{ margin: '0 0 0.3rem', fontSize: '1.05rem' }}>{item.title}</h3>
        <p style={{ margin: 0, fontSize: '0.9rem', color: '#334155' }}>{item.description}</p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.84rem', color: '#334155' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
          <MapPin size={14} aria-hidden="true" />
          <span>
            {item.location.placeName}
            {item.location.zone ? ` (${item.location.zone})` : ''}
          </span>
          {typeof item.distanceKm === 'number' && (
            <span className="badge badge-info tabular-nums">
              {formatDistanceKm(item.distanceKm)} away
            </span>
          )}
          <span className="badge badge-neutral">
            <Shield size={11} aria-hidden="true" />
            <span>
              {item.locationPrecision === 'exact'
                ? 'Exact pin (private to you)'
                : `Approximate zone (~${Math.max(300, item.location.radiusMeters ?? 300)} m)`}
            </span>
          </span>
        </span>
        <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
          <Calendar size={14} aria-hidden="true" />
          <span>{new Date(item.occurredAt).toLocaleString()}</span>
        </span>
      </div>

      {item.extracted && (
        <div
          style={{
            padding: '0.65rem 0.75rem',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            fontSize: '0.82rem',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <Tag size={13} aria-hidden="true" />
            <span>
              Digital Fingerprint ({item.fingerprint?.productSignature || item.extracted.primaryColor})
            </span>
          </div>
          <p style={{ margin: '0 0 0.4rem', color: '#334155' }}>{item.extracted.visualSummary}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
            {item.extracted.brand && (
              <span className="badge badge-info">Brand: {item.extracted.brand}</span>
            )}
            {wearTags.slice(0, 4).map((tag) => (
              <span key={tag} className="badge badge-warn">
                {tag}
              </span>
            ))}
            {item.extracted.distinctiveFeatures.slice(0, 3).map((feat) => (
              <span key={feat} className="badge badge-neutral">
                {feat}
              </span>
            ))}
          </div>
        </div>
      )}

      {item.fingerprint?.hasPrivateSerial && (
        <p className="field-help" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', margin: 0 }}>
          <KeyRound size={13} aria-hidden="true" />
          <span>
            Private serial on file{' '}
            {item.privateSerialMasked ? `(${item.privateSerialMasked})` : '(protected from public view)'}
          </span>
        </p>
      )}

      {(item.privateNotes ||
        item.confidentialEvidence ||
        item.privateLocationDetails ||
        (item.privateProofCues && item.privateProofCues.length > 0)) ? (
        <div
          style={{
            padding: '0.55rem 0.7rem',
            borderRadius: '8px',
            background: '#fffbeb',
            border: '1px solid #fcd34d',
            fontSize: '0.82rem',
            color: '#92400e',
          }}
        >
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
            <Lock size={13} aria-hidden="true" />
            <span>Your Confidential Vault:</span>
          </strong>{' '}
          {[
            item.confidentialEvidence,
            item.privateNotes,
            item.privateLocationDetails ? `Exact spot: ${item.privateLocationDetails}` : '',
            ...(item.privateProofCues ?? []),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : (item.hasPrivateNotes || item.fingerprint?.hasConfidentialEvidence) ? (
        <p className="field-help" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', margin: 0 }}>
          <Lock size={13} aria-hidden="true" />
          <span>Confidential finder/owner clues on file (hidden from public view).</span>
        </p>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: 'auto' }}>
        <button
          type="button"
          className="btn btn-sm"
          aria-expanded={showTrace}
          onClick={() => setShowTrace((v) => !v)}
        >
          {showTrace ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <span>{showTrace ? 'Hide Agent Timeline' : 'View Agent Timeline'}</span>
        </button>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {item.processingStatus !== 'ready' && canClose && onRetryDetective && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void Promise.resolve(onRetryDetective(item.id)).finally(() => setRetrying(false));
              }}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>
                {retrying
                  ? 'Retrying...'
                  : item.processingStatus === 'perception_failed'
                    ? 'Retry AI Processing'
                    : 'Retry Matching'}
              </span>
            </button>
          )}
          {canClaimDirectly && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              aria-expanded={showClaimBox}
              onClick={() => setShowClaimBox((v) => !v)}
            >
              <HandHelping size={14} aria-hidden="true" />
              <span>Claim This Item</span>
            </button>
          )}
          {canClose && item.status !== 'recovered' && item.status !== 'closed' && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onCloseItem(item.id)}
            >
              Close Report
            </button>
          )}
        </div>
      </div>

      {showClaimBox && (
        <form
          className="form-stack"
          onSubmit={(e) => void handleDirectClaim(e)}
          style={{
            padding: '0.75rem',
            borderRadius: '8px',
            background: '#eff6ff',
            border: '1px solid #93c5fd',
          }}
        >
          <strong style={{ fontSize: '0.88rem' }}>File Ownership Claim</strong>
          {claimError && (
            <p className="field-error" role="alert">
              {claimError}
            </p>
          )}
          <div className="field-group">
            <label htmlFor={`claim-desc-${item.id}`} className="field-label">
              Describe how &amp; where you lost this item
            </label>
            <textarea
              id={`claim-desc-${item.id}`}
              className="textarea"
              style={{ minHeight: '64px' }}
              required
              minLength={10}
              value={claimDesc}
              onChange={(e) => setClaimDesc(e.target.value)}
              placeholder="Provide distinguishing details, scratches, or where/when you misplaced it..."
            />
          </div>
          <div className="field-group">
            <label htmlFor={`claim-serial-${item.id}`} className="field-label">
              Private serial / unique ID (optional blind check)
            </label>
            <input
              id={`claim-serial-${item.id}`}
              type="text"
              className="input"
              value={claimSerial}
              onChange={(e) => setClaimSerial(e.target.value)}
            />
            <label
              htmlFor={`claim-serial-tail-${item.id}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                marginTop: '0.35rem',
                fontSize: '0.82rem',
                color: '#334155',
              }}
            >
              <input
                id={`claim-serial-tail-${item.id}`}
                type="checkbox"
                checked={claimSerialIsTailOnly}
                onChange={(e) => setClaimSerialIsTailOnly(e.target.checked)}
              />
              <span>Partial tail only (last 4–5 characters)</span>
            </label>
          </div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={claiming}>
            {claiming ? 'Submitting Claim...' : 'Submit Ownership Claim'}
          </button>
        </form>
      )}

      {showTrace && (
        <WorkflowStepper trace={item.workflowTrace} title="Agent Activity Timeline" />
      )}
    </article>
  );
}
