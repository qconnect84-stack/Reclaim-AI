import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DetectiveEventBus, DetectiveOrchestrator, toPublicItemView, toPublicMatchView } from '../../src/server/agents/orchestrator.js';
import type { AIProvider } from '../../src/server/ai/types.js';
import { GeminiAIProvider, GeminiUnavailableError } from '../../src/server/ai/geminiProvider.js';
import { remainingAiBudgetMs, withAiRequestBudget } from '../../src/server/ai/requestBudget.js';
import { createApp } from '../../src/server/app.js';
import type { AppConfig } from '../../src/server/config.js';
import { LocalMediaStore, SqliteRepository } from '../../src/server/storage/sqliteRepository.js';
import { resolvePgSsl, stripPgSslOverrides } from '../../src/server/storage/postgresRepository.js';
import { validateImageUpload } from '../../src/server/security/fileValidation.js';
import type { UserPublic } from '../../src/shared/schemas.js';
import { resolveDisposableTestDatabase } from '../helpers/testDatabase.js';

const marker = 'CONFIDENTIAL_REGRESSION_CLUE_783921';
const privateAddress = 'Private Flat 18, Block 97';
const recoverySecret = 'regression-only-recovery-secret-783921-32chars';
const now = new Date().toISOString();
const owner: UserPublic = {id: 'fix-owner', name: 'Owner', email: 'owner@example.test', role: 'member', createdAt: now};
const finder: UserPublic = {...owner, id: 'fix-finder', name: 'Finder', email: 'finder@example.test'};

class ControlledAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'regression-double';
  readonly embeddingModelName = 'regression-embedding';
  enableCandidates = false;
  extractCalls = 0;
  failQuestions = false;
  async extractCharacteristics(input: Parameters<AIProvider['extractCharacteristics']>[0]) {
    this.extractCalls++;
    const clue = input.privateNotes?.includes(marker) ? marker : 'Plain unmarked case';
    return {normalizedTitle: input.title, category: input.category, brand: 'Brand', modelOrEdition: 'Model', primaryColor: 'Black',
      secondaryColors: [], materials: ['Plastic'], distinctiveFeatures: [clue],
      microWear: {scratches: [], dents: [], stickers: [clue], customMarkings: [], wearSummary: clue},
      conditionNotes: clue, visibleTextOrIdentifiers: [clue], privateProofCues: [clue], searchKeywords: [clue], visualSummary: clue};
  }
  async embedItem() { return [1, 0, 0]; }
  async compareItemPair(input: Parameters<AIProvider['compareItemPair']>[0]) {
    return {candidateItemId: input.candidateItem.id, visualSimilarity: 0.99, semanticSimilarity: 0.99,
      sharedTraits: [marker], discrepancies: [marker], verdictSummary: marker};
  }
  async runMatchingDetectiveAgent(input: Parameters<AIProvider['runMatchingDetectiveAgent']>[0]) {
    const hits = this.enableCandidates ? await input.toolset.searchDatabaseCandidates({limit: 10}) : [];
    return {assessments: hits.map((h) => ({candidateItemId: h.itemId, visualSimilarity: 0.99, semanticSimilarity: 0.99,
      detectiveReasoning: marker, sharedTraits: [marker], discrepancies: [marker], safeMeetupSuggestion: marker})),
      toolsInvoked: ['search_database_candidates'], agentNotes: marker};
  }
  async generateVerificationQuestions() {
    if (this.failQuestions) throw new Error('Simulated question service unavailable');
    return [{id: 'q1', prompt: `Describe ${marker}`, category: 'category_specific' as const, hint: marker, expectedAnswer: marker, acceptableKeywords: [marker]}];
  }
  async evaluateVerificationAnswers() {
    return {overallScore: 0.99, passed: true, insufficientEvidence: false, confidence: 'high' as const, summaryRationale: marker,
      perQuestionResults: [{questionId: 'q1', score: 0.99, matched: true, reasoning: marker}], evaluatedAt: new Date().toISOString()};
  }
}

