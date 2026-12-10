import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { CAMPUS_PRESETS } from '../../shared/constants.js';
import { haversineDistanceKm } from '../../shared/geo.js';
import type { LocationSearchResult } from '../../shared/schemas.js';
import { DistributedRateLimitStore } from '../security/rateLimitStore.js';
import { PostgresRepository } from '../storage/postgresRepository.js';
import type { Repository } from '../storage/repository.js';

const SearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(160),
  limit: z.coerce.number().int().min(1).max(8).optional().default(5),
});

const ReverseQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

const DistanceQuerySchema = z.object({
  lat1: z.coerce.number().min(-90).max(90),
  lng1: z.coerce.number().min(-180).max(180),
  lat2: z.coerce.number().min(-90).max(90),
  lng2: z.coerce.number().min(-180).max(180),
});

interface NominatimAddress {
  amenity?: string;
  building?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  state?: string;
  country?: string;
}

interface NominatimSearchItem {
  display_name?: string;
  name?: string;
  lat?: string;
  lon?: string;
  address?: NominatimAddress;
}

const USER_AGENT = 'ReClaimAI-LocationIntelligence/1.0 (Free OpenStreetMap Client)';
const NOMINATIM_MIN_INTERVAL_MS = 1100;

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export class OsmNominatimClient {
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private lastRequestAtMs = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly repo?: Repository;

  constructor(repo?: Repository) {
    this.repo = repo;
  }

  private async getCached<T>(key: string): Promise<T | null> {
    const mem = this.cache.get(key);
    if (mem && mem.expiresAtMs > Date.now()) {
      return mem.value as T;
    }
    if (mem) {
      this.cache.delete(key);
    }
    if (this.repo instanceof PostgresRepository) {
      try {
        const dbHit = await this.repo.getCachedGeocode<T>(key);
        if (dbHit !== null) {
          this.cache.set(key, { value: dbHit, expiresAtMs: Date.now() + 1000 * 60 * 30 });
          return dbHit;
        }
      } catch {
        // Non-fatal cache lookup error
      }
    }
    return null;
  }

  private async setCached(key: string, value: unknown, ttlSeconds = 3600): Promise<void> {
    if (this.cache.size > 500) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, { value, expiresAtMs: Date.now() + ttlSeconds * 1000 });
    if (this.repo instanceof PostgresRepository) {
      await this.repo.setCachedGeocode(key, value, ttlSeconds).catch(() => undefined);
    }
  }

  /**
   * Serializes outbound Nominatim requests with >= 1100 ms spacing per OSM usage policy.
   */
  private async scheduleRequest<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const elapsed = Date.now() - this.lastRequestAtMs;
      if (elapsed < NOMINATIM_MIN_INTERVAL_MS) {
        await new Promise((resolve) =>
          setTimeout(resolve, NOMINATIM_MIN_INTERVAL_MS - elapsed),
        );
      }
      this.lastRequestAtMs = Date.now();
      return fn();
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async searchPlaces(
    query: string,
    limit: number,
  ): Promise<{ results: LocationSearchResult[]; geocoderAvailable: boolean }> {
    const normalized = query.trim().toLowerCase();
    const presetMatches: LocationSearchResult[] = CAMPUS_PRESETS.filter(
      (p) =>
        p.name.toLowerCase().includes(normalized) ||
        p.zone.toLowerCase().includes(normalized),
    ).map((p) => ({
      displayName: `${p.name} (${p.zone})`,
      placeName: p.name,
      zone: p.zone,
      lat: p.lat,
      lng: p.lng,
      source: 'preset',
    }));

    const cacheKey = `search:${limit}:${normalized}`;
    const cached = await this.getCached<LocationSearchResult[]>(cacheKey);
    if (cached) {
      return {
        results: [...presetMatches, ...cached].slice(0, limit),
        geocoderAvailable: true,
      };
    }

    try {
      const osmResults = await this.scheduleRequest(async () => {
        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.searchParams.set('q', query);
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('addressdetails', '1');
        url.searchParams.set('limit', String(limit));

        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          throw new Error(`Nominatim HTTP ${res.status}`);
        }
        const raw = (await res.json()) as NominatimSearchItem[];
        return raw
          .map((item): LocationSearchResult | null => {
            const lat = Number(item.lat);
            const lng = Number(item.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
            const addr = item.address ?? {};
            const placeName =
              item.name?.trim() ||
              addr.amenity ||
              addr.building ||
              addr.road ||
              (item.display_name?.split(',')[0]?.trim() ?? 'Selected Location');
            const zone =
              addr.neighbourhood ||
              addr.suburb ||
              addr.city_district ||
              addr.city ||
              addr.town ||
              addr.village ||
              addr.state ||
              '';
            return {
              displayName: item.display_name || placeName,
              placeName: placeName.slice(0, 160),
              zone: zone.slice(0, 100),
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6)),
              source: 'nominatim',
            };
          })
          .filter((x): x is LocationSearchResult => Boolean(x));
      });

      await this.setCached(cacheKey, osmResults, 3600);
      return {
        results: [...presetMatches, ...osmResults].slice(0, limit),
        geocoderAvailable: true,
      };
    } catch {
      return {
        results: presetMatches.slice(0, limit),
        geocoderAvailable: false,
      };
    }
  }

  async reverseGeocode(
    lat: number,
    lng: number,
  ): Promise<{
    placeName: string | null;
    zone: string | null;
    displayName: string | null;
    geocoderAvailable: boolean;
  }> {
    // Check if near any known campus preset first (within 120m)
    for (const preset of CAMPUS_PRESETS) {
      if (haversineDistanceKm(lat, lng, preset.lat, preset.lng) <= 0.12) {
        return {
          placeName: preset.name,
          zone: preset.zone,
          displayName: `${preset.name}, ${preset.zone}`,
          geocoderAvailable: true,
        };
      }
    }

    // Round to 4 decimal places (~11m) to maximize cache hits & avoid redundant OSM requests
    const rLat = Number(lat.toFixed(4));
    const rLng = Number(lng.toFixed(4));
    const cacheKey = `reverse:${rLat}:${rLng}`;
    const cached = await this.getCached<{
      placeName: string | null;
      zone: string | null;
      displayName: string | null;
    }>(cacheKey);
    if (cached) {
      return { ...cached, geocoderAvailable: true };
    }

    try {
      const resolved = await this.scheduleRequest(async () => {
        const url = new URL('https://nominatim.openstreetmap.org/reverse');
        url.searchParams.set('lat', String(rLat));
        url.searchParams.set('lon', String(rLng));
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('addressdetails', '1');

        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          throw new Error(`Nominatim reverse HTTP ${res.status}`);
        }
        const raw = (await res.json()) as NominatimSearchItem;
        const addr = raw.address ?? {};
        const placeName =
          raw.name?.trim() ||
          addr.amenity ||
          addr.building ||
          addr.road ||
          (raw.display_name?.split(',')[0]?.trim() ?? null);
        const zone =
          addr.neighbourhood ||
          addr.suburb ||
          addr.city_district ||
          addr.city ||
          addr.town ||
          addr.village ||
          null;
        return {
          placeName: placeName ? placeName.slice(0, 160) : null,
          zone: zone ? zone.slice(0, 100) : null,
          displayName: raw.display_name ?? null,
        };
      });

      await this.setCached(cacheKey, resolved, 86400);
      return { ...resolved, geocoderAvailable: true };
    } catch {
      return {
        placeName: null,
        zone: null,
        displayName: null,
        geocoderAvailable: false,
      };
    }
  }
}

