# ReClaim AI — Technical Architecture

## System Overview

ReClaim AI separates deterministic geospatial, temporal, cryptographic, and persistence logic from LLM orchestration via clean interfaces (`AIProvider`, `Repository`, `MediaStore`).

```
[Browser SPA (React + TypeScript + React Leaflet + OpenStreetMap)]
        |  HTTPS / SSE (/api/events)
        |  - Leaflet.js + OSM Tiles (attribution & idle-tile compliant)
        |  - Browser Geolocation API + Draggable Pins + Radius Filter
        v
[Express 5 Security & API Gateway]
  - Helmet CSP (self + tile.openstreetmap.org), Rate Limiting, Cookie Auth (scrypt + HMAC)
  - Magic-byte Upload Validation (JPEG/PNG/WebP <= 5MB)
  - /api/locations/* (Throttled + Cached OSM Nominatim Geocoding & Haversine)
        |
        v
[DetectiveOrchestrator (6-Agent State Machine)]
  01. Perception & Fingerprinting --> MediaStore (Local FS / GCS) + gemini-4-hydrogen + gemini-embedding-2
  02. Matching & Search Agent     --> Vector Cosine + Haversine + Temporal Decay + Serial Compare
  03. Disambiguation & Fraud      --> Competing Match Detection, Conflict Flags, Separate Claim/Verify Quotas
  04. Verification Agent          --> Private Questions Grounded in Found Item Confidential Vault
  05. Ownership Judge & Escalation--> AI Judge + Deterministic Server Policy (>= 0.72, Ground Truth)
  06. Notification & Recovery     --> Transactional Approval, Private Recovery Map, 6-Digit AES/HMAC PIN
        |
        v
[Persistence Layer]
  - Local mode:    Built-in node:sqlite (BEGIN IMMEDIATE transactions) + LocalMediaStore
  - Supabase mode: Supabase PostgreSQL (pg Pool, SELECT ... FOR UPDATE, SQL Haversine)
  - GCP mode:      Cloud Firestore (runTransaction) + Google Cloud Storage
```

## Composite Ranking Formula

`overall = 0.30 * visualSimilarity + 0.25 * semanticSimilarity + 0.20 * physicalFingerprintScore + 0.15 * locationScore + 0.10 * temporalScore`

If `foundOccurredAt` precedes `lostOccurredAt` by more than 2 hours (`temporalDirectionValid = false`), a `0.72` plausibility multiplier is applied so chronologically contradictory items cannot outrank valid matches. Complete contradictory serials trigger a hard conflict (`mismatch_conflict`), while explicit 4-character tails are graded as partial evidence only.
