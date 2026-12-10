import { describe, expect, it } from 'vitest';
import {
  comparePrivateSerials,
  computeMicroWearOverlap,
  detectCompetingCandidateAmbiguity,
  maskSerial,
} from '../../src/server/matching/fingerprint.js';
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
  microWear: {
    scratches: ['Diagonal 1cm scratch on top-left lid'],
    dents: [],
    stickers: ['Silver dot sticker inside hinge'],
    customMarkings: ['Initials ML'],
    wearSummary: 'Diagonal scratch on lid and inner sticker.',
  },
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

describe('Similarity, Fingerprinting & Composite Ranking', () => {
  it('computes accurate cosine similarity and handles mismatched lengths', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBe(1);
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBe(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBe(-1);
    expect(cosineSimilarity([1, 0], [1, 0, 1])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('compares private serials, handles tail-only vs complete conflicts, and masks cleanly', () => {
    expect(maskSerial('SN-SONY-7741-942K')).toBe('**********942K');
    expect(comparePrivateSerials('SN-SONY-7741-942K', 'snsony7741942k')).toBe('exact_match');
    expect(comparePrivateSerials('942K', 'SN-SONY-7741-942K')).toBe('partial_tail_match');
    expect(
      comparePrivateSerials(
        { value: '9421', isTailOnly: true },
        { value: '9421', isTailOnly: true },
      ),
    ).toBe('partial_tail_match');
    expect(comparePrivateSerials('SN-APPLE-1111-9421', 'SN-APPLE-9999-9421')).toBe(
      'mismatch_conflict',
    );
    expect(comparePrivateSerials('SN-1111-AAA1', 'SN-2222-BBB2')).toBe('mismatch_conflict');
    expect(comparePrivateSerials('', 'SN-2222-BBB2')).toBe('not_available');
  });

  it('distinguishes product similarity from identity disambiguation on identical items', () => {
    const identicalProductMatchedSerial = computeCompositeScore({
      visualSimilarity: 0.96,
      semanticSimilarity: 0.92,
      embeddingCosine: 0.94,
      lostExtracted: sampleTraitsA,
      foundExtracted: sampleTraitsB,
      lostPrivateSerial: 'SN-SONY-942K',
      foundPrivateSerial: 'SN-SONY-942K',
      lostLocation: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      foundLocation: { placeName: 'Library 2F', zone: 'North', lat: 17.445, lng: 78.35, radiusMeters: 250 },
      lostOccurredAt: '2026-12-10T09:00:00.000Z',
      foundOccurredAt: '2026-12-10T10:30:00.000Z',
    });

    expect(identicalProductMatchedSerial.productSimilarity).toBeGreaterThan(0.9);
    expect(identicalProductMatchedSerial.identityConfidence).toBeGreaterThan(0.9);
    expect(isCandidatePlausible(identicalProductMatchedSerial)).toBe(true);

    const identicalProductConflictingSerial = computeCompositeScore({
      visualSimilarity: 0.98,
      semanticSimilarity: 0.95,
      embeddingCosine: 0.96,
      lostExtracted: sampleTraitsA,
      foundExtracted: sampleTraitsB,
      lostPrivateSerial: 'SN-SONY-1111',
      foundPrivateSerial: 'SN-SONY-9999',
      lostLocation: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      foundLocation: { placeName: 'Library 2F', zone: 'North', lat: 17.445, lng: 78.35, radiusMeters: 250 },
      lostOccurredAt: '2026-12-10T09:00:00.000Z',
      foundOccurredAt: '2026-12-10T10:30:00.000Z',
    });

    // High visual product similarity, but identity disambiguation fails due to conflicting serials!
    expect(identicalProductConflictingSerial.productSimilarity).toBeGreaterThan(0.9);
    expect(identicalProductConflictingSerial.identityConfidence).toBeLessThan(0.15);
    expect(identicalProductConflictingSerial.serialMatchStatus).toBe('mismatch_conflict');
    expect(isCandidatePlausible(identicalProductConflictingSerial)).toBe(false);
  });

  it('computes attribute and micro-wear overlap and detects competing match ambiguity', () => {
    const wear = computeMicroWearOverlap(sampleTraitsA.microWear, sampleTraitsB.microWear);
    expect(wear.hasSignalsOnBoth).toBe(true);
    expect(wear.overlapScore).toBe(1);

    const attrScore = computeAttributeOverlapScore(
      'electronics',
      'electronics',
      sampleTraitsA,
      sampleTraitsB,
    );
    expect(attrScore).toBeGreaterThan(0.8);

    const ambiguity = detectCompetingCandidateAmbiguity([
      {
        itemId: 'item-1',
        overallScore: 0.78,
        identityConfidence: 0.52,
        serialMatchStatus: 'not_available',
        brand: 'Apple',
        primaryColor: 'Black',
      },
      {
        itemId: 'item-2',
        overallScore: 0.75,
        identityConfidence: 0.49,
        serialMatchStatus: 'not_available',
        brand: 'Apple',
        primaryColor: 'Black',
      },
    ]);
    expect(ambiguity.ambiguous).toBe(true);
    expect(ambiguity.competingCandidateIds).toEqual(['item-1', 'item-2']);
  });
});
