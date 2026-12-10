import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DetectiveEventBus,
  DetectiveOrchestrator,
  DomainError,
  toPublicItemView,
  toPublicMatchView,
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

class DeterministicTestDoubleAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'test-double-reasoning';
  readonly embeddingModelName = 'test-double-embedding';

  async extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
  }): Promise<ExtractedCharacteristics> {
    return {
      normalizedTitle: input.title,
      category: input.category,
      brand: 'Sony',
      modelOrEdition: 'WH-1000XM5',
      primaryColor: 'Black',
      secondaryColors: ['Silver'],
      materials: ['Matte polymer'],
      distinctiveFeatures: ['Tiny scuff on left hinge'],
      microWear: {
        scratches: ['Tiny scuff on left hinge'],
        dents: [],
        stickers: ['Silver ML dot sticker'],
        customMarkings: [],
        wearSummary: 'Scuff on left hinge and silver ML dot sticker.',
      },
      conditionNotes: 'Gently used',
      visibleTextOrIdentifiers: [],
      privateProofCues: ['Silver ML sticker inside lid'],
      searchKeywords: ['sony', 'black', 'earbuds', 'case', 'library'],
      visualSummary: `Extracted summary for ${input.title}`,
    };
  }

  async embedItem(): Promise<number[]> {
    const vec = new Array<number>(16).fill(0);
    vec[0] = 0.8;
    vec[1] = 0.5;
    vec[2] = 0.3;
    return vec;
  }

  async compareItemPair(input: {
    candidateItem: { id: string };
  }): Promise<PairwiseVisualComparison> {
    return {
      candidateItemId: input.candidateItem.id,
      visualSimilarity: 0.91,
      semanticSimilarity: 0.88,
      sharedTraits: ['Matte black earbuds case', 'Minor hinge scuff'],
      discrepancies: [],
      verdictSummary: 'Strong visual and semantic match.',
    };
  }

  async runMatchingDetectiveAgent(input: {
    toolset: {
      searchDatabaseCandidates: (args: { maxRadiusKm?: number; limit?: number }) => Promise<Array<{ itemId: string }>>;
      inspectCandidatePair: (args: { candidateItemId: string }) => Promise<PairwiseVisualComparison>;
    };
  }) {
    const hits = await input.toolset.searchDatabaseCandidates({ maxRadiusKm: 25, limit: 5 });
    const assessments = [];
    const toolsInvoked = ['search_database_candidates'];

    for (const hit of hits) {
      const cmp = await input.toolset.inspectCandidatePair({ candidateItemId: hit.itemId });
      toolsInvoked.push('inspect_candidate_pair');
      assessments.push({
        candidateItemId: hit.itemId,
        visualSimilarity: cmp.visualSimilarity,
        semanticSimilarity: cmp.semanticSimilarity,
        detectiveReasoning: 'Matched color, form factor, and library proximity.',
        sharedTraits: cmp.sharedTraits,
        discrepancies: cmp.discrepancies,
        safeMeetupSuggestion: 'NIAT Library Security Desk',
      });
    }

    return {
      assessments,
      toolsInvoked,
      agentNotes: `Investigated ${hits.length} candidate(s).`,
    };
  }

  async generateVerificationQuestions(): Promise<VerificationQuestionInternal[]> {
    return [
      {
        id: 'q1',
        prompt: 'What small sticker or initials mark is inside the case lid?',
        category: 'category_specific',
        hint: null,
        expectedAnswer: 'Silver ML dot sticker',
        acceptableKeywords: ['silver', 'ml', 'sticker'],
      },
      {
        id: 'q2',
        prompt: 'Which earbud(s) are inside the case?',
        category: 'visual_detail',
        hint: null,
        expectedAnswer: 'Only the left earbud',
        acceptableKeywords: ['left'],
      },
    ];
  }

  async evaluateVerificationAnswers(input: {
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
  }): Promise<VerificationEvaluation> {
    const ansText = input.answers.map((a) => a.answer.toLowerCase()).join(' ');
    const passed = ansText.includes('ml') && ansText.includes('left');
    return {
      overallScore: passed ? 0.94 : 0.2,
      passed,
      insufficientEvidence: false,
      confidence: passed ? 'high' : 'low',
      summaryRationale: passed
        ? 'Claimant accurately identified private sticker and missing right earbud.'
        : 'Claimant answers did not match hidden item clues.',
      perQuestionResults: input.questions.map((q) => ({
        questionId: q.id,
        score: passed ? 0.95 : 0.2,
        matched: passed,
        reasoning: passed ? 'Matched private clue.' : 'Did not match.',
      })),
      evaluatedAt: new Date().toISOString(),
    };
  }
}

