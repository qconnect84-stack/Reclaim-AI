import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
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

/**
 * E2E Browser Test Double AIProvider: verifies full browser UI, auth, upload,
 * 7-stage agent stepper, notification drawer, verification Q&A, PIN handoff,
 * and WCAG 2.1 AA axe accessibility without requiring external network keys.
 */
class BrowserE2ETestDoubleAI implements AIProvider {
  readonly isLive = false;
  readonly modelName = 'browser-e2e-test-double';
  readonly embeddingModelName = 'browser-e2e-embedding';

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
      modelOrEdition: 'LinkBuds S',
      primaryColor: 'Black',
      secondaryColors: ['Silver'],
      materials: ['Matte Polymer'],
      distinctiveFeatures: ['Small hinge scuff', 'ML silver dot sticker'],
      conditionNotes: 'Good condition',
      visibleTextOrIdentifiers: [],
      privateProofCues: ['Silver ML dot sticker', 'Only left earbud present'],
      searchKeywords: ['black', 'earbuds', 'charging', 'case', 'library'],
      visualSummary: `Matte black earbuds case (${input.type})`,
    };
  }

  async embedItem(): Promise<number[]> {
    return [0.92, 0.35, 0.14, 0.08, 0, 0, 0, 0];
  }

  async compareItemPair(input: {
    candidateItem: { id: string };
  }): Promise<PairwiseVisualComparison> {
    return {
      candidateItemId: input.candidateItem.id,
      visualSimilarity: 0.91,
      semanticSimilarity: 0.89,
      sharedTraits: ['Matte black earbuds case', 'Hinge scuff'],
      discrepancies: [],
      verdictSummary: 'Strong multimodal match.',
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
        detectiveReasoning: 'Matched black earbuds case and NIAT Library coordinates.',
        sharedTraits: cmp.sharedTraits,
        discrepancies: cmp.discrepancies,
        safeMeetupSuggestion: 'NIAT Innovation Library Security Desk',
      });
    }
    return { assessments, toolsInvoked, agentNotes: 'Ranked match.' };
  }

  async generateVerificationQuestions(): Promise<VerificationQuestionInternal[]> {
    return [
      {
        id: 'q1',
        prompt: 'What sticker is hidden inside the lid near the serial print?',
        category: 'hidden_content',
        hint: null,
        expectedAnswer: 'Silver ML dot sticker',
        acceptableKeywords: ['silver', 'ml'],
      },
      {
        id: 'q2',
        prompt: 'Which earbud is currently inside the case?',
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
    const combined = input.answers.map((a) => a.answer.toLowerCase()).join(' ');
    const passed = combined.includes('ml') && combined.includes('left');
    return {
      overallScore: passed ? 0.96 : 0.18,
      passed,
      confidence: passed ? 'high' : 'low',
      summaryRationale: passed
        ? 'Claimant identified both hidden cues accurately.'
        : 'Answers failed ownership verification.',
      perQuestionResults: input.questions.map((q) => ({
        questionId: q.id,
        score: passed ? 0.96 : 0.18,
        matched: passed,
        reasoning: passed ? 'Verified' : 'Mismatch',
      })),
      evaluatedAt: new Date().toISOString(),
    };
  }
}

let server: http.Server;
let repo: SqliteRepository;
let tempDir: string;

test.beforeAll(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reclaim-e2e-'));
  repo = new SqliteRepository(':memory:');
  await repo.init();
  await ensureDemoUsers(repo, true);
  const media = new LocalMediaStore(tempDir);

  const config: AppConfig = {
    port: 4173,
    nodeEnv: 'test',
    isProduction: false,
    appOrigin: 'http://127.0.0.1:4173',
    geminiApiKey: 'e2e-test-key',
    geminiReasoningModel: 'gemini-4-hydrogen',
    geminiEmbeddingModel: 'gemini-embedding-2',
    sessionSecret: 'e2e-session-secret-32-chars-minimum!!',
    recoveryTokenSecret: 'e2e-recovery-secret-32-chars-minimum!',
    ephemeralSecretsUsed: false,
    enableDemoUsers: true,
    storageMode: 'local',
    sqlitePath: ':memory:',
    localUploadDir: tempDir,
    googleCloudProject: null,
    firestoreCollectionPrefix: 'reclaim_',
    gcsBucketName: null,
  };

  const clientDistDir = path.resolve(process.cwd(), 'dist/client');
  const { app } = createApp({
    config,
    repo,
    media,
    ai: new BrowserE2ETestDoubleAI(),
    clientDistDir,
  });

  server = app.listen(4173, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await repo.close();
  await fs.rm(tempDir, { recursive: true, force: true });
});

test('full Lost & Found detective flow, PIN handoff, and WCAG 2.1 AA accessibility checks', async ({
  page,
}) => {
  await page.goto('/');

  // Initial page WCAG 2.1 AA check + Auth Modal WCAG check
  const initialAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(initialAxe.violations).toEqual([]);

  await page.getByRole('button', { name: /Sign in \/ Register/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const authAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(authAxe.violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 1. Switch to Maya Lin (Owner) and submit Lost sample
  await page.getByLabel('Switch demo persona').selectOption('demo-maya-lin');
  await expect(page.getByText(/Signed in as Maya Lin/i)).toBeVisible();

  await page.getByRole('button', { name: 'Prefill Lost Sample' }).click();
  await page.getByRole('button', { name: /Submit & Run Detective Agent/i }).click();

  await expect(page.getByText(/indexed with multimodal Gemini embeddings/i)).toBeVisible();

  // 2. Switch to Arjun Patel (Finder) and submit Found sample -> triggers autonomous match
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByRole('button', { name: 'Prefill Found Sample' }).click();
  await page.getByRole('button', { name: /Submit & Run Detective Agent/i }).click();

  await expect(page.getByText(/Detective Agent found 1 potential match/i)).toBeVisible();

  // 3. Check Case Board & Spatial Radar tab + WCAG check
  await page.getByRole('tab', { name: 'Case Board & Radar' }).click();
  await expect(page.getByRole('heading', { name: 'Spatial Proximity Radar' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Matte Black Wireless Earbuds Case' })).toBeVisible();
  // Privacy verification: Arjun MUST NOT see Maya's privateNotes
  await expect(page.getByText('Your Private Proof Notes:')).toHaveCount(1);

  const boardAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(boardAxe.violations).toEqual([]);

  // 4. Switch back to Maya Lin (Owner) -> check Notification Drawer + WCAG -> answer verification questions
  await page.getByLabel('Switch demo persona').selectOption('demo-maya-lin');
  await page.getByRole('button', { name: /Notifications/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const notifAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(notifAxe.violations).toEqual([]);
  await page.getByRole('button', { name: 'Open Match Case' }).first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByLabel(/Q1\./i).fill('Silver ML dot sticker');
  await page.getByLabel(/Q2\./i).fill('Only the left earbud');
  await page.getByRole('button', { name: /Submit Ownership Verification/i }).click();

  await expect(page.getByText(/AI Verification Judge:/i)).toBeVisible();

  const matchesAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(matchesAxe.violations).toEqual([]);

  // 5. Switch to Arjun Patel (Finder) -> Approve & issue PIN
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByRole('button', { name: /Approve & Issue Recovery PIN/i }).click();
  await expect(page.getByRole('heading', { name: 'Complete Physical Handoff' })).toBeVisible();

  // 6. Switch to Maya Lin -> read her 6-digit PIN
  await page.getByLabel('Switch demo persona').selectOption('demo-maya-lin');
  const pinRegion = page.getByRole('region', { name: 'Your private recovery handoff PIN' });
  await expect(pinRegion).toBeVisible();
  const pinText = (await pinRegion.locator('.pin-digits').textContent())?.trim() || '';
  expect(pinText).toMatch(/^\d{6}$/);

  // 7. Switch to Arjun Patel -> enter PIN & complete recovery
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByLabel('Enter 6-digit claimant recovery PIN').fill(pinText);
  await page.getByRole('button', { name: /Verify PIN & Complete Recovery/i }).click();

  await expect(page.getByText(/Case Closed — Item Recovered/i)).toBeVisible();
});
