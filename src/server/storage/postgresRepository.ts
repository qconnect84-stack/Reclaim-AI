import fs from 'node:fs/promises';
import { AdmissionError, assertClaimAdmission, reconcileClaimConflicts } from './admission.js';
import { FRAUD_LIMITS } from '../../shared/constants.js';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';
import type {
  AgentDecisionRecord,
  GeoLocation,
  ItemType,
  NotificationItem,
  RecoveryLocation,
  UserPublic,
} from '../../shared/schemas.js';
import { computePublicApproximateLocation, haversineDistanceKm } from '../matching/geo.js';
import type {
  AtomicApproveOutcome,
  AtomicRedeemOutcome,
  ClaimAttemptRecord,
  ItemListFilter,
  ItemRecord,
  MatchRecord,
  NearbyCandidateRecord,
  Repository,
  UserRecord,
} from './repository.js';
import { buildPublicSearchText } from './sqliteRepository.js';

export interface PostgresRepositoryOptions {
  connectionString: string;
  sslMode?: 'auto' | 'true' | 'false';
  sslCa?: string | null;
  maxConnections?: number;
  reuseSharedPool?: boolean;
}

const SHARED_PG_POOLS = (globalThis as {
  __reclaimPgPools?: Map<string, Pool>;
}).__reclaimPgPools ??= new Map<string, Pool>();

function buildPoolKey(connectionString: string, maxConnections: number): string {
  return `${maxConnections}:${connectionString}`;
}

export function resolvePgSsl(connectionString: string, sslMode: 'auto' | 'true' | 'false', ca?: string | null): false | { rejectUnauthorized: true; ca?: string } {
  const parsed = new URL(connectionString);
  const host = parsed.hostname.toLowerCase();
  const isLocal = ['localhost', '127.0.0.1', '[::1]', '::1', 'host.docker.internal'].includes(host);
  if (sslMode === 'false') {
    if (!isLocal) throw new Error('POSTGRES_SSL=false is permitted only for a local database.');
    return false;
  }
  if (sslMode === 'auto' && isLocal) return false;
  return { rejectUnauthorized: true, ...(ca ? {ca} : {}) };
}

export function stripPgSslOverrides(connectionString: string): string {
  const parsed = new URL(connectionString);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl', 'uselibpqcompat']) parsed.searchParams.delete(key);
  return parsed.toString();
}

function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val ?? '');
}