describe('6-Agent Identity & Recovery Orchestrator (unit)', () => {
  let repo: SqliteRepository;
  let media: LocalMediaStore;
  let tempDir: string;
  let orchestrator: DetectiveOrchestrator;
  const recoverySecret = 'unit-test-recovery-secret-32-bytes!!';

  const owner: UserPublic = {
    id: 'user-owner',
    name: 'Maya Lin',
    email: 'maya@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };
  const finder: UserPublic = {
    id: 'user-finder',
    name: 'Arjun Patel',
    email: 'arjun@example.com',
    role: 'member',
    createdAt: '2026-12-10T08:00:00.000Z',
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-unit-'));
    repo = new SqliteRepository(':memory:');
    await repo.init();
    await repo.createUser({
      ...owner,
      passwordHash: hashPassword('Password123!'),
      isDemo: false,
    });
    await repo.createUser({
      ...finder,
      passwordHash: hashPassword('Password123!'),
      isDemo: false,
    });
    media = new LocalMediaStore(tempDir);
    orchestrator = new DetectiveOrchestrator({
      repo,
      media,
      ai: new DeterministicTestDoubleAI(),
      recoverySecret,
      events: new DetectiveEventBus(),
    });
  });

  afterEach(async () => {
    await repo.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('executes full Lost -> Found -> Disambiguation -> Verify -> Single-Use Handover with strict confidential evidence isolation', async () => {
    const lostRes = await orchestrator.submitReportAndRunDetective({
      reporter: owner,
      type: 'lost',
      title: 'Matte Black Earbuds Case',
      category: 'electronics',
      description: 'Lost my black wireless earbuds case near Library 2F reading room.',
      privateNotes: 'Has silver ML dot sticker inside.',
      privateSerialNumber: 'SN-SONY-942K',
      location: {
        placeName: 'NIAT Library',
        zone: 'North',
        lat: 17.4449,
        lng: 78.3498,
        radiusMeters: 250,
      },
      occurredAt: '2026-12-10T09:00:00.000Z',
      imageUpload: null,
    });

    expect(lostRes.matchesCreated).toHaveLength(0);
    expect(lostRes.item.fingerprint?.fingerprintId).toMatch(/^DFP-/);
    expect(lostRes.item.workflowTrace.find((s) => s.stage === 'perception_agent')?.status).toBe('completed');

    const foundRes = await orchestrator.submitReportAndRunDetective({
      reporter: finder,
      type: 'found',
      title: 'Black Wireless Earbuds Case Found',
      category: 'electronics',
      description: 'Found a black wireless earbuds charging case beside a lamp in the Library.',
      privateNotes: 'Only left earbud present.',
      privateSerialNumber: 'SN-SONY-942K',
      confidentialEvidence: 'Silver ML dot sticker inside hinge; Bluetooth name Maya-XM5',
      location: {
        placeName: 'NIAT Library',
        zone: 'North',
        lat: 17.445,
        lng: 78.3499,
        radiusMeters: 200,
      },
      occurredAt: '2026-12-10T10:00:00.000Z',
      imageUpload: null,
    });

    expect(foundRes.matchesCreated).toHaveLength(1);
    const match = foundRes.matchesCreated[0]!;
    expect(match.status).toBe('verification_pending');
    expect(match.scores.serialMatchStatus).toBe('exact_match');
    expect(match.scores.identityConfidence).toBeGreaterThan(0.9);

    // Privacy check: owner MUST NOT see finder's privateNotes, confidentialEvidence, serial, or expectedAnswers
    const publicFoundForOwner = toPublicItemView(foundRes.item, owner.id, owner.role);
    expect(publicFoundForOwner.privateNotes).toBeNull();
    expect(publicFoundForOwner.confidentialEvidence).toBeNull();
    expect(publicFoundForOwner.privateSerialMasked).toBeNull();

    const publicMatchForOwner = toPublicMatchView(
      match,
      lostRes.item,
      foundRes.item,
      owner.id,
      owner.role,
      recoverySecret,
    );
    expect((publicMatchForOwner.verificationQuestions[0] as Record<string, unknown>).expectedAnswer).toBeUndefined();

    // Claimant answers verification questions
    const verifiedMatch = await orchestrator.submitVerificationAnswers(match.id, owner, [
      { questionId: 'q1', answer: 'Silver ML dot sticker inside the lid' },
      { questionId: 'q2', answer: 'Only the left earbud is inside' },
    ]);
    expect(verifiedMatch.status).toBe('verification_passed');

    // Finder approves and issues single-use 6-digit handover PIN
    const approved = await orchestrator.reviewAndApproveRecovery(match.id, finder, {
      approve: true,
      safeMeetupSuggestion: 'NIAT Security Desk',
    });
    expect(approved.status).toBe('approved_for_recovery');

    const claimantView = toPublicMatchView(
      approved,
      lostRes.item,
      foundRes.item,
      owner.id,
      owner.role,
      recoverySecret,
    );
    const finderView = toPublicMatchView(
      approved,
      lostRes.item,
      foundRes.item,
      finder.id,
      finder.role,
      recoverySecret,
    );
    expect(claimantView.recoveryClaimPin).toMatch(/^\d{6}$/);
    expect(finderView.recoveryClaimPin).toBeNull();

    // Wrong PIN fails
    await expect(
      orchestrator.completeRecoveryHandoff(match.id, finder, { pin: '000000' }),
    ).rejects.toThrow(DomainError);

    // Valid PIN completes handoff and consumes single-use code
    const pin = claimantView.recoveryClaimPin!;
    const recovered = await orchestrator.completeRecoveryHandoff(match.id, finder, { pin });
    expect(recovered.status).toBe('recovered');
    expect(recovered.recoveryUsedAt).not.toBeNull();

    // Single-use code replay MUST fail
    await expect(
      orchestrator.completeRecoveryHandoff(match.id, finder, { pin }),
    ).rejects.toThrow(DomainError);

    const finalFound = await repo.getItemById(foundRes.item.id);
    expect(finalFound?.status).toBe('recovered');
    expect(finalFound?.workflowTrace.find((s) => s.stage === 'recovery_agent')?.status).toBe('completed');

    const decisions = await repo.listDecisionsForMatch(match.id);
    expect(decisions.length).toBeGreaterThanOrEqual(4);
  });
});
