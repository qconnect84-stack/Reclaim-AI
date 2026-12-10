import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DetectiveEventBus,
  DetectiveOrchestrator,
  DomainError,
} from '../../src/server/agents/orchestrator.js';
import type { AIProvider, PairwiseVisualComparison } from '../../src/server/ai/types.js';
import { hashPassword } from '../../src/server/auth/session.js';
import {
  LocalMediaStore,
  SqliteRepository,
} from '../../src/server/storage/sqliteRepository.js';
import type {
  ClaimantAnswerItem,
  ExtractedCharacteristics,
  ItemCategory,
  ItemType,
  UserPublic,
  VerificationEvaluation,
  VerificationQuestionInternal,
} from '../../src/shared/schemas.js';

/**
 * Configurable test double simulating identical consumer products (e.g. Apple AirPods Pro 2 / iPhone 15)
 * across ambiguity, missing identifiers, conflicting claimants, wrong answers, and fraud throttling.
 */
class IdenticalItemsTestDoubleAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'disambiguation-test-double';
  readonly embeddingModelName = 'disambiguation-test-embedding';

  private readonly forceInsufficientEvidence: boolean;

  constructor(options?: { forceInsufficientEvidence?: boolean }) {
    this.forceInsufficientEvidence = options?.forceInsufficientEvidence ?? false;
  }

  async extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
  }): Promise<ExtractedCharacteristics> {
    const lower = input.description.toLowerCase();
    const scratches = lower.includes('corner dent')
      ? ['Small corner dent near charging port']
      : [];
    const stickers = lower.includes('panda sticker')
      ? ['Small panda sticker on back']
      : [];

    return {
      normalizedTitle: 'Apple AirPods Pro (2nd Gen)',
      category: input.category,
      brand: 'Apple',
      modelOrEdition: 'AirPods Pro 2',
      primaryColor: 'White',
      secondaryColors: [],
      materials: ['Glossy polycarbonate'],
      distinctiveFeatures: [...scratches, ...stickers],
      microWear: {
        scratches,
        dents: scratches,
        stickers,
        customMarkings: [],
        wearSummary:
          scratches.length || stickers.length
            ? 'Visible physical marks detected.'
            : 'Factory stock appearance; no visible scratches or stickers.',
      },
      conditionNotes: 'Standard white charging case',
      visibleTextOrIdentifiers: [],
      privateProofCues: [],
      searchKeywords: ['apple', 'airpods', 'pro', 'white', 'case'],
      visualSummary: 'Identical white Apple AirPods Pro 2 charging case.',
    };
  }

  async embedItem(): Promise<number[]> {
    // All identical AirPods share near-identical multimodal vector!
    return [0.95, 0.25, 0.1, 0.05, 0, 0, 0, 0];
  }

  async compareItemPair(input: {
    candidateItem: { id: string };
  }): Promise<PairwiseVisualComparison> {
    return {
      candidateItemId: input.candidateItem.id,
      visualSimilarity: 0.94,
      semanticSimilarity: 0.90,
      sharedTraits: ['Apple AirPods Pro 2', 'White charging case'],
      discrepancies: [],
      verdictSummary: 'Visually identical product models.',
    };
  }

  async runMatchingDetectiveAgent(input: {
    toolset: {
      searchDatabaseCandidates: (args: { maxRadiusKm?: number; limit?: number }) => Promise<Array<{ itemId: string }>>;
      inspectCandidatePair: (args: { candidateItemId: string }) => Promise<PairwiseVisualComparison>;
    };
  }) {
    const hits = await input.toolset.searchDatabaseCandidates({ limit: 8 });
    const assessments = [];
    const toolsInvoked = ['search_database_candidates'];
    for (const hit of hits) {
      const cmp = await input.toolset.inspectCandidatePair({ candidateItemId: hit.itemId });
      toolsInvoked.push('inspect_candidate_pair');
      assessments.push({
        candidateItemId: hit.itemId,
        visualSimilarity: cmp.visualSimilarity,
        semanticSimilarity: cmp.semanticSimilarity,
        detectiveReasoning: 'Products look identical; requires private serial/identity verification.',
        sharedTraits: cmp.sharedTraits,
        discrepancies: [],
        safeMeetupSuggestion: 'Campus Central Security Desk',
      });
    }
    return { assessments, toolsInvoked, agentNotes: 'Evaluated identical product candidates.' };
  }

  async generateVerificationQuestions(): Promise<VerificationQuestionInternal[]> {
    return [
      {
        id: 'q1',
        prompt: 'What Bluetooth device name appears when the case is opened?',
        category: 'category_specific',
        hint: null,
        expectedAnswer: 'Maya-AirPods',
        acceptableKeywords: ['maya'],
      },
    ];
  }

  async evaluateVerificationAnswers(input: {
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
  }): Promise<VerificationEvaluation> {
    if (this.forceInsufficientEvidence) {
      return {
        overallScore: 0.52,
        passed: false,
        insufficientEvidence: true,
        confidence: 'low',
        summaryRationale: 'Claimant gave generic response and found item lacks decisive confidential marks.',
        perQuestionResults: input.questions.map((q) => ({
          questionId: q.id,
          score: 0.52,
          matched: false,
          reasoning: 'Insufficient evidence.',
        })),
        evaluatedAt: new Date().toISOString(),
      };
    }

    const ans = input.answers.map((a) => a.answer.toLowerCase()).join(' ');
    const passed = ans.includes('maya');
    return {
      overallScore: passed ? 0.95 : 0.15,
      passed,
      insufficientEvidence: false,
      confidence: passed ? 'high' : 'low',
      summaryRationale: passed ? 'Bluetooth pairing name confirmed.' : 'Wrong Bluetooth name.',
      perQuestionResults: input.questions.map((q) => ({
        questionId: q.id,
        score: passed ? 0.95 : 0.15,
        matched: passed,
        reasoning: passed ? 'Exact match' : 'Incorrect',
      })),
      evaluatedAt: new Date().toISOString(),
    };
  }
}