const CORE_POSTGRES_DDL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.items (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  reporter_name TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  private_notes TEXT NOT NULL DEFAULT '',
  private_serial_normalized TEXT NOT NULL DEFAULT '',
  private_serial_is_tail_only BOOLEAN NOT NULL DEFAULT FALSE,
  private_serial_masked TEXT,
  confidential_evidence TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  processing_status TEXT NOT NULL DEFAULT 'ready',
  processing_error TEXT,
  location_json JSONB NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  radius_meters INTEGER NOT NULL DEFAULT 250,
  is_private_address BOOLEAN NOT NULL DEFAULT FALSE,
  private_location_details TEXT NOT NULL DEFAULT '',
  public_location_json JSONB NOT NULL,
  public_lat DOUBLE PRECISION NOT NULL,
  public_lng DOUBLE PRECISION NOT NULL,
  public_radius_meters INTEGER NOT NULL DEFAULT 300,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL,
  image_key TEXT,
  image_mime_type TEXT,
  extracted_json JSONB,
  fingerprint_json JSONB,
  embedding_json JSONB NOT NULL,
  workflow_trace_json JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_type_status ON public.items(type, status);
CREATE INDEX IF NOT EXISTS idx_items_reporter ON public.items(reporter_id);
CREATE INDEX IF NOT EXISTS idx_items_idempotency ON public.items(reporter_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_items_exact_coords ON public.items(lat, lng);
CREATE INDEX IF NOT EXISTS idx_items_public_coords ON public.items(public_lat, public_lng);

CREATE TABLE IF NOT EXISTS public.matches (
  id TEXT PRIMARY KEY,
  lost_item_id TEXT NOT NULL,
  found_item_id TEXT NOT NULL,
  lost_reporter_id TEXT NOT NULL,
  found_reporter_id TEXT NOT NULL,
  status TEXT NOT NULL,
  scores_json JSONB NOT NULL,
  detective_reasoning TEXT NOT NULL,
  shared_traits_json JSONB NOT NULL,
  discrepancies_json JSONB NOT NULL,
  ambiguity_detected BOOLEAN NOT NULL DEFAULT FALSE,
  ambiguity_reason TEXT,
  competing_match_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  conflict_detected BOOLEAN NOT NULL DEFAULT FALSE,
  conflicting_match_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  fraud_risk TEXT NOT NULL DEFAULT 'low',
  fraud_signals_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  additional_evidence_requested BOOLEAN NOT NULL DEFAULT FALSE,
  additional_evidence_prompt TEXT,
  additional_evidence_entries_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  manual_review_reason TEXT,
  resolution_status TEXT NOT NULL DEFAULT 'pending',
  verification_questions_json JSONB NOT NULL,
  claimant_answers_json JSONB NOT NULL,
  verification_evaluation_json JSONB,
  safe_meetup_suggestion TEXT,
  private_recovery_location_json JSONB,
  recovery_issued_to_user_id TEXT,
  recovery_pin_hash TEXT,
  recovery_pin_sealed TEXT,
  recovery_token_id TEXT,
  recovery_token_signed TEXT,
  recovery_expires_at TIMESTAMPTZ,
  recovery_used_at TIMESTAMPTZ,
  pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
  recovered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(lost_item_id, found_item_id)
);

CREATE INDEX IF NOT EXISTS idx_matches_reporters ON public.matches(lost_reporter_id, found_reporter_id);
CREATE INDEX IF NOT EXISTS idx_matches_found_item ON public.matches(found_item_id);
CREATE INDEX IF NOT EXISTS idx_matches_lost_item ON public.matches(lost_item_id);

CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  match_id TEXT,
  item_id TEXT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.agent_decisions (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  match_id TEXT,
  agent_name TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  signals_json JSONB NOT NULL,
  actor_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_decisions_match ON public.agent_decisions(match_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_decisions_item ON public.agent_decisions(item_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.claim_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  match_id TEXT,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claim_attempts_user ON public.claim_attempts(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.geocode_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hit_count INTEGER NOT NULL DEFAULT 1,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON public.rate_limits(reset_at);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'items_processing_status_check'
  ) THEN
    ALTER TABLE public.items DROP CONSTRAINT items_processing_status_check;
  END IF;
  ALTER TABLE public.items
    ADD CONSTRAINT items_processing_status_check
    CHECK (processing_status IN ('ready', 'perception_failed', 'matching_failed'));
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

CREATE OR REPLACE FUNCTION public.haversine_distance_km(
  lat1 DOUBLE PRECISION,
  lng1 DOUBLE PRECISION,
  lat2 DOUBLE PRECISION,
  lng2 DOUBLE PRECISION
)
RETURNS DOUBLE PRECISION
LANGUAGE SQL
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT 6371.0088 * (2 * ATAN2(
    SQRT(
      LEAST(1.0, GREATEST(0.0,
        POWER(SIN(RADIANS(lat2 - lat1) / 2), 2) +
        COS(RADIANS(lat1)) * COS(RADIANS(lat2)) *
        POWER(SIN(RADIANS(lng2 - lng1) / 2), 2)
      ))
    ),
    SQRT(
      LEAST(1.0, GREATEST(0.0, 1.0 - (
        POWER(SIN(RADIANS(lat2 - lat1) / 2), 2) +
        COS(RADIANS(lat1)) * COS(RADIANS(lat2)) *
        POWER(SIN(RADIANS(lng2 - lng1) / 2), 2)
      )))
    )
  ));
$$;
`;

export class PostgresRepository implements Repository {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;
  private initPromise: Promise<void> | null = null;

  constructor(options: PostgresRepositoryOptions) {
    const maxConnections = Math.min(20, Math.max(1, options.maxConnections ?? 5));
    const ssl = resolvePgSsl(options.connectionString, options.sslMode ?? 'auto', options.sslCa);
    const poolKey = JSON.stringify([buildPoolKey(options.connectionString, maxConnections), ssl]);
    const existingPool = options.reuseSharedPool
      ? SHARED_PG_POOLS.get(poolKey)
      : undefined;

    if (existingPool) {
      this.pool = existingPool;
      this.ownsPool = false;
    } else {
      this.pool = new Pool({
        connectionString: stripPgSslOverrides(options.connectionString),
        ssl,
        max: maxConnections,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        allowExitOnIdle: true,
      });
      if (options.reuseSharedPool) {
        SHARED_PG_POOLS.set(poolKey, this.pool);
        this.ownsPool = false;
      } else {
        this.ownsPool = true;
      }
    }
  }

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const probe = await this.pool.query<{ has_items: boolean; has_limits: boolean; has_requests: boolean }>(
          `SELECT
            to_regclass('public.items') IS NOT NULL AS has_items,
            to_regclass('public.rate_limits') IS NOT NULL AS has_limits,
            to_regclass('public.report_requests') IS NOT NULL AS has_requests`,
        );
        const row = probe.rows[0];
        if (!row?.has_requests) await this.pool.query(`CREATE TABLE IF NOT EXISTS public.report_requests (
          reporter_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL, item_id TEXT NOT NULL,
          PRIMARY KEY (reporter_id, idempotency_key));
          ALTER TABLE public.report_requests ENABLE ROW LEVEL SECURITY;`);
        if (!row?.has_items || !row?.has_limits) {
          await this.pool.query(CORE_POSTGRES_DDL);
        }
      })().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    await this.initPromise;
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private mapUserRow(row: Record<string, unknown>): UserRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      passwordHash: String(row.password_hash),
      role: row.role === 'steward' ? 'steward' : 'member',
      isDemo: Boolean(row.is_demo),
      createdAt: toIsoString(row.created_at),
    };
  }

  async createUser(user: UserRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.users (id, name, email, password_hash, role, is_demo, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        user.id,
        user.name,
        user.email.toLowerCase(),
        user.passwordHash,
        user.role,
        user.isDemo,
        user.createdAt,
      ],
    );
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.users WHERE email = $1 LIMIT 1',
      [email.toLowerCase()],
    );
    return res.rows[0] ? this.mapUserRow(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.users WHERE id = $1 LIMIT 1',
      [id],
    );
    return res.rows[0] ? this.mapUserRow(res.rows[0]) : null;
  }

  async listDemoUsers(): Promise<UserPublic[]> {
    const res = await this.pool.query(
      'SELECT id, name, email, role, created_at FROM public.users WHERE is_demo = TRUE ORDER BY created_at ASC',
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      role: row.role === 'steward' ? 'steward' : 'member',
      createdAt: toIsoString(row.created_at),
    }));
  }

  private mapItemRow(row: Record<string, unknown>): ItemRecord {
    return {
      id: String(row.id),
      reporterId: String(row.reporter_id),
      reporterName: String(row.reporter_name),
      type: row.type === 'found' ? 'found' : 'lost',
      title: String(row.title),
      category: String(row.category) as ItemRecord['category'],
      description: String(row.description),
      privateNotes: String(row.private_notes ?? ''),
      privateSerialNormalized: String(row.private_serial_normalized ?? ''),
      privateSerialIsTailOnly: Boolean(row.private_serial_is_tail_only),
      privateSerialMasked: row.private_serial_masked
        ? String(row.private_serial_masked)
        : null,
      confidentialEvidence: String(row.confidential_evidence ?? ''),
      idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
      processingStatus:
        row.processing_status === 'perception_failed'
          ? 'perception_failed'
          : row.processing_status === 'matching_failed'
            ? 'matching_failed'
            : 'ready',
      processingError: row.processing_error ? String(row.processing_error) : null,
      location: parseJsonColumn<GeoLocation>(row.location_json, {
        placeName: 'Unknown',
        zone: '',
        lat: Number(row.lat ?? 0),
        lng: Number(row.lng ?? 0),
        radiusMeters: Number(row.radius_meters ?? 250),
      }),
      publicLocation: row.public_location_json
        ? parseJsonColumn<GeoLocation>(row.public_location_json, {
            placeName: 'Approximate Area',
            zone: '',
            lat: Number(row.public_lat ?? 0),
            lng: Number(row.public_lng ?? 0),
            radiusMeters: Number(row.public_radius_meters ?? 300),
          })
        : null,
      privateLocationDetails: String(row.private_location_details ?? ''),
      occurredAt: toIsoString(row.occurred_at),
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at),
      status: String(row.status) as ItemRecord['status'],
      imageKey: row.image_key ? String(row.image_key) : null,
      imageMimeType: row.image_mime_type ? String(row.image_mime_type) : null,
      extracted: parseJsonColumn(row.extracted_json, null),
      fingerprint: parseJsonColumn(row.fingerprint_json, null),
      embedding: parseJsonColumn(row.embedding_json, []),
      workflowTrace: parseJsonColumn(row.workflow_trace_json, []),
    };
  }

  private resolvePublicLocation(item: ItemRecord): GeoLocation {
    return (
      item.publicLocation ??
      computePublicApproximateLocation({
        itemId: item.id,
        location: item.location,
      })
    );
  }

  async createItem(item: ItemRecord, client?: PoolClient): Promise<void> {
    const pubLoc = this.resolvePublicLocation(item);
    await (client ?? this.pool).query(
      `INSERT INTO public.items (
        id, reporter_id, reporter_name, type, title, category, description,
        private_notes, private_serial_normalized, private_serial_is_tail_only,
        private_serial_masked, confidential_evidence, idempotency_key,
        processing_status, processing_error,
        location_json, lat, lng, radius_meters, is_private_address, private_location_details,
        public_location_json, public_lat, public_lng, public_radius_meters,
        occurred_at, created_at, updated_at,
        status, image_key, image_mime_type, extracted_json, fingerprint_json,
        embedding_json, workflow_trace_json
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10,
        $11, $12, $13,
        $14, $15,
        $16::jsonb, $17, $18, $19, $20, $21,
        $22::jsonb, $23, $24, $25,
        $26, $27, $28,
        $29, $30, $31, $32::jsonb, $33::jsonb,
        $34::jsonb, $35::jsonb
      )`,
      [
        item.id,
        item.reporterId,
        item.reporterName,
        item.type,
        item.title,
        item.category,
        item.description,
        item.privateNotes,
        item.privateSerialNormalized,
        item.privateSerialIsTailOnly,
        item.privateSerialMasked,
        item.confidentialEvidence,
        item.idempotencyKey,
        item.processingStatus,
        item.processingError,
        JSON.stringify(item.location),
        item.location.lat,
        item.location.lng,
        Math.round(item.location.radiusMeters ?? 250),
        Boolean(item.location.isPrivateAddress),
        item.privateLocationDetails ?? '',
        JSON.stringify(pubLoc),
        pubLoc.lat,
        pubLoc.lng,
        Math.round(pubLoc.radiusMeters ?? 300),
        item.occurredAt,
        item.createdAt,
        item.updatedAt,
        item.status,
        item.imageKey,
        item.imageMimeType,
        item.extracted ? JSON.stringify(item.extracted) : null,
        item.fingerprint ? JSON.stringify(item.fingerprint) : null,
        JSON.stringify(item.embedding),
        JSON.stringify(item.workflowTrace),
      ],
    );
  }

  async updateItem(item: ItemRecord, client?: PoolClient): Promise<void> {
    const runner = client ?? this.pool;
    const pubLoc = this.resolvePublicLocation(item);
    await runner.query(
      `UPDATE public.items SET
        title = $1, category = $2, description = $3, private_notes = $4,
        private_serial_normalized = $5, private_serial_is_tail_only = $6,
        private_serial_masked = $7, confidential_evidence = $8,
        processing_status = $9, processing_error = $10,
        location_json = $11::jsonb, lat = $12, lng = $13, radius_meters = $14,
        is_private_address = $15, private_location_details = $16,
        public_location_json = $17::jsonb, public_lat = $18, public_lng = $19, public_radius_meters = $20,
        occurred_at = $21, updated_at = $22, status = $23,
        image_key = $24, image_mime_type = $25, extracted_json = $26::jsonb, fingerprint_json = $27::jsonb,
        embedding_json = $28::jsonb, workflow_trace_json = $29::jsonb
       WHERE id = $30 AND status NOT IN ('closed', 'recovered')`,
      [
        item.title,
        item.category,
        item.description,
        item.privateNotes,
        item.privateSerialNormalized,
        item.privateSerialIsTailOnly,
        item.privateSerialMasked,
        item.confidentialEvidence,
        item.processingStatus,
        item.processingError,
        JSON.stringify(item.location),
        item.location.lat,
        item.location.lng,
        Math.round(item.location.radiusMeters ?? 250),
        Boolean(item.location.isPrivateAddress),
        item.privateLocationDetails ?? '',
        JSON.stringify(pubLoc),
        pubLoc.lat,
        pubLoc.lng,
        Math.round(pubLoc.radiusMeters ?? 300),
        item.occurredAt,
        item.updatedAt,
        item.status,
        item.imageKey,
        item.imageMimeType,
        item.extracted ? JSON.stringify(item.extracted) : null,
        item.fingerprint ? JSON.stringify(item.fingerprint) : null,
        JSON.stringify(item.embedding),
        JSON.stringify(item.workflowTrace),
        item.id,
      ],
    );
  }

  async getItemById(id: string): Promise<ItemRecord | null> {
    const res = await this.pool.query('SELECT * FROM public.items WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? this.mapItemRow(res.rows[0]) : null;
  }

  async findItemByIdempotencyKey(
    reporterId: string,
    idempotencyKey: string,
  ): Promise<ItemRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.items WHERE reporter_id = $1 AND idempotency_key = $2 LIMIT 1',
      [reporterId, idempotencyKey],
    );
    return res.rows[0] ? this.mapItemRow(res.rows[0]) : null;
  }

  async listItems(filter: ItemListFilter = {}): Promise<ItemRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const addParam = (val: unknown): string => {
      params.push(val);
      return `$${params.length}`;
    };

    if (filter.type) {
      clauses.push(`type = ${addParam(filter.type)}`);
    }
    if (filter.category) {
      clauses.push(`category = ${addParam(filter.category)}`);
    }
    if (filter.status) {
      clauses.push(`status = ${addParam(filter.status)}`);
    }
    if (filter.reporterId) {
      clauses.push(`reporter_id = ${addParam(filter.reporterId)}`);
    }

    const hasGeoFilter =
      typeof filter.nearLat === 'number' &&
      Number.isFinite(filter.nearLat) &&
      typeof filter.nearLng === 'number' &&
      Number.isFinite(filter.nearLng);

    let orderSql = 'ORDER BY created_at DESC';
    if (hasGeoFilter) {
      const latParam = addParam(filter.nearLat);
      const lngParam = addParam(filter.nearLng);
      const radiusKm =
        typeof filter.radiusKm === 'number' && Number.isFinite(filter.radiusKm)
          ? filter.radiusKm
          : 50;
      const radParam = addParam(radiusKm);

      // Bounding box pre-filter + exact SQL Haversine radius filter over privacy-preserving public coordinates
      const latDelta = radiusKm / 111.045;
      const cosLat = Math.max(0.1, Math.cos(((filter.nearLat ?? 0) * Math.PI) / 180));
      const lngDelta = radiusKm / (111.045 * cosLat);
      const minLatP = addParam((filter.nearLat ?? 0) - latDelta);
      const maxLatP = addParam((filter.nearLat ?? 0) + latDelta);
      const minLngP = addParam((filter.nearLng ?? 0) - lngDelta);
      const maxLngP = addParam((filter.nearLng ?? 0) + lngDelta);

      clauses.push(`public_lat BETWEEN ${minLatP} AND ${maxLatP}`);
      clauses.push(`public_lng BETWEEN ${minLngP} AND ${maxLngP}`);
      clauses.push(
        `public.haversine_distance_km(${latParam}, ${lngParam}, public_lat, public_lng) <= ${radParam}`,
      );
      orderSql = `ORDER BY public.haversine_distance_km(${latParam}, ${lngParam}, public_lat, public_lng) ASC, created_at DESC`;
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT * FROM public.items ${where} ${orderSql}`,
      params,
    );

    let items = res.rows.map((r) => this.mapItemRow(r));
    if (filter.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      items = items.filter((item) => buildPublicSearchText(item).includes(q));
    }
    return items;
  }

  async listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const res = await this.pool.query(
      `SELECT * FROM public.items
       WHERE type = $1 AND status IN ('open', 'matched', 'needs_review')
       ORDER BY created_at DESC`,
      [opposite],
    );
    return res.rows.map((r) => this.mapItemRow(r));
  }

  async listOpenOppositeItemsNearby(
    sourceType: ItemType,
    originLat: number,
    originLng: number,
    maxRadiusKm: number,
  ): Promise<NearbyCandidateRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const latDelta = maxRadiusKm / 111.045;
    const cosLat = Math.max(0.1, Math.cos((originLat * Math.PI) / 180));
    const lngDelta = maxRadiusKm / (111.045 * cosLat);

    const res = await this.pool.query(
      `SELECT *,
        public.haversine_distance_km($2, $3, lat, lng) AS sql_distance_km
       FROM public.items
       WHERE type = $1
         AND status IN ('open', 'matched', 'needs_review')
         AND lat BETWEEN $4 AND $5
         AND lng BETWEEN $6 AND $7
         AND public.haversine_distance_km($2, $3, lat, lng) <= $8
       ORDER BY sql_distance_km ASC, created_at DESC`,
      [
        opposite,
        originLat,
        originLng,
        originLat - latDelta,
        originLat + latDelta,
        originLng - lngDelta,
        originLng + lngDelta,
        maxRadiusKm,
      ],
    );

    return res.rows.map((r) => {
      const item = this.mapItemRow(r);
      const distanceKm = Number(
        r.sql_distance_km ??
          haversineDistanceKm(originLat, originLng, item.location.lat, item.location.lng),
      );
      return { item, distanceKm };
    });
  }

  private mapMatchRow(row: Record<string, unknown>): MatchRecord {
    return {
      id: String(row.id),
      lostItemId: String(row.lost_item_id),
      foundItemId: String(row.found_item_id),
      lostReporterId: String(row.lost_reporter_id),
      foundReporterId: String(row.found_reporter_id),
      status: String(row.status) as MatchRecord['status'],
      scores: parseJsonColumn(row.scores_json, {} as MatchRecord['scores']),
      detectiveReasoning: String(row.detective_reasoning),
      sharedTraits: parseJsonColumn(row.shared_traits_json, []),
      discrepancies: parseJsonColumn(row.discrepancies_json, []),
      ambiguityDetected: Boolean(row.ambiguity_detected),
      ambiguityReason: row.ambiguity_reason ? String(row.ambiguity_reason) : null,
      competingMatchIds: parseJsonColumn(row.competing_match_ids_json, []),
      conflictDetected: Boolean(row.conflict_detected),
      conflictingMatchIds: parseJsonColumn(row.conflicting_match_ids_json, []),
      fraudRisk: (row.fraud_risk ? String(row.fraud_risk) : 'low') as MatchRecord['fraudRisk'],
      fraudSignals: parseJsonColumn(row.fraud_signals_json, []),
      additionalEvidenceRequested: Boolean(row.additional_evidence_requested),
      additionalEvidencePrompt: row.additional_evidence_prompt
        ? String(row.additional_evidence_prompt)
        : null,
      additionalEvidenceEntries: parseJsonColumn(row.additional_evidence_entries_json, []),
      manualReviewReason: row.manual_review_reason ? String(row.manual_review_reason) : null,
      resolutionStatus: (row.resolution_status
        ? String(row.resolution_status)
        : 'pending') as MatchRecord['resolutionStatus'],
      verificationQuestions: parseJsonColumn(row.verification_questions_json, []),
      claimantAnswers: parseJsonColumn(row.claimant_answers_json, []),
      verificationEvaluation: parseJsonColumn(row.verification_evaluation_json, null),
      safeMeetupSuggestion: row.safe_meetup_suggestion
        ? String(row.safe_meetup_suggestion)
        : null,
      privateRecoveryLocation: parseJsonColumn<RecoveryLocation | null>(
        row.private_recovery_location_json,
        null,
      ),
      recoveryIssuedToUserId: row.recovery_issued_to_user_id
        ? String(row.recovery_issued_to_user_id)
        : null,
      recoveryPinHash: row.recovery_pin_hash ? String(row.recovery_pin_hash) : null,
      recoveryPinSealed: row.recovery_pin_sealed ? String(row.recovery_pin_sealed) : null,
      recoveryTokenId: row.recovery_token_id ? String(row.recovery_token_id) : null,
      recoveryTokenSigned: row.recovery_token_signed
        ? String(row.recovery_token_signed)
        : null,
      recoveryExpiresAt: row.recovery_expires_at ? toIsoString(row.recovery_expires_at) : null,
      recoveryUsedAt: row.recovery_used_at ? toIsoString(row.recovery_used_at) : null,
      pinFailedAttempts: Number(row.pin_failed_attempts ?? 0),
      recoveredAt: row.recovered_at ? toIsoString(row.recovered_at) : null,
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at),
    };
  }

  private async updateMatchWithRunner(
    match: MatchRecord,
    runner: Pool | PoolClient,
  ): Promise<void> {
    await runner.query(
      `UPDATE public.matches SET
        status = $1, scores_json = $2::jsonb, detective_reasoning = $3,
        shared_traits_json = $4::jsonb, discrepancies_json = $5::jsonb,
        ambiguity_detected = $6, ambiguity_reason = $7, competing_match_ids_json = $8::jsonb,
        conflict_detected = $9, conflicting_match_ids_json = $10::jsonb,
        fraud_risk = $11, fraud_signals_json = $12::jsonb,
        additional_evidence_requested = $13, additional_evidence_prompt = $14, additional_evidence_entries_json = $15::jsonb,
        manual_review_reason = $16, resolution_status = $17,
        verification_questions_json = $18::jsonb, claimant_answers_json = $19::jsonb,
        verification_evaluation_json = $20::jsonb, safe_meetup_suggestion = $21,
        private_recovery_location_json = $22::jsonb,
        recovery_issued_to_user_id = $23, recovery_pin_hash = $24,
        recovery_pin_sealed = $25, recovery_token_id = $26,
        recovery_token_signed = $27, recovery_expires_at = $28,
        recovery_used_at = $29, pin_failed_attempts = $30,
        recovered_at = $31, updated_at = $32
       WHERE id = $33`,
      [
        match.status,
        JSON.stringify(match.scores),
        match.detectiveReasoning,
        JSON.stringify(match.sharedTraits),
        JSON.stringify(match.discrepancies),
        match.ambiguityDetected,
        match.ambiguityReason,
        JSON.stringify(match.competingMatchIds),
        match.conflictDetected,
        JSON.stringify(match.conflictingMatchIds),
        match.fraudRisk,
        JSON.stringify(match.fraudSignals),
        match.additionalEvidenceRequested,
        match.additionalEvidencePrompt,
        JSON.stringify(match.additionalEvidenceEntries),
        match.manualReviewReason,
        match.resolutionStatus,
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.privateRecoveryLocation ? JSON.stringify(match.privateRecoveryLocation) : null,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveryUsedAt,
        match.pinFailedAttempts,
        match.recoveredAt,
        match.updatedAt,
        match.id,
      ],
    );
  }

  private async insertMatch(match: MatchRecord, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO public.matches (
        id, lost_item_id, found_item_id, lost_reporter_id, found_reporter_id,
        status, scores_json, detective_reasoning, shared_traits_json, discrepancies_json,
        ambiguity_detected, ambiguity_reason, competing_match_ids_json,
        conflict_detected, conflicting_match_ids_json,
        fraud_risk, fraud_signals_json,
        additional_evidence_requested, additional_evidence_prompt, additional_evidence_entries_json,
        manual_review_reason, resolution_status,
        verification_questions_json, claimant_answers_json, verification_evaluation_json,
        safe_meetup_suggestion, private_recovery_location_json,
        recovery_issued_to_user_id, recovery_pin_hash,
        recovery_pin_sealed, recovery_token_id, recovery_token_signed,
        recovery_expires_at, recovery_used_at, pin_failed_attempts,
        recovered_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7::jsonb, $8, $9::jsonb, $10::jsonb,
        $11, $12, $13::jsonb,
        $14, $15::jsonb,
        $16, $17::jsonb,
        $18, $19, $20::jsonb,
        $21, $22,
        $23::jsonb, $24::jsonb, $25::jsonb,
        $26, $27::jsonb,
        $28, $29,
        $30, $31, $32,
        $33, $34, $35,
        $36, $37, $38
      )`,
      [
        match.id,
        match.lostItemId,
        match.foundItemId,
        match.lostReporterId,
        match.foundReporterId,
        match.status,
        JSON.stringify(match.scores),
        match.detectiveReasoning,
        JSON.stringify(match.sharedTraits),
        JSON.stringify(match.discrepancies),
        match.ambiguityDetected,
        match.ambiguityReason,
        JSON.stringify(match.competingMatchIds),
        match.conflictDetected,
        JSON.stringify(match.conflictingMatchIds),
        match.fraudRisk,
        JSON.stringify(match.fraudSignals),
        match.additionalEvidenceRequested,
        match.additionalEvidencePrompt,
        JSON.stringify(match.additionalEvidenceEntries),
        match.manualReviewReason,
        match.resolutionStatus,
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.privateRecoveryLocation ? JSON.stringify(match.privateRecoveryLocation) : null,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveryUsedAt,
        match.pinFailedAttempts,
        match.recoveredAt,
        match.createdAt,
        match.updatedAt,
      ],
    );
  }

  async updateMatch(match: MatchRecord): Promise<void> {
    await this.updateMatchWithRunner(match, this.pool);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    const res = await this.pool.query('SELECT * FROM public.matches WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? this.mapMatchRow(res.rows[0]) : null;
  }

  async findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.matches WHERE lost_item_id = $1 AND found_item_id = $2 LIMIT 1',
      [lostItemId, foundItemId],
    );
    return res.rows[0] ? this.mapMatchRow(res.rows[0]) : null;
  }

  async listMatchesForFoundItem(foundItemId: string): Promise<MatchRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.matches WHERE found_item_id = $1 ORDER BY updated_at DESC',
      [foundItemId],
    );
    return res.rows.map((r) => this.mapMatchRow(r));
  }

  async listMatchesForLostItem(lostItemId: string): Promise<MatchRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.matches WHERE lost_item_id = $1 ORDER BY updated_at DESC',
      [lostItemId],
    );
    return res.rows.map((r) => this.mapMatchRow(r));
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.matches
       WHERE lost_reporter_id = $1 OR found_reporter_id = $1
       ORDER BY updated_at DESC`,
      [userId],
    );
    return res.rows.map((r) => this.mapMatchRow(r));
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const res = await this.pool.query('SELECT * FROM public.matches ORDER BY updated_at DESC');
    return res.rows.map((r) => this.mapMatchRow(r));
  }

  async approveRecoveryAtomic(params: {
    matchId: string;
    reviewerId: string;
    reviewerName: string;
    isSteward: boolean;
    renewOnly: boolean;
    manualReviewReason?: string | null;
    safeMeetupSuggestion?: string | null;
    privateRecoveryLocation?: RecoveryLocation | null;
    recoveryPinHash: string;
    recoveryPinSealed: string;
    recoveryTokenId: string;
    recoveryTokenSigned: string;
    recoveryExpiresAt: string;
    nowIso: string;
  }): Promise<AtomicApproveOutcome> {
    return this.withTransaction(async (client) => {
      const matchRes = await client.query(
        'SELECT * FROM public.matches WHERE id = $1 FOR UPDATE',
        [params.matchId],
      );
      if (!matchRes.rows[0]) {
        return { ok: false, statusCode: 404, error: 'Match case not found.' };
      }
      const match = this.mapMatchRow(matchRes.rows[0]);

      if (match.foundReporterId !== params.reviewerId && !params.isSteward) {
        return {
          ok: false,
          statusCode: 403,
          error: 'Only the finder or an authorized human steward/admin can approve recovery.',
        };
      }
      if (match.status === 'recovered' || match.recoveryUsedAt) {
        return { ok: false, statusCode: 409, error: 'This match has already been recovered.' };
      }
      if (match.status === 'dismissed' || match.resolutionStatus === 'resolved_rejected') {
        return {
          ok: false,
          statusCode: 409,
          error: 'Dismissed or rejected matches cannot be approved for recovery.',
        };
      }

      const [lostRes, foundRes] = await Promise.all([
        client.query('SELECT * FROM public.items WHERE id = $1 FOR UPDATE', [match.lostItemId]),
        client.query('SELECT * FROM public.items WHERE id = $1 FOR UPDATE', [match.foundItemId]),
      ]);
      if (!lostRes.rows[0] || !foundRes.rows[0]) {
        return { ok: false, statusCode: 404, error: 'Associated lost/found items missing.' };
      }
      const lostItem = this.mapItemRow(lostRes.rows[0]);
      const foundItem = this.mapItemRow(foundRes.rows[0]);

      if (
        lostItem.status === 'recovered' ||
        lostItem.status === 'closed' ||
        foundItem.status === 'recovered' ||
        foundItem.status === 'closed'
      ) {
        return {
          ok: false,
          statusCode: 409,
          error: 'An associated item is already recovered or closed and cannot start a new recovery.',
        };
      }

      if (params.renewOnly) {
        if (match.status !== 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Handover code renewal is only allowed for approved recovery cases.',
          };
        }
      } else {
        if (match.status === 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Match is already approved for recovery. Use renew-code if the PIN expired.',
          };
        }

        const conflictsRes = await client.query(
          `SELECT * FROM public.matches
           WHERE (found_item_id = $1 OR lost_item_id = $2)
             AND id != $3
             AND status IN ('approved_for_recovery', 'recovered')
           FOR UPDATE`,
          [match.foundItemId, match.lostItemId, match.id],
        );
        if (conflictsRes.rows.length > 0) {
          return {
            ok: false,
            statusCode: 409,
            error: 'Another match already holds an active or completed recovery for one of these items.',
          };
        }

        const escalated =
          match.conflictDetected ||
          match.ambiguityDetected ||
          match.fraudRisk === 'high' ||
          match.status === 'manual_review_required' ||
          match.resolutionStatus === 'unresolved_manual_review';

        if (escalated && !params.isSteward) {
          return {
            ok: false,
            statusCode: 403,
            error:
              'This escalated case (conflict, ambiguity, high fraud risk, or manual review) requires Steward/Admin verification.',
          };
        }
        if (!params.isSteward && match.claimantAnswers.length === 0) {
          return {
            ok: false,
            statusCode: 400,
            error: 'Claimant must answer verification questions before approval.',
          };
        }
        if (!params.isSteward && match.status !== 'verification_passed') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Finder can only approve after ownership verification has passed; otherwise route to Steward manual review.',
          };
        }
      }

      const dismissedSiblings: MatchRecord[] = [];
      if (!params.renewOnly) {
        const siblingsRes = await client.query(
          `SELECT * FROM public.matches
           WHERE (found_item_id = $1 OR lost_item_id = $2)
             AND id != $3
             AND status NOT IN ('dismissed', 'recovered')
           FOR UPDATE`,
          [match.foundItemId, match.lostItemId, match.id],
        );
        for (const sRow of siblingsRes.rows) {
          const sib = this.mapMatchRow(sRow);
          const dismissed: MatchRecord = {
            ...sib,
            status: 'dismissed',
            resolutionStatus: 'resolved_rejected',
            manualReviewReason: `Competing claim closed in favor of approved recovery (${params.reviewerName}).`,
            updatedAt: params.nowIso,
          };
          await this.updateMatchWithRunner(dismissed, client);
          dismissedSiblings.push(dismissed);
        }
      }

      const updatedMatch: MatchRecord = {
        ...match,
        status: 'approved_for_recovery',
        resolutionStatus: 'resolved_approved',
        manualReviewReason:
          params.manualReviewReason !== undefined
            ? params.manualReviewReason
            : match.manualReviewReason,
        safeMeetupSuggestion: params.safeMeetupSuggestion ?? match.safeMeetupSuggestion,
        privateRecoveryLocation:
          params.privateRecoveryLocation !== undefined
            ? params.privateRecoveryLocation
            : match.privateRecoveryLocation ?? null,
        recoveryIssuedToUserId: match.lostReporterId,
        recoveryPinHash: params.recoveryPinHash,
        recoveryPinSealed: params.recoveryPinSealed,
        recoveryTokenId: params.recoveryTokenId,
        recoveryTokenSigned: params.recoveryTokenSigned,
        recoveryExpiresAt: params.recoveryExpiresAt,
        recoveryUsedAt: null,
        pinFailedAttempts: 0,
        updatedAt: params.nowIso,
      };
      await this.updateMatchWithRunner(updatedMatch, client);

      for (const it of [lostItem, foundItem]) {
        const updatedTrace = it.workflowTrace.map((step) =>
          step.stage === 'verification_agent'
            ? {
                ...step,
                status: 'completed' as const,
                completedAt: params.nowIso,
                summary: `Ownership approved via human-in-the-loop review by ${params.reviewerName}.`,
              }
            : step,
        );
        await this.updateItem(
          {
            ...it,
            status: 'recovery_pending',
            updatedAt: params.nowIso,
            workflowTrace: updatedTrace,
          },
          client,
        );
      }

      return { ok: true, match: updatedMatch, dismissedSiblings };
    });
  }

  async completeRecoveryAtomic(params: {
    matchId: string;
    verifierId: string;
    isSteward: boolean;
    nowIso: string;
    maxPinAttempts: number;
    verifyPin: (match: MatchRecord) => boolean;
    verifyToken?: (match: MatchRecord) => boolean;
  }): Promise<AtomicRedeemOutcome> {
    return this.withTransaction(async (client) => {
      const matchRes = await client.query(
        'SELECT * FROM public.matches WHERE id = $1 FOR UPDATE',
        [params.matchId],
      );
      if (!matchRes.rows[0]) {
        return {
          ok: false,
          reason: 'not_found',
          statusCode: 404,
          error: 'Match case not found.',
        };
      }
      const match = this.mapMatchRow(matchRes.rows[0]);

      if (match.foundReporterId !== params.verifierId && !params.isSteward) {
        return {
          ok: false,
          reason: 'forbidden',
          statusCode: 403,
          error: 'Only the finder or an authorized steward can finalize item handoff.',
        };
      }
      if (match.recoveryUsedAt || match.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'Single-use handover code has already been redeemed for this recovery.',
        };
      }
      if (match.status !== 'approved_for_recovery') {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Match must be approved via human verification before redeeming the handover code.',
        };
      }
      if (!match.recoveryPinHash || !match.recoveryExpiresAt) {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Recovery handover code metadata missing or invalidated.',
        };
      }
      if (new Date(match.recoveryExpiresAt).getTime() <= new Date(params.nowIso).getTime()) {
        return {
          ok: false,
          reason: 'expired',
          statusCode: 410,
          error: 'Recovery handover code has expired. Please renew the handover code.',
        };
      }
      if (params.verifyToken && !params.verifyToken(match)) {
        return {
          ok: false,
          reason: 'invalid_token',
          statusCode: 403,
          error: 'Invalid or expired signed recovery token.',
        };
      }

      const [lostRes, foundRes] = await Promise.all([
        client.query('SELECT * FROM public.items WHERE id = $1 FOR UPDATE', [match.lostItemId]),
        client.query('SELECT * FROM public.items WHERE id = $1 FOR UPDATE', [match.foundItemId]),
      ]);
      if (!lostRes.rows[0] || !foundRes.rows[0]) {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 404,
          error: 'Associated lost/found items missing.',
        };
      }
      const lostItem = this.mapItemRow(lostRes.rows[0]);
      const foundItem = this.mapItemRow(foundRes.rows[0]);

      if (lostItem.status === 'recovered' || foundItem.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'One of the associated items has already been recovered.',
        };
      }

      if (!params.verifyPin(match)) {
        const nextAttempts = match.pinFailedAttempts + 1;
        const locked = nextAttempts >= params.maxPinAttempts;
        const failedMatch: MatchRecord = {
          ...match,
          pinFailedAttempts: nextAttempts,
          status: locked ? 'manual_review_required' : match.status,
          resolutionStatus: locked ? 'unresolved_manual_review' : match.resolutionStatus,
          fraudRisk: locked ? 'high' : match.fraudRisk,
          fraudSignals: locked
            ? Array.from(
                new Set([
                  ...match.fraudSignals,
                  `Single-use handover code brute-force lockout after ${nextAttempts} wrong PIN attempts.`,
                ]),
              )
            : match.fraudSignals,
          recoveryPinHash: locked ? null : match.recoveryPinHash,
          recoveryPinSealed: locked ? null : match.recoveryPinSealed,
          manualReviewReason: locked
            ? 'Handover code invalidated after 3 wrong PIN attempts; escalated to admin review.'
            : match.manualReviewReason,
          updatedAt: params.nowIso,
        };
        await this.updateMatchWithRunner(failedMatch, client);
        return {
          ok: false,
          reason: 'invalid_pin',
          statusCode: 403,
          attempts: nextAttempts,
          locked,
          match: failedMatch,
          error: locked
            ? 'Handover code invalidated after too many failed attempts. Case routed to manual review.'
            : `Incorrect 6-digit handover code (${nextAttempts}/${params.maxPinAttempts} attempts).`,
        };
      }

      const completed: MatchRecord = {
        ...match,
        status: 'recovered',
        resolutionStatus: 'resolved_approved',
        recoveryUsedAt: params.nowIso,
        recoveredAt: params.nowIso,
        recoveryPinHash: null,
        recoveryPinSealed: null,
        updatedAt: params.nowIso,
      };
      await this.updateMatchWithRunner(completed, client);

      for (const item of [lostItem, foundItem]) {
        const updatedTrace = item.workflowTrace.map((step) =>
          step.stage === 'recovery_agent'
            ? {
                ...step,
                status: 'completed' as const,
                completedAt: params.nowIso,
                toolsInvoked: ['single_use_pin_hmac', 'handoff_ledger'],
                summary:
                  'Item Successfully Reclaimed — single-use handover code verified and invalidated.',
              }
            : step,
        );
        await this.updateItem(
          {
            ...item,
            status: 'recovered',
            updatedAt: params.nowIso,
            workflowTrace: updatedTrace,
          },
          client,
        );
      }

      const lingeringRes = await client.query(
        `SELECT * FROM public.matches
         WHERE (found_item_id = $1 OR lost_item_id = $2)
           AND id != $3
           AND status NOT IN ('dismissed', 'recovered')
         FOR UPDATE`,
        [match.foundItemId, match.lostItemId, match.id],
      );
      for (const row of lingeringRes.rows) {
        const sib = this.mapMatchRow(row);
        await this.updateMatchWithRunner(
          {
            ...sib,
            status: 'dismissed',
            resolutionStatus: 'resolved_rejected',
            manualReviewReason: 'Item was recovered under another verified match.',
            updatedAt: params.nowIso,
          },
          client,
        );
      }

      return { ok: true, match: completed };
    });
  }

  async createNotification(notification: NotificationItem): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.notifications (id, user_id, match_id, item_id, type, title, message, read, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        notification.id,
        notification.userId,
        notification.matchId,
        notification.itemId,
        notification.type,
        notification.title,
        notification.message,
        notification.read,
        notification.createdAt,
      ],
    );
  }

  async listNotificationsForUser(userId: string): Promise<NotificationItem[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      [userId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      matchId: row.match_id ? String(row.match_id) : null,
      itemId: row.item_id ? String(row.item_id) : null,
      type: String(row.type) as NotificationItem['type'],
      title: String(row.title),
      message: String(row.message),
      read: Boolean(row.read),
      createdAt: toIsoString(row.created_at),
    }));
  }

  async markNotificationRead(id: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      'UPDATE public.notifications SET read = TRUE WHERE id = $1 AND user_id = $2',
      [id, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private mapDecisionRow(row: Record<string, unknown>): AgentDecisionRecord {
    return {
      id: String(row.id),
      itemId: row.item_id ? String(row.item_id) : null,
      matchId: row.match_id ? String(row.match_id) : null,
      agentName: String(row.agent_name),
      action: String(row.action),
      outcome: String(row.outcome) as AgentDecisionRecord['outcome'],
      reasoning: String(row.reasoning),
      signals: parseJsonColumn(row.signals_json, {}),
      actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
      createdAt: toIsoString(row.created_at),
    };
  }

  async recordDecision(decision: AgentDecisionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.agent_decisions (
        id, item_id, match_id, agent_name, action, outcome, reasoning, signals_json, actor_user_id, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
      [
        decision.id,
        decision.itemId,
        decision.matchId,
        decision.agentName,
        decision.action,
        decision.outcome,
        decision.reasoning,
        JSON.stringify(decision.signals),
        decision.actorUserId,
        decision.createdAt,
      ],
    );
  }

  async listDecisionsForMatch(matchId: string): Promise<AgentDecisionRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.agent_decisions WHERE match_id = $1 ORDER BY created_at ASC',
      [matchId],
    );
    return res.rows.map((r) => this.mapDecisionRow(r));
  }

  async listDecisionsForItem(itemId: string): Promise<AgentDecisionRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.agent_decisions WHERE item_id = $1 ORDER BY created_at ASC',
      [itemId],
    );
    return res.rows.map((r) => this.mapDecisionRow(r));
  }

  async listRecentDecisions(limit = 100): Promise<AgentDecisionRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.agent_decisions ORDER BY created_at DESC LIMIT $1',
      [limit],
    );
    return res.rows.map((r) => this.mapDecisionRow(r));
  }

  async recordClaimAttempt(attempt: ClaimAttemptRecord, client?: PoolClient): Promise<void> {
    await (client ?? this.pool).query(
      `INSERT INTO public.claim_attempts (id, user_id, match_id, action, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [attempt.id, attempt.userId, attempt.matchId, attempt.action, attempt.createdAt],
    );
  }

  private async admissionTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
  }

  async createMatch(match: MatchRecord): Promise<void> {
    await this.admissionTransaction(async (client) => {
      const rows = await client.query('SELECT status FROM public.items WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', [[match.lostItemId, match.foundItemId]]);
      if (rows.rows.some((r) => r.status === 'closed' || r.status === 'recovered')) throw new AdmissionError('Cannot match a closed or recovered report.');
      await this.insertMatch(match, client);
    });
  }

  async acceptReportAtomic(item: ItemRecord, requestHash: string) {
    return this.admissionTransaction(async (client) => {
      if (item.idempotencyKey) {
        // Serializes the same caller/key on every server process, including legacy-key detection.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([item.reporterId, item.idempotencyKey])]);
        const prior = await client.query('SELECT * FROM public.report_requests WHERE reporter_id = $1 AND idempotency_key = $2', [item.reporterId, item.idempotencyKey]);
        if (prior.rows[0]) {
          if (prior.rows[0].request_hash !== requestHash) throw new AdmissionError('Idempotency key was used with different report content. Use a new key.');
          const row = await client.query('SELECT * FROM public.items WHERE id = $1', [prior.rows[0].item_id]);
          if (!row.rows[0]) throw new AdmissionError('Prior report is unavailable. Use a new idempotency key.');
          return {item: this.mapItemRow(row.rows[0]), deduplicated: true};
        }
        const legacy = await client.query('SELECT id FROM public.items WHERE reporter_id = $1 AND idempotency_key = $2', [item.reporterId, item.idempotencyKey]);
        if (legacy.rows.length) throw new AdmissionError('This legacy idempotency key has no request hash. Use a new key.');
        await client.query('INSERT INTO public.report_requests VALUES ($1, $2, $3, $4)', [item.reporterId, item.idempotencyKey, requestHash, item.id]);
      }
      await this.createItem(item, client);
      return {item, deduplicated: false};
    });
  }

  async commitDirectClaimAtomic(input: {foundItemId: string; attempt: ClaimAttemptRecord; item: ItemRecord | null; match: MatchRecord | null}): Promise<void> {
    await this.admissionTransaction(async (client) => {
      // The user lock serializes quotas across different found items.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['claim-user:' + input.attempt.userId]);
      const foundRows = await client.query('SELECT * FROM public.items WHERE id = $1 FOR UPDATE', [input.foundItemId]);
      const found = foundRows.rows[0] ? this.mapItemRow(foundRows.rows[0]) : null;
      const matchRows = await client.query('SELECT * FROM public.matches WHERE found_item_id = $1', [input.foundItemId]);
      const matches = matchRows.rows.map((r) => this.mapMatchRow(r));
      const attemptRows = await client.query('SELECT * FROM public.claim_attempts WHERE user_id = $1 AND action = $2 AND created_at >= $3', [input.attempt.userId, 'claim_created', new Date(Date.now() - FRAUD_LIMITS.claimWindowHours*3600000)]);
      const attempts = attemptRows.rows.map((r) => ({id: String(r.id), userId: String(r.user_id), matchId: r.match_id, action: r.action as ClaimAttemptRecord['action'], createdAt: toIsoString(r.created_at)}));
      assertClaimAdmission(found, input.attempt.userId, matches, attempts);
      if (input.item && input.match) {
        const others = reconcileClaimConflicts(input.match, matches);
        await this.createItem(input.item, client);
        await this.insertMatch(input.match, client);
        for (const other of others) await this.updateMatchWithRunner(other, client);
        if (others.length && found) await this.updateItem({...found, status: 'needs_review', updatedAt: input.match.updatedAt}, client);
      }
      await this.recordClaimAttempt({...input.attempt, createdAt: new Date().toISOString()}, client);
    });
  }

  async listClaimAttemptsForUser(userId: string): Promise<ClaimAttemptRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.claim_attempts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200',
      [userId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      matchId: row.match_id ? String(row.match_id) : null,
      action: String(row.action) as ClaimAttemptRecord['action'],
      createdAt: toIsoString(row.created_at),
    }));
  }

  async getCachedGeocode<T>(cacheKey: string): Promise<T | null> {
    const res = await this.pool.query(
      'SELECT payload_json FROM public.geocode_cache WHERE cache_key = $1 AND expires_at > NOW() LIMIT 1',
      [cacheKey],
    );
    if (!res.rows[0]) return null;
    return parseJsonColumn<T | null>(res.rows[0].payload_json, null);
  }

  async setCachedGeocode(cacheKey: string, payload: unknown, ttlSeconds = 86400): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.geocode_cache (cache_key, payload_json, expires_at)
       VALUES ($1, $2::jsonb, NOW() + ($3 || ' seconds')::interval)
       ON CONFLICT (cache_key) DO UPDATE SET payload_json = EXCLUDED.payload_json, expires_at = EXCLUDED.expires_at`,
      [cacheKey, JSON.stringify(payload), String(ttlSeconds)],
    );
  }

  async incrementRateLimit(
    key: string,
    windowMs: number,
  ): Promise<{ totalHits: number; resetTime: Date }> {
    const safeWindowMs = Math.max(1000, Math.round(windowMs));
    const res = await this.pool.query<{ hit_count: number; reset_at: Date }>(
      `INSERT INTO public.rate_limits (bucket_key, hit_count, reset_at)
       VALUES ($1, 1, NOW() + ($2 || ' milliseconds')::interval)
       ON CONFLICT (bucket_key) DO UPDATE SET
         hit_count = CASE
           WHEN public.rate_limits.reset_at <= NOW() THEN 1
           ELSE public.rate_limits.hit_count + 1
         END,
         reset_at = CASE
           WHEN public.rate_limits.reset_at <= NOW() THEN NOW() + ($2 || ' milliseconds')::interval
           ELSE public.rate_limits.reset_at
         END
       RETURNING hit_count, reset_at`,
      [key, String(safeWindowMs)],
    );
    const row = res.rows[0];
    return {
      totalHits: Number(row?.hit_count ?? 1),
      resetTime: row?.reset_at instanceof Date ? row.reset_at : new Date(Date.now() + safeWindowMs),
    };
  }

  async resetRateLimit(key: string): Promise<void> {
    await this.pool.query('DELETE FROM public.rate_limits WHERE bucket_key = $1', [key]);
  }
}