import crypto from 'node:crypto';
import { MATCH_THRESHOLDS } from '../../shared/constants.js';
import type {
  DigitalItemFingerprintPublic,
  ExtractedCharacteristics,
  ItemCategory,
  MicroWearMarks,
  SerialMatchStatus,
} from '../../shared/schemas.js';

export interface SerialInputSpec {
  value: string | null | undefined;
  isTailOnly?: boolean;
}

export function normalizeSerial(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function maskSerial(raw: string | null | undefined): string | null {
  const norm = normalizeSerial(raw);
  if (!norm) return null;
  if (norm.length <= 4) return '*'.repeat(norm.length);
  return `${'*'.repeat(Math.max(3, norm.length - 4))}${norm.slice(-4)}`;
}

export function hashPrivateSerial(normalizedSerial: string, secret: string): string | null {
  if (!normalizedSerial) return null;
  return crypto
    .createHmac('sha256', secret)
    .update(`serial:${normalizedSerial}`)
    .digest('hex');
}

function resolveSerialSpec(input: string | SerialInputSpec | null | undefined): {
  norm: string;
  isTailOnly: boolean;
} {
  if (!input) return { norm: '', isTailOnly: false };
  if (typeof input === 'string') {
    const norm = normalizeSerial(input);
    return { norm, isTailOnly: norm.length > 0 && norm.length <= 5 };
  }
  const norm = normalizeSerial(input.value);
  const isTailOnly = Boolean(input.isTailOnly) || (norm.length > 0 && norm.length <= 5);
  return { norm, isTailOnly };
}

/**
 * Compares private serial numbers or declared 4-character tails.
 * - Two complete identifiers that differ (e.g. SN-APPLE-1111-9421 vs SN-APPLE-9999-9421)
 *   ALWAYS produce 'mismatch_conflict', even if their last 4 characters match.
 * - A declared tail-only input (<=5 chars or flagged isTailOnly) can match the suffix
 *   of a complete serial (or another tail) as 'partial_tail_match', never 'exact_match'.
 */
export function comparePrivateSerials(
  lostInput: string | SerialInputSpec | null | undefined,
  foundInput: string | SerialInputSpec | null | undefined,
): SerialMatchStatus {
  const a = resolveSerialSpec(lostInput);
  const b = resolveSerialSpec(foundInput);
  if (!a.norm || !b.norm) return 'not_available';

  if (!a.isTailOnly && !b.isTailOnly) {
    return a.norm === b.norm ? 'exact_match' : 'mismatch_conflict';
  }

  // At least one side is a declared partial tail
  if (a.isTailOnly && b.isTailOnly) {
    return a.norm === b.norm ? 'partial_tail_match' : 'mismatch_conflict';
  }

  const tail = a.isTailOnly ? a.norm : b.norm;
  const full = a.isTailOnly ? b.norm : a.norm;
  if (tail.length >= 4 && full.endsWith(tail)) {
    return 'partial_tail_match';
  }
  return 'mismatch_conflict';
}

function tokenizeMarks(marks: MicroWearMarks | null | undefined): Set<string> {
  if (!marks) return new Set();
  const stop = new Set(['with', 'near', 'from', 'that', 'this', 'have', 'none', 'small']);
  const combined = [
    ...marks.scratches,
    ...marks.dents,
    ...marks.stickers,
    ...marks.customMarkings,
  ]
    .join(' ')
    .toLowerCase();

  return new Set(
    combined
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stop.has(w)),
  );
}

export function computeMicroWearOverlap(
  a: MicroWearMarks | null | undefined,
  b: MicroWearMarks | null | undefined,
): { overlapScore: number; hasSignalsOnBoth: boolean } {
  const tokA = tokenizeMarks(a);
  const tokB = tokenizeMarks(b);
  if (tokA.size === 0 || tokB.size === 0) {
    return { overlapScore: 0, hasSignalsOnBoth: false };
  }

  let intersection = 0;
  for (const t of tokA) {
    if (tokB.has(t)) intersection += 1;
  }
  const union = new Set([...tokA, ...tokB]).size;
  return {
    overlapScore: Number((intersection / Math.max(1, union)).toFixed(4)),
    hasSignalsOnBoth: true,
  };
}