describe('Identity Disambiguation, Conflict, Fraud & Manual Review Engine', () => {
  let repo: SqliteRepository;
  let media: LocalMediaStore;
  let tempDir: string;
  const recoverySecret = 'disambiguation-recovery-secret-32-bytes!';

  const owner1: UserPublic = {
    id: 'owner-1',
    name: 'Maya Owner 1',
    email: 'owner1@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };
  const owner2: UserPublic = {
    id: 'owner-2',
    name: 'Liam Owner 2',
    email: 'owner2@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };
  const finder1: UserPublic = {
    id: 'finder-1',
    name: 'Arjun Finder 1',
    email: 'finder1@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };
  const finder2: UserPublic = {
    id: 'finder-2',
    name: 'Neha Finder 2',
    email: 'finder2@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };
  const steward: UserPublic = {
    id: 'steward-1',
    name: 'Elena Admin',
    email: 'elena@example.com',
    role: 'steward',
    createdAt: '2026-12-10T08:00:00.000Z',
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-disambig-'));
    repo = new SqliteRepository(':memory:');
    await repo.init();
    for (const u of [owner1, owner2, finder1, finder2, steward]) {
      await repo.createUser({ ...u, passwordHash: hashPassword('StrongPass123!'), isDemo: false });
    }
    media = new LocalMediaStore(tempDir);
  });

  afterEach(async () => {
    await repo.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('disambiguates identical products using private serial numbers and excludes serial-conflicting items', async () => {
    const orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new IdenticalItemsTestDoubleAI(),
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    // Two identical white Apple AirPods Pro 2 found on campus with different private serials
    await orchestrator.submitReportAndRunDetective({
      reporter: finder1,
      type: 'found',
      title: 'White Apple AirPods Pro 2',
      category: 'electronics',
      description: 'Found white Apple AirPods Pro 2 case in library.',
      privateNotes: '',
      privateSerialNumber: 'SN-APPLE-1111',
      confidentialEvidence: 'Bluetooth name Liam-Pods',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    const found2 = await orchestrator.submitReportAndRunDetective({
      reporter: finder2,
      type: 'found',
      title: 'White Apple AirPods Pro 2',
      category: 'electronics',
      description: 'Found white Apple AirPods Pro 2 case near library desk.',
      privateNotes: '',
      privateSerialNumber: 'SN-APPLE-9999',
      confidentialEvidence: 'Bluetooth name Maya-AirPods',
      location: { placeName: 'Library', zone: 'North', lat: 17.445, lng: 78.3499, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:15:00.000Z',
      imageUpload: null,
    });

    // Owner 1 lost AirPods with serial SN-APPLE-9999 -> must ONLY match found2 and reject found1!
    const lost1 = await orchestrator.submitReportAndRunDetective({
      reporter: owner1,
      type: 'lost',
      title: 'White Apple AirPods Pro 2',
      category: 'electronics',
      description: 'Lost my white Apple AirPods Pro 2 case in library.',
      privateNotes: '',
      privateSerialNumber: 'SN-APPLE-9999',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:00:00.000Z',
      imageUpload: null,
    });

    expect(lost1.matchesCreated).toHaveLength(1);
    expect(lost1.matchesCreated[0]!.foundItemId).toBe(found2.item.id);
    expect(lost1.matchesCreated[0]!.scores.serialMatchStatus).toBe('exact_match');

    // Audit log recorded serial rejection for found1
    const decisions = await repo.listDecisionsForItem(lost1.item.id);
    expect(decisions.some((d) => d.action === 'serial_disambiguation_rejected')).toBe(true);
  });

  it('detects ambiguity between competing identical candidates without serials and requests additional evidence instead of guessing', async () => {
    const orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new IdenticalItemsTestDoubleAI(),
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    // Two identical AirPods found without serial numbers
    await orchestrator.submitReportAndRunDetective({
      reporter: finder1,
      type: 'found',
      title: 'Apple AirPods Pro 2 (Found A)',
      category: 'electronics',
      description: 'Found white AirPods Pro 2 case in Library.',
      privateNotes: '',
      confidentialEvidence: 'Has small sticker inside lid',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    await orchestrator.submitReportAndRunDetective({
      reporter: finder2,
      type: 'found',
      title: 'Apple AirPods Pro 2 (Found B)',
      category: 'electronics',
      description: 'Found white AirPods Pro 2 case in Library study bay.',
      privateNotes: '',
      confidentialEvidence: 'Corner dent near charging port',
      location: { placeName: 'Library', zone: 'North', lat: 17.445, lng: 78.3499, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:10:00.000Z',
      imageUpload: null,
    });

    // Owner 1 reports lost AirPods without serial -> competing candidates have near-identical scores!
    const lost = await orchestrator.submitReportAndRunDetective({
      reporter: owner1,
      type: 'lost',
      title: 'Apple AirPods Pro 2 Lost',
      category: 'electronics',
      description: 'Lost white AirPods Pro 2 case in Library.',
      privateNotes: '',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:00:00.000Z',
      imageUpload: null,
    });

    expect(lost.matchesCreated).toHaveLength(2);
    for (const m of lost.matchesCreated) {
      expect(m.ambiguityDetected).toBe(true);
      expect(m.additionalEvidenceRequested).toBe(true);
      expect(m.status).toBe('additional_evidence_required');
      expect(m.competingMatchIds).toHaveLength(1);
    }

    // Claimant submits additional evidence -> status advances from additional_evidence_required
    const updated = await orchestrator.submitAdditionalEvidence(
      lost.matchesCreated[0]!.id,
      owner1,
      { evidenceText: 'It has a panda sticker on the back and purchase receipt.' },
    );
    expect(updated.additionalEvidenceEntries).toHaveLength(1);
    expect(updated.status).toBe('verification_pending');
  });

  it('detects multiple claimant conflict on identical found item and routes resolution to Human Steward Review', async () => {
    const orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new IdenticalItemsTestDoubleAI(),
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    const found = await orchestrator.submitReportAndRunDetective({
      reporter: finder1,
      type: 'found',
      title: 'Apple AirPods Pro 2',
      category: 'electronics',
      description: 'Found white AirPods Pro 2 case at Library.',
      privateNotes: '',
      confidentialEvidence: 'Bluetooth name Maya-AirPods',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    // Owner 1 matches found item
    const claim1 = await orchestrator.submitReportAndRunDetective({
      reporter: owner1,
      type: 'lost',
      title: 'Lost AirPods Pro 2',
      category: 'electronics',
      description: 'Lost white AirPods Pro 2 case near Library.',
      privateNotes: '',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:00:00.000Z',
      imageUpload: null,
    });
    expect(claim1.matchesCreated).toHaveLength(1);
    expect(claim1.matchesCreated[0]!.conflictDetected).toBe(false);

    // Owner 2 ALSO claims / matches the exact same found item -> CONFLICT DETECTED!
    const claim2 = await orchestrator.submitReportAndRunDetective({
      reporter: owner2,
      type: 'lost',
      title: 'Lost AirPods Pro 2 (Liam)',
      category: 'electronics',
      description: 'Lost white AirPods Pro 2 case at Library reading desk.',
      privateNotes: '',
      location: { placeName: 'Library', zone: 'North', lat: 17.445, lng: 78.3499, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:15:00.000Z',
      imageUpload: null,
    });
    expect(claim2.matchesCreated).toHaveLength(1);
    const match2 = claim2.matchesCreated[0]!;
    expect(match2.conflictDetected).toBe(true);
    expect(match2.status).toBe('manual_review_required');
    expect(match2.resolutionStatus).toBe('unresolved_manual_review');

    // Original match 1 is ALSO escalated to manual review!
    const match1Reloaded = await repo.getMatchById(claim1.matchesCreated[0]!.id);
    expect(match1Reloaded?.conflictDetected).toBe(true);
    expect(match1Reloaded?.status).toBe('manual_review_required');

    // Finder CANNOT bypass conflict without Steward Admin decision
    await expect(
      orchestrator.reviewAndApproveRecovery(match1Reloaded!.id, finder1, { approve: true }),
    ).rejects.toThrow(DomainError);

    // Steward Admin verifies owner1 and resolves conflict -> owner1 approved, owner2 dismissed!
    const resolved = await orchestrator.adminReviewDecision(match1Reloaded!.id, steward, {
      decision: 'approve',
      notes: 'Verified Owner 1 via Apple invoice and Bluetooth pairing name.',
      safeMeetupSuggestion: 'Steward Desk Room 101',
    });
    expect(resolved.status).toBe('approved_for_recovery');
    expect(resolved.resolutionStatus).toBe('resolved_approved');

    const match2After = await repo.getMatchById(match2.id);
    expect(match2After?.status).toBe('dismissed');
    expect(match2After?.resolutionStatus).toBe('resolved_rejected');
  });

  it('marks insufficient evidence as unresolved manual review, and blocks incorrect answers & repeated fraud claims', async () => {
    const orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new IdenticalItemsTestDoubleAI({ forceInsufficientEvidence: true }),
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    const found = await orchestrator.submitReportAndRunDetective({
      reporter: finder1,
      type: 'found',
      title: 'Apple AirPods Pro 2',
      category: 'electronics',
      description: 'Found white AirPods Pro 2 case at Library.',
      privateNotes: '',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    const lost = await orchestrator.submitReportAndRunDetective({
      reporter: owner1,
      type: 'lost',
      title: 'Lost AirPods Pro 2',
      category: 'electronics',
      description: 'Lost white AirPods Pro 2 at Library.',
      privateNotes: '',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:00:00.000Z',
      imageUpload: null,
    });

    const match = lost.matchesCreated[0]!;
    // Missing identifiers & no confidential evidence triggered additional evidence request
    expect(match.status).toBe('additional_evidence_required');

    // Inconclusive verification answers -> marked unresolved & routed to manual review!
    const evaluated = await orchestrator.submitVerificationAnswers(match.id, owner1, [
      { questionId: 'q1', answer: 'I think just AirPods' },
    ]);
    expect(evaluated.status).toBe('manual_review_required');
    expect(evaluated.resolutionStatus).toBe('unresolved_manual_review');
    expect(evaluated.verificationEvaluation?.insufficientEvidence).toBe(true);

    // Repeated failed verification answers -> triggers rate limit (429) & high fraud risk
    const strictOrchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new IdenticalItemsTestDoubleAI({ forceInsufficientEvidence: false }),
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    await strictOrchestrator.submitVerificationAnswers(match.id, owner1, [
      { questionId: 'q1', answer: 'Wrong Guess 1' },
    ]);
    await strictOrchestrator.submitVerificationAnswers(match.id, owner1, [
      { questionId: 'q1', answer: 'Wrong Guess 2' },
    ]);
    await expect(
      strictOrchestrator.submitVerificationAnswers(match.id, owner1, [
        { questionId: 'q1', answer: 'Wrong Guess 3' },
      ]),
    ).rejects.toMatchObject({ statusCode: 429 });

    // Also test wrong handover PIN lockout after 3 wrong PIN guesses
    const approved = await strictOrchestrator.adminReviewDecision(match.id, steward, {
      decision: 'approve',
      notes: 'Reset for PIN lockout test',
    });
    expect(approved.status).toBe('approved_for_recovery');

    await expect(
      strictOrchestrator.completeRecoveryHandoff(match.id, finder1, { pin: '000001' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      strictOrchestrator.completeRecoveryHandoff(match.id, finder1, { pin: '000002' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      strictOrchestrator.completeRecoveryHandoff(match.id, finder1, { pin: '000003' }),
    ).rejects.toMatchObject({ statusCode: 403 });

    const afterLock = await repo.getMatchById(match.id);
    expect(afterLock?.status).toBe('manual_review_required');
    expect(afterLock?.fraudRisk).toBe('high');
    expect(afterLock?.recoveryPinHash).toBeNull();
    expect(found.item.id).toBeTruthy();
  });

  it('enforces R05/R06/R09/R11/R17/R19: contradictory AI pass override, decoupled quota, failed-matching retry, closed-item lock, and finder escalation guard', async () => {
    const contradictoryAI: AIProvider = {
      isLive: false,
      modelName: 'contradictory-double',
      embeddingModelName: 'contradictory-emb',
      extractCharacteristics: IdenticalItemsTestDoubleAI.prototype.extractCharacteristics,
      embedItem: IdenticalItemsTestDoubleAI.prototype.embedItem,
      compareItemPair: IdenticalItemsTestDoubleAI.prototype.compareItemPair,
      runMatchingDetectiveAgent: async (input) => {
        const hits = await input.toolset.searchDatabaseCandidates({ limit: 5 });
        return {
          assessments: hits.map((h) => ({
            candidateItemId: h.itemId,
            visualSimilarity: 0.91,
            semanticSimilarity: 0.89,
            detectiveReasoning: 'Close product candidate.',
            sharedTraits: ['White case'],
            discrepancies: [],
            safeMeetupSuggestion: 'Security Desk',
          })),
          toolsInvoked: ['search_database_candidates'],
          agentNotes: 'Matched',
        };
      },
      generateVerificationQuestions: async () => [
        {
          id: 'q1',
          prompt: 'Hidden mark inside?',
          category: 'category_specific',
          hint: null,
          expectedAnswer: 'Zebra',
          acceptableKeywords: ['zebra'],
        },
      ],
      evaluateVerificationAnswers: async () => ({
        overallScore: 0.1,
        passed: true,
        insufficientEvidence: false,
        confidence: 'low',
        summaryRationale: 'Contradictory low score claiming pass.',
        perQuestionResults: [
          { questionId: 'q1', score: 0.1, matched: false, reasoning: 'No match' },
        ],
        evaluatedAt: new Date().toISOString(),
      }),
    };

    const orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: contradictoryAI,
      recoverySecret,
      events: new DetectiveEventBus(),
    });

    const found = await orchestrator.submitReportAndRunDetective({
      reporter: finder1,
      type: 'found',
      title: 'White Sony Earbuds',
      category: 'electronics',
      description: 'Found white earbuds case at Library.',
      privateNotes: '',
      confidentialEvidence: 'Zebra sticker inside lid',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    // R11: Submit 4 claims across items; 4th claim should still allow answering Q&A on claim #1!
    const foundExtra1 = await orchestrator.submitReportAndRunDetective({
      reporter: finder2,
      type: 'found',
      title: 'Extra Found 1',
      category: 'electronics',
      description: 'Found extra earbuds 1.',
      privateNotes: '',
      confidentialEvidence: 'Mark 1',
      location: { placeName: 'Cafeteria', zone: 'Central', lat: 17.45, lng: 78.35, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:05:00.000Z',
      imageUpload: null,
    });
    const foundExtra2 = await orchestrator.submitReportAndRunDetective({
      reporter: finder2,
      type: 'found',
      title: 'Extra Found 2',
      category: 'electronics',
      description: 'Found extra earbuds 2.',
      privateNotes: '',
      confidentialEvidence: 'Mark 2',
      location: { placeName: 'Hostel', zone: 'South', lat: 17.46, lng: 78.36, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:06:00.000Z',
      imageUpload: null,
    });
    const foundExtra3 = await orchestrator.submitReportAndRunDetective({
      reporter: finder2,
      type: 'found',
      title: 'Extra Found 3',
      category: 'electronics',
      description: 'Found extra earbuds 3.',
      privateNotes: '',
      confidentialEvidence: 'Mark 3',
      location: { placeName: 'Gym', zone: 'East', lat: 17.47, lng: 78.37, radiusMeters: 250 },
      occurredAt: '2026-12-10T10:07:00.000Z',
      imageUpload: null,
    });

    const m1 = await orchestrator.submitDirectClaimOnFoundItem(found.item.id, owner1, {
      description: 'Claiming my white earbuds found at the Library.',
    });
    await orchestrator.submitDirectClaimOnFoundItem(foundExtra1.item.id, owner1, {
      description: 'Checking if extra 1 is mine.',
    });
    await orchestrator.submitDirectClaimOnFoundItem(foundExtra2.item.id, owner1, {
      description: 'Checking if extra 2 is mine.',
    });
    await orchestrator.submitDirectClaimOnFoundItem(foundExtra3.item.id, owner1, {
      description: 'Checking if extra 3 is mine.',
    });

    // Owner1 now has 4 claims in window, so a 5th new claim is claimRateLimited (429),
    // BUT answering existing claim m1 succeeds and server overrides contradictory passed=true -> false (R19)!
    const evalRes = await orchestrator.submitVerificationAnswers(m1.id, owner1, [
      { questionId: 'q1', answer: 'Wrong answer' },
    ]);
    expect(evalRes.verificationEvaluation?.overallScore).toBe(0.1);
    expect(evalRes.verificationEvaluation?.passed).toBe(false);
    expect(evalRes.verificationEvaluation?.modelRecommendedPassed).toBe(true);

    // R17: Additional serial-tail evidence preserves serialLast4Private internally while masking for claimant
    const withEvidence = await orchestrator.submitAdditionalEvidence(m1.id, owner1, {
      evidenceText: 'Found receipt matching case purchase.',
      serialLast4: '8812',
    });
    expect(withEvidence.additionalEvidenceEntries[0]?.serialLast4).toBe('****');
    expect(withEvidence.additionalEvidenceEntries[0]?.serialLast4Private).toBe('8812');

    // R06: Finder cannot approve without verification passing or when manual review / fraud is required
    await expect(
      orchestrator.reviewAndApproveRecovery(m1.id, finder1, { approve: true }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // R05: Steward dismisses m1 -> finder or steward cannot later approve dismissed match
    const rejected = await orchestrator.adminReviewDecision(m1.id, steward, {
      decision: 'reject',
      notes: 'Failed verification and wrong serial tail.',
    });
    expect(rejected.status).toBe('dismissed');
    await expect(
      orchestrator.adminReviewDecision(m1.id, steward, {
        decision: 'approve',
        notes: 'Should not reopen dismissed match',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // R09: Matching failure saves item with processingStatus='matching_failed' & retry succeeds
    let failMatchingOnce = true;
    const flakyAI: AIProvider = {
      ...contradictoryAI,
      runMatchingDetectiveAgent: async (input) => {
        if (failMatchingOnce) {
          failMatchingOnce = false;
          throw new Error('Transient Gemini 503');
        }
        return contradictoryAI.runMatchingDetectiveAgent(input);
      },
    };
    const flakyOrchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: flakyAI,
      recoverySecret,
      events: new DetectiveEventBus(),
    });
    const savedFailed = await flakyOrchestrator.submitReportAndRunDetective({
      reporter: owner2,
      type: 'lost',
      title: 'Lost White Earbuds',
      category: 'electronics',
      description: 'Lost white earbuds at Library.',
      privateNotes: '',
      idempotencyKey: 'idem-flaky-test-1',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:30:00.000Z',
      imageUpload: null,
    });
    expect(savedFailed.item.processingStatus).toBe('matching_failed');
    expect(savedFailed.matchesCreated).toHaveLength(0);

    // Same idempotencyKey returns existing item instead of duplicating
    const dedup = await flakyOrchestrator.submitReportAndRunDetective({
      reporter: owner2,
      type: 'lost',
      title: 'Lost White Earbuds',
      category: 'electronics',
      description: 'Lost white earbuds at Library.',
      privateNotes: '',
      idempotencyKey: 'idem-flaky-test-1',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:30:00.000Z',
      imageUpload: null,
    });
    expect(dedup.deduplicated).toBe(true);
    expect(dedup.item.id).toBe(savedFailed.item.id);

    const retried = await flakyOrchestrator.retryItemDetective(savedFailed.item.id, owner2);
    expect(retried.item.processingStatus).toBe('ready');
    expect(retried.matchesCreated.length).toBeGreaterThanOrEqual(1);

    // Durable Stage-1 (Perception) failure does not destroy user report and recovers via retry
    let failPerceptionOnce = true;
    const perceptionFlakyAI: AIProvider = {
      ...contradictoryAI,
      extractCharacteristics: async (input) => {
        if (failPerceptionOnce) {
          failPerceptionOnce = false;
          throw new Error('Transient Gemini 429 rate limit');
        }
        return contradictoryAI.extractCharacteristics(input);
      },
    };
    const perceptionOrchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: perceptionFlakyAI,
      recoverySecret,
      events: new DetectiveEventBus(),
    });
    const perceptionSaved = await perceptionOrchestrator.submitReportAndRunDetective({
      reporter: owner2,
      type: 'lost',
      title: 'Lost Durable Report Earbuds',
      category: 'electronics',
      description: 'Lost matte earbuds safely saved even if Stage 1 fails.',
      privateNotes: 'Secret inner scratch',
      location: { placeName: 'Library', zone: 'North', lat: 17.4449, lng: 78.3498, radiusMeters: 250 },
      occurredAt: '2026-12-10T09:40:00.000Z',
      imageUpload: null,
    });
    expect(perceptionSaved.item.processingStatus).toBe('perception_failed');
    expect(await repo.getItemById(perceptionSaved.item.id)).not.toBeNull();
    const perceptionRetried = await perceptionOrchestrator.retryItemDetective(
      perceptionSaved.item.id,
      owner2,
    );
    expect(perceptionRetried.item.processingStatus).toBe('ready');
  });
});
