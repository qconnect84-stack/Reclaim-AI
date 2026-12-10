import crypto from 'node:crypto';
import { MATCH_THRESHOLDS, WORKFLOW_STAGES } from '../../shared/constants.js';
import type {
  ClaimantAnswerItem,
  GeoLocation,
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
  NotificationItem,
  UserPublic,
  VerificationQuestionInternal,
  WorkflowStageKey,
  WorkflowTraceStep,
} from '../../shared/schemas.js';
import type { AIProvider, CandidateSearchHit, PairwiseVisualComparison } from '../ai/types.js';
import { computeLocationScore } from '../matching/geo.js';
import {
  computeAttributeOverlapScore,
  computeCompositeScore,
  cosineSimilarity,
  isCandidatePlausible,
  normalizeCosineToUnit,
} from '../matching/scoring.js';
import { computeTemporalScore } from '../matching/temporal.js';
import {
  generateRecoveryPin,
  hashRecoveryPin,
  sealSecretText,
  signHandoffToken,
  unsealSecretText,
  verifyHandoffToken,
  verifyRecoveryPin,
} from '../security/cryptoTokens.js';
import type { ValidatedImageUpload } from '../security/fileValidation.js';
import type { ItemRecord, MatchRecord, MediaStore, Repository } from '../storage/repository.js';

export type DetectiveEvent =
  | { type: 'item.updated'; itemId: string; userId: string }
  | { type: 'match.updated'; matchId: string; lostReporterId: string; foundReporterId: string }
  | { type: 'notification.created'; notification: NotificationItem };

export type EventListener = (event: DetectiveEvent) => void;

export class DetectiveEventBus {
  private readonly listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: DetectiveEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber failure
      }
    }
  }
}

export class DomainError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DomainError';
    this.statusCode = statusCode;
  }
}

function createInitialWorkflowTrace(now: string): WorkflowTraceStep[] {
  return WORKFLOW_STAGES.map((stage) => ({
    stage: stage.key,
    status: stage.key === 'report_submitted' ? 'completed' : 'pending',
    agentName: stage.agent,
    summary:
      stage.key === 'report_submitted'
        ? 'Item report validated and stored in case ledger.'
        : 'Queued in detective pipeline.',
    toolsInvoked: [],
    startedAt: now,
    completedAt: stage.key === 'report_submitted' ? now : null,
  }));
}

function updateTraceStep(
  trace: WorkflowTraceStep[],
  stage: WorkflowStageKey,
  patch: Partial<WorkflowTraceStep>,
): WorkflowTraceStep[] {
  return trace.map((step) => (step.stage === stage ? { ...step, ...patch } : step));
}

export function toPublicItemView(
  item: ItemRecord,
  requestingUserId?: string | null,
): ItemPublicView {
  const isOwner = Boolean(requestingUserId && requestingUserId === item.reporterId);
  return {
    id: item.id,
    reporterId: item.reporterId,
    reporterName: item.reporterName,
    type: item.type,
    title: item.title,
    category: item.category,
    description: item.description,
    location: item.location,
    occurredAt: item.occurredAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    status: item.status,
    imageUrl: item.imageKey ? `/api/items/${item.id}/image` : null,
    extracted: item.extracted,
    hasPrivateNotes: item.privateNotes.trim().length > 0,
    // Strictly protect privateNotes from non-reporters
    privateNotes: isOwner && item.privateNotes.trim().length > 0 ? item.privateNotes : null,
    workflowTrace: item.workflowTrace,
  };
}

