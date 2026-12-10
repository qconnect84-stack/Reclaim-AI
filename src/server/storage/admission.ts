import { FRAUD_LIMITS } from '../../shared/constants.js';
import type { ClaimAttemptRecord, ItemRecord, MatchRecord } from './repository.js';

export class AdmissionError extends Error {
  constructor(message: string, readonly statusCode: number = 409) { super(message); }
}

export function assertClaimAdmission(found: ItemRecord | null, claimantId: string,
  matches: MatchRecord[], attempts: ClaimAttemptRecord[], nowMs = Date.now()): void {
  if (!found || found.type !== 'found') throw new AdmissionError('Found item not found.', 404);
  if (found.reporterId === claimantId) throw new AdmissionError('You cannot claim your own report.', 400);
  if (found.status === 'closed' || found.status === 'recovered') throw new AdmissionError('This item is closed or recovered.');
  if (matches.some((m) => m.lostReporterId === claimantId && m.status !== 'dismissed')) {
    throw new AdmissionError('You already have an active claim on this item.');
  }
  const cutoff = nowMs - FRAUD_LIMITS.claimWindowHours * 3600000;
  const count = attempts.filter((a) => a.action === 'claim_created' && Date.parse(a.createdAt) >= cutoff).length;
  if (count >= FRAUD_LIMITS.maxClaimsPerWindow) throw new AdmissionError('Claim rate limit exceeded. Please wait before making another claim.', 429);
}

export function reconcileClaimConflicts(match: MatchRecord, existing: MatchRecord[]): MatchRecord[] {
  const others = existing.filter((m) => m.lostReporterId !== match.lostReporterId && m.status !== 'dismissed' && m.status !== 'recovered');
  if (!others.length) return [];
  match.conflictDetected = true;
  match.conflictingMatchIds = others.map((m) => m.id);
  match.status = 'manual_review_required';
  match.resolutionStatus = 'unresolved_manual_review';
  match.manualReviewReason = 'Multiple claimants require human ownership review.';
  return others.map((m) => ({ ...m, conflictDetected: true,
    conflictingMatchIds: [...new Set([...m.conflictingMatchIds, match.id])],
    status: m.status === 'approved_for_recovery' ? m.status : 'manual_review_required',
    resolutionStatus: m.resolutionStatus === 'resolved_approved' ? m.resolutionStatus : 'unresolved_manual_review',
    manualReviewReason: m.manualReviewReason || match.manualReviewReason,
    updatedAt: match.updatedAt,
  }));
}