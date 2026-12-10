# ReClaim AI — The Lost & Found Detective

**ReClaim AI** is an AI-powered Lost & Found platform built for **PromptWars × NIATxAU**. It connects lost and found reports across **images, semantic descriptions, timestamps, and geospatial coordinates** through a real 6-agent workflow powered by **Google Gemini** (`gemini-4-hydrogen` + `gemini-embedding-2`) and deployable as one unified TypeScript app on **Vercel + Supabase (PostgreSQL & Private Storage)** as well as **Docker / Google Cloud Run**.

---

## Implemented 6-Agent Identity Disambiguation & Recovery Workflow

ReClaim AI separates **item similarity** from **ownership verification** using six coordinated agents (`01`–`06`):

1. **01 — Perception & Fingerprinting Agent** — Authenticated reporter submits item details, optional JPEG/PNG/WebP photo (validated via magic bytes and 5 MB size cap), timestamp, GPS/grid location, and optional private serial/confidential proof clues. `gemini-4-hydrogen` extracts physical descriptors, scratches, dents, stickers, and custom markings, while `gemini-embedding-2` computes a unified 768-D multimodal embedding into a Digital Item Fingerprint (`DFP-*`). Reports are committed with optional `Idempotency-Key` protection and resumable `processingStatus` (`retry-detective`).
2. **02 — Matching Agent** — Searches opposite-type open reports using embedding cosine similarity, Haversine geospatial proximity, temporal plausibility (`found >= lost` within tolerance), and private serial/fingerprint signals (`30%` visual similarity, `25%` semantic similarity, `20%` physical fingerprint & serial consistency, `15%` location proximity, `10%` temporal plausibility).
3. **03 — Disambiguation & Conflict Agent** — Detects competing identical-product matches, serial conflicts (distinguishing complete serials from partial 4-character tails), overlapping claims, and velocity/failed-verification fraud patterns.
4. **04 — Verification Agent** — Generates category-specific private challenge questions grounded in confidential finder evidence and subtle physical wear without exposing expected answers or private proof cues to claimants/public.
5. **05 — Ownership Judge & Escalation Agent** — Semantically evaluates claimant answers plus any additional disambiguating evidence, enforces a deterministic server-side threshold (`>= 0.72`), full question coverage, and confidential ground-truth verification, and routes ambiguous/high-risk/insufficient-evidence cases to human-in-the-loop Steward review (`manual_review_required`).
6. **06 — Notification & Secure Recovery Agent** — Alerts both parties via persistent database notifications (`GET /api/notifications/sync` for serverless polling on Vercel; per-user SSE streams on stateful hosts), issues a cryptographic **6-digit Recovery PIN** (`approved_for_recovery`, hashed via match-scoped HMAC-SHA256 and AES-256-GCM sealed for the verified claimant with 48-hour expiry and atomic renewal), and completes handoff atomically inside SQLite/PostgreSQL/Firestore transactions while dismissing competing claims.

---

## Google Services Integration

| Google Service | Role in ReClaim AI |
|---|---|
| **Gemini API (`@google/genai`) — `gemini-4-hydrogen`** | Interactions API (`client.interactions.create`) for multimodal image/text extraction, multi-turn function calling tool loop (`search_database_candidates`, `inspect_candidate_pair`), private verification question generation, and semantic verification judging. |
| **Gemini API (`@google/genai`) — `gemini-embedding-2`** | Unified multimodal embeddings (`768`-D normalized Matryoshka vectors) mapping both photos and text descriptions into one cross-modal search space. |
| **Google Cloud Run** | Single-container stateless deployment target listening on `PORT=8080` with `/api/health` liveness/readiness probe. |
| **Google Cloud Firestore & Cloud Storage** | Production cloud persistence (`STORAGE_MODE=gcp`) for items, embeddings, matches, notifications, and private item images. |
| **Supabase PostgreSQL & Storage** | Production serverless persistence (`STORAGE_MODE=supabase`) via `pg` Transaction Pooler (`:6543`), `supabase/migrations/001_reclaim_location_intelligence.sql` & `002_production_storage_and_rls.sql`, SQL `haversine_distance_km`, Row Level Security, distributed rate limiting (`public.rate_limits`), and private Supabase Storage (`reclaim-evidence`) with owner-scoped signed uploads. |
| **Built-in SQLite (`node:sqlite`)** | Zero-config local persistence (`STORAGE_MODE=local`) for rapid local development and deterministic tests. |

---

## Free Location Intelligence Stack (Zero Paid Maps APIs)

ReClaim AI implements full location intelligence without paid Google Maps APIs or billing credentials:

- **Leaflet.js + React Leaflet + OpenStreetMap**: Interactive lost & found item maps (`ProximityMap.tsx`), draggable location picker (`LocationPicker.tsx`), and post-approval handoff map (`MatchCasePanel.tsx`) using `https://tile.openstreetmap.org/{z}/{x}/{y}.png` with mandatory OpenStreetMap attribution and `updateWhenIdle` tile-usage compliance.
- **OpenStreetMap Nominatim Geocoding (`/api/locations/search`, `/api/locations/reverse`)**: Rate-limited (`>= 1.1s` spacing) and cached free address/place search & reverse geocoding alongside manual coordinate/landmark entry and campus presets.
- **Browser Geolocation API (`useBrowserGeolocation.ts`)**: Opt-in current GPS location with explicit permission-denied, unsupported, insecure-context, unavailable, and timeout error handling.
- **Haversine Distance & AI Spatial Matching (`src/shared/geo.ts`, `src/server/matching/geo.ts`, PostgreSQL `public.haversine_distance_km`)**: Powers distance-based AI candidate ranking, nearby item discovery, and search radius filtering (`0.5 km`–`50 km`).
- **Location Privacy Architecture**:
  - Public feeds & maps automatically obfuscate reporter coordinates into deterministic `>= 300 m` approximate area circles (`locationPrecision: 'approximate'`) and strip `privateLocationDetails`.
  - Precise recovery handoff locations (`privateRecoveryLocation`) remain hidden (`null`) until ownership verification is explicitly approved (`approved_for_recovery`), and are revealed only to the verified claimant, finder, and steward.

