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
      modelOrEdition: 'WF-1000XM5',
      primaryColor: 'Black',
      secondaryColors: ['Silver'],
      materials: ['Matte Polymer'],
      distinctiveFeatures: ['1cm diagonal corner scratch', 'Silver ML dot sticker'],
      microWear: {
        scratches: ['1cm diagonal scratch on top-left corner'],
        dents: [],
        stickers: ['Silver ML dot sticker inside hinge'],
        customMarkings: [],
        wearSummary: 'Diagonal scratch on lid corner and inner silver dot sticker.',
      },
      conditionNotes: 'Good condition',
      visibleTextOrIdentifiers: [],
      privateProofCues: ['Silver ML dot sticker', 'Only left earbud present'],
      searchKeywords: ['black', 'sony', 'earbuds', 'charging', 'case', 'library'],
      visualSummary: `Matte black Sony earbuds case (${input.type})`,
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
      sharedTraits: ['Matte black Sony earbuds case', 'Diagonal lid scratch'],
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
        detectiveReasoning: 'Matched black Sony earbuds case, serial tail 942K, and NIAT Library coordinates.',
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
        category: 'category_specific',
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
      insufficientEvidence: false,
      confidence: passed ? 'high' : 'low',
      summaryRationale: passed
        ? 'Claimant identified both confidential ownership clues accurately.'
        : 'Answers failed confidential ownership verification.',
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
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await repo.close();
  await fs.rm(tempDir, { recursive: true, force: true });
});

