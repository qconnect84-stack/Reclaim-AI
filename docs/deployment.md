# ReClaim AI — Production Deployment Guide (Vercel + Supabase + Gemini)

This guide covers deploying **ReClaim AI** as a single unified TypeScript application on **Vercel** backed by **Supabase PostgreSQL**, **Supabase Private Storage**, **Google Gemini API**, and free **OpenStreetMap + Leaflet** location intelligence while preserving local SQLite development and Docker portability.

---

## 1. Final Production Architecture

```text
                +-------------------------------+
                |  Users (Desktop & Mobile)     |
                |  React 19 + Leaflet + OSM     |
                +---------------+---------------+
                                | HTTPS
                                v
                +-------------------------------+
                | Cloudflare DNS (Optional)     |
                +---------------+---------------+
                                |
                                v
+-----------------------------------------------------------------------+
| VERCEL — Unified Application (GitHub -> CI/CD -> Vercel)              |
|                                                                       |
|  1. React + Vite Frontend (dist/client on Vercel Edge CDN)            |
|     - Custom WCAG 2.1 AA CSS · Leaflet · Lucide · Browser Geolocation |
|     - All non-/api/* deep links -> /index.html                        |
|                                                                       |
|  2. Express 5 API — Node.js (api/index.ts serverless entrypoint)      |
|     - HttpOnly HMAC-SHA256 Session Cookies · Zod · Helmet CSP · CORS  |
|     - PostgreSQL-backed Distributed Rate Limiting (public.rate_limits)|
|     - Durable DB Notification Polling (/api/notifications/sync)       |
|                                                                       |
|  3. Multi-Agent AI Engine (src/server/agents/orchestrator.ts)         |
|     - 01 Perception · 02 Matching · 03 Disambiguation & Fraud         |
|     - 04 Verification · 05 Judge Policy · 06 Recovery Handover PIN    |
+-------+---------------------------+---------------------------+-------+
        |                           |                           |
        v                           v                           v
+---------------+           +---------------+           +---------------+
|   Supabase    |           |   Supabase    |           |  Gemini API   |
|  PostgreSQL   |           | Image Storage |           | Vision & AI   |
| (pg Pool :6543|           |(Private Bucket|           |(gemini-4-hydr.|
|  Haversine,   |           | Signed PUT <= |           |+ embedding-2  |
|  RLS, Atomic  |           | 5 MB, Magic-  |           | timeouts/retry|
|  Transactions)|           | Byte Verified)|           | 429/503 guard)|
+---------------+           +---------------+           +---------------+
```

### Runtime Behavior Across Environments

| Environment | Database | Image Storage | Notifications | Entrypoint |
|---|---|---|---|---|
| **Vercel Production / Preview** | Supabase PostgreSQL (`STORAGE_MODE=supabase`) | Supabase Private Storage (`reclaim-evidence`) | DB polling via `GET /api/notifications/sync` (`6s` visible interval + focus sync) | `api/index.ts` -> `src/server/runtime.ts` |
| **Local Development** | Built-in `node:sqlite` (`STORAGE_MODE=local`) or Docker Postgres | `./uploads` (`LocalMediaStore`) | Express SSE (`/api/events`) + 20s sync | `npm run dev` (`src/server/index.ts` + Vite) |
| **Docker / Cloud Run** | Supabase Postgres or Firestore (`STORAGE_MODE=gcp`) | Supabase Storage, GCS, or volume | Express SSE (`/api/events`) + sync | `node dist/server/index.js` |

---

## 2. Required Environment Variables

Set these in **Vercel Project Settings -> Environment Variables** (mark secrets as **Sensitive / Secret** and never expose any of them with a `VITE_` prefix):

