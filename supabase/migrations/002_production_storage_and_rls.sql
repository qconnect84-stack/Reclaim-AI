-- ReClaim AI — Production Deployment Migration (Vercel + Supabase PostgreSQL & Storage)
-- Builds on 001_reclaim_location_intelligence.sql without duplicating base schema tables.

-- 1. Broaden durable processing_status constraint to preserve reports even if initial perception fails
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
END $$;

-- 2. Distributed rate-limiting store for multi-instance serverless execution on Vercel
CREATE TABLE IF NOT EXISTS public.rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hit_count INTEGER NOT NULL DEFAULT 1,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON public.rate_limits(reset_at);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

-- 3. Complete Row Level Security policies across all private operational tables
-- Direct anon/authenticated PostgREST access remains denied; Express API connects as backend service_role.
DO $$
DECLARE
  tbl TEXT;
  pol TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    FOR tbl IN
      SELECT unnest(ARRAY[
        'users',
        'items',
        'matches',
        'notifications',
        'agent_decisions',
        'claim_attempts',
        'geocode_cache',
        'rate_limits'
      ])
    LOOP
      pol := 'service_role_full_' || tbl;
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = pol
      ) THEN
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
          pol,
          tbl
        );
      END IF;
    END LOOP;
  END IF;
END $$;

-- 4. Provision private Supabase Storage bucket for evidence photos (guarded for non-Supabase PostgreSQL)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'reclaim-evidence',
      'reclaim-evidence',
      FALSE,
      5242880,
      ARRAY['image/jpeg', 'image/png', 'image/webp']
    )
    ON CONFLICT (id) DO UPDATE SET
      public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) AND EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'service_role'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'reclaim_evidence_service_role'
    ) THEN
      EXECUTE $policy$
        CREATE POLICY reclaim_evidence_service_role ON storage.objects
        FOR ALL TO service_role
        USING (bucket_id = 'reclaim-evidence')
        WITH CHECK (bucket_id = 'reclaim-evidence')
      $policy$;
    END IF;
  END IF;
END $$;