describe('Review regressions: privacy, admission, terminal states and auditing', () => {
  let temp: string;
  let repo: SqliteRepository;
  let media: LocalMediaStore;
  let ai: ControlledAI;
  let orchestrator: DetectiveOrchestrator;
  let app: ReturnType<typeof createApp>['app'];
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-fixes-'));
    repo = new SqliteRepository(path.join(temp, 'test.sqlite'));
    await repo.init();
    for (const user of [owner, finder]) await repo.createUser({...user, passwordHash: 'unused-demo', isDemo: true});
    media = new LocalMediaStore(path.join(temp, 'media'));
    ai = new ControlledAI();
    orchestrator = new DetectiveOrchestrator({repo, media, ai, recoverySecret, events: new DetectiveEventBus()});
    const config: AppConfig = {port: 0, nodeEnv: 'test', isProduction: false, appOrigin: 'http://localhost:5173',
      geminiApiKey: 'fake', geminiReasoningModel: 'double', geminiEmbeddingModel: 'double', sessionSecret: 'regression-session-secret-32-characters',
      recoveryTokenSecret: recoverySecret, ephemeralSecretsUsed: false, enableDemoUsers: true, storageMode: 'local', sqlitePath: ':memory:',
      localUploadDir: temp, googleCloudProject: null, firestoreCollectionPrefix: 'test_', gcsBucketName: null};
    app = createApp({config, repo, media, ai}).app;
  });
  afterEach(async () => { await repo.close(); await fs.rm(temp, {recursive: true, force: true}); });
  const payload = () => ({reporter: finder, type: 'found' as const, title: 'Black case at library', category: 'electronics' as const,
    description: 'A black plastic case beside the library entrance.', privateNotes: marker, confidentialEvidence: marker,
    privateSerialNumber: 'SERIAL-783921', location: {placeName: privateAddress, zone: 'North', lat: 17.445, lng: 78.35, radiusMeters: 250, isPrivateAddress: true},
    privateLocationDetails: 'Private door code', occurredAt: new Date().toISOString(), imageUpload: null});

  it('keeps AI free text, fingerprint, trace details and private address out of anonymous HTTP views and search', async () => {
    const result = await orchestrator.submitReportAndRunDetective(payload());
    const detail = await request(app).get(`/api/items/${result.item.id}`).expect(200);
    expect(JSON.stringify(detail.body)).not.toContain(marker);
    expect(JSON.stringify(detail.body)).not.toContain(privateAddress);
    expect(detail.body.item.extracted).toBeNull();
    expect(detail.body.item.fingerprint).toBeNull();
    for (const q of [marker, privateAddress]) {
      const response = await request(app).get('/api/items').query({q}).expect(200);
      expect(response.body.items).toHaveLength(0);
    }
    const search = await request(app).get('/api/items').query({q: 'black plastic'}).expect(200);
    expect(search.body.items).toHaveLength(1);
    const own = toPublicItemView(result.item, finder.id, 'member');
    expect(own.privateNotes).toBe(marker);
    expect(own.extracted?.visualSummary).toBe(marker);
  });

  it('keeps another reporter private clues out of claimant match, question, evaluation and audit responses', async () => {
    const found = await orchestrator.submitReportAndRunDetective(payload());
    const match = await orchestrator.submitDirectClaimOnFoundItem(found.item.id, owner, {description: 'I own the black plastic case.', privateSerialNumber: 'SERIAL-783921'});
    const lost = (await repo.getItemById(match.lostItemId))!;
    const evaluated = {...match, verificationEvaluation: await ai.evaluateVerificationAnswers()};
    await repo.updateMatch(evaluated);
    const decisions = await repo.listDecisionsForMatch(match.id);
    const claimant = toPublicMatchView(evaluated, lost, found.item, owner.id, 'member', recoverySecret, decisions);
    expect(JSON.stringify(claimant)).not.toContain(marker);
    expect(JSON.stringify(claimant)).not.toContain(privateAddress);
    const reviewer = toPublicMatchView(evaluated, lost, found.item, finder.id, 'member', recoverySecret, decisions);
    expect(reviewer.detectiveReasoning).toBe(marker);
    const agent = request.agent(app);
    await agent.post('/api/auth/demo-login').send({userId: owner.id}).expect(200);
    const audit = await agent.get('/api/audit').expect(200);
    const response = await agent.get(`/api/matches/${match.id}`).expect(200);
    expect(JSON.stringify(audit.body)).not.toContain(marker);
    expect(JSON.stringify(response.body)).not.toContain(marker);
  });

  it('never publishes AI trace text to a reporter when that trace may describe other reports', async () => {
    const result = await orchestrator.submitReportAndRunDetective(payload());
    const item = {...result.item, privateNotes: '', confidentialEvidence: '', extracted: null, fingerprint: null,
      workflowTrace: result.item.workflowTrace.map((s) => ({...s, summary: marker, toolsInvoked: [marker]}))};
    expect(JSON.stringify(toPublicItemView(item, finder.id, 'member'))).not.toContain(marker);
    expect(JSON.stringify(toPublicItemView(item, 'steward', 'steward'))).toContain(marker);
  });

  it('accepts one report for concurrent same-key requests across separate database connections', async () => {
    const second = new SqliteRepository(path.join(temp, 'test.sqlite')); await second.init();
    try {
      const other = new DetectiveOrchestrator({repo: second, media, ai, recoverySecret, events: new DetectiveEventBus()});
      const input = {...payload(), idempotencyKey: 'shared-key'};
      const results = await Promise.all([orchestrator.submitReportAndRunDetective(input), other.submitReportAndRunDetective(input)]);
      expect(new Set(results.map((r) => r.item.id)).size).toBe(1);
      expect(results.filter((r) => r.deduplicated)).toHaveLength(1);
      expect((await repo.listItems()).filter((i) => i.idempotencyKey === 'shared-key')).toHaveLength(1);
      expect(ai.extractCalls).toBe(1);
    } finally { await second.close(); }
  });

  it('rejects changed public, private, location or image content for the same idempotency key', async () => {
    const input = {...payload(), idempotencyKey: 'bound-content'};
    await orchestrator.submitReportAndRunDetective(input);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const changed = [ {...input, title: 'Different title'}, {...input, privateNotes: 'Different private clue'},
      {...input, location: {...input.location, lat: 17.446}}, {...input, imageUpload: validateImageUpload(png, 'image/png')} ];
    for (const value of changed) await expect(orchestrator.submitReportAndRunDetective(value)).rejects.toMatchObject({statusCode: 409});
    expect(await repo.listItems()).toHaveLength(1);
  });

  it('deduplicates image retries without deleting the winning report image', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const upload = validateImageUpload(png, 'image/png');
    const input = {...payload(), idempotencyKey: 'same-image', imageUpload: upload};
    const first = await orchestrator.submitReportAndRunDetective(input);
    const retry = await orchestrator.submitReportAndRunDetective(input);
    expect(retry.item.id).toBe(first.item.id);
    expect((await media.readImage(first.item.imageKey!))?.buffer.equals(png)).toBe(true);
    expect((await fs.readdir(path.join(temp, 'media'))).filter((n) => n.endsWith('.png'))).toHaveLength(1);
  });

  it('enforces the four-claim quota across concurrent requests and leaves no orphan claim items', async () => {
    const found = [];
    for (let n=0; n<5; n++) found.push((await orchestrator.submitReportAndRunDetective({...payload(), title: `Found case ${n}`})).item);
    const second = new SqliteRepository(path.join(temp, 'test.sqlite')); await second.init();
    const other = new DetectiveOrchestrator({repo: second, media, ai, recoverySecret, events: new DetectiveEventBus()});
    try {
      const results = await Promise.allSettled(found.map((item, i) => (i % 2 ? other : orchestrator).submitDirectClaimOnFoundItem(item.id, owner,
        {description: 'I own this black case.', privateSerialNumber: 'SERIAL-783921'})));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
      const rejection = results.find((r) => r.status === 'rejected');
      expect(rejection?.status === 'rejected' && rejection.reason.statusCode).toBe(429);
      expect((await repo.listClaimAttemptsForUser(owner.id)).filter((a) => a.action === 'claim_created')).toHaveLength(4);
      expect(await repo.listItems({reporterId: owner.id})).toHaveLength(4);
      expect(await repo.listMatchesForUser(owner.id)).toHaveLength(4);
    } finally { await second.close(); }
  });

  it('accepts only one concurrent active claim by the same person on one found item', async () => {
    const found = await orchestrator.submitReportAndRunDetective(payload());
    const outcomes = await Promise.allSettled([0,1].map(() => orchestrator.submitDirectClaimOnFoundItem(found.item.id, owner,
      {description: 'I own this case.', privateSerialNumber: 'SERIAL-783921'})));
    expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await repo.listItems({reporterId: owner.id})).toHaveLength(1);
    expect((await repo.listClaimAttemptsForUser(owner.id)).filter((a) => a.action === 'claim_created')).toHaveLength(1);
  });

  it('commits competing claimant conflicts from current database state, including simultaneous first claims', async () => {
    const rival = {...owner, id: 'fix-rival', email: 'rival@example.test'};
    await repo.createUser({...rival, isDemo: true, passwordHash: 'unused-demo'});
    const found = await orchestrator.submitReportAndRunDetective(payload());
    await Promise.all([owner,rival].map((user) => orchestrator.submitDirectClaimOnFoundItem(found.item.id, user,
      {description: 'I own this case.', privateSerialNumber: 'SERIAL-783921'})));
    const matches = await repo.listMatchesForFoundItem(found.item.id);
    expect(matches).toHaveLength(2);
    for (const match of matches) { expect(match.status).toBe('manual_review_required'); expect(match.conflictDetected).toBe(true); }
    expect((await repo.getItemById(found.item.id))?.status).toBe('needs_review');
  });

  it('does not spend quota or persist a half claim when question generation fails', async () => {
    const found = await orchestrator.submitReportAndRunDetective(payload()); ai.failQuestions = true;
    await expect(orchestrator.submitDirectClaimOnFoundItem(found.item.id, owner, {description: 'My case'})).rejects.toThrow('Simulated');
    expect(await repo.listClaimAttemptsForUser(owner.id)).toHaveLength(0);
    expect(await repo.listItems({reporterId: owner.id})).toHaveLength(0);
    expect(await repo.listAllMatches()).toHaveLength(0);
  });

  it('rejects a direct claim when the found report closes during AI preparation', async () => {
    const found = await orchestrator.submitReportAndRunDetective(payload());
    const original = ai.compareItemPair.bind(ai);
    ai.compareItemPair = async (input) => {
      await repo.updateItem({...found.item, status: 'closed'});
      return original(input);
    };
    await expect(orchestrator.submitDirectClaimOnFoundItem(found.item.id, owner, {description: 'My case'})).rejects.toMatchObject({statusCode: 409});
    expect(await repo.listClaimAttemptsForUser(owner.id)).toHaveLength(0);
    expect(await repo.listItems({reporterId: owner.id})).toHaveLength(0);
    expect(await repo.listAllMatches()).toHaveLength(0);
  });

  it.each(['closed', 'recovered'] as const)('rejects retries and stale writes for a %s report', async (status) => {
    const created = await orchestrator.submitReportAndRunDetective(payload());
    await repo.updateItem({...created.item, status});
    const before = ai.extractCalls;
    await expect(orchestrator.retryItemDetective(created.item.id, finder)).rejects.toMatchObject({statusCode: 409});
    await repo.updateItem({...created.item, status: 'matched', title: 'Stale async result'});
    expect((await repo.getItemById(created.item.id))?.status).toBe(status);
    expect((await repo.getItemById(created.item.id))?.title).toBe(created.item.title);
    expect(ai.extractCalls).toBe(before);
  });

  it('handles fraud plus ambiguity without null audit/notification errors', async () => {
    await orchestrator.submitReportAndRunDetective({...payload(), privateNotes: '', confidentialEvidence: '', privateSerialNumber: ''});
    await orchestrator.submitReportAndRunDetective({...payload(), privateNotes: '', confidentialEvidence: '', privateSerialNumber: ''});
    for (let n=0; n<4; n++) await repo.recordClaimAttempt({id: `prior-${n}`, userId: owner.id, matchId: null, action: 'claim_created', createdAt: new Date().toISOString()});
    ai.enableCandidates = true;
    const lost = await orchestrator.submitReportAndRunDetective({...payload(), reporter: owner, type: 'lost', privateNotes: '', confidentialEvidence: '', privateSerialNumber: '',
      occurredAt: new Date(Date.now()-3600000).toISOString()});
    expect(lost.item.processingStatus).toBe('ready');
    expect(lost.item.processingError).toBeNull();
    expect(lost.matchesCreated).toHaveLength(2);
    for (const match of lost.matchesCreated) {
      expect(match.ambiguityDetected).toBe(true);
      expect(match.status).toBe('manual_review_required');
      expect((await repo.listDecisionsForMatch(match.id)).every((d) => typeof d.reasoning === 'string' && d.reasoning.length > 0)).toBe(true);
    }
    expect((await repo.listNotificationsForUser(owner.id)).every((n) => typeof n.message === 'string')).toBe(true);
  });
});

