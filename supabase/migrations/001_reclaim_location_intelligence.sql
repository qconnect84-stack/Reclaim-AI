-- ReClaim AI — Supabase PostgreSQL Schema & Location Intelligence Migration
-- Enables free geospatial discovery (Haversine distance in SQL), privacy-preserving
-- approximate public item locations, and private verified recovery handoff locations.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users table
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('member', 'steward')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Items table (stores precise private coordinates internally + precomputed approximate public coordinates)
CREATE TABLE IF NOT EXISTS public.items (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reporter_name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  private_notes TEXT NOT NULL DEFAULT '',
  private_serial_normalized TEXT NOT NULL DEFAULT '',
  private_serial_is_tail_only BOOLEAN NOT NULL DEFAULT FALSE,
  private_serial_masked TEXT,
  confidential_evidence TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  processing_status TEXT NOT NULL DEFAULT 'ready' CHECK (processing_status IN ('ready', 'matching_failed')),
  processing_error TEXT,
  -- Exact reporter location (strictly server-side / owner / steward)
  location_json JSONB NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  radius_meters INTEGER NOT NULL DEFAULT 250,
  is_private_address BOOLEAN NOT NULL DEFAULT FALSE,
  private_location_details TEXT NOT NULL DEFAULT '',
  -- Privacy-preserving approximate public location (safe for public map & feed)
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

-- 3. Matches table (stores private verified recovery location revealed only after approval)
CREATE TABLE IF NOT EXISTS public.matches (
  id TEXT PRIMARY KEY,
  lost_item_id TEXT NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  found_item_id TEXT NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  lost_reporter_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  found_reporter_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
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

-- 4. Notifications table
CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  match_id TEXT,
  item_id TEXT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, created_at DESC);

-- 5. Auditable Agent Decision Log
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

-- 6. Fraud & Claim Velocity Attempts
CREATE TABLE IF NOT EXISTS public.claim_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  match_id TEXT,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claim_attempts_user ON public.claim_attempts(user_id, created_at DESC);

-- 7. OpenStreetMap Nominatim Geocode Cache (strictly respects OSM tile/geocoder usage limits)
CREATE TABLE IF NOT EXISTS public.geocode_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. SQL Haversine Distance Function (mean Earth radius = 6371.0088 km)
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

-- 9. Privacy-safe public items view (never exposes exact coordinates, private notes, or serials)
CREATE OR REPLACE VIEW public.public_items_view AS
SELECT
  id,
  reporter_id,
  reporter_name,
  type,
  title,
  category,
  description,
  public_location_json AS location_json,
  public_lat AS lat,
  public_lng AS lng,
  public_radius_meters AS radius_meters,
  occurred_at,
  created_at,
  updated_at,
  status,
  processing_status,
  image_key
FROM public.items;

-- 10. SQL Nearby Public Item Discovery Function (Haversine radius filter over approximate public coordinates)
CREATE OR REPLACE FUNCTION public.find_nearby_public_items(
  origin_lat DOUBLE PRECISION,
  origin_lng DOUBLE PRECISION,
  radius_km DOUBLE PRECISION DEFAULT 10.0,
  item_type_filter TEXT DEFAULT NULL
)
RETURNS TABLE (
  id TEXT,
  type TEXT,
  title TEXT,
  category TEXT,
  public_location_json JSONB,
  distance_km DOUBLE PRECISION,
  occurred_at TIMESTAMPTZ,
  status TEXT
)
LANGUAGE SQL
STABLE
AS $$
  SELECT
    i.id,
    i.type,
    i.title,
    i.category,
    i.public_location_json,
    public.haversine_distance_km(origin_lat, origin_lng, i.public_lat, i.public_lng) AS distance_km,
    i.occurred_at,
    i.status
  FROM public.items i
  WHERE (item_type_filter IS NULL OR i.type = item_type_filter)
    AND i.public_lat BETWEEN origin_lat - (radius_km / 111.045) AND origin_lat + (radius_km / 111.045)
    AND i.public_lng BETWEEN origin_lng - (radius_km / GREATEST(0.1, 111.045 * COS(RADIANS(origin_lat))))
                         AND origin_lng + (radius_km / GREATEST(0.1, 111.045 * COS(RADIANS(origin_lat))))
    AND public.haversine_distance_km(origin_lat, origin_lng, i.public_lat, i.public_lng) <= radius_km
  ORDER BY distance_km ASC, i.created_at DESC;
$$;

-- 11. Row Level Security hardening for Supabase PostgREST exposure
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.claim_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geocode_cache ENABLE ROW LEVEL SECURITY;

-- Service role / backend connection owns full access; deny direct anon reads on raw private tables
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')
     AND NOT EXISTS (
       SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'items' AND policyname = 'service_role_full_items'
     ) THEN
    EXECUTE 'CREATE POLICY service_role_full_items ON public.items FOR ALL TO service_role USING (true) WITH CHECK (true)';
  END IF;
END $$;
