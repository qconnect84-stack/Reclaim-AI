# ReClaim AI — The Lost & Found Detective

**ReClaim AI** is an AI-powered Lost & Found platform built for **PromptWars × NIATxAU**. It connects lost and found reports across **images, semantic descriptions, timestamps, and geospatial coordinates** through a real 7-stage agentic workflow powered by **Google Gemini** (`gemini-4-hydrogen` + `gemini-embedding-2`) and built for **Google Cloud Run**.

---

## Official 7-Stage Agentic Workflow

1. **User reports lost or found item** — Authenticated reporter submits item details, optional JPEG/PNG/WebP photo (validated via magic bytes), timestamp, GPS/grid location, and private ownership clues.
2. **AI extracts item characteristics** — Vision & Feature Agent (`gemini-4-hydrogen` via the Interactions API with JSON Schema structured output) extracts category, brand, colors, materials, distinctive wear, and private proof cues, while `gemini-embedding-2` computes a unified 768-D multimodal embedding.
3. **Matching agent searches database** — Matching Agent autonomously invokes `search_database_candidates` to scan opposite-type open reports using embedding cosine similarity, Haversine geospatial distance, and temporal plausibility (`found >= lost` within tolerance).
4. **Agent ranks potential matches** — Detective Ranking Agent invokes `inspect_candidate_pair` for side-by-side multimodal photo + trait comparison and ranks matches with a transparent 4-signal score breakdown (Visual 35%, Semantic 30%, Location 20%, Temporal 15%).
5. **Verification agent generates private questions** — Verification Agent generates private ownership challenge questions grounded exclusively in the *found* item's concealed clues and visual subtleties without exposing expected answers.
6. **Notification agent alerts users** — Notification Agent records alerts for both the lost-item reporter and finder and pushes real-time updates over Server-Sent Events (`/api/events`).
7. **Ownership review and secure recovery** — Claimant answers private verification questions -> Verification Judge scores semantic accuracy -> Finder reviews and issues a cryptographic **6-digit Recovery PIN** (stored hashed via match-scoped HMAC-SHA256 and sealed via AES-256-GCM solely for the verified claimant) -> Finder verifies the PIN at physical handoff to close the case as `recovered`.

---

## Google Services Integration

| Google Service | Role in ReClaim AI |
|---|---|
| **Gemini API (`@google/genai`) — `gemini-4-hydrogen`** | Interactions API (`client.interactions.create`) for multimodal image/text extraction, multi-turn function calling tool loop (`search_database_candidates`, `inspect_candidate_pair`), private verification question generation, and semantic verification judging. |
| **Gemini API (`@google/genai`) — `gemini-embedding-2`** | Unified multimodal embeddings (`768`-D normalized Matryoshka vectors) mapping both photos and text descriptions into one cross-modal search space. |
| **Google Cloud Run** | Single-container stateless deployment target listening on `PORT=8080` with `/api/health` liveness/readiness probe. |
| **Google Cloud Firestore & Cloud Storage** | Production cloud persistence (`STORAGE_MODE=gcp`) for items, embeddings, matches, notifications, and private item images, with built-in `node:sqlite` + local upload storage (`STORAGE_MODE=local`) for local development and automated tests. |

---

## Security & Privacy Highlights

- **Zero Client-Side API Keys**: `GEMINI_API_KEY` is used exclusively on the Node.js backend; never shipped to the browser.
- **Strict Private Clue Isolation**: Reporter `privateNotes`, `verificationRubric` (`expectedAnswer`, `acceptableKeywords`), and `recoveryPinHash` are stripped from public item and match DTOs. Only the authenticated verified claimant receives their decrypted 6-digit Recovery PIN.
- **Authentication & Sessions**: `crypto.scryptSync` salted password hashing + HMAC-SHA256 signed `HttpOnly`, `SameSite=Lax` session cookies.
- **Upload Hardening**: `multer` 5 MB size cap + magic-byte signature verification (`JPEG`, `PNG`, `WebP`) + randomized UUID storage keys + `X-Content-Type-Options: nosniff`.
- **HTTP Hardening**: `helmet` strict CSP (`default-src 'self'`), rate limiting on auth/reporting/verification endpoints, and Zod schema validation on every API request and Gemini JSON response.

---

## Accessibility (WCAG 2.1 AA)

- Semantic landmarks (`<header>`, `<nav>`, `<main>`, `<section>`), skip-to-content link, and accessible `tablist` / `dialog` semantics.
- High-contrast color tokens paired with explicit icons and status text (no color-only state indicators).
- Keyboard-accessible Location Picker (campus presets, SVG grid, and explicit numeric lat/lng inputs) and keyboard-navigable Proximity Radar markers.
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

## Deploying to Google Cloud Run

```bash
gcloud run deploy reclaim-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,STORAGE_MODE=gcp,GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID,GCS_BUCKET_NAME=YOUR_BUCKET_NAME,ENABLE_DEMO_USERS=true" \
  --set-secrets "GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SECRET=SESSION_SECRET:latest,RECOVERY_TOKEN_SECRET=RECOVERY_TOKEN_SECRET:latest"
```
(Set `STORAGE_MODE=local` only for single-instance demo testing; use `STORAGE_MODE=gcp` with Firestore & Cloud Storage for persistent multi-instance Cloud Run deployments.)
