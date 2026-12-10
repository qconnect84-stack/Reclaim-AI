import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AIProvider, PairwiseVisualComparison } from '../../src/server/ai/types.js';
import { createApp } from '../../src/server/app.js';
import type { AppConfig } from '../../src/server/config.js';
import { ensureDemoUsers } from '../../src/server/seed.js';
import {
  LocalMediaStore,
  SqliteRepository,
} from '../../src/server/storage/sqliteRepository.js';
import type {
  ClaimantAnswerItem,
  ExtractedCharacteristics,
  ItemCategory,
  ItemType,
  VerificationEvaluation,
  VerificationQuestionInternal,
} from '../../src/shared/schemas.js';

const TINY_VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

class IntegrationTestDoubleAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'integration-test-double';
  readonly embeddingModelName = 'integration-test-embedding';

  async extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
  }): Promise<ExtractedCharacteristics> {
    return {
      normalizedTitle: input.title,
      category: input.category,
      brand: 'Apple',
      modelOrEdition: 'AirPods Pro',
      primaryColor: 'White',
      secondaryColors: [],
      materials: ['Plastic'],
      distinctiveFeatures: ['Blue silicone sleeve'],
      conditionNotes: 'Good',
      visibleTextOrIdentifiers: [],
      privateProofCues: ['Engraved initials KL'],
      searchKeywords: ['airpods', 'white', 'blue', 'sleeve'],
      visualSummary: `Summary for ${input.title}`,
    };
  }

  async embedItem(): Promise<number[]> {
    return [0.9, 0.4, 0.1, 0.2, 0.0, 0.0, 0.0, 0.0];
  }

  async compareItemPair(input: {
    candidateItem: { id: string };
  }): Promise<PairwiseVisualComparison> {
    return {
      candidateItemId: input.candidateItem.id,
      visualSimilarity: 0.92,
      semanticSimilarity: 0.9,
      sharedTraits: ['White case', 'Blue sleeve'],
      discrepancies: [],
      verdictSummary: 'High confidence match.',
    };
  }

  async runMatchingDetectiveAgent(input: {
    toolset: {
      searchDatabaseCandidates: (args: { maxRadiusKm?: number; limit?: number }) => Promise<Array<{ itemId: string }>>;
      inspectCandidatePair: (args: { candidateItemId: string }) => Promise<PairwiseVisualComparison>;
    };
  }) {
    const hits = await input.toolset.searchDatabaseCandidates({ limit: 5 });
    const assessments = [];
    const toolsInvoked = ['search_database_candidates'];
    for (const hit of hits) {
      const cmp = await input.toolset.inspectCandidatePair({ candidateItemId: hit.itemId });
      toolsInvoked.push('inspect_candidate_pair');
      assessments.push({
        candidateItemId: hit.itemId,
        visualSimilarity: cmp.visualSimilarity,
        semanticSimilarity: cmp.semanticSimilarity,
        detectiveReasoning: 'Matched blue silicone AirPods sleeve and proximity.',
        sharedTraits: cmp.sharedTraits,
        discrepancies: [],
        safeMeetupSuggestion: 'Student Commons Help Desk',
      });
    }
    return { assessments, toolsInvoked, agentNotes: 'Ranked top candidate.' };
  }

  async generateVerificationQuestions(): Promise<VerificationQuestionInternal[]> {
    return [
      {
        id: 'vq1',
        prompt: 'What initials are engraved under the charging case lid?',
        category: 'identifier',
        hint: null,
        expectedAnswer: 'KL',
        acceptableKeywords: ['kl'],
      },
    ];
  }

  async evaluateVerificationAnswers(input: {
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
  }): Promise<VerificationEvaluation> {
    const ok = input.answers.some((a) => a.answer.toLowerCase().includes('kl'));
    return {
      overallScore: ok ? 1 : 0.1,
      passed: ok,
      confidence: ok ? 'high' : 'low',
      summaryRationale: ok ? 'Initials matched.' : 'Initials mismatch.',
      perQuestionResults: input.questions.map((q) => ({
        questionId: q.id,
        score: ok ? 1 : 0.1,
        matched: ok,
        reasoning: ok ? 'Matched KL' : 'Did not match',
      })),
      evaluatedAt: new Date().toISOString(),
    };
  }
}