export function buildDigitalFingerprint(input: {
  category: ItemCategory;
  title: string;
  extracted: ExtractedCharacteristics | null;
  privateSerialNumber: string;
  confidentialEvidence: string;
  embeddingDimensions: number;
  generatedAt: string;
}): DigitalItemFingerprintPublic {
  const brand = input.extracted?.brand ?? null;
  const modelOrEdition = input.extracted?.modelOrEdition ?? null;
  const primaryColor = input.extracted?.primaryColor ?? 'Unknown';
  const materials = input.extracted?.materials ?? [];
  const physicalMarkers: MicroWearMarks = input.extracted?.microWear ?? {
    scratches: [],
    dents: [],
    stickers: [],
    customMarkings: [],
    wearSummary: 'No distinct physical marks extracted.',
  };

  const productSignature = [brand, modelOrEdition, primaryColor, input.category]
    .filter(Boolean)
    .join(' · ');

  const hashInput = JSON.stringify({
    category: input.category,
    brand,
    modelOrEdition,
    primaryColor,
    materials,
    physicalMarkers,
  });
  const fingerprintId = `DFP-${crypto
    .createHash('sha256')
    .update(hashInput)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase()}`;

  return {
    fingerprintId,
    productSignature: productSignature || input.title,
    brand,
    modelOrEdition,
    primaryColor,
    materials,
    physicalMarkers,
    hasPrivateSerial: normalizeSerial(input.privateSerialNumber).length > 0,
    hasConfidentialEvidence: input.confidentialEvidence.trim().length > 0,
    embeddingDimensions: input.embeddingDimensions,
    generatedAt: input.generatedAt,
  };
}

export function computeIdentityDisambiguation(params: {
  serialMatchStatus: SerialMatchStatus;
  physicalMarkOverlap: number;
  hasPhysicalSignalsOnBoth: boolean;
  locationScore: number;
  temporalScore: number;
  temporalDirectionValid: boolean;
}): number {
  if (params.serialMatchStatus === 'mismatch_conflict') {
    return 0.08;
  }

  let base = 0.25;
  if (params.serialMatchStatus === 'exact_match') {
    base = 0.88;
  } else if (params.serialMatchStatus === 'partial_tail_match') {
    base = 0.72;
  } else if (params.hasPhysicalSignalsOnBoth) {
    base = 0.25 + params.physicalMarkOverlap * 0.55;
  }

  const spatiotemporal = params.locationScore * 0.18 + params.temporalScore * 0.12;
  let score = base + spatiotemporal;
  if (!params.temporalDirectionValid) {
    score *= 0.45;
  }

  return Number(Math.min(1, Math.max(0, score)).toFixed(4));
}

export interface AmbiguityAssessment {
  ambiguous: boolean;
  competingCandidateIds: string[];
  reason: string | null;
}

export function detectCompetingCandidateAmbiguity(
  candidates: Array<{
    itemId: string;
    overallScore: number;
    identityConfidence: number;
    serialMatchStatus: SerialMatchStatus;
    brand: string | null;
    primaryColor: string;
  }>,
): AmbiguityAssessment {
  if (candidates.length < 2) {
    return { ambiguous: false, competingCandidateIds: [], reason: null };
  }

  const sorted = [...candidates].sort((a, b) => b.overallScore - a.overallScore);
  const top = sorted[0]!;
  const runnerUp = sorted[1]!;

  if (
    top.serialMatchStatus === 'exact_match' &&
    runnerUp.serialMatchStatus !== 'exact_match'
  ) {
    return { ambiguous: false, competingCandidateIds: [], reason: null };
  }

  const closeOverall =
    top.overallScore - runnerUp.overallScore <= MATCH_THRESHOLDS.ambiguityDeltaThreshold;
  const closeIdentity =
    Math.abs(top.identityConfidence - runnerUp.identityConfidence) <= 0.15;
  const bothLackSerial =
    top.serialMatchStatus === 'not_available' &&
    runnerUp.serialMatchStatus === 'not_available';

  if (
    closeOverall &&
    (closeIdentity || bothLackSerial) &&
    runnerUp.overallScore >= MATCH_THRESHOLDS.candidateMinimum
  ) {
    const competing = sorted
      .filter((c) => top.overallScore - c.overallScore <= MATCH_THRESHOLDS.ambiguityDeltaThreshold)
      .map((c) => c.itemId);

    return {
      ambiguous: true,
      competingCandidateIds: competing,
      reason: `Multiple candidates (${competing.length}) share nearly identical product appearance and close scores (Δ=${(
        top.overallScore - runnerUp.overallScore
      ).toFixed(2)}) without decisive serial disambiguation. Additional ownership evidence is required.`,
    };
  }

  return { ambiguous: false, competingCandidateIds: [], reason: null };
}