| Variable | Required in Prod | Description & Format |
|---|---|---|
| `NODE_ENV` | Yes | `production` |
| `APP_ORIGIN` | Yes | Public HTTPS origin (e.g., `https://reclaim-ai.vercel.app`) |
| `CORS_ALLOWED_ORIGINS` | Optional | Comma-separated extra allowed origins (custom domain / preview aliases) |
| `GOOGLE_OAUTH_CLIENT_ID` | Optional | Google OAuth 2.0 Web Client ID for **Continue with Google** (set Authorized Redirect URI to `<APP_ORIGIN>/api/auth/google/callback`) |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Optional | Google OAuth 2.0 Web Client Secret (**server-only**, never `VITE_`) |
| `STORAGE_MODE` | Yes | `supabase` (production startup on Vercel blocks `local`) |
| `DATABASE_URL` | Yes | Supabase **Transaction Pooler** URI (port `6543`, IPv4-compatible): `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres` |
| `POSTGRES_SSL` | Yes | `true` (or `auto`): verifies the server certificate for remote databases; `false` is restricted to local hosts |
| `POSTGRES_CA_PEM` | Optional | Trusted database CA certificate PEM; literal `\n` sequences are accepted. Never disable verification to bypass a certificate error. |
| `POSTGRES_POOL_MAX` | Optional | Max connections per warm function instance (defaults to `5` on Vercel) |
| `SUPABASE_URL` | Yes | Project API URL (`https://<project-ref>.supabase.co`) |
| `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) | Yes | Supabase `sb_secret_...` secret key (or legacy `service_role` JWT key) (**server-only**, unmasked, never `VITE_`) |
| `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) | Optional | Supabase publishable/anon key (kept for CLI/integrations; Express enforces session auth) |
| `SUPABASE_JWKS_URL` | Optional | Supabase Auth JWKS URL used to verify Supabase OAuth PKCE JWTs (`<SUPABASE_URL>/auth/v1/.well-known/jwks.json`) |
| `SUPABASE_OAUTH_PROVIDERS` | Optional | Comma-separated Supabase Auth providers exposed in login (`google`, `github`; default: `google`) |
| `SUPABASE_STORAGE_BUCKET` | Optional | Private bucket name (defaults to `reclaim-evidence`) |
| `GEMINI_API_KEY` | Yes | Google Gemini API key (**server-only**) |
| `GEMINI_REASONING_MODEL` | Optional | Validated model ID (default: `gemini-4-hydrogen`) |
| `GEMINI_EMBEDDING_MODEL` | Optional | Validated embedding model ID (default: `gemini-embedding-2`) |
| `GEMINI_TIMEOUT_MS` | Optional | Per-call AI timeout in ms (`5000`–`120000`, default: `45000`) |
| `GEMINI_MAX_RETRIES` | Optional | Bounded retries on `429`/`503`/timeouts (`0`–`4`, default: `2`) |
| `SESSION_SECRET` | Yes | Random >= 32-character secret for signing `HttpOnly` session cookies |
| `RECOVERY_TOKEN_SECRET` | Yes | **Distinct** random >= 32-character secret for HMAC-SHA256 PINs & AES-256-GCM sealing |
| `ENABLE_DEMO_USERS` | Yes | `false` (passwordless demo switcher is automatically blocked in production) |
| `ALLOW_DEMO_USERS_IN_PRODUCTION` | Yes | `false` |

Generate two distinct 64-character secrets locally before copying into Vercel:
```powershell
node -e "console.log('SESSION_SECRET=' + crypto.randomBytes(32).toString('hex')); console.log('RECOVERY_TOKEN_SECRET=' + crypto.randomBytes(32).toString('hex'))"
```

---

## 3. Supabase Provisioning & Database Migrations

1. Create a free Supabase project close to your Vercel Functions region (e.g., `ap-south-1` or `us-east-1`).
2. Copy the **Transaction Pooler** (`:6543`) connection string from **Project Settings -> Database -> Connect** for `DATABASE_URL` (Transaction Pooler handles serverless concurrency without exhausting session connections and supports IPv4).
3. Copy **Project URL** (`SUPABASE_URL`) and the unmasked **Secret key** (`SUPABASE_SECRET_KEY=sb_secret_...`, or legacy `SUPABASE_SERVICE_ROLE_KEY`) from **Project Settings -> API Keys**. Do not copy masked `••••` previews directly from the UI.
4. Apply the SQL migrations in order via Supabase Dashboard **SQL Editor** or the Supabase CLI:
   1. [supabase/migrations/001_reclaim_location_intelligence.sql](../supabase/migrations/001_reclaim_location_intelligence.sql) — creates `users`, `items`, `matches`, `notifications`, `agent_decisions`, `claim_attempts`, `geocode_cache`, SQL `public.haversine_distance_km`, `public.public_items_view`, `public.find_nearby_public_items`, and enables RLS on core tables.
   2. [supabase/migrations/002_production_storage_and_rls.sql](../supabase/migrations/002_production_storage_and_rls.sql) — updates `items_processing_status_check` (`ready`, `perception_failed`, `matching_failed`), creates `public.rate_limits`, adds `service_role` RLS policies across every private table, and provisions the private `reclaim-evidence` bucket + storage policies.

