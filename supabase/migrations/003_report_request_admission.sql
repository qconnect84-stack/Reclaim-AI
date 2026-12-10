-- Additive migration: existing reports and evidence are preserved.
CREATE TABLE IF NOT EXISTS public.report_requests (
  reporter_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL, item_id TEXT NOT NULL,
  PRIMARY KEY (reporter_id, idempotency_key)
);
ALTER TABLE public.report_requests ENABLE ROW LEVEL SECURITY;
-- No client/browser policies. Only the trusted backend database role may access this table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.report_requests TO service_role;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'report_requests'
        AND policyname = 'service_role_full_report_requests'
    ) THEN
      CREATE POLICY service_role_full_report_requests ON public.report_requests
        FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $$;