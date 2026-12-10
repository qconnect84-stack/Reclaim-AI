import type { GeoLocation } from '../../shared/schemas.js';

const EARTH_RADIUS_KM = 6371.0088;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function computeLocationScore(
  a: GeoLocation,
  b: GeoLocation,
): { distanceKm: number; score: number } {
  const distanceKm = haversineDistanceKm(a.lat, a.lng, b.lat, b.lng);
  const combinedRadiusKm = ((a.radiusMeters ?? 250) + (b.radiusMeters ?? 250)) / 1000;

  // Same place or overlapping search radius gets near-1.0 score
  if (distanceKm <= Math.max(0.15, combinedRadiusKm)) {
    const overlapScore = 1 - (distanceKm / Math.max(0.3, combinedRadiusKm * 2)) * 0.12;
    return {
      distanceKm: Number(distanceKm.toFixed(3)),
      score: Number(Math.min(1, Math.max(0.88, overlapScore)).toFixed(4)),
    };
  }

  // Smooth exponential decay: 2 km -> ~0.78, 5 km -> ~0.54, 15 km -> ~0.16, 30+ km -> near 0
  const decay = Math.exp(-distanceKm / 8.0);
  const sameZoneBoost =
    a.zone && b.zone && a.zone.trim().toLowerCase() === b.zone.trim().toLowerCase() ? 0.08 : 0;

  return {
    distanceKm: Number(distanceKm.toFixed(3)),
    score: Number(Math.min(1, Math.max(0, decay + sameZoneBoost)).toFixed(4)),
  };
}
