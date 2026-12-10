import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { resolveDisposableTestDatabase } from '../helpers/testDatabase.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AIProvider, PairwiseVisualComparison } from '../../src/server/ai/types.js';
import { createApp } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth/session.js';
import type { AppConfig } from '../../src/server/config.js';
import { haversineDistanceKm } from '../../src/server/matching/geo.js';
import { ensureDemoUsers } from '../../src/server/seed.js';
import { PostgresRepository } from '../../src/server/storage/postgresRepository.js';
import { LocalMediaStore } from '../../src/server/storage/sqliteRepository.js';
import type {
  ClaimantAnswerItem,
  ExtractedCharacteristics,
  ItemCategory,
  ItemType,
  VerificationEvaluation,
  VerificationQuestionInternal,
} from '../../src/shared/schemas.js';

const PG_URL = resolveDisposableTestDatabase(process.env);

class PostgresTestDoubleAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'pg-test-double';
  readonly embeddingModelName = 'pg-test-embedding';

  async extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
  }): Promise<ExtractedCharacteristics> {
    return {
      normalizedTitle: input.title,
      category: input.category,
      brand: 'Sony',
      modelOrEdition: 'WF-1000XM5',
      primaryColor: 'Black',
      secondaryColors: [],
      materials: ['Polymer'],
      distinctiveFeatures: ['Corner scuff'],
      microWear: {
        scratches: ['Corner scuff'],
        dents: [],
        stickers: ['Silver ML dot'],
        customMarkings: [],
        wearSummary: 'Corner scuff and inner silver ML dot.',
      },
      conditionNotes: 'Good',
      visibleTextOrIdentifiers: [],
      privateProofCues: ['Silver ML dot'],
      searchKeywords: ['sony', 'black', 'earbuds'],
      visualSummary: `Summary: ${input.title}`,
    };
  }

  async embedItem(): Promise<number[]> {
    return [0.95, 0.25, 0.1, 0.05, 0, 0, 0, 0];
  }

  async compareItemPair(input: {
    candidateItem: { id: string };
  }): Promise<PairwiseVisualComparison> {
    return {
      candidateItemId: input.candidateItem.id,
      visualSimilarity: 0.92,
      semanticSimilarity: 0.9,
      sharedTraits: ['Black case', 'Corner scuff'],
      discrepancies: [],
      verdictSummary: 'Strong match.',
    };
  }

  async runMatchingDetectiveAgent(input: {
    toolset: {
      searchDatabaseCandidates: (args: {
        maxRadiusKm?: number;
        limit?: number;
      }) => Promise<Array<{ itemId: string; distanceKm: number }>>;
      inspectCandidatePair: (args: {
        candidateItemId: string;
      }) => Promise<PairwiseVisualComparison>;
    };
  }) {
    const hits = await input.toolset.searchDatabaseCandidates({
      maxRadiusKm: 10,
      limit: 5,
    });
    const assessments = [];
    const toolsInvoked = ['search_database_candidates'];
    for (const hit of hits) {
      const cmp = await input.toolset.inspectCandidatePair({
        candidateItemId: hit.itemId,
      });
      toolsInvoked.push('inspect_candidate_pair');
      assessments.push({
        candidateItemId: hit.itemId,
        visualSimilarity: cmp.visualSimilarity,
        semanticSimilarity: cmp.semanticSimilarity,
        detectiveReasoning: `Matched within ${hit.distanceKm.toFixed(2)} km via Haversine spatial query.`,
        sharedTraits: cmp.sharedTraits,
        discrepancies: [],
        safeMeetupSuggestion: 'NIAT Security Desk',
      });
    }
    return { assessments, toolsInvoked, agentNotes: 'Postgres Haversine ranking complete.' };
  }

  async generateVerificationQuestions(): Promise<VerificationQuestionInternal[]> {
    return [
      {
        id: 'q1',
        prompt: 'What sticker is hidden inside the lid?',
        category: 'hidden_content',
        hint: null,
        expectedAnswer: 'Silver ML dot',
        acceptableKeywords: ['silver', 'ml'],
      },
    ];
  }

  async evaluateVerificationAnswers(input: {
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
  }): Promise<VerificationEvaluation> {
    const ok = input.answers.some((a) => a.answer.toLowerCase().includes('ml'));
    return {
      overallScore: ok ? 0.95 : 0.1,
      passed: ok,
      insufficientEvidence: false,
      confidence: ok ? 'high' : 'low',
      summaryRationale: ok ? 'Matched hidden sticker.' : 'Did not match.',
      perQuestionResults: input.questions.map((q) => ({
        questionId: q.id,
        score: ok ? 0.95 : 0.1,
        matched: ok,
        reasoning: ok ? 'Verified' : 'Mismatch',
      })),
      evaluatedAt: new Date().toISOString(),
    };
  }
}