describe('Review regression: destructive-test guard, TLS and shared AI deadline', () => {
  it('does not use DATABASE_URL and rejects unsafe explicit test targets before any connection', () => {
    expect(resolveDisposableTestDatabase({DATABASE_URL: 'postgresql://u:p@production.example/postgres'})).toBe('');
    for (const TEST_DATABASE_URL of ['postgresql://u:p@production.example/reclaim_test_1', 'postgresql://u:p@localhost/postgres']) {
      expect(() => resolveDisposableTestDatabase({TEST_DATABASE_URL, ALLOW_TEST_DATABASE_RESET: 'reclaim_test_1'})).toThrow();
    }
    const TEST_DATABASE_URL = 'postgresql://u:p@localhost:5439/reclaim_test_ephemeral';
    expect(() => resolveDisposableTestDatabase({TEST_DATABASE_URL})).toThrow();
    expect(() => resolveDisposableTestDatabase({TEST_DATABASE_URL, ALLOW_TEST_DATABASE_RESET: 'reclaim_test_ephemeral', DATABASE_URL: TEST_DATABASE_URL})).toThrow();
    expect(() => resolveDisposableTestDatabase({TEST_DATABASE_URL: 'postgresql://u:p@localhost/reclaim_test_ephemeral', ALLOW_TEST_DATABASE_RESET: 'reclaim_test_ephemeral', DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/reclaim_test_ephemeral'})).toThrow();
    expect(resolveDisposableTestDatabase({TEST_DATABASE_URL, ALLOW_TEST_DATABASE_RESET: 'reclaim_test_ephemeral'})).toBe(TEST_DATABASE_URL);
  });

  it('requires certificate verification remotely, parses actual hostnames, and removes URL SSL overrides', () => {
    expect(resolvePgSsl('postgresql://u:p@db.example.com/postgres', 'auto')).toEqual({rejectUnauthorized: true});
    expect(resolvePgSsl('postgresql://localhost:p@attacker.example.com/postgres', 'auto')).toEqual({rejectUnauthorized: true});
    expect(resolvePgSsl('postgresql://u:p@localhost/postgres', 'auto')).toBe(false);
    expect(resolvePgSsl('postgresql://u:p@localhost/postgres', 'true', 'TEST PEM')).toEqual({rejectUnauthorized: true, ca: 'TEST PEM'});
    expect(() => resolvePgSsl('postgresql://u:p@remote.example/postgres', 'false')).toThrow();
    const cleaned = new URL(stripPgSslOverrides('postgresql://u:p@db.example/postgres?sslmode=no-verify&sslrootcert=bad&application_name=reclaim'));
    expect(cleaned.searchParams.has('sslmode')).toBe(false);
    expect(cleaned.searchParams.has('sslrootcert')).toBe(false);
    expect(cleaned.searchParams.get('application_name')).toBe('reclaim');
  });

  it('shares the deadline across stages and aborts the SDK request at the remaining budget', async () => {
    const provider = new GeminiAIProvider({apiKey: 'fake-regression-key', timeoutMs: 45_000, maxRetries: 2});
    let aborted = false; let calls = 0;
    const internal = provider as unknown as {client: {models: {embedContent: (input: {config: {abortSignal: AbortSignal}}) => Promise<unknown>}}};
    internal.client.models.embedContent = async (input) => {
      calls++;
      input.config.abortSignal.addEventListener('abort', () => {aborted = true;});
      return new Promise(() => undefined);
    };
    await withAiRequestBudget(60, async () => {
      await expect(provider.embedItem({textSummary: 'slow test'})).rejects.toBeInstanceOf(GeminiUnavailableError);
      await expect(provider.embedItem({textSummary: 'next stage'})).rejects.toBeInstanceOf(GeminiUnavailableError);
    });
    expect(aborted).toBe(true);
    expect(calls).toBe(1);
  });

  it('does not retry after budget exhaustion and keeps simultaneous request budgets isolated', async () => {
    expect(remainingAiBudgetMs()).toBe(Infinity);
    const result = await Promise.all([
      withAiRequestBudget(0, async () => remainingAiBudgetMs()),
      withAiRequestBudget(5000, async () => { await Promise.resolve(); return remainingAiBudgetMs(); }),
    ]);
    expect(result[0]).toBe(0); expect(result[1]).toBeGreaterThan(4000);
    expect(remainingAiBudgetMs()).toBe(Infinity);
    const provider = new GeminiAIProvider({apiKey: 'fake-regression-key'});
    let sdkCalls = 0;
    const internal = provider as unknown as {client: {models: {embedContent: () => Promise<unknown>}}};
    internal.client.models.embedContent = async () => {sdkCalls++; return {embeddings: [{values: [1]}]};};
    await withAiRequestBudget(0, async () => { await expect(provider.embedItem({textSummary: 'expired'})).rejects.toBeInstanceOf(GeminiUnavailableError); });
    expect(sdkCalls).toBe(0);
  });
});