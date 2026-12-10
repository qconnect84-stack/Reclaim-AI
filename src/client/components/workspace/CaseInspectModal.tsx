import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, RefreshCw, X } from 'lucide-react';
import type {
  ItemPublicView,
  MatchPublicView,
  UserPublic,
} from '../../../shared/schemas.js';
import { api, ApiError } from '../../api/client.js';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog.js';

const reclaimLogo = new URL('../../assets/reclaim-ai-logo.png', import.meta.url).href;

interface CaseInspectModalProps {
  item: ItemPublicView | null;
  relatedMatch: MatchPublicView | null;
  user: UserPublic;
  onClose: () => void;
  onOpenMatches: () => void;
  onClaimCreated: (match: MatchPublicView) => void;
  onRetryDetective: (itemId: string) => Promise<void>;
  onCloseItem: (itemId: string) => Promise<void>;
  onShowToast: (message: string) => void;
}

export function CaseInspectModal({
  item,
  relatedMatch,
  user,
  onClose,
  onOpenMatches,
  onClaimCreated,
  onRetryDetective,
  onCloseItem,
  onShowToast,
}: CaseInspectModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [claimDesc, setClaimDesc] = useState('');
  const [claimSerial, setClaimSerial] = useState('');
  const [claimNotes, setClaimNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useAccessibleDialog(Boolean(item), dialogRef, onClose);

  if (!item) return null;

  const isSteward = user.role === 'steward';
  const isReporter = user.id === item.reporterId;
  const canInspectPrivate = isSteward || isReporter;
  const canDirectClaim =
    item.type === 'found' &&
    !isReporter &&
    !relatedMatch &&
    item.status !== 'recovered' &&
    item.status !== 'closed';

  async function handleClaim(e: FormEvent) {
    e.preventDefault();
    if (!item) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.claimFoundItem(item.id, {
        description: claimDesc.trim(),
        privateSerialNumber: claimSerial.trim() || undefined,
        privateNotes: claimNotes.trim() || undefined,
      });
      setClaimDesc('');
      setClaimSerial('');
      setClaimNotes('');
      onShowToast('Ownership claim created! Review verification questions.');
      onClaimCreated(res.match);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit ownership claim.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      id="case-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-forest-950/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="case-modal-title"
        tabIndex={-1}
        className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 sm:p-7 space-y-5 relative shadow-2xl border border-forest-950/10"
      >
        <button
          id="close-case-modal"
          type="button"
          aria-label="Close modal"
          onClick={onClose}
          className="absolute top-5 right-5 w-8 h-8 rounded-full bg-alabaster-100 text-forest-900 flex items-center justify-center hover:bg-alabaster-200"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>

        <div id="case-modal-body" className="space-y-4">
          <div className="pr-8">
            <img
              src={reclaimLogo}
              width={1024}
              height={341}
              alt="ReClaim AI"
              className="h-6 w-auto object-contain mb-2"
            />
            <div className="text-[11px] font-mono text-forest-800 uppercase">
              {item.id.slice(0, 8)} · {item.type} · {new Date(item.createdAt).toLocaleString()}
            </div>
            <h2 id="case-modal-title" className="font-serif text-3xl text-forest-950 mt-0.5">
              {item.title}
            </h2>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900" role="alert">
              {error}
            </div>
          )}

          <p className="text-xs text-forest-900/80 leading-relaxed bg-alabaster-50 p-3.5 rounded-2xl border border-forest-950/8">
            {item.description}
          </p>

          {item.imageUrl && (
            <img
              src={item.imageUrl}
              alt={item.title}
              className="w-full max-h-48 object-cover rounded-2xl border border-forest-950/10"
            />
          )}

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-2xl bg-alabaster-50 border border-forest-950/8">
              <div className="text-forest-900/75 mb-0.5">Generalized Zone</div>
              <div className="font-medium text-forest-950">
                {item.location.zone || item.location.placeName} (~{item.location.radiusMeters ?? 250} m)
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-alabaster-50 border border-forest-950/8">
              <div className="text-forest-900/75 mb-0.5">Case Status</div>
              <div className="font-mono font-medium text-forest-950 uppercase">{item.status}</div>
            </div>
          </div>

          {canInspectPrivate && item.processingStatus !== 'ready' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onRetryDetective(item.id).finally(() => setBusy(false));
              }}
              className="w-full inline-flex items-center justify-center gap-2 py-2 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-xs font-semibold hover:bg-amber-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Retry AI Processing</span>
            </button>
          )}

          <div className="rounded-2xl bg-emerald-50/70 border border-emerald-900/12 p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between font-mono text-[11px] text-forest-800">
              <span>PRIVATE OWNERSHIP VAULT</span>
              <span>{canInspectPrivate ? (isSteward ? 'STEWARD ACCESS' : 'REPORTER ACCESS') : 'SEALED'}</span>
            </div>

            {canInspectPrivate ? (
              <div className="space-y-1">
                <div className="font-mono text-forest-950">
                  Serial: {item.privateSerialMasked || 'None provided'}
                </div>
                {item.privateNotes && (
                  <div className="text-forest-900/85">Notes: {item.privateNotes}</div>
                )}
                {item.confidentialEvidence && (
                  <div className="text-forest-900/85">
                    Confidential evidence: {item.confidentialEvidence}
                  </div>
                )}
                {item.privateLocationDetails && (
                  <div className="text-forest-900/85">
                    Private location: {item.privateLocationDetails}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-forest-900/80">
                Serial numbers, private notes, and confidential finder clues remain sealed in the vault until verified.
              </p>
            )}

            {relatedMatch && (
              <button
                type="button"
                onClick={onOpenMatches}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-forest-900 text-alabaster-50 text-xs font-medium hover:bg-forest-800 transition-colors"
              >
                <span>Open Verification &amp; Recovery Case</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}

            {canDirectClaim && (
              <form onSubmit={(e) => void handleClaim(e)} className="pt-2 space-y-2 border-t border-emerald-900/12">
                <div className="font-medium text-forest-950">
                  Submit private ownership claim:
                </div>
                <textarea
                  required
                  minLength={10}
                  rows={2}
                  value={claimDesc}
                  onChange={(e) => setClaimDesc(e.target.value)}
                  placeholder="Describe details only the true owner knows..."
                  aria-label="Ownership claim description"
                  className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3 py-2 text-xs text-forest-950"
                />
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={claimSerial}
                    onChange={(e) => setClaimSerial(e.target.value)}
                    placeholder="Serial / ID (optional)"
                    aria-label="Claim serial or ID"
                    className="input-editorial flex-1 rounded-xl border border-forest-950/15 bg-white px-3 py-1.5 text-xs font-mono text-forest-950"
                  />
                  <input
                    type="text"
                    value={claimNotes}
                    onChange={(e) => setClaimNotes(e.target.value)}
                    placeholder="Private clue (optional)"
                    aria-label="Private ownership clue"
                    className="input-editorial flex-1 rounded-xl border border-forest-950/15 bg-white px-3 py-1.5 text-xs text-forest-950"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full px-4 py-2 rounded-full bg-forest-900 text-alabaster-50 text-xs font-medium hover:bg-forest-800 disabled:opacity-60"
                >
                  {busy ? 'Submitting Claim...' : 'File Claim & Verify'}
                </button>
              </form>
            )}

            {canInspectPrivate && item.status !== 'closed' && item.status !== 'recovered' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onCloseItem(item.id)
                    .then(() => {
                      onShowToast(`Report "${item.title}" closed.`);
                      onClose();
                    })
                    .finally(() => setBusy(false));
                }}
                className="w-full px-4 py-1.5 rounded-full border border-forest-950/20 bg-white text-forest-900 text-xs font-medium hover:bg-alabaster-100"
              >
                Close Report
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