export function createLocationsRouter(deps: { repo: Repository }): Router {
  const router = Router();
  const nominatim = new OsmNominatimClient(deps.repo);

  const geocodeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    store: new DistributedRateLimitStore(deps.repo, 'locations'),
    message: { error: 'Location search rate limit exceeded. Please wait briefly.' },
  });

  router.get('/locations/search', geocodeLimiter, async (req, res, next) => {
    try {
      const parsed = SearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Provide a search query of at least 2 characters.',
        });
        return;
      }

      const data = await nominatim.searchPlaces(parsed.data.q, parsed.data.limit);
      res.json({
        results: data.results,
        geocoderAvailable: data.geocoderAvailable,
        attribution: '© OpenStreetMap contributors (Nominatim)',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/locations/reverse', geocodeLimiter, async (req, res, next) => {
    try {
      const parsed = ReverseQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid lat and lng coordinates are required.' });
        return;
      }

      const data = await nominatim.reverseGeocode(parsed.data.lat, parsed.data.lng);
      res.json({
        ...data,
        attribution: '© OpenStreetMap contributors (Nominatim)',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/locations/distance', (req, res) => {
    const parsed = DistanceQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid lat1, lng1, lat2, lng2 coordinates are required.' });
      return;
    }
    const distanceKm = Number(
      haversineDistanceKm(
        parsed.data.lat1,
        parsed.data.lng1,
        parsed.data.lat2,
        parsed.data.lng2,
      ).toFixed(4),
    );
    res.json({
      distanceKm,
      distanceMeters: Math.round(distanceKm * 1000),
    });
  });

  return router;
}
