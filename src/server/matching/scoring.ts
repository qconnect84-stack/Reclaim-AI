import { MATCH_SCORE_WEIGHTS, MATCH_THRESHOLDS } from '../../shared/constants.js';
import type { ExtractedCharacteristics, MatchScoreBreakdown } from '../../shared/schemas.js';
import { computeLocationScore } from './geo.js';
import { computeTemporalScore } from './temporal.js';
import type { GeoLocation, ItemCategory } from '../../shared/schemas.js';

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
  // Multimodal embeddings of related items usually fall in [0.45, 0.95], unrelated < 0.35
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
  lostLocation: GeoLocation;
  foundLocation: GeoLocation;
  lostOccurredAt: string;
  foundOccurredAt: string;
}): MatchScoreBreakdown {
  const loc = computeLocationScore(params.lostLocation, params.foundLocation);
  const time = computeTemporalScore(params.lostOccurredAt, params.foundOccurredAt);

  const visual = Math.min(1, Math.max(0, params.visualSimilarity));
  const semantic = Math.min(1, Math.max(0, params.semanticSimilarity));

  const weighted =
    visual * MATCH_SCORE_WEIGHTS.visual +
    semantic * MATCH_SCORE_WEIGHTS.semantic +
    loc.score * MATCH_SCORE_WEIGHTS.location +
    time.score * MATCH_SCORE_WEIGHTS.temporal;

  // Penalize impossible chronological order slightly further so false positives don't float up
  const finalOverall = time.temporalDirectionValid ? weighted : weighted * 0.72;

  return {
    overall: Number(Math.min(1, Math.max(0, finalOverall)).toFixed(4)),
    visualSimilarity: Number(visual.toFixed(4)),
    semanticSimilarity: Number(semantic.toFixed(4)),
    embeddingCosine: Number(params.embeddingCosine.toFixed(4)),
    locationScore: loc.score,
    distanceKm: loc.distanceKm,
    temporalScore: time.score,
    timeDeltaHours: time.timeDeltaHours,
    temporalDirectionValid: time.temporalDirectionValid,
  };
}

export function isCandidatePlausible(breakdown: MatchScoreBreakdown): boolean {
  return (
    breakdown.distanceKm <= MATCH_THRESHOLDS.maxRadiusKm &&
    Math.abs(breakdown.timeDeltaHours) <= MATCH_THRESHOLDS.maxTimeWindowHours &&
    breakdown.overall >= MATCH_THRESHOLDS.candidateMinimum
  );
}
