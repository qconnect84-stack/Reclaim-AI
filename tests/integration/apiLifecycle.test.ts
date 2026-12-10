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
      microWear: {
        scratches: ['Tiny hinge scuff'],
        dents: [],
        stickers: ['Blue silicone sleeve'],
        customMarkings: ['Engraved initials KL'],
        wearSummary: 'Tiny hinge scuff and blue silicone sleeve.',
      },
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
        category: 'category_specific',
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
      insufficientEvidence: false,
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

  it('enforces confidential evidence isolation, handles multi-claimant conflict via admin verification, and enforces single-use PIN', async () => {
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.ok).toBe(true);

    // Unauthenticated POST rejected
    await request(app).post('/api/items').field('type', 'lost').expect(401);

    const ownerAgent = request.agent(app);
    const rivalAgent = request.agent(app);
    const finderAgent = request.agent(app);
    const stewardAgent = request.agent(app);

    await ownerAgent
      .post('/api/auth/register')
      .send({
        name: 'Kiran Lost',
        email: 'kiran.owner@example.com',
        password: 'StrongPassword99!',
      })
      .expect(201);

    await rivalAgent
      .post('/api/auth/register')
      .send({
        name: 'Rival Claimant',
        email: 'rival@example.com',
        password: 'StrongPassword99!',
      })
      .expect(201);

    await finderAgent
      .post('/api/auth/demo-login')
      .send({ userId: 'demo-arjun-patel' })
      .expect(200);

    await stewardAgent
      .post('/api/auth/demo-login')
      .send({ userId: 'demo-elena-vance' })
      .expect(200);

    // Non-steward cannot access admin queue
    await ownerAgent.get('/api/admin/review-queue').expect(403);

    // Malicious SVG uploaded as image/png rejected (415)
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

    // Submit valid Lost item with real PNG + private serial + private residential address
    const lostPost = await ownerAgent
      .post('/api/items')
      .field('type', 'lost')
      .field('title', 'Lost AirPods Pro Blue Sleeve')
      .field('category', 'electronics')
      .field('description', 'Lost white AirPods Pro inside blue silicone case near study room.')
      .field('privateNotes', 'Engraved initials KL inside lid')
      .field('privateSerialNumber', 'AP-9910-KL99')
      .field('isPrivateAddress', 'true')
      .field('privateLocationDetails', 'Gate 4 Dorm Room 212')
      .field('occurredAt', '2026-12-10T08:00:00.000Z')
      .field('placeName', 'Dorm Block B Room 212')
      .field('zone', 'North')
      .field('lat', '17.4449')
      .field('lng', '78.3498')
      .attach('image', TINY_VALID_PNG, {
        filename: 'earbuds.png',
        contentType: 'image/png',
      })
      .expect(201);

    expect(lostPost.body.item.locationPrecision).toBe('exact');
    expect(lostPost.body.item.privateLocationDetails).toBe('Gate 4 Dorm Room 212');
    expect(lostPost.body.item.location.lat).toBeCloseTo(17.4449, 4);

    // Uploaded image retrieval works while case is active
    const imgWhileOpen = await request(app)
      .get(`/api/items/${lostPost.body.item.id}/image`)
      .expect(200);
    expect(imgWhileOpen.headers['content-type']).toContain('image/png');

    // Disallowed cross-origin request blocked by CORS guard
    await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-site.example')
      .expect(403);

    // Submit matching Found item as Arjun with confidential finder evidence
    const foundPost = await finderAgent
      .post('/api/items')
      .field('type', 'found')
      .field('title', 'Found AirPods in Blue Case')
      .field('category', 'electronics')
      .field('description', 'Found white earbuds case with blue silicone cover near Library.')
      .field('privateNotes', 'Tiny hinge scuff')
      .field('privateSerialNumber', 'AP-9910-KL99')
      .field('confidentialEvidence', 'Engraved KL under lid; small receipt inside sleeve')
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
    const foundId = foundPost.body.item.id as string;

    // Confidential evidence, privateProofCues, exact private coordinates & serial MUST NOT leak to public/claimant (R01)
    const publicItems = await ownerAgent.get('/api/items').expect(200);
    const foundSeenByOwner = publicItems.body.items.find((i: { id: string }) => i.id === foundId);
    expect(foundSeenByOwner.confidentialEvidence).toBeNull();
    expect(foundSeenByOwner.privateSerialMasked).toBeNull();
    expect(foundSeenByOwner.privateNotes).toBeNull();
    expect(foundSeenByOwner.privateProofCues).toBeNull();
    expect(foundSeenByOwner.locationPrecision).toBe('approximate');
    expect(foundSeenByOwner.location.lat).not.toBe(17.445);
    expect(JSON.stringify(foundSeenByOwner)).not.toContain('Engraved initials KL');
    expect(JSON.stringify(foundSeenByOwner)).not.toContain('small receipt inside sleeve');

    // Public viewer querying lost item MUST NOT see exact address or privateLocationDetails
    const publicByFinder = await finderAgent.get('/api/items?lat=17.4449&lng=78.3498&radiusKm=2').expect(200);
    const lostSeenByFinder = publicByFinder.body.items.find(
      (i: { id: string }) => i.id === lostPost.body.item.id,
    );
    expect(lostSeenByFinder).toBeDefined();
    expect(lostSeenByFinder.locationPrecision).toBe('approximate');
    expect(lostSeenByFinder.privateLocationDetails).toBeNull();
    expect(lostSeenByFinder.location.placeName).not.toContain('Dorm Block B Room 212');
    expect(typeof lostSeenByFinder.distanceKm).toBe('number');

    // Nearby search radius excludes far-out coordinates
    const farSearch = await finderAgent.get('/api/items?lat=18.5&lng=79.5&radiusKm=1').expect(200);
    expect(farSearch.body.items).toHaveLength(0);

    // Free location search presets & Haversine distance utility endpoint
    const presetSearch = await ownerAgent.get('/api/locations/search?q=NIAT').expect(200);
    expect(presetSearch.body.results.length).toBeGreaterThanOrEqual(1);
    const distCheck = await ownerAgent
      .get('/api/locations/distance?lat1=17.4449&lng1=78.3498&lat2=17.4539&lng2=78.3498')
      .expect(200);
    expect(distCheck.body.distanceKm).toBeGreaterThan(0.95);
    expect(distCheck.body.distanceKm).toBeLessThan(1.05);

    // R01: Search query must NOT match hidden proof cues or private notes
    const probeSearch = await ownerAgent.get('/api/items?q=receipt').expect(200);
    expect(probeSearch.body.items.some((i: { id: string }) => i.id === foundId)).toBe(false);

    // Rival user files a conflicting direct claim on the same Found item!
    const rivalClaim = await rivalAgent
      .post(`/api/items/${foundId}/claim`)
      .send({
        description: 'I also lost white AirPods Pro with blue cover in the library.',
      })
      .expect(201);
    expect(rivalClaim.body.match.conflictDetected).toBe(true);
    expect(rivalClaim.body.match.status).toBe('manual_review_required');
    const rivalMatchId = rivalClaim.body.match.id as string;

    // Steward Admin sees conflicted cases in review queue
    const adminQueue = await stewardAgent.get('/api/admin/review-queue').expect(200);
    expect(adminQueue.body.queue.length).toBeGreaterThanOrEqual(2);

    // R06: Finder cannot directly approve an escalated conflict case
    await finderAgent
      .post(`/api/matches/${matchId}/review`)
      .send({ approve: true })
      .expect(403);

    // Owner submits verification answers (KL)
    await ownerAgent
      .post(`/api/matches/${matchId}/verify`)
      .send({ answers: [{ questionId: 'vq1', answer: 'Initials KL engraved' }] })
      .expect(200);

    // Before approval, privateRecoveryLocation MUST NOT be exposed
    const preApprovalMatches = await ownerAgent.get('/api/matches').expect(200);
    expect(preApprovalMatches.body.matches[0].privateRecoveryLocation).toBeNull();

    // Steward Admin resolves conflict in favor of Kiran (ownerAgent) with private verified recovery location
    const adminApprove = await stewardAgent
      .post(`/api/admin/matches/${matchId}/decision`)
      .send({
        decision: 'approve',
        notes: 'Verified serial AP-9910-KL99 and engraving KL.',
        safeMeetupSuggestion: 'NIAT Security Desk',
        privateRecoveryLocation: {
          placeName: 'NIAT Security Desk — Guard Booth 1',
          address: 'Campus North Entrance',
          lat: 17.4451,
          lng: 78.3499,
          instructions: 'Present your ID and 6-digit PIN at booth window.',
        },
      })
      .expect(200);
    expect(adminApprove.body.match.status).toBe('approved_for_recovery');
    expect(adminApprove.body.match.privateRecoveryLocation?.placeName).toBe(
      'NIAT Security Desk — Guard Booth 1',
    );

    // R04: Simultaneous wrong PIN attempts atomically increment pinFailedAttempts to exact count (no lost updates)
    // and simultaneous valid recovery calls succeed at most once!
    const ownerMatches = await ownerAgent.get('/api/matches').expect(200);
    const pin = ownerMatches.body.matches[0].recoveryClaimPin as string;
    expect(pin).toMatch(/^\d{6}$/);
    expect(ownerMatches.body.matches[0].privateRecoveryLocation?.lat).toBeCloseTo(17.4451, 4);

    const [wrong1, wrong2] = await Promise.all([
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin: '000001' }),
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin: '000002' }),
    ]);
    expect(wrong1.status).toBe(403);
    expect(wrong2.status).toBe(403);
    const afterWrong = await repo.getMatchById(matchId);
    expect(afterWrong?.pinFailedAttempts).toBe(2);

    // Concurrent valid completion: strictly one succeeds (200) and the second is rejected (409)
    const [resA, resB] = await Promise.all([
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin }),
      finderAgent.post(`/api/matches/${matchId}/complete-recovery`).send({ pin }),
    ]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const completedMatch = resA.status === 200 ? resA.body.match : resB.body.match;
    expect(completedMatch.status).toBe('recovered');
    expect(completedMatch.recoveryCodeConsumed).toBe(true);

    // R05: Competing match (rivalMatchId) cannot reopen the recovered item
    await stewardAgent
      .post(`/api/admin/matches/${rivalMatchId}/decision`)
      .send({
        decision: 'approve',
        notes: 'Attempted late override after recovery',
      })
      .expect(409);

    // R18: Resolved/recovered conflicts no longer clutter the pending steward review queue
    const queueAfterRecovery = await stewardAgent.get('/api/admin/review-queue').expect(200);
    expect(queueAfterRecovery.body.queue).toHaveLength(0);

    // R12: Expired handover PIN can be renewed cleanly on an active approved match (retaining ownership)
    const renewFound = await finderAgent
      .post('/api/items')
      .field('type', 'found')
      .field('title', 'Renew Test Wallet')
      .field('category', 'wallet_id')
      .field('description', 'Brown leather wallet found near North Gate.')
      .field('confidentialEvidence', 'University library card inside')
      .field('occurredAt', '2026-12-10T11:00:00.000Z')
      .field('placeName', 'North Gate')
      .field('zone', 'North')
      .field('lat', '17.4460')
      .field('lng', '78.3500')
      .expect(201);
    const renewClaim = await ownerAgent
      .post(`/api/items/${renewFound.body.item.id}/claim`)
      .send({ description: 'Lost brown leather wallet at North Gate.' })
      .expect(201);
    const renewMatchId = renewClaim.body.match.id as string;
    const approvedRenew = await stewardAgent
      .post(`/api/admin/matches/${renewMatchId}/decision`)
      .send({ decision: 'approve', notes: 'Approved for renewal test' })
      .expect(200);
    expect(approvedRenew.body.match.status).toBe('approved_for_recovery');

    // Grab active PIN first, then expire the PIN in DB, confirm 410, renew, and succeed with new PIN
    const activeOwnerMatches = await ownerAgent.get('/api/matches').expect(200);
    const activeView = activeOwnerMatches.body.matches.find((m: { id: string }) => m.id === renewMatchId);
    const oldPin = activeView.recoveryClaimPin as string;
    expect(oldPin).toMatch(/^\d{6}$/);

    const storedForExpire = await repo.getMatchById(renewMatchId);
    await repo.updateMatch({
      ...storedForExpire!,
      recoveryExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const expiredOwnerMatches = await ownerAgent.get('/api/matches').expect(200);
    const expiredView = expiredOwnerMatches.body.matches.find((m: { id: string }) => m.id === renewMatchId);
    expect(expiredView.recoveryCodeExpired).toBe(true);
    expect(expiredView.recoveryClaimPin).toBeNull();

    await finderAgent
      .post(`/api/matches/${renewMatchId}/complete-recovery`)
      .send({ pin: oldPin })
      .expect(410);

    const renewedRes = await finderAgent
      .post(`/api/matches/${renewMatchId}/renew-code`)
      .send({ safeMeetupSuggestion: 'Main Gate Security' })
      .expect(200);
    expect(renewedRes.body.match.recoveryCodeExpired).toBe(false);

    const newOwnerMatches = await ownerAgent.get('/api/matches').expect(200);
    const newView = newOwnerMatches.body.matches.find((m: { id: string }) => m.id === renewMatchId);
    const newPin = newView.recoveryClaimPin as string;
    expect(newPin).toMatch(/^\d{6}$/);

    // Old PIN must not complete recovery if renewed to a new code
    if (newPin !== oldPin) {
      await finderAgent
        .post(`/api/matches/${renewMatchId}/complete-recovery`)
        .send({ pin: oldPin })
        .expect(403);
    }

    await finderAgent
      .post(`/api/matches/${renewMatchId}/complete-recovery`)
      .send({ pin: newPin })
      .expect(200);

    // Auditable decision history is populated (R13 member scoping included)
    const memberAudit = await ownerAgent.get('/api/audit').expect(200);
    expect(memberAudit.body.decisions.length).toBeGreaterThanOrEqual(2);
    const auditRes = await stewardAgent.get('/api/audit').expect(200);
    expect(auditRes.body.decisions.length).toBeGreaterThanOrEqual(4);

    // Durable notification sync endpoint returns persisted notifications scoped to caller
    const notifSync = await ownerAgent.get('/api/notifications/sync').expect(200);
    expect(Array.isArray(notifSync.body.notifications)).toBe(true);
    expect(typeof notifSync.body.unreadCount).toBe('number');
    expect(notifSync.body.realtimeMode).toBe('sse');

    // Once item is recovered, non-participants/anonymous callers cannot download case evidence image
    await request(app).get(`/api/items/${lostPost.body.item.id}/image`).expect(403);
    await rivalAgent.get(`/api/items/${lostPost.body.item.id}/image`).expect(403);
    await ownerAgent.get(`/api/items/${lostPost.body.item.id}/image`).expect(200);
  });
});