export function toPublicMatchView(
  match: MatchRecord,
  lostItem: ItemRecord,
  foundItem: ItemRecord,
  requestingUserId: string,
  recoveryTokenSecret: string,
): MatchPublicView {
  const isClaimant = requestingUserId === match.lostReporterId;
  const shouldExposeClaimSecrets =
    isClaimant &&
    match.recoveryIssuedToUserId === requestingUserId &&
    (match.status === 'approved_for_recovery' || match.status === 'recovered');

  const unsealedPin =
    shouldExposeClaimSecrets && match.recoveryPinSealed
      ? unsealSecretText(match.recoveryPinSealed, recoveryTokenSecret)
      : null;

  return {
    id: match.id,
    lostItemId: match.lostItemId,
    foundItemId: match.foundItemId,
    lostItem: toPublicItemView(lostItem, requestingUserId),
    foundItem: toPublicItemView(foundItem, requestingUserId),
    status: match.status,
    scores: match.scores,
    detectiveReasoning: match.detectiveReasoning,
    sharedTraits: match.sharedTraits,
    discrepancies: match.discrepancies,
    // Strip expectedAnswer and acceptableKeywords completely from public/client responses
    verificationQuestions: match.verificationQuestions.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      category: q.category,
      hint: q.hint,
    })),
    claimantAnswers: match.claimantAnswers,
    verificationEvaluation: match.verificationEvaluation,
    safeMeetupSuggestion: match.safeMeetupSuggestion,
    recoveryIssuedToUserId: match.recoveryIssuedToUserId,
    recoveryClaimPin: unsealedPin,
    recoveryTokenPreview: shouldExposeClaimSecrets ? match.recoveryTokenSigned : null,
    recoveryExpiresAt: match.recoveryExpiresAt,
    recoveredAt: match.recoveredAt,
    createdAt: match.createdAt,
    updatedAt: match.updatedAt,
  };
}

export class DetectiveOrchestrator {
  private readonly repo: Repository;
  private readonly media: MediaStore;
  private readonly ai: AIProvider | null;
  private readonly recoverySecret: string;
  private readonly events: DetectiveEventBus;

  constructor(deps: {
    repo: Repository;
    media: MediaStore;
    ai: AIProvider | null;
    recoverySecret: string;
    events: DetectiveEventBus;
  }) {
    this.repo = deps.repo;
    this.media = deps.media;
    this.ai = deps.ai;
    this.recoverySecret = deps.recoverySecret;
    this.events = deps.events;
  }

  private requireAI(): AIProvider {
    if (!this.ai) {
      throw new DomainError(
        'Live Gemini AI service is not configured (GEMINI_API_KEY missing).',
        503,
      );
    }
    return this.ai;
  }

  private async readImageAsBase64(
    item: ItemRecord,
  ): Promise<{ base64: string; mimeType: string } | null> {
    if (!item.imageKey) return null;
    const data = await this.media.readImage(item.imageKey);
    if (!data) return null;
    return {
      base64: data.buffer.toString('base64'),
      mimeType: data.mimeType,
    };
  }

  private async notifyUser(input: {
    userId: string;
    matchId: string | null;
    itemId: string | null;
    type: NotificationItem['type'];
    title: string;
    message: string;
  }): Promise<NotificationItem> {
    const notification: NotificationItem = {
      id: crypto.randomUUID(),
      userId: input.userId,
      matchId: input.matchId,
      itemId: input.itemId,
      type: input.type,
      title: input.title,
      message: input.message,
      read: false,
      createdAt: new Date().toISOString(),
    };
    await this.repo.createNotification(notification);
    this.events.emit({ type: 'notification.created', notification });
    return notification;
  }