---

## Security & Privacy Highlights

- **Zero Client-Side API Keys**: `GEMINI_API_KEY` is used exclusively on the Node.js backend; never shipped to the browser.
- **Production Secret & Upload Scope**: Production refuses startup if `SESSION_SECRET` or `RECOVERY_TOKEN_SECRET` are missing, under 32 characters, identical, or known placeholders. Because sealed active recovery PINs use `RECOVERY_TOKEN_SECRET`, rotate `RECOVERY_TOKEN_SECRET` only during a scheduled maintenance window after active pending PINs expire or are renewed. Image upload checks verify file size (5 MB) and JPEG/PNG/WebP magic-byte headers before storage rather than full pixel re-encoding.
- **Strict Private Clue Isolation**: Reporter `privateNotes`, `confidentialEvidence`, extracted `privateProofCues`, raw `visibleTextOrIdentifiers`, `verificationRubric` (`expectedAnswer`, `acceptableKeywords`), private serial tails (`serialLast4Private`), and `recoveryPinHash` are stripped from public item, search index, and claimant match DTOs. Only the authenticated verified claimant receives their decrypted 6-digit Recovery PIN.
- **Authentication & Sessions**: `crypto.scryptSync` salted password hashing + HMAC-SHA256 signed `HttpOnly`, `SameSite=Lax` session cookies.
- **Upload Hardening**: `multer` 5 MB size cap + magic-byte signature verification (`JPEG`, `PNG`, `WebP`) + randomized UUID storage keys + `X-Content-Type-Options: nosniff`.
- **HTTP Hardening**: `helmet` strict CSP (`default-src 'self'`), rate limiting on auth/reporting/verification endpoints, and Zod schema validation on every API request and Gemini JSON response.

---

## Accessibility (WCAG 2.1 AA)

- Semantic landmarks (`<header>`, `<nav>`, `<main>`, `<section>`), skip-to-content link, and accessible `tablist` / `dialog` semantics.
- High-contrast color tokens paired with explicit icons and status text (no color-only state indicators).
- **Keyboard & Screen-Reader Accessible Maps**: High-contrast color tokens paired with explicit icons, status badges, keyboard-navigable item selection buttons alongside Leaflet maps, and explicit manual lat/lng/radius inputs.
- `aria-live="polite"` pipeline status updates, `prefers-reduced-motion` support, and automated `@axe-core/playwright` WCAG 2.1 AA checks in E2E tests.

---

## Local Setup

1. **Install dependencies** (Node.js `>= 22.13.0`, recommended Node `24+`):
   ```bash
   npm install
   ```
2. **Configure environment**:
   Copy `.env.example` to `.env` and add your `GEMINI_API_KEY` and strong random secrets:
   ```bash
   cp .env.example .env
   ```
3. **Run in development mode**:
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - API server: `http://localhost:8080`
4. **Build and run production bundle**:
   ```bash
   npm run build
   npm start
   ```

---

## Verification & Testing

- **Typecheck**: `npm run typecheck`
- **Unit & HTTP Integration Tests** (uses deterministic test doubles for AI/DB without fabricating live Gemini outputs):
  ```bash
  npm test
  ```
- **Live Gemini API Integration Test** (runs against live `gemini-4-hydrogen` and `gemini-embedding-2` when `GEMINI_API_KEY` is set):
  ```bash
  npm run test:live
  ```
- **Browser E2E + WCAG Accessibility Audit** (Playwright + Axe):
  ```bash
  npm run build
  npm run test:e2e
  ```

---

## Deploying to Vercel + Supabase (Recommended Free-Tier Production)

ReClaim AI deploys as one unified TypeScript project on Vercel (`api/index.ts` + Vite static output in `dist/client`) configured via [vercel.json](./vercel.json):

- **Database & Storage Migrations**: Apply [supabase/migrations/001_reclaim_location_intelligence.sql](./supabase/migrations/001_reclaim_location_intelligence.sql) and [supabase/migrations/002_production_storage_and_rls.sql](./supabase/migrations/002_production_storage_and_rls.sql) in Supabase.
- **Full Step-by-Step Guide**: See [docs/deployment.md](./docs/deployment.md) for architecture diagrams, required environment variables (`STORAGE_MODE=supabase`, `DATABASE_URL` pooler, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, independent 32+ char `SESSION_SECRET` / `RECOVERY_TOKEN_SECRET`), bucket rules, verification checklist, rollback steps, and free-tier limits.

```bash
vercel deploy --prod
```

---

## Deploying to Google Cloud Run (Docker)

```bash
gcloud run deploy reclaim-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,STORAGE_MODE=gcp,GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID,GCS_BUCKET_NAME=YOUR_BUCKET_NAME,ENABLE_DEMO_USERS=false" \
  --set-secrets "GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SECRET=SESSION_SECRET:latest,RECOVERY_TOKEN_SECRET=RECOVERY_TOKEN_SECRET:latest"
```
(Never enable demo personas on a public production deployment. Use `STORAGE_MODE=gcp` with Firestore & Cloud Storage for persistent multi-instance Cloud Run deployments; `STORAGE_MODE=local` is intended for local development and single-instance automated tests.)
