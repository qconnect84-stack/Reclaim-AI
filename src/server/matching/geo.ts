import crypto from 'node:crypto';
import type { GeoLocation } from '../../shared/schemas.js';
import {
  buildApproximatePublicLocation,
  haversineDistanceKm,
  offsetCoordinates,
} from '../../shared/geo.js';

export { haversineDistanceKm };

export function computePublicApproximateLocation(params: {
  itemId: string;
  location: GeoLocation;
  secret?: string;
}): GeoLocation {
  if (!params.secret) {
    return buildApproximatePublicLocation({
      itemId: params.itemId,
      location: params.location,
    });
  }

  const publicRadiusMeters = Math.max(300, Math.round(params.location.radiusMeters ?? 250));
  const hmac = crypto
    .createHmac('sha256', params.secret)
    .update(`public-geo:${params.itemId}`)
    .digest();

  const bearingInt = hmac.readUInt32BE(0);
  const fracInt = hmac.readUInt32BE(4);
  const bearingRad = (bearingInt / 0xffffffff) * Math.PI * 2;
  const offsetFraction = 0.35 + (fracInt / 0xffffffff) * 0.3;
  const offsetMeters = publicRadiusMeters * offsetFraction;

  const shifted = offsetCoordinates(
    params.location.lat,
    params.location.lng,
    offsetMeters,
    bearingRad,
  );

  const zoneText = params.location.zone?.trim();
  const maskedPlaceName = params.location.isPrivateAddress
    ? zoneText
      ? `${zoneText} (Approximate Area)`
      : 'Approximate Area (Private Address Hidden)'
    : params.location.placeName;

  return {
    placeName: maskedPlaceName,
    zone: params.location.zone ?? '',
    lat: shifted.lat,
    lng: shifted.lng,
    radiusMeters: publicRadiusMeters,
    isPrivateAddress: Boolean(params.location.isPrivateAddress),
  };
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
