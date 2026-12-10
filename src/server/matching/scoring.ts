import { MATCH_SCORE_WEIGHTS, MATCH_THRESHOLDS } from '../../shared/constants.js';
import type {
  ExtractedCharacteristics,
  GeoLocation,
  ItemCategory,
  MatchScoreBreakdown,
} from '../../shared/schemas.js';
import {
  comparePrivateSerials,
  computeIdentityDisambiguation,
  computeMicroWearOverlap,
  type SerialInputSpec,
} from './fingerprint.js';
import { computeLocationScore } from './geo.js';
import { computeTemporalScore } from './temporal.js';

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number(Math.min(1, Math.max(-1, raw)).toFixed(4));
}

export function normalizeCosineToUnit(cosine: number): number {
  return Number(Math.min(1, Math.max(0, cosine)).toFixed(4));
}

export function computeAttributeOverlapScore(
  aCategory: ItemCategory,
  bCategory: ItemCategory,
  aTraits: ExtractedCharacteristics | null,
  bTraits: ExtractedCharacteristics | null,
): number {
  let score = aCategory === bCategory ? 0.35 : 0;
  if (!aTraits || !bTraits) return score;

  if (aTraits.category === bTraits.category) {
    score = Math.max(score, 0.35);
  }

  if (
    aTraits.brand &&
    bTraits.brand &&
    aTraits.brand.trim().toLowerCase() === bTraits.brand.trim().toLowerCase()
  ) {
    score += 0.25;
  }

  if (
    aTraits.primaryColor.trim().toLowerCase() === bTraits.primaryColor.trim().toLowerCase()
  ) {
    score += 0.15;
  }

  const kwA = new Set(aTraits.searchKeywords.map((k) => k.toLowerCase()));
  const kwB = new Set(bTraits.searchKeywords.map((k) => k.toLowerCase()));
  if (kwA.size > 0 && kwB.size > 0) {
    let intersection = 0;
    for (const k of kwA) {
      if (kwB.has(k)) intersection += 1;
    }
    const union = new Set([...kwA, ...kwB]).size;
    score += 0.25 * (intersection / union);
  }

  return Number(Math.min(1, Math.max(0, score)).toFixed(4));
}

export function computeCompositeScore(params: {
  visualSimilarity: number;
  semanticSimilarity: number;
  embeddingCosine: number;
  lostExtracted?: ExtractedCharacteristics | null;
  foundExtracted?: ExtractedCharacteristics | null;
  lostPrivateSerial?: string | SerialInputSpec | null;
  foundPrivateSerial?: string | SerialInputSpec | null;
  lostLocation: GeoLocation;
  foundLocation: GeoLocation;
  lostOccurredAt: string;
  foundOccurredAt: string;
}): MatchScoreBreakdown {
  const loc = computeLocationScore(params.lostLocation, params.foundLocation);
  const time = computeTemporalScore(params.lostOccurredAt, params.foundOccurredAt);

  const visual = Math.min(1, Math.max(0, params.visualSimilarity));
  const semantic = Math.min(1, Math.max(0, params.semanticSimilarity));
  const productSimilarity = Number(((visual * 0.55 + semantic * 0.45)).toFixed(4));

  const serialMatchStatus = comparePrivateSerials(
    params.lostPrivateSerial,
    params.foundPrivateSerial,
  );
  const wear = computeMicroWearOverlap(
    params.lostExtracted?.microWear,
    params.foundExtracted?.microWear,
  );

  const physicalFingerprintSignal =
    serialMatchStatus === 'exact_match'
      ? 1.0
      : serialMatchStatus === 'partial_tail_match'
        ? 0.85
        : serialMatchStatus === 'mismatch_conflict'
          ? 0.0
          : wear.hasSignalsOnBoth
            ? Math.max(0.2, wear.overlapScore)
            : 0.35;

  const identityConfidence = computeIdentityDisambiguation({
    serialMatchStatus,
    physicalMarkOverlap: wear.overlapScore,
    hasPhysicalSignalsOnBoth: wear.hasSignalsOnBoth,
    locationScore: loc.score,
    temporalScore: time.score,
    temporalDirectionValid: time.temporalDirectionValid,
  });

  let weighted =
    visual * MATCH_SCORE_WEIGHTS.visual +
    semantic * MATCH_SCORE_WEIGHTS.semantic +
    physicalFingerprintSignal * MATCH_SCORE_WEIGHTS.physicalFingerprint +
    loc.score * MATCH_SCORE_WEIGHTS.location +
    time.score * MATCH_SCORE_WEIGHTS.temporal;

  if (!time.temporalDirectionValid) {
    weighted *= 0.72;
  }

  // Serial mismatch means two identical products with different serials cannot score as a strong match
  if (serialMatchStatus === 'mismatch_conflict') {
    weighted = Math.min(weighted, 0.34);
  }

  return {
    overall: Number(Math.min(1, Math.max(0, weighted)).toFixed(4)),
    productSimilarity,
    visualSimilarity: Number(visual.toFixed(4)),
    semanticSimilarity: Number(semantic.toFixed(4)),
    physicalMarkOverlap: wear.overlapScore,
    identityConfidence,
    serialMatchStatus,
    embeddingCosine: Number(params.embeddingCosine.toFixed(4)),
    locationScore: loc.score,
    distanceKm: loc.distanceKm,
    temporalScore: time.score,
    timeDeltaHours: time.timeDeltaHours,
    temporalDirectionValid: time.temporalDirectionValid,
  };
}

export function isCandidatePlausible(breakdown: MatchScoreBreakdown): boolean {
  if (breakdown.serialMatchStatus === 'mismatch_conflict') {
    return false;
  }
  return (
    breakdown.distanceKm <= MATCH_THRESHOLDS.maxRadiusKm &&
    Math.abs(breakdown.timeDeltaHours) <= MATCH_THRESHOLDS.maxTimeWindowHours &&
    breakdown.overall >= MATCH_THRESHOLDS.candidateMinimum
  );
}