const describePg = PG_URL ? describe : describe.skip;

describePg('Supabase PostgreSQL Spatial & Transactional Integration Tests', () => {
  let repo: PostgresRepository;
  let pool: Pool;
  let media: LocalMediaStore;
  let tempDir: string;
  let app: ReturnType<typeof createApp>['app'];

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-pg-'));
    repo = new PostgresRepository({
      connectionString: PG_URL,
      sslMode: 'false',
    });
    await repo.init();

    // Also verify the full Supabase SQL migration executes cleanly on PostgreSQL
    pool = new Pool({ connectionString: PG_URL, ssl: false });
    const migrationSql = await fs.readFile(
      path.resolve(process.cwd(), 'supabase/migrations/001_reclaim_location_intelligence.sql'),
      'utf8',
    );
    await pool.query(migrationSql);

    await pool.query(
      'TRUNCATE TABLE public.claim_attempts, public.agent_decisions, public.notifications, public.matches, public.items, public.users, public.geocode_cache CASCADE',
    );

    await ensureDemoUsers(repo, true);
    media = new LocalMediaStore(tempDir);

    const config: AppConfig = {
      port: 0,
      nodeEnv: 'test',
      isProduction: false,
      appOrigin: 'http://localhost:5173',
      geminiApiKey: 'pg-test-key',
      geminiReasoningModel: 'gemini-4-hydrogen',
      geminiEmbeddingModel: 'gemini-embedding-2',
      sessionSecret: 'postgres-test-session-secret-32-chars!',
      recoveryTokenSecret: 'postgres-test-recovery-secret-32-chars!',
      ephemeralSecretsUsed: false,
      enableDemoUsers: true,
      storageMode: 'supabase',
      sqlitePath: ':memory:',
      localUploadDir: tempDir,
      databaseUrl: PG_URL,
      supabaseUrl: null,
      postgresSsl: 'false',
      googleCloudProject: null,
      firestoreCollectionPrefix: 'reclaim_',
      gcsBucketName: null,
    };

    app = createApp({
      config,
      repo,
      media,
      ai: new PostgresTestDoubleAI(),
    }).app;
  });

  afterAll(async () => {
    await repo?.close();
    await pool?.end();
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('computes identical Haversine distances in PostgreSQL SQL and executes spatial radius discovery + privacy isolation + atomic PIN handoff', async () => {
    // 1. Verify SQL haversine_distance_km matches TypeScript haversineDistanceKm
    const sqlDistRes = await pool.query<{ dist: number }>(
      'SELECT public.haversine_distance_km($1, $2, $3, $4) AS dist',
      [17.4449, 78.3498, 17.4539, 78.3532],
    );
    const tsDist = haversineDistanceKm(17.4449, 78.3498, 17.4539, 78.3532);
    expect(Math.abs(Number(sqlDistRes.rows[0]?.dist) - tsDist)).toBeLessThan(1e-6);

    // 2. Verify health reports storageMode='supabase' & spatialDatabaseQueries=true
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.storageMode).toBe('supabase');
    expect(health.body.locationIntelligence?.spatialDatabaseQueries).toBe(true);

    // 3. Register owner & authenticate finder
    const ownerAgent = request.agent(app);
    const finderAgent = request.agent(app);

    await ownerAgent
      .post('/api/auth/register')
      .send({
        name: 'Postgres Owner',
        email: 'pg.owner@example.com',
        password: 'StrongPassword99!',
      })
      .expect(201);

    await finderAgent
      .post('/api/auth/demo-login')
      .send({ userId: 'demo-arjun-patel' })
      .expect(200);

    // 4. Submit Lost item at Library with private address enabled
    const lostPost = await ownerAgent
      .post('/api/items')
      .field('type', 'lost')
      .field('title', 'Sony WF-1000XM5 Case')
      .field('category', 'electronics')
      .field('description', 'Lost black Sony WF-1000XM5 case with corner scuff.')
      .field('privateNotes', 'Silver ML dot inside lid')
      .field('privateSerialNumber', 'SN-PG-8821')
      .field('isPrivateAddress', 'true')
      .field('privateLocationDetails', 'Apt 5C, Maple Residences')
      .field('occurredAt', '2026-12-10T08:00:00.000Z')
      .field('placeName', '142 Maple Residences Apt 5C')
      .field('zone', 'Campus North')
      .field('lat', '17.4449')
      .field('lng', '78.3498')
      .expect(201);

    const lostId = lostPost.body.item.id as string;

    // 5. Submit distant Found item (25 km away) -> outside 10 km AI matching radius
    const farOwnerId = 'pg-far-finder';
    await repo.createUser({
      id: farOwnerId,
      name: 'Far Finder',
      email: 'far@example.com',
      passwordHash: hashPassword('StrongPass123!'),
      role: 'member',
      isDemo: false,
      createdAt: new Date().toISOString(),
    });

    const farPost = await request.agent(app);
    await farPost
      .post('/api/auth/login')
      .send({ email: 'far@example.com', password: 'StrongPass123!' })
      .expect(200);

    await farPost
      .post('/api/items')
      .field('type', 'found')
      .field('title', 'Distant Sony Case')
      .field('category', 'electronics')
      .field('description', 'Found black Sony earbuds case at Airport Terminal.')
      .field('occurredAt', '2026-12-10T10:00:00.000Z')
      .field('placeName', 'Airport Terminal')
      .field('zone', 'South Airport')
      .field('lat', '17.2403')
      .field('lng', '78.4294')
      .expect(201);

    // 6. Submit nearby Found item (0.02 km away) -> triggers distance-based AI match!
    const nearFound = await finderAgent
      .post('/api/items')
      .field('type', 'found')
      .field('title', 'Found Sony Earbuds Near Library')
      .field('category', 'electronics')
      .field('description', 'Found black Sony WF-1000XM5 case with corner scuff near Library.')
      .field('privateSerialNumber', 'SN-PG-8821')
      .field('confidentialEvidence', 'Silver ML dot sticker inside')
      .field('occurredAt', '2026-12-10T09:30:00.000Z')
      .field('placeName', 'NIAT Innovation Library')
      .field('zone', 'Campus North')
      .field('lat', '17.4451')
      .field('lng', '78.3500')
      .expect(201);

    expect(nearFound.body.matchesCreated).toHaveLength(1);
    const matchId = nearFound.body.matchesCreated[0].id as string;

    // 7. Verify PostgreSQL SQL nearby radius filter & public_items_view privacy
    const nearItemsRes = await finderAgent
      .get('/api/items?lat=17.4449&lng=78.3498&radiusKm=2')
      .expect(200);
    expect(nearItemsRes.body.items.length).toBe(2);
    expect(
      nearItemsRes.body.items.some((i: { title: string }) => i.title === 'Distant Sony Case'),
    ).toBe(false);

    const publicLost = nearItemsRes.body.items.find((i: { id: string }) => i.id === lostId);
    expect(publicLost.locationPrecision).toBe('approximate');
    expect(publicLost.privateLocationDetails).toBeNull();
    expect(publicLost.location.placeName).not.toContain('142 Maple Residences');
    expect(publicLost.location.lat).not.toBe(17.4449);

    // Verify SQL find_nearby_public_items & public_items_view expose only obfuscated coordinates
    const pgViewRes = await pool.query<{ lat: number; lng: number }>(
      'SELECT lat, lng FROM public.public_items_view WHERE id = $1',
      [lostId],
    );
    expect(pgViewRes.rows[0]?.lat).not.toBe(17.4449);
    const pgNearbyRes = await pool.query<{ id: string; distance_km: number }>(
      'SELECT id, distance_km FROM public.find_nearby_public_items($1, $2, $3, $4)',
      [17.4449, 78.3498, 2.0, null],
    );
    expect(pgNearbyRes.rows.length).toBe(2);

    // 8. Verify & Approve with Private Verified Recovery Location + Atomic Single-Use PIN Redemption
    await ownerAgent
      .post(`/api/matches/${matchId}/verify`)
      .send({ answers: [{ questionId: 'q1', answer: 'Silver ML dot' }] })
      .expect(200);

    // Private recovery location is null before approval
    const beforeApprove = await ownerAgent.get(`/api/matches/${matchId}`).expect(200);
    expect(beforeApprove.body.match.privateRecoveryLocation).toBeNull();

    await finderAgent
      .post(`/api/matches/${matchId}/review`)
      .send({
        approve: true,
        safeMeetupSuggestion: 'NIAT Security Booth',
        privateRecoveryLocation: {
          placeName: 'NIAT Security Booth — Gate 1',
          address: 'Campus North Security Office',
          lat: 17.4452,
          lng: 78.3501,
          instructions: 'Bring student ID and show 6-digit PIN.',
        },
      })
      .expect(200);

    const ownerMatches = await ownerAgent.get('/api/matches').expect(200);
    const approvedMatch = ownerMatches.body.matches[0];
    expect(approvedMatch.privateRecoveryLocation?.placeName).toBe('NIAT Security Booth — Gate 1');
    const pin = approvedMatch.recoveryClaimPin as string;
    expect(pin).toMatch(/^\d{6}$/);

    // Concurrent redemption against PostgreSQL SELECT ... FOR UPDATE succeeds strictly once
    const [r1, r2] = await Promise.all([
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin }),
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin }),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 409]);
  });
});