Using Supabase CLI:
```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

> **Note:** On cold start, `PostgresRepository.init()` checks `to_regclass('public.items')` and `to_regclass('public.rate_limits')`, creating core schema tables automatically if run on a fresh Postgres database, while skipping redundant DDL on warm starts. Running the migration files ensures triggers/views/RLS and the private bucket are provisioned upfront.

---

## 4. Storage Bucket Configuration & Upload Security

- Bucket name: `reclaim-evidence` (override via `SUPABASE_STORAGE_BUCKET`).
- **Strictly private (`public = false`)**: unauthenticated Supabase public bucket URLs are never generated or returned.
- **Size & MIME limits**: `5 MiB` (`5242880` bytes), restricted to `image/jpeg`, `image/png`, and `image/webp`.
- **Two-path upload support**:
  - **Direct multipart (`POST /api/items`)**: uploads up to `3.5 MB` cleanly within Vercel's `4.5 MB` function payload limit.
  - **Authorized signed staging (`POST /api/uploads/sign` -> direct browser `PUT` -> `POST /api/items`)**: for images `3.5 MB–5 MB` when Supabase Storage is active, Express issues a short-lived signed upload URL under `staged/<userId>/<uuid>.<ext>`. Upon report submission, Express validates strict `staged/<userId>/` ownership, downloads the uploaded bytes, inspects magic-byte signatures via `validateImageUpload`, promotes the verified object into `items/<uuid>.<ext>`, and deletes the staging file.
- **Authorized image serving (`GET /api/items/:id/image`)**: streams validated images through Express with `Content-Security-Policy: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`. Recovered or closed items strictly require authentication and restrict access to reporters, match participants, and stewards (`403` otherwise).

---

## 5. GitHub & Vercel Project Setup

1. Push the repository to GitHub (`.gitignore` already excludes `.env`, `node_modules/`, `dist/`, `data/`, `uploads/`, and Playwright artifacts).
2. In Vercel Dashboard, import the GitHub repository using **Root Directory = `.`**.
3. **Project Settings** (automatically matched by [vercel.json](../vercel.json)):
   - **Framework Preset**: `Other` (`"framework": null` in `vercel.json`)
   - **Build Command**: `npm run build` (runs full TypeScript checks across `tsconfig.json`, `tsconfig.server.json`, `tsconfig.api.json`, Vite client build into `dist/client`, and server compilation into `dist/server`)
   - **Output Directory**: `dist/client`
   - **Node.js Version**: `24.x` (or `22.x` / `26.x`, matching `"node": ">=22.13.0"`)
4. [vercel.json](../vercel.json) configuration guarantees:
   - `/api/(.*)` -> `/api/index?__reclaim_path=$1` (routed cleanly to [api/index.ts](../api/index.ts) with `bodyParser: false` so Express & Multer own parsing)
   - `/((?!api/).*)` -> `/index.html` (Vite SPA fallback without intercepting `/api/*` errors or endpoints)
   - Static `/assets/*` served from Vercel Edge CDN with immutable caching
   - Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy: geolocation=(self)`)

---

## 6. Deployment Commands

```bash
# Install Vercel CLI once (optional if deploying automatically from GitHub push)
npm i -g vercel

# Link repository and pull/configure environment variables
vercel link
vercel env ls

# Deploy a preview build first (test before promoting to production)
vercel deploy

# Promote verified deployment or deploy directly to production
vercel deploy --prod
```

---

## 7. Production Verification Checklist

Run through these checks against your preview or production deployment URL before opening traffic:

1. **Health Check**: `GET /api/health` returns `{ ok: true, aiConfigured: true, storageMode: "supabase", signedUploadsEnabled: true, realtimeMode: "polling", demoUsersEnabled: false }`.
2. **Demo Accounts Disabled**: `GET /api/auth/me` returns `demoUsersEnabled: false, demoUsers: []`, and `POST /api/auth/demo-login` returns HTTP `403`.
3. **Auth & Cookie Security**: Register two real accounts, sign in on each in separate incognito sessions, and confirm `reclaim_session` sets `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS.
4. **SPA & API Isolation**: Visit `/` and `/matches` directly (returns Vite app HTML); visit `/api/unknown` (returns JSON `404 { "error": "API endpoint not found." }`, never `index.html`).
5. **Location Intelligence**: Click **Use Current Location**, verify OSM attribution link appears, filter on **Case Board & Radar** by radius (`1 km` / `5 km`), and confirm non-owners only see `locationPrecision: "approximate"` with `privateLocationDetails: null`.
6. **Image Upload & Access Control**: Submit a Lost item with a JPEG/PNG photo (`< 3.5 MB` multipart and optionally `3.5–5 MB` signed upload), verify the thumbnail loads cleanly, verify `/api/items/<id>/image` works while `open`, and verify unrelated users receive HTTP `403` once `recovered`/`closed`.
7. **Live Gemini Multi-Agent Pipeline & Durable Failure**: Submit matching Found report, inspect verification Q&A isolation (`privateProofCues` and `expectedAnswer` absent from claimant payload), answer verification, approve recovery with a private meetup pin, wait up to 6s for notification sync, verify the 6-digit single-use PIN, complete recovery atomically, and verify PIN reuse returns `409`.
8. **Logs**: Confirm Vercel Function logs contain zero `AIza...` keys, Postgres passwords, or JWTs.

---

## 8. Rollback Instructions

- **Application Rollback (Vercel)**:
  - Via UI: **Deployments -> previous healthy Production deployment -> Promote to Production** (instantaneous CDN + Function pointer switch).
  - Via CLI: `vercel rollback <previous-deployment-url-or-id>`.
- **Source Code Rollback (Git)**:
  - `git revert <bad-commit> && git push origin main` (triggers clean CI rebuild without rewriting Git history).
- **Database Rollback (Supabase)**:
  - Schema changes in `001` and `002` are additive (`IF NOT EXISTS`). Avoid destructive `DROP TABLE` scripts during hot incidents; roll back application code first, then snapshot/restore via Supabase backups if data corruption occurred.
- **Secret Rotation Caution**:
  - Rotating `RECOVERY_TOKEN_SECRET` invalidates verification/sealing for currently active, unredeemed 6-digit recovery PINs (`recovery_pin_sealed`). Perform `RECOVERY_TOKEN_SECRET` rotations during a maintenance window or renew pending handover codes immediately afterward.

---

## 9. Free-Tier Limitations & Operational Trade-Offs

- **Vercel Hobby Plan**:
  - This project sets `maxDuration: 60` in `vercel.json`. Every AI stage and retry shares a 35-second request budget, starting before runtime initialization. Per-call timeouts are capped by the remaining budget and SDK requests receive a cancellation signal. Allowance is reserved for database persistence and the HTTP response. Hosting limits must be checked for the target deployment.
  - This is synchronous execution with manual retry. There is no durable background AI worker. A slow report is persisted with a recoverable processing state; direct claims are created atomically only after AI preparation succeeds. Cold-start, database or storage stalls can still exceed a function deadline. Use a persistent backend or add a durable queue/worker for unattended processing; a larger timeout alone does not solve that requirement.
  - Hard `4.5 MB` HTTP request/response payload cap on Functions — mitigated automatically for images `> 3.5 MB` via `POST /api/uploads/sign` direct-to-Supabase PUTs.
  - Active CPU & bandwidth limits apply under Hobby fair-use quotas.
- **Supabase Free Plan**:
  - `500 MB` database size, `1 GB` Storage, `2 GB` Storage egress, and **free projects pause after 7 days of zero DB activity**.
  - Serverless connections share Supabase's transaction pooler slots (`POSTGRES_POOL_MAX=5` recommended).
- **Notifications on Serverless**:
  - Because Fluid Compute instances do not share an in-memory SSE `DetectiveEventBus` across containers, Vercel deployments use persisted DB polling (`GET /api/notifications/sync` every `6s` while the tab is visible + focus/action sync).
- **Google Gemini Free Tier & OpenStreetMap Fair Use**:
  - Free-tier Gemini keys enforce strict RPM/TPM/RPD quotas; `GeminiAIProvider` limits retries (`maxRetries=2`) and surfaces HTTP `429` cleanly while preserving submitted reports in `perception_failed` / `matching_failed` state for retry.
  - Nominatim geocoding is queued at `>= 1100 ms` per upstream instance and cached in `public.geocode_cache` for OpenStreetMap usage compliance.

## Review-fix database and test notes

Apply `supabase/migrations/003_report_request_admission.sql` after migrations 001 and 002 before deploying the replacement backend. Local SQLite creates its admission table automatically. Firestore uses backend-only `report_requests` and `claim_guards` collections with the configured prefix; do not allow direct client access.

The public search index now includes only reporter-authored public title/description/category and the approximate public location. AI extraction and fingerprints remain available to their reporter and stewards; arbitrary AI explanations are withheld from public views. Members receive generic workflow/audit descriptions and claimants receive fixed question wording by category with no AI hint. Authorized reviewers retain private evaluation rationales. Public title/description and photos are still intended to be public: enter secrets in the private fields.

Previously used idempotency keys without a stored request hash are rejected with HTTP 409; use a new key. Existing duplicate historical reports are preserved for manual review. The fix does not delete or merge evidence.

`npm test` never falls back to `DATABASE_URL`. PostgreSQL integration is skipped unless `TEST_DATABASE_URL` is set. The test reset requires a disposable **local** database named `reclaim_test_<suffix>` and `ALLOW_TEST_DATABASE_RESET` equal to that exact database name. It also rejects the application's configured database. Do not point this test at real data; its explicit disposable target is reset.