  async submitReportAndRunDetective(input: {
    reporter: UserPublic;
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
    privateNotes: string;
    location: GeoLocation;
    occurredAt: string;
    imageUpload: ValidatedImageUpload | null;
  }): Promise<{ item: ItemRecord; matchesCreated: MatchRecord[] }> {
    const ai = this.requireAI();
    const now = new Date().toISOString();
    const itemId = crypto.randomUUID();

    const imageBase64 = input.imageUpload
      ? {
          base64: input.imageUpload.buffer.toString('base64'),
          mimeType: input.imageUpload.mimeType,
        }
      : null;

    // Stage 2: Extract characteristics & multimodal embedding BEFORE persisting item/media
    // so AI quota/config errors never leave orphaned empty-vector records or media blobs.
    const stage2Start = new Date().toISOString();
    const [extracted, embedding] = await Promise.all([
      ai.extractCharacteristics({
        type: input.type,
        title: input.title,
        category: input.category,
        description: input.description,
        privateNotes: input.privateNotes,
        image: imageBase64,
      }),
      ai.embedItem({
        textSummary: `${input.type} ${input.category} ${input.title}. ${input.description}`,
        image: imageBase64,
      }),
    ]);

    const stage2End = new Date().toISOString();
    let trace = createInitialWorkflowTrace(now);
    trace = updateTraceStep(trace, 'characteristics_extracted', {
      status: 'completed',
      startedAt: stage2Start,
      completedAt: stage2End,
      toolsInvoked: [ai.modelName, ai.embeddingModelName],
      summary: `Extracted ${extracted.primaryColor} ${extracted.normalizedTitle} (${extracted.distinctiveFeatures.length} features, ${embedding.length}-D multimodal embedding).`,
    });

    let item: ItemRecord = {
      id: itemId,
      reporterId: input.reporter.id,
      reporterName: input.reporter.name,
      type: input.type,
      title: input.title,
      category: input.category,
      description: input.description,
      privateNotes: input.privateNotes,
      location: input.location,
      occurredAt: input.occurredAt,
      createdAt: now,
      updatedAt: stage2End,
      status: 'open',
      imageKey: input.imageUpload?.safeFilename ?? null,
      imageMimeType: input.imageUpload?.mimeType ?? null,
      extracted,
      embedding,
      workflowTrace: trace,
    };

    if (input.imageUpload) {
      await this.media.saveImage(
        input.imageUpload.safeFilename,
        input.imageUpload.buffer,
        input.imageUpload.mimeType,
      );
    }

    try {
      await this.repo.createItem(item);
    } catch (err) {
      if (input.imageUpload) {
        await this.media.deleteImage(input.imageUpload.safeFilename).catch(() => undefined);
      }
      throw err;
    }

    // Stage 3 & 4: Matching Agent searches database & ranks potential matches
    const stage3Start = new Date().toISOString();
    const candidates = await this.repo.listOpenOppositeItems(item.type);
    const candidateById = new Map<string, ItemRecord>();
    const preScoredHits = new Map<string, CandidateSearchHit>();
    const pairwiseCache = new Map<string, PairwiseVisualComparison>();

    for (const candidate of candidates) {
      if (candidate.reporterId === item.reporterId) {
        // Skip self-reported opposite items from same user unless distinct
        continue;
      }
      candidateById.set(candidate.id, candidate);

      const lostLoc = item.type === 'lost' ? item.location : candidate.location;
      const foundLoc = item.type === 'found' ? item.location : candidate.location;
      const lostTime = item.type === 'lost' ? item.occurredAt : candidate.occurredAt;
      const foundTime = item.type === 'found' ? item.occurredAt : candidate.occurredAt;

      const embeddingCosine = cosineSimilarity(item.embedding, candidate.embedding);
      const attrOverlap = computeAttributeOverlapScore(
        item.category,
        candidate.category,
        item.extracted,
        candidate.extracted,
      );
      const loc = computeLocationScore(lostLoc, foundLoc);
      const time = computeTemporalScore(lostTime, foundTime);
      const prelimVisual = normalizeCosineToUnit(embeddingCosine);
      const prelim = computeCompositeScore({
        visualSimilarity: prelimVisual,
        semanticSimilarity: Math.max(prelimVisual, attrOverlap),
        embeddingCosine,
        lostLocation: lostLoc,
        foundLocation: foundLoc,
        lostOccurredAt: lostTime,
        foundOccurredAt: foundTime,
      });

      preScoredHits.set(candidate.id, {
        itemId: candidate.id,
        type: candidate.type,
        title: candidate.title,
        category: candidate.category,
        description: candidate.description,
        placeName: candidate.location.placeName,
        occurredAt: candidate.occurredAt,
        extracted: candidate.extracted,
        embeddingCosine,
        attributeOverlap: attrOverlap,
        distanceKm: loc.distanceKm,
        locationScore: loc.score,
        timeDeltaHours: time.timeDeltaHours,
        temporalScore: time.score,
        temporalDirectionValid: time.temporalDirectionValid,
        preliminaryScore: prelim.overall,
        hasImage: Boolean(candidate.imageKey),
      });
    }

    let searchToolsExecuted = false;
    const agentResult = await ai.runMatchingDetectiveAgent({
      sourceItem: item,
      toolset: {
        searchDatabaseCandidates: async ({ maxRadiusKm = MATCH_THRESHOLDS.maxRadiusKm, limit = 8 }) => {
          searchToolsExecuted = true;
          return Array.from(preScoredHits.values())
            .filter((h) => h.distanceKm <= maxRadiusKm)
            .sort((a, b) => b.preliminaryScore - a.preliminaryScore)
            .slice(0, Math.min(12, Math.max(1, limit)));
        },
        inspectCandidatePair: async ({ candidateItemId }) => {
          const candidate = candidateById.get(candidateItemId);
          if (!candidate) {
            return {
              candidateItemId,
              visualSimilarity: 0,
              semanticSimilarity: 0,
              sharedTraits: [],
              discrepancies: ['Candidate item not found'],
              verdictSummary: 'Invalid candidate ID.',
            };
          }
          const cached = pairwiseCache.get(candidateItemId);
          if (cached) return cached;

          const candidateImage = await this.readImageAsBase64(candidate);
          const result = await ai.compareItemPair({
            sourceItem: item,
            sourceImage: imageBase64,
            candidateItem: candidate,
            candidateImage,
          });
          pairwiseCache.set(candidateItemId, result);
          return result;
        },
      },
    });

    const stage4End = new Date().toISOString();
    item.workflowTrace = updateTraceStep(item.workflowTrace, 'database_searched', {
      status: 'completed',
      startedAt: stage3Start,
      completedAt: stage4End,
      toolsInvoked: searchToolsExecuted ? ['search_database_candidates'] : ['vector_index_scan'],
      summary: `Searched ${candidates.length} open ${item.type === 'lost' ? 'found' : 'lost'} reports in spatiotemporal window.`,
    });
    item.workflowTrace = updateTraceStep(item.workflowTrace, 'matches_ranked', {
      status: 'completed',
      startedAt: stage3Start,
      completedAt: stage4End,
      toolsInvoked: agentResult.toolsInvoked,
      summary:
        agentResult.assessments.length > 0
          ? `Detective ranked ${agentResult.assessments.length} potential match(es): ${agentResult.agentNotes}`
          : 'No candidates crossed similarity confidence threshold.',
    });

    const matchesCreated: MatchRecord[] = [];
    const seenPairs = new Set<string>();

    for (const assessment of agentResult.assessments) {
      const candidate = candidateById.get(assessment.candidateItemId);
      const hit = preScoredHits.get(assessment.candidateItemId);
      if (!candidate || !hit) continue;

      const lostItem = item.type === 'lost' ? item : candidate;
      const foundItem = item.type === 'found' ? item : candidate;
      const pairKey = `${lostItem.id}:${foundItem.id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const existing = await this.repo.findMatchByItemPair(lostItem.id, foundItem.id);
      if (existing) continue;

      const pairwise = pairwiseCache.get(candidate.id);
      const visualSim = pairwise?.visualSimilarity ?? assessment.visualSimilarity;
      const semanticSim = pairwise?.semanticSimilarity ?? assessment.semanticSimilarity;

      const breakdown = computeCompositeScore({
        visualSimilarity: visualSim,
        semanticSimilarity: semanticSim,
        embeddingCosine: hit.embeddingCosine,
        lostLocation: lostItem.location,
        foundLocation: foundItem.location,
        lostOccurredAt: lostItem.occurredAt,
        foundOccurredAt: foundItem.occurredAt,
      });

      if (!isCandidatePlausible(breakdown)) {
        continue;
      }

      // Stage 5: Verification Agent generates private questions from FOUND item ground truth
      const foundImage =
        foundItem.id === item.id ? imageBase64 : await this.readImageAsBase64(foundItem);

      const questions: VerificationQuestionInternal[] =
        await ai.generateVerificationQuestions({
          lostItem,
          foundItem,
          foundImage,
        });

      const matchNow = new Date().toISOString();
      const match: MatchRecord = {
        id: crypto.randomUUID(),
        lostItemId: lostItem.id,
        foundItemId: foundItem.id,
        lostReporterId: lostItem.reporterId,
        foundReporterId: foundItem.reporterId,
        status: 'verification_pending',
        scores: breakdown,
        detectiveReasoning: assessment.detectiveReasoning,
        sharedTraits:
          pairwise?.sharedTraits.length ? pairwise.sharedTraits : assessment.sharedTraits,
        discrepancies:
          pairwise?.discrepancies.length ? pairwise.discrepancies : assessment.discrepancies,
        verificationQuestions: questions,
        claimantAnswers: [],
        verificationEvaluation: null,
        safeMeetupSuggestion:
          assessment.safeMeetupSuggestion ||
          `Main Security Desk near ${foundItem.location.placeName}`,
        recoveryIssuedToUserId: null,
        recoveryPinHash: null,
        recoveryPinSealed: null,
        recoveryTokenId: null,
        recoveryTokenSigned: null,
        recoveryExpiresAt: null,
        recoveredAt: null,
        createdAt: matchNow,
        updatedAt: matchNow,
      };

      await this.repo.createMatch(match);
      matchesCreated.push(match);

      // Update candidate item status & trace
      if (candidate.status === 'open') {
        await this.repo.updateItem({
          ...candidate,
          status: 'matched',
          updatedAt: matchNow,
        });
      }

      // Stage 6: Notification Agent alerts both users
      await Promise.all([
        this.notifyUser({
          userId: lostItem.reporterId,
          matchId: match.id,
          itemId: lostItem.id,
          type: 'match_detected',
          title: `Potential match found (${Math.round(breakdown.overall * 100)}% confidence)`,
          message: `ReClaim Detective matched "${lostItem.title}" with a found report near ${foundItem.location.placeName}. Answer ${questions.length} private ownership questions to claim it.`,
        }),
        this.notifyUser({
          userId: foundItem.reporterId,
          matchId: match.id,
          itemId: foundItem.id,
          type: 'verification_requested',
          title: `Match queued for ownership verification`,
          message: `Your found item "${foundItem.title}" matched "${lostItem.title}" (${Math.round(breakdown.overall * 100)}%). Private verification questions have been sent to the claimant.`,
        }),
      ]);

      this.events.emit({
        type: 'match.updated',
        matchId: match.id,
        lostReporterId: match.lostReporterId,
        foundReporterId: match.foundReporterId,
      });
    }

    const finalTime = new Date().toISOString();
    if (matchesCreated.length > 0) {
      item.status = 'matched';
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'questions_generated', {
        status: 'completed',
        startedAt: stage4End,
        completedAt: finalTime,
        toolsInvoked: [ai.modelName],
        summary: `Generated private ownership verification questions for ${matchesCreated.length} match(es).`,
      });
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'users_notified', {
        status: 'completed',
        startedAt: stage4End,
        completedAt: finalTime,
        toolsInvoked: ['notification_dispatch'],
        summary: `Alerted lost-item owner and finder across ${matchesCreated.length} match case(s).`,
      });
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'recovery_orchestrated', {
        status: 'running',
        startedAt: finalTime,
        summary: 'Awaiting claimant ownership verification and finder approval.',
      });
    } else {
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'questions_generated', {
        status: 'skipped',
        completedAt: finalTime,
        summary: 'Pending future opposite-type report match.',
      });
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'users_notified', {
        status: 'skipped',
        completedAt: finalTime,
        summary: 'Monitoring incoming reports; notifications will trigger on match.',
      });
    }

    item.updatedAt = finalTime;
    await this.repo.updateItem(item);
    this.events.emit({
      type: 'item.updated',
      itemId: item.id,
      userId: item.reporterId,
    });

    return { item, matchesCreated };
  }

  async submitVerificationAnswers(
    matchId: string,
    claimantUser: UserPublic,
    answers: ClaimantAnswerItem[],
  ): Promise<MatchRecord> {
    const ai = this.requireAI();
    const match = await this.repo.getMatchById(matchId);
    if (!match) {
      throw new DomainError('Match case not found.', 404);
    }

    if (match.lostReporterId !== claimantUser.id && claimantUser.role !== 'steward') {
      throw new DomainError(
        'Only the lost-item reporter can submit ownership verification answers.',
        403,
      );
    }

    if (
      match.status === 'recovered' ||
      match.status === 'dismissed' ||
      match.status === 'approved_for_recovery'
    ) {
      throw new DomainError(
        `Match is already in "${match.status}" state and cannot re-submit answers.`,
        409,
      );
    }

    const [lostItem, foundItem] = await Promise.all([
      this.repo.getItemById(match.lostItemId),
      this.repo.getItemById(match.foundItemId),
    ]);
    if (!lostItem || !foundItem) {
      throw new DomainError('Associated items could not be loaded.', 404);
    }

    const evaluation = await ai.evaluateVerificationAnswers({
      lostItem,
      foundItem,
      questions: match.verificationQuestions,
      answers,
    });

    const now = new Date().toISOString();
    const nextStatus = evaluation.passed ? 'verification_passed' : 'verification_failed';

    const updated: MatchRecord = {
      ...match,
      claimantAnswers: answers,
      verificationEvaluation: evaluation,
      status: nextStatus,
      updatedAt: now,
    };
    await this.repo.updateMatch(updated);

    await Promise.all([
      this.notifyUser({
        userId: match.foundReporterId,
        matchId: match.id,
        itemId: match.foundItemId,
        type: 'verification_scored',
        title: evaluation.passed
          ? `Ownership check passed (${Math.round(evaluation.overallScore * 100)}%)`
          : `Ownership check inconclusive (${Math.round(evaluation.overallScore * 100)}%)`,
        message: evaluation.passed
          ? `The claimant answered private verification questions for "${foundItem.title}" with ${evaluation.confidence} confidence. Review and issue recovery PIN.`
          : `Verification score was below threshold. Review claimant responses before deciding.`,
      }),
      this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type: 'verification_scored',
        title: evaluation.passed
          ? `Verification passed — awaiting finder approval`
          : `Verification score below threshold (${Math.round(evaluation.overallScore * 100)}%)`,
        message: evaluation.passed
          ? `AI verification judged your answers at ${Math.round(evaluation.overallScore * 100)}%. The finder is reviewing to release your secure recovery PIN.`
          : `Your answers scored ${Math.round(evaluation.overallScore * 100)}%. You may review details or wait for steward/finder decision.`,
      }),
    ]);

    this.events.emit({
      type: 'match.updated',
      matchId: updated.id,
      lostReporterId: updated.lostReporterId,
      foundReporterId: updated.foundReporterId,
    });

    return updated;
  }

  async reviewAndApproveRecovery(
    matchId: string,
    reviewer: UserPublic,
    input: { approve: boolean; safeMeetupSuggestion?: string },
  ): Promise<MatchRecord> {
    const match = await this.repo.getMatchById(matchId);
    if (!match) {
      throw new DomainError('Match case not found.', 404);
    }

    if (match.foundReporterId !== reviewer.id && reviewer.role !== 'steward') {
      throw new DomainError(
        'Only the finder or an authorized campus steward can approve or dismiss recovery.',
        403,
      );
    }

    if (match.status === 'recovered') {
      throw new DomainError('This item has already been recovered.', 409);
    }

    const now = new Date();
    const nowIso = now.toISOString();

    if (!input.approve) {
      const dismissed: MatchRecord = {
        ...match,
        status: 'dismissed',
        updatedAt: nowIso,
      };
      await this.repo.updateMatch(dismissed);
      await this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type: 'verification_scored',
        title: 'Match dismissed after ownership review',
        message: 'The finder determined this match does not belong to your lost item.',
      });
      this.events.emit({
        type: 'match.updated',
        matchId: dismissed.id,
        lostReporterId: dismissed.lostReporterId,
        foundReporterId: dismissed.foundReporterId,
      });
      return dismissed;
    }

    if (match.claimantAnswers.length === 0) {
      throw new DomainError(
        'Claimant must answer ownership verification questions before recovery approval.',
        400,
      );
    }

    const pin = generateRecoveryPin();
    const tokenId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 48).toISOString(); // 48 hours
    const pinHash = hashRecoveryPin(pin, match.id, this.recoverySecret);
    const pinSealed = sealSecretText(pin, this.recoverySecret);
    const signedToken = signHandoffToken(
      {
        matchId: match.id,
        claimantUserId: match.lostReporterId,
        tokenId,
        expiresAt,
      },
      this.recoverySecret,
    );

    const updated: MatchRecord = {
      ...match,
      status: 'approved_for_recovery',
      safeMeetupSuggestion: input.safeMeetupSuggestion ?? match.safeMeetupSuggestion,
      recoveryIssuedToUserId: match.lostReporterId,
      recoveryPinHash: pinHash,
      recoveryPinSealed: pinSealed,
      recoveryTokenId: tokenId,
      recoveryTokenSigned: signedToken,
      recoveryExpiresAt: expiresAt,
      updatedAt: nowIso,
    };
    await this.repo.updateMatch(updated);

    const [lostItem, foundItem] = await Promise.all([
      this.repo.getItemById(match.lostItemId),
      this.repo.getItemById(match.foundItemId),
    ]);

    if (lostItem) {
      await this.repo.updateItem({
        ...lostItem,
        status: 'recovery_pending',
        updatedAt: nowIso,
      });
    }
    if (foundItem) {
      await this.repo.updateItem({
        ...foundItem,
        status: 'recovery_pending',
        updatedAt: nowIso,
      });
    }

    await this.notifyUser({
      userId: match.lostReporterId,
      matchId: match.id,
      itemId: match.lostItemId,
      type: 'recovery_approved',
      title: 'Ownership approved — Secure Recovery PIN ready',
      message: `Open your Match Case to view your 6-digit Recovery PIN and meet at: ${updated.safeMeetupSuggestion || 'designated security desk'}.`,
    });

    this.events.emit({
      type: 'match.updated',
      matchId: updated.id,
      lostReporterId: updated.lostReporterId,
      foundReporterId: updated.foundReporterId,
    });

    return updated;
  }

  async completeRecoveryHandoff(
    matchId: string,
    finderUser: UserPublic,
    input: { pin: string; token?: string },
  ): Promise<MatchRecord> {
    const match = await this.repo.getMatchById(matchId);
    if (!match) {
      throw new DomainError('Match case not found.', 404);
    }

    if (match.foundReporterId !== finderUser.id && finderUser.role !== 'steward') {
      throw new DomainError(
        'Only the finder or an authorized steward can finalize item handoff.',
        403,
      );
    }

    if (match.status !== 'approved_for_recovery') {
      throw new DomainError(
        'Match must be approved for recovery before verifying the handoff PIN.',
        409,
      );
    }

    if (!match.recoveryPinHash || !match.recoveryExpiresAt) {
      throw new DomainError('Recovery PIN metadata missing for this match.', 500);
    }

    if (new Date(match.recoveryExpiresAt).getTime() <= Date.now()) {
      throw new DomainError('Recovery PIN has expired. Please re-issue approval.', 410);
    }

    if (input.token) {
      const payload = verifyHandoffToken(input.token, this.recoverySecret);
      if (
        !payload ||
        payload.matchId !== match.id ||
        payload.tokenId !== match.recoveryTokenId
      ) {
        throw new DomainError('Invalid or expired signed recovery token.', 403);
      }
    }

    const pinValid = verifyRecoveryPin(
      input.pin,
      match.id,
      match.recoveryPinHash,
      this.recoverySecret,
    );
    if (!pinValid) {
      throw new DomainError('Incorrect 6-digit recovery PIN.', 403);
    }

    const nowIso = new Date().toISOString();
    const completed: MatchRecord = {
      ...match,
      status: 'recovered',
      recoveredAt: nowIso,
      updatedAt: nowIso,
    };
    await this.repo.updateMatch(completed);

    const [lostItem, foundItem] = await Promise.all([
      this.repo.getItemById(match.lostItemId),
      this.repo.getItemById(match.foundItemId),
    ]);

    for (const item of [lostItem, foundItem]) {
      if (!item) continue;
      const updatedTrace = updateTraceStep(item.workflowTrace, 'recovery_orchestrated', {
        status: 'completed',
        completedAt: nowIso,
        toolsInvoked: ['pin_hmac_verification', 'handoff_ledger'],
        summary: 'Cryptographic recovery PIN verified and item returned to rightful owner.',
      });
      await this.repo.updateItem({
        ...item,
        status: 'recovered',
        updatedAt: nowIso,
        workflowTrace: updatedTrace,
      });
    }

    await Promise.all([
      this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type: 'item_recovered',
        title: 'Item recovery confirmed!',
        message: 'Your item handoff PIN was verified and this case is now closed as Recovered.',
      }),
      this.notifyUser({
        userId: match.foundReporterId,
        matchId: match.id,
        itemId: match.foundItemId,
        type: 'item_recovered',
        title: 'Handoff completed — Thank you!',
        message: 'Recovery PIN verified. The found item has been successfully returned.',
      }),
    ]);

    this.events.emit({
      type: 'match.updated',
      matchId: completed.id,
      lostReporterId: completed.lostReporterId,
      foundReporterId: completed.foundReporterId,
    });

    return completed;
  }
}
