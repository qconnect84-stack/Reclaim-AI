import type { GeoLocation } from './schemas.js';

export const EARTH_RADIUS_KM = 6371.0088;

export function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return 0;
  }
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const a =
    sinDLat * sinDLat +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * sinDLng * sinDLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return EARTH_RADIUS_KM * c;
}

export function formatDistanceKm(distanceKm: number): string {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return '0 m';
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m`;
  }
  return `${distanceKm.toFixed(distanceKm < 10 ? 2 : 1)} km`;
}

/**
 * Deterministic 32-bit FNV-1a hash used for non-cryptographic client/public fallback seeding.
 */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Shifts a coordinate by `distanceMeters` along `bearingRad` on the spherical Earth model.
 */
export function offsetCoordinates(
  lat: number,
  lng: number,
  distanceMeters: number,
  bearingRad: number,
): { lat: number; lng: number } {
  const angularDistance = distanceMeters / (EARTH_RADIUS_KM * 1000);
  const lat1 = toRadians(lat);
  const lng1 = toRadians(lng);

  const sinLat2 =
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearingRad);
  const lat2 = Math.asin(Math.min(1, Math.max(-1, sinLat2)));

  const y = Math.sin(bearingRad) * Math.sin(angularDistance) * Math.cos(lat1);
  const x = Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2);
  const lng2 = lng1 + Math.atan2(y, x);

  const nextLat = (lat2 * 180) / Math.PI;
  let nextLng = (lng2 * 180) / Math.PI;
  if (nextLng > 180) nextLng -= 360;
  if (nextLng < -180) nextLng += 360;

  return {
    lat: Number(Math.min(90, Math.max(-90, nextLat)).toFixed(6)),
    lng: Number(Math.min(180, Math.max(-180, nextLng)).toFixed(6)),
  };
}

/**
 * Computes a deterministic privacy-preserving approximate public location.
 * - Never reveals the exact private coordinates directly to public viewers.
 * - Keeps the real coordinate safely inside the returned public `radiusMeters` circle.
 * - Stable across refreshes for the same item ID so attackers cannot triangulate across requests.
 */
export function buildApproximatePublicLocation(params: {
  itemId: string;
  location: GeoLocation;
  seedSalt?: string;
}): GeoLocation {
  const publicRadiusMeters = Math.max(300, Math.round(params.location.radiusMeters ?? 250));
  const seedBase = `${params.seedSalt ?? 'reclaim-public-geo'}:${params.itemId}`;
  const h1 = fnv1aHash(`${seedBase}:bearing`);
  const h2 = fnv1aHash(`${seedBase}:fraction`);

  const bearingRad = (h1 / 0xffffffff) * Math.PI * 2;
  // Offset between 35% and 65% of public radius so true point is off-center yet always inside the circle
  const offsetFraction = 0.35 + (h2 / 0xffffffff) * 0.3;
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