describe('HTTP API End-to-End Integration Tests', () => {
  let tempDir: string;
  let repo: SqliteRepository;
  let media: LocalMediaStore;
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-int-'));
    repo = new SqliteRepository(':memory:');
    await repo.init();
    await ensureDemoUsers(repo, true);
    media = new LocalMediaStore(tempDir);

    const config: AppConfig = {
      port: 0,
      nodeEnv: 'test',
      isProduction: false,
      appOrigin: 'http://localhost:5173',
      geminiApiKey: 'test-key',
      geminiReasoningModel: 'gemini-4-hydrogen',
      geminiEmbeddingModel: 'gemini-embedding-2',
      sessionSecret: 'integration-session-secret-32-chars!!',
      recoveryTokenSecret: 'integration-recovery-secret-32-chars!',
      ephemeralSecretsUsed: false,
      enableDemoUsers: true,
      storageMode: 'local',
      sqlitePath: ':memory:',
      localUploadDir: tempDir,
      googleCloudProject: null,
      firestoreCollectionPrefix: 'reclaim_',
      gcsBucketName: null,
    };

    app = createApp({
      config,
      repo,
      media,
      ai: new IntegrationTestDoubleAI(),
    }).app;
  });

  afterEach(async () => {
    await repo.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('enforces authentication, validates image signatures, and completes full Lost/Found recovery over HTTP', async () => {
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.aiConfigured).toBe(true);

    // Unauthenticated POST rejected
    await request(app)
      .post('/api/items')
      .field('type', 'lost')
      .field('title', 'Lost Phone')
      .expect(401);

    // Register real owner & authenticate finder via demo login
    const ownerAgent = request.agent(app);
    const finderAgent = request.agent(app);

    await ownerAgent
      .post('/api/auth/register')
      .send({
        name: 'Kiran Lost',
        email: 'kiran.owner@example.com',
        password: 'StrongPassword99!',
      })
      .expect(201);

    await finderAgent
      .post('/api/auth/demo-login')
      .send({ userId: 'demo-arjun-patel' })
      .expect(200);

    // Malicious SVG uploaded as image/png must fail magic-byte validation
    await ownerAgent
      .post('/api/items')
      .field('type', 'lost')
      .field('title', 'Lost White AirPods')
      .field('category', 'electronics')
      .field('description', 'Lost white AirPods Pro in blue silicone case at Library.')
      .field('occurredAt', '2026-12-10T08:00:00.000Z')
      .field('placeName', 'NIAT Library')
      .field('lat', '17.4449')
      .field('lng', '78.3498')
      .attach('image', Buffer.from('<svg></svg>'), {
        filename: 'evil.png',
        contentType: 'image/png',
      })
      .expect(415);

    // Submit valid Lost item with real PNG bytes
    const lostPost = await ownerAgent
      .post('/api/items')
      .field('type', 'lost')
      .field('title', 'Lost AirPods Pro Blue Sleeve')
      .field('category', 'electronics')
      .field('description', 'Lost white AirPods Pro inside blue silicone case near study room.')
      .field('privateNotes', 'Engraved initials KL inside lid')
      .field('occurredAt', '2026-12-10T08:00:00.000Z')
      .field('placeName', 'NIAT Library')
      .field('zone', 'North')
      .field('lat', '17.4449')
      .field('lng', '78.3498')
      .attach('image', TINY_VALID_PNG, {
        filename: 'earbuds.png',
        contentType: 'image/png',
      })
      .expect(201);

    expect(lostPost.body.item.imageUrl).toMatch(/^\/api\/items\/.+\/image$/);

    // Image endpoint serves PNG with nosniff
    const imgRes = await request(app).get(lostPost.body.item.imageUrl).expect(200);
    expect(imgRes.headers['x-content-type-options']).toBe('nosniff');
    expect(imgRes.headers['content-type']).toContain('image/png');

    // Submit matching Found item as Arjun
    const foundPost = await finderAgent
      .post('/api/items')
      .field('type', 'found')
      .field('title', 'Found AirPods in Blue Case')
      .field('category', 'electronics')
      .field('description', 'Found white earbuds case with blue silicone cover near Library.')
      .field('privateNotes', 'Has KL engraved under the lid')
      .field('occurredAt', '2026-12-10T09:15:00.000Z')
      .field('placeName', 'NIAT Library')
      .field('zone', 'North')
      .field('lat', '17.4450')
      .field('lng', '78.3499')
      .attach('image', TINY_VALID_PNG, {
        filename: 'found.png',
        contentType: 'image/png',
      })
      .expect(201);

    expect(foundPost.body.matchesCreated).toHaveLength(1);
    const matchId = foundPost.body.matchesCreated[0].id as string;

    // Public feed hides privateNotes from non-owners
    const publicItems = await finderAgent.get('/api/items').expect(200);
    const lostFromPublic = publicItems.body.items.find(
      (i: { id: string }) => i.id === lostPost.body.item.id,
    );
    expect(lostFromPublic.privateNotes).toBeNull();
    expect(lostFromPublic.hasPrivateNotes).toBe(true);

    // Finder cannot submit claimant answers (403)
    await finderAgent
      .post(`/api/matches/${matchId}/verify`)
      .send({ answers: [{ questionId: 'vq1', answer: 'KL' }] })
      .expect(403);

    // Owner submits verification answers
    const verifyRes = await ownerAgent
      .post(`/api/matches/${matchId}/verify`)
      .send({ answers: [{ questionId: 'vq1', answer: 'Initials KL' }] })
      .expect(200);
    expect(verifyRes.body.match.status).toBe('verification_passed');

    // Owner cannot self-approve recovery (403)
    await ownerAgent
      .post(`/api/matches/${matchId}/review`)
      .send({ approve: true })
      .expect(403);

    // Finder approves recovery -> PIN issued ONLY to owner
    const reviewRes = await finderAgent
      .post(`/api/matches/${matchId}/review`)
      .send({ approve: true, safeMeetupSuggestion: 'NIAT Security Desk' })
      .expect(200);
    expect(reviewRes.body.match.recoveryClaimPin).toBeNull();

    const ownerMatches = await ownerAgent.get('/api/matches').expect(200);
    const pin = ownerMatches.body.matches[0].recoveryClaimPin as string;
    expect(pin).toMatch(/^\d{6}$/);

    // Invalid PIN rejected
    await finderAgent
      .post(`/api/matches/${matchId}/complete-recovery`)
      .send({ pin: '000000' })
      .expect(403);

    // Correct PIN completes recovery
    const completeRes = await finderAgent
      .post(`/api/matches/${matchId}/complete-recovery`)
      .send({ pin })
      .expect(200);
    expect(completeRes.body.match.status).toBe('recovered');
  });
});
