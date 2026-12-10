import { describe, expect, it } from 'vitest';
import { computeLocationScore, haversineDistanceKm } from '../../src/server/matching/geo.js';
import { computeTemporalScore } from '../../src/server/matching/temporal.js';

describe('Geospatial matching (geo.ts)', () => {
  it('computes zero distance for identical coordinates', () => {
    const dist = haversineDistanceKm(17.4449, 78.3498, 17.4449, 78.3498);
    expect(dist).toBe(0);
  });

  it('computes accurate kilometer distance between campus buildings', () => {
    const dist = haversineDistanceKm(17.4449, 78.3498, 17.4539, 78.3498);
    // ~1 degree latitude = ~111.19 km, so 0.009 deg ~ 1.0 km
    expect(dist).toBeGreaterThan(0.95);
    expect(dist).toBeLessThan(1.05);
  });

  it('gives high location score inside overlapping uncertainty radius and decays with distance', () => {
    const near = computeLocationScore(
      { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      { placeName: 'Library Desk', zone: 'North', lat: 17.4451, lng: 78.35, radiusMeters: 250 },
    );
    expect(near.score).toBeGreaterThanOrEqual(0.88);
    expect(near.distanceKm).toBeLessThan(0.1);

    const far = computeLocationScore(
      { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      { placeName: 'Airport', zone: 'South', lat: 17.2403, lng: 78.4294, radiusMeters: 250 },
    );
    expect(far.distanceKm).toBeGreaterThan(20);
    expect(far.score).toBeLessThan(0.15);
  });
});

describe('Temporal matching (temporal.ts)', () => {
  it('scores plausible found-after-lost timestamps highly and decays smoothly', () => {
    const lost = '2026-12-10T08:00:00.000Z';
    const foundSameDay = '2026-12-10T11:30:00.000Z';
    const foundFiveDaysLater = '2026-12-15T08:00:00.000Z';

    const sameDay = computeTemporalScore(lost, foundSameDay);
    const fiveDays = computeTemporalScore(lost, foundFiveDaysLater);

    expect(sameDay.temporalDirectionValid).toBe(true);
    expect(sameDay.timeDeltaHours).toBe(3.5);
    expect(sameDay.score).toBeGreaterThan(0.95);

    expect(fiveDays.temporalDirectionValid).toBe(true);
    expect(fiveDays.score).toBeLessThan(sameDay.score);
    expect(fiveDays.score).toBeGreaterThan(0.45);
  });

  it('penalizes implausible reports where item was found days before lost', () => {
    const lost = '2026-12-10T12:00:00.000Z';
    const foundEarlier = '2026-12-08T12:00:00.000Z';
    const res = computeTemporalScore(lost, foundEarlier);

    expect(res.temporalDirectionValid).toBe(false);
    expect(res.timeDeltaHours).toBe(-48);
    expect(res.score).toBeLessThan(0.05);
  });

  it('handles malformed timestamps safely', () => {
    const res = computeTemporalScore('not-a-date', '2026-12-10T12:00:00.000Z');
    expect(res.temporalDirectionValid).toBe(false);
    expect(res.score).toBe(0);
  });
});
