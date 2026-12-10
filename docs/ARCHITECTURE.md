# ReClaim AI — Technical Architecture

## System Overview

ReClaim AI separates deterministic geospatial, temporal, cryptographic, and persistence logic from LLM orchestration via clean interfaces (`AIProvider`, `Repository`, `MediaStore`).

```
[Browser SPA (React + TypeScript)]
        |  HTTPS / SSE (/api/events)
        v
[Express 5 Security & API Gateway]
  - Helmet CSP, Rate Limiting, Cookie Auth (scrypt + HMAC)
  - Magic-byte Upload Validation (JPEG/PNG/WebP <= 5MB)
        |
        v
[DetectiveOrchestrator (7-Stage State Machine)]
  1. Intake & Image Storage     --> MediaStore (Local FS / GCS)
  2. Characteristic Extraction  --> gemini-4-hydrogen (JSON Schema)
     + Multimodal Embedding     --> gemini-embedding-2 (768-D)
  3. Candidate Search Tool      --> Vector Cosine + Haversine + Time Decay
  4. Detective Ranking Agent    --> Interactions API Tool Loop + Pairwise Vision
  5. Private Question Agent     --> Grounded in Found Item Private Clues
  6. Notification Agent         --> Repository Alerts + SSE Push
  7. Ownership Judge & Handoff  --> AI Judge + AES-256-GCM / HMAC 6-digit PIN
        |
        v
[Persistence Layer]
  - Local mode: Built-in node:sqlite + LocalMediaStore
  - GCP mode:   Cloud Firestore + Google Cloud Storage
```

## Composite Ranking Formula

`overall = 0.35 * visualSimilarity + 0.30 * semanticSimilarity + 0.20 * locationScore + 0.15 * temporalScore`

If `foundOccurredAt` precedes `lostOccurredAt` by more than 2 hours (`temporalDirectionValid = false`), a `0.72` plausibility multiplier is applied so chronologically contradictory items cannot outrank valid matches.