test('full Lost & Found fingerprinting, disambiguation, modal keyboard focus, single-use PIN handoff, member & steward timelines, and WCAG 2.1 AA checks', async ({
  page,
}) => {
  // Pre-seed denied geolocation for Report Studio permission error test
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_ok: PositionCallback, err: PositionErrorCallback) => {
          err({
            code: 1,
            message: 'User denied Geolocation',
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          } as GeolocationPositionError);
        },
      },
    });
  });

  await page.goto('/');

  // 0. Login page loads FIRST before workspace; verify WCAG 2.1 AA on standalone Login page
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.locator('#app-shell')).toHaveCount(0);
  const loginAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(loginAxe.violations).toEqual([]);

  // Sign in via Demo account as Maya Lin -> lands cleanly on 4-tab Workspace (Report Lost / Found tab)
  await page.locator('details.auth-demo summary').click();
  await page.getByRole('button', { name: /Maya Lin/i }).click();
  await expect(page.locator('#view-report')).toBeVisible();
  await expect(page.getByRole('heading', { name: /What if lost didn’t mean gone\?/i })).toBeVisible();
  await expect(page.locator('#hero-3d-canvas')).toBeAttached();
  await expect(page.locator('.hero-surface .reveal-word').first()).toHaveCSS('opacity', '1', {
    timeout: 5000,
  });

  // Verify OpenStreetMap attribution on the Report Studio Leaflet map & run WCAG 2.1 AA
  await expect(
    page.locator('#report-map .leaflet-control-attribution a[href*="openstreetmap.org"]'),
  ).toBeVisible();
  await page.getByRole('button', { name: /Use Current Location/i }).click();
  await expect(page.getByText(/Location permission denied/i)).toBeVisible();

  await page.getByRole('button', { name: 'Prefill Lost Sample' }).click();
  await page.getByLabel(/Hide exact street\/landmark name publicly/i).check();
  await page.getByLabel(/Private exact location notes/i).fill('2nd floor silent booth #4');

  const reportAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(reportAxe.violations).toEqual([]);

  // 1. Submit Maya's Lost sample
  await page.getByRole('button', { name: /Submit & Run Detective/i }).click();
  await expect(page.locator('#detective-console')).toBeVisible();
  await expect(page.getByText(/Signal indexed live on Case Board/i)).toBeVisible();

  // 2. Switch to Arjun Patel (Finder) via header persona selector and submit Found sample -> triggers autonomous match (R14 & R08)
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByRole('button', { name: 'Prefill Found Sample' }).click();
  await page.getByRole('button', { name: /Submit & Run Detective/i }).click();
  await expect(page.getByText(/match candidate found/i)).toBeVisible();

  // 3. Open Case Board & Radar tab + Haversine Search Radius Filtering + Privacy + Modal + WCAG check
  await page.getByRole('button', { name: /Inspect on Case Board & Radar/i }).click();
  await expect(page.locator('#view-radar')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Interactive OpenStreetMap Lost & Found Radar' }),
  ).toBeVisible();
  await expect(
    page.locator('#view-radar .leaflet-control-attribution a[href*="openstreetmap.org"]').first(),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Matte Black Wireless Earbuds Case' })).toBeVisible();
  // Arjun (non-owner) must NOT see Maya's privateLocationDetails
  await expect(page.getByText(/2nd floor silent booth #4/i)).toHaveCount(0);

  // Test search radius filter around Campus North preset
  await page.getByLabel('Reference area').selectOption('NIAT Innovation Library');
  await page.getByLabel('Search radius').selectOption('1');
  await expect(page.getByText(/via Haversine distance/i)).toBeVisible();
  await expect(page.getByText(/away/i).first()).toBeVisible();

  const radarAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(radarAxe.violations).toEqual([]);

  // Inspect Case Modal & WCAG check
  await page
    .locator('.case-card', { hasText: 'Matte Black Wireless Earbuds Case' })
    .getByRole('button', { name: /Inspect/i })
    .click();
  const caseModal = page.getByRole('dialog');
  await expect(caseModal).toBeVisible();
  const caseModalAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(caseModalAxe.violations).toEqual([]);
  await page.getByRole('button', { name: 'Close modal' }).click();
  await expect(caseModal).toHaveCount(0);

  // 4. Switch back to Maya Lin (Owner) -> check Agent Timeline (R13), Notification Drawer focus trap/Esc/WCAG (R20), & Verification Q&A
  await page.getByLabel('Switch demo persona').selectOption('demo-maya-lin');
  await page.getByRole('tab', { name: /Agent Timeline/i }).click();
  await expect(page.getByRole('heading', { name: /Auditable Agent Activity Timeline/i })).toBeVisible();

  const notifTrigger = page.getByRole('button', { name: /Notifications/i });
  await notifTrigger.focus();
  await notifTrigger.click();
  const notifDialog = page.getByRole('dialog');
  await expect(notifDialog).toBeVisible();
  await page.waitForTimeout(50);
  expect(await notifDialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab');
  expect(await notifDialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);

  const notifAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(notifAxe.violations).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(notifDialog).toHaveCount(0);
  await expect(notifTrigger).toBeFocused();
  await notifTrigger.click();
  await expect(notifDialog).toBeVisible();
  await page.getByRole('button', { name: 'Open Match Case' }).first().click();
  await expect(notifDialog).toHaveCount(0);

  await expect(page.getByText(/Visual Product Match \(Not Proof\)/i)).toBeVisible();
  await expect(page.getByText(/Identity Disambiguation/i).first()).toBeVisible();

  await page.getByLabel(/Q1\./i).fill('Silver ML dot sticker');
  await page.getByLabel(/Q2\./i).fill('Only the left earbud');
  await page.getByRole('button', { name: /Submit Ownership Verification/i }).click();
  await expect(page.getByText(/05 — Verification Judge:/i)).toBeVisible();

  const matchesAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(matchesAxe.violations).toEqual([]);

  // 5. Switch to Arjun Patel (Finder) -> Approve & issue PIN + Private Verified Recovery Location (R14)
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByRole('tab', { name: /Matches & Recovery/i }).click();
  await page.getByRole('button', { name: /Approve & Issue Recovery PIN/i }).click();
  await expect(page.getByRole('heading', { name: /Complete Physical Handoff/i })).toBeVisible();
  await expect(page.getByText(/Private Verified Recovery Location:/i)).toBeVisible();

  // 6. Switch to Maya Lin -> read her single-use 6-digit handover code & verified recovery map
  await page.getByLabel('Switch demo persona').selectOption('demo-maya-lin');
  await page.getByRole('tab', { name: /Matches & Recovery/i }).click();
  await expect(page.getByText(/Private Verified Recovery Location:/i)).toBeVisible();
  await expect(page.getByRole('link', { name: /Open in OpenStreetMap/i })).toBeVisible();
  const pinRegion = page.getByRole('region', { name: 'Your private recovery handoff PIN' });
  await expect(pinRegion).toBeVisible();
  const pinText = (await pinRegion.locator('.pin-digits').textContent())?.trim() || '';
  expect(pinText).toMatch(/^\d{6}$/);

  // 7. Switch to Arjun Patel -> enter PIN & complete recovery
  await page.getByLabel('Switch demo persona').selectOption('demo-arjun-patel');
  await page.getByRole('tab', { name: /Matches & Recovery/i }).click();
  await page.getByLabel('Enter 6-digit claimant recovery PIN').fill(pinText);
  await page.getByRole('button', { name: /Verify PIN & Complete Recovery/i }).click();
  await expect(page.getByText(/Item Successfully Reclaimed/i)).toBeVisible();

  // 8. Switch to Elena Vance (Campus Steward) -> verify Steward Audit Timeline + WCAG
  await page.getByLabel('Switch demo persona').selectOption('demo-elena-vance');
  await page.getByRole('tab', { name: /Agent Timeline & Audit/i }).click();
  await expect(page.getByRole('heading', { name: /Auditable Agent Activity Timeline/i })).toBeVisible();

  const adminAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(adminAxe.violations).toEqual([]);

  // 9. Sign out returns cleanly to the standalone Login page
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.locator('#app-shell')).toHaveCount(0);
});

test('interactive Leaflet location selection (granted GPS, map click, draggable marker, manual inputs) and responsive mobile layout', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    geolocation: { latitude: 17.44888, longitude: 78.35222, accuracy: 35 },
    permissions: ['geolocation'],
  });
  const page = await context.newPage();

  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await page.locator('details.auth-demo summary').click();
    await page.getByRole('button', { name: /Maya Lin/i }).click();
    await expect(page.locator('#view-report')).toBeVisible();

    const latInput = page.getByRole('spinbutton', { name: 'Latitude' });
    const lngInput = page.getByRole('spinbutton', { name: 'Longitude' });
    const radiusInput = page.getByRole('spinbutton', { name: 'Uncertainty radius (meters)' });

    // 1. Browser Geolocation granted -> updates coordinates
    await page.getByRole('button', { name: /Use Current Location/i }).click();
    await expect(latInput).toHaveValue('17.44888');
    await expect(lngInput).toHaveValue('78.35222');

    // 2. Manual coordinate & radius entry updates inputs cleanly
    await latInput.fill('17.4465');
    await lngInput.fill('78.3514');
    await radiusInput.fill('500');
    await radiusInput.blur();
    await expect(latInput).toHaveValue('17.4465');
    await expect(lngInput).toHaveValue('78.3514');
    await expect(page.locator('#radius-label')).toHaveText('500 m');
    await page.waitForTimeout(150);

    // 3. Clicking the interactive Leaflet map updates coordinates
    const mapEl = page.locator('#report-map');
    await mapEl.scrollIntoViewIfNeeded();
    await expect(mapEl).toBeVisible();
    const box = await mapEl.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.25);
      await expect(latInput).not.toHaveValue('17.4465');
    }

    await page.waitForTimeout(200);

    // 4. Draggable Leaflet marker can be dragged to a new coordinate
    const markerEl = page.locator('#report-map .leaflet-marker-icon').first();
    await expect(markerEl).toBeVisible();
    const markerBox = await markerEl.boundingBox();
    expect(markerBox).not.toBeNull();
    const latBeforeDrag = await latInput.inputValue();
    if (markerBox) {
      await page.mouse.move(
        markerBox.x + markerBox.width / 2,
        markerBox.y + markerBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        markerBox.x + markerBox.width / 2 - 42,
        markerBox.y + markerBox.height / 2 + 28,
        { steps: 8 },
      );
      await page.mouse.up();
      await expect(latInput).not.toHaveValue(latBeforeDrag);
    }

    // 5. Verify mobile responsive WCAG 2.1 AA with active Leaflet map
    const mobileAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(mobileAxe.violations).toEqual([]);
  } finally {
    await context.close();
  }
});
