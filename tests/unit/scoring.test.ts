import { describe, expect, it } from 'vitest';
import {
  computeAttributeOverlapScore,
  computeCompositeScore,
  cosineSimilarity,
  isCandidatePlausible,
} from '../../src/server/matching/scoring.js';
import type { ExtractedCharacteristics } from '../../src/shared/schemas.js';

const sampleTraitsA: ExtractedCharacteristics = {
  normalizedTitle: 'Black Wireless Earbuds Case',
  category: 'electronics',
  brand: 'Sony',
  modelOrEdition: 'WF-1000XM5',
  primaryColor: 'Black',
  secondaryColors: ['Silver'],
  materials: ['Plastic'],
  distinctiveFeatures: ['Small scuff on lid'],
  conditionNotes: 'Good',
  visibleTextOrIdentifiers: [],
  privateProofCues: ['Left earbud missing'],
  searchKeywords: ['sony', 'earbuds', 'black', 'charging', 'case'],
  visualSummary: 'Matte black earbuds charging case.',
};

const sampleTraitsB: ExtractedCharacteristics = {
  ...sampleTraitsA,
  normalizedTitle: 'Dark Sony Charging Case',
  searchKeywords: ['sony', 'black', 'charging', 'earphones'],
};

describe('Similarity & Composite Ranking (scoring.ts)', () => {
  it('computes accurate cosine similarity and handles mismatched lengths', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBe(1);
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBe(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBe(-1);
    expect(cosineSimilarity([1, 0], [1, 0, 1])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('scores attribute overlap across category, brand, color, and keywords', () => {
    const score = computeAttributeOverlapScore(
      'electronics',
      'electronics',
      sampleTraitsA,
      sampleTraitsB,
    );
    expect(score).toBeGreaterThan(0.8);

    const mismatch = computeAttributeOverlapScore('keys', 'bags', null, null);
    expect(mismatch).toBe(0);
  });

  it('combines visual, semantic, location, and temporal scores with plausibility gating', () => {
    const good = computeCompositeScore({
      visualSimilarity: 0.9,
      semanticSimilarity: 0.85,
      embeddingCosine: 0.88,
      lostLocation: {
        placeName: 'Library',
        zone: 'North',
        lat: 17.4449,
        lng: 78.3498,
        radiusMeters: 250,
      },
      foundLocation: {
        placeName: 'Library 2F',
        zone: 'North',
        lat: 17.445,
        lng: 78.35,
        radiusMeters: 250,
      },
      lostOccurredAt: '2026-12-10T09:00:00.000Z',
      foundOccurredAt: '2026-12-10T10:30:00.000Z',
    });

    expect(good.overall).toBeGreaterThan(0.85);
    expect(isCandidatePlausible(good)).toBe(true);

    const weak = computeCompositeScore({
      visualSimilarity: 0.2,
      semanticSimilarity: 0.2,
      embeddingCosine: 0.15,
      lostLocation: {
        placeName: 'Library',
        zone: 'North',
        lat: 17.4449,
        lng: 78.3498,
        radiusMeters: 250,
      },
      foundLocation: {
        placeName: 'Downtown',
        zone: 'South',
        lat: 17.34,
        lng: 78.48,
        radiusMeters: 250,
      },
      lostOccurredAt: '2026-12-10T09:00:00.000Z',
      foundOccurredAt: '2026-12-10T10:00:00.000Z',
    });

    expect(weak.overall).toBeLessThan(0.5);
    expect(isCandidatePlausible(weak)).toBe(false);
  });
});
