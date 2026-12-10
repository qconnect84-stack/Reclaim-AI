import crypto from 'node:crypto';
import { publicDecision, publicQuestion } from '../security/publicProjection.js';
import { FRAUD_LIMITS, MATCH_THRESHOLDS, WORKFLOW_STAGES } from '../../shared/constants.js';
import type {
  AdditionalEvidenceEntry,
  AdditionalEvidenceEntryInternal,
  AgentDecisionRecord,
  ClaimantAnswerItem,
  GeoLocation,
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
  NotificationItem,
  PublicExtractedCharacteristics,
  RecoveryLocation,
  UserPublic,
  VerificationQuestionInternal,
  WorkflowStageKey,
  WorkflowTraceStep,
} from '../../shared/schemas.js';
import type { AIProvider, CandidateSearchHit, PairwiseVisualComparison } from '../ai/types.js';
import {
  buildDigitalFingerprint,
  comparePrivateSerials,
  computeMicroWearOverlap,
  detectCompetingCandidateAmbiguity,
  maskSerial,
  normalizeSerial,
} from '../matching/fingerprint.js';
import { computePublicApproximateLocation, haversineDistanceKm } from '../matching/geo.js';
import {
  computeAttributeOverlapScore,
  computeCompositeScore,
  cosineSimilarity,
  isCandidatePlausible,
  normalizeCosineToUnit,
} from '../matching/scoring.js';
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
import { assessUserFraudProfile } from '../security/fraudDetector.js';
import { redactSensitiveText } from '../security/redact.js';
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
    status: stage.stepNumber === 1 ? 'running' : 'pending',
    agentName: stage.agent,
    summary: stage.description,
    toolsInvoked: [],
    startedAt: now,
    completedAt: null,
  }));
}

function updateTraceStep(
  trace: WorkflowTraceStep[],
  stage: WorkflowStageKey,
  patch: Partial<WorkflowTraceStep>,
): WorkflowTraceStep[] {
  return trace.map((step) => (step.stage === stage ? { ...step, ...patch } : step));
}

function toPublicExtracted(
  extracted: ItemRecord['extracted'], isPrivileged: boolean,
): PublicExtractedCharacteristics | null {
  if (!extracted || !isPrivileged) return null;
  const { privateProofCues: _cues, visibleTextOrIdentifiers: _ids, ...publicOnly } = extracted;
  return publicOnly;
}

export function toPublicItemView(
  item: ItemRecord,
  requestingUserId?: string | null,
  requestingUserRole?: 'member' | 'steward',
  options?: {
    nearLat?: number;
    nearLng?: number;
    secret?: string;
  },
): ItemPublicView {
  const isReporter = Boolean(requestingUserId && requestingUserId === item.reporterId);
  const isSteward = requestingUserRole === 'steward';
  const isPrivileged = isReporter || isSteward;

  const approximateLocation =
    item.publicLocation ??
    computePublicApproximateLocation({
      itemId: item.id,
      location: item.location,
      secret: options?.secret,
    });

  const exposedLocation = isPrivileged ? item.location : approximateLocation;
  const distanceKm =
    typeof options?.nearLat === 'number' &&
    Number.isFinite(options.nearLat) &&
    typeof options?.nearLng === 'number' &&
    Number.isFinite(options.nearLng)
      ? Number(
          haversineDistanceKm(
            options.nearLat,
            options.nearLng,
            exposedLocation.lat,
            exposedLocation.lng,
          ).toFixed(3),
        )
      : null;

  return {
    id: item.id,
    reporterId: item.reporterId,
    reporterName: item.reporterName,
    type: item.type,
    title: item.title,
    category: item.category,
    description: item.description,
    location: exposedLocation,
    locationPrecision: isPrivileged ? 'exact' : 'approximate',
    privateLocationDetails:
      isPrivileged && item.privateLocationDetails?.trim()
        ? item.privateLocationDetails
        : null,
    distanceKm,
    occurredAt: item.occurredAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    status: item.status,
    processingStatus: item.processingStatus,
    processingError: isSteward ? item.processingError : item.processingError ? 'AI processing paused. Retry this report to continue.' : null,
    imageUrl: item.imageKey ? `/api/items/${item.id}/image` : null,
    // AI extraction may contain private inputs; only the reporter and steward can read it.
    extracted: toPublicExtracted(item.extracted, isPrivileged),
    privateProofCues: isPrivileged && item.extracted ? item.extracted.privateProofCues : null,
    fingerprint: isPrivileged ? item.fingerprint : null,
    hasPrivateNotes: item.privateNotes.trim().length > 0,
    privateNotes:
      (isReporter || isSteward) && item.privateNotes.trim().length > 0
        ? item.privateNotes
        : null,
    privateSerialMasked: isReporter || isSteward ? item.privateSerialMasked : null,
    confidentialEvidence:
      (isReporter || isSteward) && item.confidentialEvidence.trim().length > 0
        ? item.confidentialEvidence
        : null,
    workflowTrace: isSteward ? item.workflowTrace : item.workflowTrace.map((step) => ({
      ...step, summary: 'Workflow stage recorded.', toolsInvoked: [],
    })),
  };
}

export function toPublicMatchView(
  match: MatchRecord,
  lostItem: ItemRecord,
  foundItem: ItemRecord,
  requestingUserId: string,
  requestingUserRole: 'member' | 'steward',
  recoveryTokenSecret: string,
  decisionHistory: AgentDecisionRecord[] = [],
): MatchPublicView {
  const isClaimant = requestingUserId === match.lostReporterId;
  const isReviewer =
    requestingUserId === match.foundReporterId || requestingUserRole === 'steward';

  const recoveryCodeExpired = Boolean(
    match.status === 'approved_for_recovery' &&
      match.recoveryExpiresAt &&
      new Date(match.recoveryExpiresAt).getTime() <= Date.now(),
  );

  const shouldExposeClaimSecrets =
    isClaimant &&
    match.recoveryIssuedToUserId === requestingUserId &&
    !match.recoveryUsedAt &&
    !recoveryCodeExpired &&
    match.status === 'approved_for_recovery';

  const unsealedPin =
    shouldExposeClaimSecrets && match.recoveryPinSealed
      ? unsealSecretText(match.recoveryPinSealed, recoveryTokenSecret)
      : null;

  // R17: Keep private serial tail evidence hidden from public/claimants while giving authorized reviewers access
  const sanitizedEvidence: AdditionalEvidenceEntry[] = match.additionalEvidenceEntries.map(
    (entry) => ({
      id: entry.id,
      submittedByUserId: entry.submittedByUserId,
      submittedByName: entry.submittedByName,
      promptAsked: isReviewer ? entry.promptAsked : 'Provide private ownership evidence.',
      evidenceText: entry.evidenceText,
      serialLast4: entry.serialLast4,
      ...(isReviewer ? { serialLast4Private: entry.serialLast4Private ?? null } : {}),
      submittedAt: entry.submittedAt,
    }),
  );

  const isRecoveryApprovedOrDone =
    (isClaimant || isReviewer) &&
    (match.status === 'approved_for_recovery' || match.status === 'recovered');

  return {
    id: match.id,
    lostItemId: match.lostItemId,
    foundItemId: match.foundItemId,
    lostItem: toPublicItemView(lostItem, requestingUserId, requestingUserRole, {
      secret: recoveryTokenSecret,
    }),
    foundItem: toPublicItemView(foundItem, requestingUserId, requestingUserRole, {
      secret: recoveryTokenSecret,
    }),
    claimantUserId: match.lostReporterId,
    status: match.status,
    scores: match.scores,
    detectiveReasoning: isReviewer ? match.detectiveReasoning : 'Potential match found. Complete private ownership verification.',
    sharedTraits: isReviewer ? match.sharedTraits : [],
    discrepancies: isReviewer ? match.discrepancies : [],
    ambiguityDetected: match.ambiguityDetected,
    ambiguityReason: isReviewer ? match.ambiguityReason : match.ambiguityReason ? 'Several candidates need review.' : null,
    competingMatchIds: match.competingMatchIds,
    conflictDetected: match.conflictDetected,
    conflictingMatchIds: match.conflictingMatchIds,
    fraudRisk: match.fraudRisk,
    fraudSignals: isReviewer ? match.fraudSignals : [],
    additionalEvidenceRequested: match.additionalEvidenceRequested,
    additionalEvidencePrompt: isReviewer ? match.additionalEvidencePrompt : match.additionalEvidencePrompt ? 'Provide additional private evidence of ownership.' : null,
    additionalEvidenceEntries: sanitizedEvidence,
    manualReviewReason: isReviewer ? match.manualReviewReason : match.manualReviewReason ? 'A reviewer must assess this case.' : null,
    resolutionStatus: match.resolutionStatus,
    verificationQuestions: match.verificationQuestions.map((q) => isReviewer
      ? { id: q.id, prompt: q.prompt, category: q.category, hint: q.hint }
      : publicQuestion(q)),
    claimantAnswers: match.claimantAnswers,
    verificationEvaluation: !match.verificationEvaluation ? null : isReviewer
      ? match.verificationEvaluation
      : { ...match.verificationEvaluation,
          summaryRationale: 'Ownership evidence evaluated. A reviewer can inspect the private rationale.',
          perQuestionResults: match.verificationEvaluation.perQuestionResults.map((q) => ({
            ...q, reasoning: 'Private answer evaluated.',
          })),
        },
    safeMeetupSuggestion: isReviewer ? match.safeMeetupSuggestion : 'Meet at the designated security desk after approval.',
    privateRecoveryLocation: isRecoveryApprovedOrDone
      ? (match.privateRecoveryLocation ?? null)
      : null,
    recoveryIssuedToUserId: match.recoveryIssuedToUserId,
    recoveryClaimPin: unsealedPin,
    recoveryTokenPreview: shouldExposeClaimSecrets ? match.recoveryTokenSigned : null,
    recoveryExpiresAt: match.recoveryExpiresAt,
    recoveryCodeExpired,
    recoveryCodeConsumed: Boolean(match.recoveryUsedAt),
    recoveredAt: match.recoveredAt,
    decisionHistory: isReviewer ? decisionHistory : decisionHistory.map(publicDecision),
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

  private async audit(input: {
    itemId?: string | null;
    matchId?: string | null;
    agentName: string;
    action: string;
    outcome: AgentDecisionRecord['outcome'];
    reasoning: string;
    signals?: Record<string, string | number | boolean | null>;
    actorUserId?: string | null;
  }): Promise<AgentDecisionRecord> {
    const rec: AgentDecisionRecord = {
      id: crypto.randomUUID(),
      itemId: input.itemId ?? null,
      matchId: input.matchId ?? null,
      agentName: input.agentName,
      action: input.action,
      outcome: input.outcome,
      reasoning: input.reasoning,
      signals: input.signals ?? {},
      actorUserId: input.actorUserId ?? null,
      createdAt: new Date().toISOString(),
    };
    await this.repo.recordDecision(rec);
    return rec;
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

  private async runMatchingAndDisambiguationForItem(input: {
    item: ItemRecord;
    imageBase64: { base64: string; mimeType: string } | null;
    ai: AIProvider;
  }): Promise<{ item: ItemRecord; matchesCreated: MatchRecord[] }> {
    let { item } = input;
    const { ai, imageBase64 } = input;
    const current = await this.repo.getItemById(item.id);
    if (current?.status === 'closed' || current?.status === 'recovered') {
      return {item: current, matchesCreated: []};
    }

    const stage2Start = new Date().toISOString();
    const nearbyHits = this.repo.listOpenOppositeItemsNearby
      ? await this.repo.listOpenOppositeItemsNearby(
          item.type,
          item.location.lat,
          item.location.lng,
          MATCH_THRESHOLDS.maxRadiusKm,
        )
      : null;
    const candidates = nearbyHits
      ? nearbyHits.map((entry) => entry.item)
      : await this.repo.listOpenOppositeItems(item.type);
    const candidateById = new Map<string, ItemRecord>();
    const preScoredHits = new Map<string, CandidateSearchHit>();
    const pairwiseCache = new Map<string, PairwiseVisualComparison>();

    for (const candidate of candidates) {
      if (candidate.reporterId === item.reporterId) continue;
      candidateById.set(candidate.id, candidate);

      const lostItem = item.type === 'lost' ? item : candidate;
      const foundItem = item.type === 'found' ? item : candidate;

      const embeddingCosine = cosineSimilarity(item.embedding, candidate.embedding);
      const attrOverlap = computeAttributeOverlapScore(
        item.category,
        candidate.category,
        item.extracted,
        candidate.extracted,
      );
      const wear = computeMicroWearOverlap(
        lostItem.extracted?.microWear,
        foundItem.extracted?.microWear,
      );
      const prelimVisual = normalizeCosineToUnit(embeddingCosine);
      const prelim = computeCompositeScore({
        visualSimilarity: prelimVisual,
        semanticSimilarity: Math.max(prelimVisual, attrOverlap),
        embeddingCosine,
        lostExtracted: lostItem.extracted,
        foundExtracted: foundItem.extracted,
        lostPrivateSerial: {
          value: lostItem.privateSerialNormalized,
          isTailOnly: lostItem.privateSerialIsTailOnly,
        },
        foundPrivateSerial: {
          value: foundItem.privateSerialNormalized,
          isTailOnly: foundItem.privateSerialIsTailOnly,
        },
        lostLocation: lostItem.location,
        foundLocation: foundItem.location,
        lostOccurredAt: lostItem.occurredAt,
        foundOccurredAt: foundItem.occurredAt,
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
        physicalMarkOverlap: wear.overlapScore,
        serialMatchStatus: prelim.serialMatchStatus,
        identityConfidence: prelim.identityConfidence,
        distanceKm: prelim.distanceKm,
        locationScore: prelim.locationScore,
        timeDeltaHours: prelim.timeDeltaHours,
        temporalScore: prelim.temporalScore,
        temporalDirectionValid: prelim.temporalDirectionValid,
        preliminaryScore: prelim.overall,
        hasImage: Boolean(candidate.imageKey),
      });
    }

    let searchToolsExecuted = false;
    const agentResult = await ai.runMatchingDetectiveAgent({
      sourceItem: item,
      toolset: {
        searchDatabaseCandidates: async ({
          maxRadiusKm = MATCH_THRESHOLDS.maxRadiusKm,
          limit = 8,
        }) => {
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

    const stage3End = new Date().toISOString();
    item.workflowTrace = updateTraceStep(item.workflowTrace, 'matching_agent', {
      status: 'completed',
      startedAt: stage2Start,
      completedAt: stage3End,
      toolsInvoked: searchToolsExecuted ? ['search_database_candidates'] : ['vector_index_scan'],
      summary: `Compared ${candidates.length} opposite-type report(s) across visual, semantic, fingerprint, location & time signals.`,
    });

    const stagedCandidates: Array<{
      candidate: ItemRecord;
      hit: CandidateSearchHit;
      lostItem: ItemRecord;
      foundItem: ItemRecord;
      breakdown: ReturnType<typeof computeCompositeScore>;
      assessment: (typeof agentResult.assessments)[number];
      pairwise?: PairwiseVisualComparison;
    }> = [];

    const seenPairKeys = new Set<string>();
    for (const assessment of agentResult.assessments) {
      const candidate = candidateById.get(assessment.candidateItemId);
      const hit = preScoredHits.get(assessment.candidateItemId);
      if (!candidate || !hit) continue;

      const lostItem = item.type === 'lost' ? item : candidate;
      const foundItem = item.type === 'found' ? item : candidate;
      const pairKey = `${lostItem.id}:${foundItem.id}`;
      if (seenPairKeys.has(pairKey)) continue;
      seenPairKeys.add(pairKey);

      const existing = await this.repo.findMatchByItemPair(lostItem.id, foundItem.id);
      if (existing) continue;

      const pairwise = pairwiseCache.get(candidate.id);
      const visualSim = pairwise?.visualSimilarity ?? assessment.visualSimilarity;
      const semanticSim = pairwise?.semanticSimilarity ?? assessment.semanticSimilarity;

      const breakdown = computeCompositeScore({
        visualSimilarity: visualSim,
        semanticSimilarity: semanticSim,
        embeddingCosine: hit.embeddingCosine,
        lostExtracted: lostItem.extracted,
        foundExtracted: foundItem.extracted,
        lostPrivateSerial: {
          value: lostItem.privateSerialNormalized,
          isTailOnly: lostItem.privateSerialIsTailOnly,
        },
        foundPrivateSerial: {
          value: foundItem.privateSerialNormalized,
          isTailOnly: foundItem.privateSerialIsTailOnly,
        },
        lostLocation: lostItem.location,
        foundLocation: foundItem.location,
        lostOccurredAt: lostItem.occurredAt,
        foundOccurredAt: foundItem.occurredAt,
      });

      if (breakdown.serialMatchStatus === 'mismatch_conflict') {
        await this.audit({
          itemId: item.id,
          agentName: '03 — Detective Agent',
          action: 'serial_disambiguation_rejected',
          outcome: 'blocked',
          reasoning:
            'Items share product appearance but have conflicting private serial/unique identifiers. Excluded to prevent wrong-owner handover.',
          signals: {
            candidateItemId: candidate.id,
            productSimilarity: breakdown.productSimilarity,
            identityConfidence: breakdown.identityConfidence,
            serialMatchStatus: breakdown.serialMatchStatus,
          },
          actorUserId: item.reporterId,
        });
        continue;
      }

      if (!isCandidatePlausible(breakdown)) continue;

      stagedCandidates.push({
        candidate,
        hit,
        lostItem,
        foundItem,
        breakdown,
        assessment,
        pairwise,
      });
    }

    const ambiguity = detectCompetingCandidateAmbiguity(
      stagedCandidates.map((sc) => ({
        itemId: sc.candidate.id,
        overallScore: sc.breakdown.overall,
        identityConfidence: sc.breakdown.identityConfidence,
        serialMatchStatus: sc.breakdown.serialMatchStatus,
        brand: sc.candidate.extracted?.brand ?? null,
        primaryColor: sc.candidate.extracted?.primaryColor ?? 'Unknown',
      })),
    );

    const matchesCreated: MatchRecord[] = [];

    for (const sc of stagedCandidates) {
      const foundImage =
        sc.foundItem.id === item.id ? imageBase64 : await this.readImageAsBase64(sc.foundItem);
      const questions = await ai.generateVerificationQuestions({
        lostItem: sc.lostItem,
        foundItem: sc.foundItem,
        foundImage,
      });

      const claimantAttempts = await this.repo.listClaimAttemptsForUser(sc.lostItem.reporterId);
      const fraudProfile = assessUserFraudProfile(claimantAttempts);

      const existingFoundMatches = await this.repo.listMatchesForFoundItem(sc.foundItem.id);
      const activeOtherClaimants = existingFoundMatches.filter(
        (m) =>
          m.lostReporterId !== sc.lostItem.reporterId &&
          m.status !== 'dismissed' &&
          m.status !== 'recovered',
      );
      const conflictDetected = activeOtherClaimants.length > 0;

      const missingDecisiveIdentifiers =
        sc.breakdown.serialMatchStatus === 'not_available' &&
        sc.breakdown.identityConfidence < MATCH_THRESHOLDS.identityDisambiguationMinimum &&
        sc.breakdown.physicalMarkOverlap === 0 &&
        sc.foundItem.confidentialEvidence.trim().length === 0;

      const needsAdditionalEvidence =
        !conflictDetected && (ambiguity.ambiguous || missingDecisiveIdentifiers);

      let initialStatus: MatchRecord['status'] = 'verification_pending';
      let resolutionStatus: MatchRecord['resolutionStatus'] = 'pending';
      let manualReviewReason: string | null = null;
      let additionalEvidencePrompt: string | null = null;

      if (conflictDetected) {
        initialStatus = 'manual_review_required';
        resolutionStatus = 'unresolved_manual_review';
        manualReviewReason = `Multiple claimants (${activeOtherClaimants.length + 1}) matched against found item "${sc.foundItem.title}". Routed to human-in-the-loop admin review.`;
      } else if (fraudProfile.claimRateLimited || fraudProfile.verificationLocked) {
        initialStatus = 'manual_review_required';
        resolutionStatus = 'unresolved_manual_review';
        manualReviewReason = `Automated fraud guard flagged claimant (${fraudProfile.signals.join(' ')}).`;
      } else if (needsAdditionalEvidence) {
        initialStatus = 'additional_evidence_required';
        additionalEvidencePrompt = ambiguity.ambiguous
          ? 'Competing identical-item candidates scored too closely to guess. Provide specific scratch/dent/sticker details or last 4 digits of your serial/unique identifier.'
          : 'Private serial and distinct physical markers are currently insufficient to disambiguate identical models. Please provide additional identifying evidence (serial tail, receipt context, or custom markings).';
      }
      if (needsAdditionalEvidence && !additionalEvidencePrompt) {
        additionalEvidencePrompt = 'Provide additional identifying evidence while a reviewer assesses this case.';
      }

      const matchId = crypto.randomUUID();
      const matchNow = new Date().toISOString();

      const match: MatchRecord = {
        id: matchId,
        lostItemId: sc.lostItem.id,
        foundItemId: sc.foundItem.id,
        lostReporterId: sc.lostItem.reporterId,
        foundReporterId: sc.foundItem.reporterId,
        status: initialStatus,
        scores: sc.breakdown,
        detectiveReasoning: sc.assessment.detectiveReasoning,
        sharedTraits: sc.pairwise?.sharedTraits.length
          ? sc.pairwise.sharedTraits
          : sc.assessment.sharedTraits,
        discrepancies: sc.pairwise?.discrepancies.length
          ? sc.pairwise.discrepancies
          : sc.assessment.discrepancies,
        ambiguityDetected: ambiguity.ambiguous,
        ambiguityReason: ambiguity.reason,
        competingMatchIds: [],
        conflictDetected,
        conflictingMatchIds: activeOtherClaimants.map((m) => m.id),
        fraudRisk: fraudProfile.riskLevel,
        fraudSignals: fraudProfile.signals,
        additionalEvidenceRequested: needsAdditionalEvidence,
        additionalEvidencePrompt,
        additionalEvidenceEntries: [],
        manualReviewReason,
        resolutionStatus,
        verificationQuestions: questions,
        claimantAnswers: [],
        verificationEvaluation: null,
        safeMeetupSuggestion:
          sc.assessment.safeMeetupSuggestion ||
          `Main Security Desk near ${sc.foundItem.location.placeName}`,
        recoveryIssuedToUserId: null,
        recoveryPinHash: null,
        recoveryPinSealed: null,
        recoveryTokenId: null,
        recoveryTokenSigned: null,
        recoveryExpiresAt: null,
        recoveryUsedAt: null,
        pinFailedAttempts: 0,
        recoveredAt: null,
        createdAt: matchNow,
        updatedAt: matchNow,
      };

      await this.repo.createMatch(match);
      matchesCreated.push(match);

      if (conflictDetected) {
        for (const priorMatch of activeOtherClaimants) {
          const updatedPrior: MatchRecord = {
            ...priorMatch,
            conflictDetected: true,
            conflictingMatchIds: Array.from(
              new Set([...priorMatch.conflictingMatchIds, match.id]),
            ),
            status:
              priorMatch.status === 'approved_for_recovery' || priorMatch.status === 'recovered'
                ? priorMatch.status
                : 'manual_review_required',
            resolutionStatus:
              priorMatch.resolutionStatus === 'resolved_approved'
                ? priorMatch.resolutionStatus
                : 'unresolved_manual_review',
            manualReviewReason:
              priorMatch.manualReviewReason ||
              'Conflicting claim detected from another user for the same found item.',
            updatedAt: matchNow,
          };
          await this.repo.updateMatch(updatedPrior);
          await this.audit({
            matchId: priorMatch.id,
            itemId: sc.foundItem.id,
            agentName: '03 — Detective Agent',
            action: 'multi_claimant_conflict_escalated',
            outcome: 'escalated',
            reasoning: `Another claimant (${sc.lostItem.reporterName}) matched the same found item. Escalated to human-in-the-loop manual verification.`,
            signals: { conflictingMatchId: match.id },
          });
        }
      }

      if (sc.candidate.status === 'open') {
        await this.repo.updateItem({
          ...sc.candidate,
          status: conflictDetected ? 'needs_review' : 'matched',
          updatedAt: matchNow,
        });
      }

      await this.audit({
        matchId: match.id,
        itemId: sc.foundItem.id,
        agentName: '03 — Detective Agent',
        action: 'match_disambiguated',
        outcome: conflictDetected
          ? 'escalated'
          : needsAdditionalEvidence
            ? 'flagged'
            : 'completed',
        reasoning: manualReviewReason ?? additionalEvidencePrompt ?? `Product similarity ${Math.round(sc.breakdown.productSimilarity * 100)}%, identity disambiguation ${Math.round(sc.breakdown.identityConfidence * 100)}%. Verification challenge issued.`,
        signals: {
          productSimilarity: sc.breakdown.productSimilarity,
          identityConfidence: sc.breakdown.identityConfidence,
          serialMatchStatus: sc.breakdown.serialMatchStatus,
          ambiguityDetected: ambiguity.ambiguous,
          conflictDetected,
        },
        actorUserId: item.reporterId,
      });

      await Promise.all([
        this.notifyUser({
          userId: sc.lostItem.reporterId,
          matchId: match.id,
          itemId: sc.lostItem.id,
          type: conflictDetected
            ? 'conflict_detected'
            : needsAdditionalEvidence
              ? 'ambiguity_evidence_requested'
              : 'match_detected',
          title: conflictDetected
            ? 'Claim Conflict — Escalated to Human Verification'
            : needsAdditionalEvidence
              ? 'Additional Identifying Evidence Requested'
              : `Potential match found (Product ${Math.round(sc.breakdown.productSimilarity * 100)}%, Identity ${Math.round(sc.breakdown.identityConfidence * 100)}%)`,
          message: conflictDetected
            ? 'Multiple users matched this identical item. A steward will verify ownership manually.'
            : needsAdditionalEvidence
              ? (additionalEvidencePrompt ?? manualReviewReason ?? 'Provide additional ownership evidence.')
              : `Answer ${questions.length} category-specific private ownership verification questions for "${sc.foundItem.title}".`,
        }),
        this.notifyUser({
          userId: sc.foundItem.reporterId,
          matchId: match.id,
          itemId: sc.foundItem.id,
          type: conflictDetected ? 'conflict_detected' : 'verification_requested',
          title: conflictDetected
            ? 'Multiple claimants detected on your found item'
            : 'Match queued for private ownership verification',
          message: conflictDetected
            ? `Multiple lost reports matched "${sc.foundItem.title}". Steward manual review is active before any handover code can be issued.`
            : `Private ownership questions were dispatched to ${sc.lostItem.reporterName} for "${sc.foundItem.title}".`,
        }),
      ]);

      this.events.emit({
        type: 'match.updated',
        matchId: match.id,
        lostReporterId: match.lostReporterId,
        foundReporterId: match.foundReporterId,
      });
    }

    if (ambiguity.ambiguous && matchesCreated.length > 1) {
      const ids = matchesCreated.map((m) => m.id);
      for (const m of matchesCreated) {
        m.competingMatchIds = ids.filter((x) => x !== m.id);
        await this.repo.updateMatch(m);
      }
    }

    const finalTime = new Date().toISOString();
    item = {
      ...item,
      processingStatus: 'ready',
      processingError: null,
      updatedAt: finalTime,
      workflowTrace: updateTraceStep(item.workflowTrace, 'detective_agent', {
        status: 'completed',
        startedAt: stage2Start,
        completedAt: finalTime,
        toolsInvoked: agentResult.toolsInvoked,
        summary:
          matchesCreated.length > 0
            ? `Identified ${matchesCreated.length} match(es); ambiguity=${ambiguity.ambiguous}, conflicts=${matchesCreated.some((m) => m.conflictDetected)}.`
            : 'No compatible candidate crossed identity & spatiotemporal thresholds.',
      }),
    };

    if (matchesCreated.length > 0) {
      item.status = matchesCreated.some((m) => m.conflictDetected)
        ? 'needs_review'
        : 'matched';
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'notification_agent', {
        status: 'completed',
        startedAt: stage3End,
        completedAt: finalTime,
        toolsInvoked: ['notification_dispatch', 'sse_stream'],
        summary: `Alerted claimant(s) and finder across ${matchesCreated.length} match case(s).`,
      });
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'verification_agent', {
        status: 'running',
        startedAt: finalTime,
        summary: 'Private category-specific verification questions generated; awaiting claimant evidence.',
      });
    } else {
      item.workflowTrace = updateTraceStep(item.workflowTrace, 'notification_agent', {
        status: 'skipped',
        completedAt: finalTime,
        summary: 'Monitoring future incoming reports.',
      });
    }

    await this.repo.updateItem(item);
    this.events.emit({
      type: 'item.updated',
      itemId: item.id,
      userId: item.reporterId,
    });

    return { item: (await this.repo.getItemById(item.id)) ?? item, matchesCreated };
  }

  async submitReportAndRunDetective(input: {
    reporter: UserPublic;
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
    privateNotes: string;
    privateSerialNumber?: string;
    serialIsTailOnly?: boolean;
    confidentialEvidence?: string;
    idempotencyKey?: string;
    location: GeoLocation;
    privateLocationDetails?: string;
    occurredAt: string;
    imageUpload: ValidatedImageUpload | null;
  }): Promise<{ item: ItemRecord; matchesCreated: MatchRecord[]; deduplicated?: boolean }> {
    const ai = this.requireAI();

    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      type: input.type, title: input.title, category: input.category, description: input.description,
      privateNotes: input.privateNotes, privateSerialNumber: normalizeSerial(input.privateSerialNumber),
      serialIsTailOnly: Boolean(input.serialIsTailOnly), confidentialEvidence: input.confidentialEvidence ?? '',
      location: { placeName: input.location.placeName, zone: input.location.zone ?? '',
        lat: input.location.lat, lng: input.location.lng, radiusMeters: input.location.radiusMeters ?? 250,
        isPrivateAddress: Boolean(input.location.isPrivateAddress) },
      privateLocationDetails: input.privateLocationDetails ?? '', occurredAt: input.occurredAt,
      imageHash: input.imageUpload ? crypto.createHash('sha256').update(input.imageUpload.buffer).digest('hex') : null,
      imageMimeType: input.imageUpload?.mimeType ?? null,
    })).digest('hex');

    const now = new Date().toISOString();
    const itemId = crypto.randomUUID();
    const privateSerialNorm = normalizeSerial(input.privateSerialNumber);
    const privateSerialIsTailOnly =
      Boolean(input.serialIsTailOnly) ||
      (privateSerialNorm.length > 0 && privateSerialNorm.length <= 5);
    const privateSerialMasked = maskSerial(privateSerialNorm);
    const confidentialEvidence = (input.confidentialEvidence ?? '').trim();

    const imageBase64 = input.imageUpload
      ? {
          base64: input.imageUpload.buffer.toString('base64'),
          mimeType: input.imageUpload.mimeType,
        }
      : null;

    const publicLocation = computePublicApproximateLocation({
      itemId,
      location: input.location,
      secret: this.recoverySecret,
    });

    const initialItem: ItemRecord = {
      id: itemId,
      reporterId: input.reporter.id,
      reporterName: input.reporter.name,
      type: input.type,
      title: input.title,
      category: input.category,
      description: input.description,
      privateNotes: input.privateNotes,
      privateSerialNormalized: privateSerialNorm,
      privateSerialIsTailOnly,
      privateSerialMasked,
      confidentialEvidence,
      idempotencyKey: input.idempotencyKey ?? null,
      processingStatus: 'perception_failed',
      processingError: null,
      location: input.location,
      publicLocation,
      privateLocationDetails: (input.privateLocationDetails ?? '').trim(),
      occurredAt: input.occurredAt,
      createdAt: now,
      updatedAt: now,
      status: 'open',
      imageKey: input.imageUpload ? `${itemId}.${input.imageUpload.extension}` : null,
      imageMimeType: input.imageUpload?.mimeType ?? null,
      extracted: null,
      fingerprint: null,
      embedding: [],
      workflowTrace: createInitialWorkflowTrace(now),
    };

    if (input.imageUpload) {
      await this.media.saveImage(
        initialItem.imageKey!,
        input.imageUpload.buffer,
        input.imageUpload.mimeType,
      );
    }

    try {
      const admission = await this.repo.acceptReportAtomic(initialItem, requestHash);
      if (admission.deduplicated) {
        if (initialItem.imageKey && initialItem.imageKey !== admission.item.imageKey) {
          await this.media.deleteImage(initialItem.imageKey).catch(() => undefined);
        }
        return {item: admission.item, matchesCreated: [], deduplicated: true};
      }
    } catch (err) {
      if (initialItem.imageKey) {
        await this.media.deleteImage(initialItem.imageKey).catch(() => undefined);
      }
      throw err;
    }

    let item: ItemRecord;
    try {
      item = await this.runPerceptionForItem({
        item: initialItem,
        imageBase64,
        ai,
        actorUserId: input.reporter.id,
      });
    } catch (err) {
      const safeErrMsg = redactSensitiveText(
        err instanceof Error ? err.message : 'Perception extraction failed',
      ).slice(0, 300);
      const failedAt = new Date().toISOString();
      const failedItem: ItemRecord = {
        ...initialItem,
        processingStatus: 'perception_failed',
        processingError: safeErrMsg,
        updatedAt: failedAt,
        workflowTrace: updateTraceStep(initialItem.workflowTrace, 'perception_agent', {
          status: 'failed',
          completedAt: failedAt,
          summary: `Perception paused after safe persistence: ${safeErrMsg}`,
        }),
      };
      await this.repo.updateItem(failedItem);
      await this.audit({
        itemId: failedItem.id,
        agentName: '01 — Perception Agent',
        action: 'perception_job_failed_recoverable',
        outcome: 'flagged',
        reasoning: `Report saved safely, perception failed and can be retried: ${safeErrMsg}`,
        actorUserId: input.reporter.id,
      });
      return { item: (await this.repo.getItemById(failedItem.id)) ?? failedItem, matchesCreated: [] };
    }

    // R09: If matching/verification fails after the item is persisted, record failed stage cleanly so user can retry without duplicate report
    try {
      return await this.runMatchingAndDisambiguationForItem({ item, imageBase64, ai });
    } catch (err) {
      const safeErrMsg = redactSensitiveText(
        err instanceof Error ? err.message : 'Matching job failed',
      ).slice(0, 300);
      const failedAt = new Date().toISOString();
      const failedItem: ItemRecord = {
        ...item,
        processingStatus: 'matching_failed',
        processingError: safeErrMsg,
        updatedAt: failedAt,
        workflowTrace: updateTraceStep(item.workflowTrace, 'matching_agent', {
          status: 'failed',
          completedAt: failedAt,
          summary: `Matching paused after persistence: ${safeErrMsg}`,
        }),
      };
      await this.repo.updateItem(failedItem);
      await this.audit({
        itemId: failedItem.id,
        agentName: '02 — Matching Agent',
        action: 'matching_job_failed_recoverable',
        outcome: 'flagged',
        reasoning: `Report saved safely, matching failed and can be retried: ${safeErrMsg}`,
        actorUserId: input.reporter.id,
      });
      return { item: (await this.repo.getItemById(failedItem.id)) ?? failedItem, matchesCreated: [] };
    }
  }

  private async runPerceptionForItem(params: {
    item: ItemRecord;
    imageBase64: { base64: string; mimeType: string } | null;
    ai: AIProvider;
    actorUserId: string;
  }): Promise<ItemRecord> {
    const { item, imageBase64, ai, actorUserId } = params;
    const stage1Start = new Date().toISOString();
    const [extracted, embedding] = await Promise.all([
      ai.extractCharacteristics({
        type: item.type,
        title: item.title,
        category: item.category,
        description: item.description,
        privateNotes: item.privateNotes,
        confidentialEvidence: item.confidentialEvidence,
        image: imageBase64,
      }),
      ai.embedItem({
        textSummary: `${item.type} ${item.category} ${item.title}. ${item.description}`,
        image: imageBase64,
      }),
    ]);

    const stage1End = new Date().toISOString();
    const fingerprint = buildDigitalFingerprint({
      category: item.category,
      title: item.title,
      extracted,
      privateSerialNumber: item.privateSerialNormalized,
      confidentialEvidence: item.confidentialEvidence,
      embeddingDimensions: embedding.length,
      generatedAt: stage1End,
    });

    const trace = updateTraceStep(item.workflowTrace, 'perception_agent', {
      status: 'completed',
      startedAt: stage1Start,
      completedAt: stage1End,
      toolsInvoked: [ai.modelName, ai.embeddingModelName],
      summary: `Fingerprint ${fingerprint.fingerprintId}: ${extracted.primaryColor} ${extracted.normalizedTitle} (${extracted.microWear.wearSummary}).`,
    });

    const readyItem: ItemRecord = {
      ...item,
      processingStatus: 'ready',
      processingError: null,
      extracted,
      fingerprint,
      embedding,
      workflowTrace: trace,
      updatedAt: stage1End,
    };
    await this.repo.updateItem(readyItem);

    await this.audit({
      itemId: readyItem.id,
      agentName: '01 — Perception Agent',
      action: 'digital_fingerprint_extracted',
      outcome: 'completed',
      reasoning: `Built Digital Item Fingerprint ${fingerprint.fingerprintId} with ${embedding.length}-D embedding and micro-wear markings.`,
      signals: {
        hasImage: Boolean(imageBase64),
        hasPrivateSerial: Boolean(item.privateSerialNormalized),
        hasConfidentialEvidence: Boolean(item.confidentialEvidence),
        scratchesCount: extracted.microWear.scratches.length,
        dentsCount: extracted.microWear.dents.length,
        stickersCount: extracted.microWear.stickers.length,
      },
      actorUserId,
    });

    return (await this.repo.getItemById(readyItem.id)) ?? readyItem;
  }

  async retryItemDetective(
    itemId: string,
    user: UserPublic,
  ): Promise<{ item: ItemRecord; matchesCreated: MatchRecord[] }> {
    const ai = this.requireAI();
    const existing = await this.repo.getItemById(itemId);
    if (!existing) throw new DomainError('Item report not found.', 404);
    if (existing.reporterId !== user.id && user.role !== 'steward') {
      throw new DomainError('Only the reporter or a steward can retry matching.', 403);
    }
    if (existing.status === 'closed' || existing.status === 'recovered') {
      throw new DomainError('Closed or recovered reports cannot be retried.', 409);
    }
    const imageBase64 = await this.readImageAsBase64(existing);
    let item = existing;
    if (!item.extracted || item.embedding.length === 0 || item.processingStatus === 'perception_failed') {
      try {
        item = await this.runPerceptionForItem({
          item: existing,
          imageBase64,
          ai,
          actorUserId: user.id,
        });
      } catch (err) {
        const safeErrMsg = redactSensitiveText(
          err instanceof Error ? err.message : 'Perception extraction failed',
        ).slice(0, 300);
        const failedAt = new Date().toISOString();
        const failedItem: ItemRecord = {
          ...existing,
          processingStatus: 'perception_failed',
          processingError: safeErrMsg,
          updatedAt: failedAt,
        };
        await this.repo.updateItem(failedItem);
        return { item: (await this.repo.getItemById(failedItem.id)) ?? failedItem, matchesCreated: [] };
      }
    }

    try {
      return await this.runMatchingAndDisambiguationForItem({ item, imageBase64, ai });
    } catch (err) {
      const safeErrMsg = redactSensitiveText(
        err instanceof Error ? err.message : 'Matching job failed',
      ).slice(0, 300);
      const failedAt = new Date().toISOString();
      const failedItem: ItemRecord = {
        ...item,
        processingStatus: 'matching_failed',
        processingError: safeErrMsg,
        updatedAt: failedAt,
        workflowTrace: updateTraceStep(item.workflowTrace, 'matching_agent', {
          status: 'failed',
          completedAt: failedAt,
          summary: `Matching retry paused: ${safeErrMsg}`,
        }),
      };
      await this.repo.updateItem(failedItem);
      return { item: (await this.repo.getItemById(failedItem.id)) ?? failedItem, matchesCreated: [] };
    }
  }

  async submitDirectClaimOnFoundItem(
    foundItemId: string,
    claimantUser: UserPublic,
    input: {
      description: string;
      privateSerialNumber?: string;
      serialIsTailOnly?: boolean;
      privateNotes?: string;
      placeName?: string;
      occurredAt?: string;
    },
  ): Promise<MatchRecord> {
    const ai = this.requireAI();
    const foundItem = await this.repo.getItemById(foundItemId);
    if (!foundItem || foundItem.type !== 'found') {
      throw new DomainError('Found item not found.', 404);
    }
    if (foundItem.reporterId === claimantUser.id) {
      throw new DomainError('You cannot file a claim against your own found report.', 400);
    }
    if (foundItem.status === 'recovered' || foundItem.status === 'closed') {
      throw new DomainError('This found item is already closed or recovered.', 409);
    }

    // Check duplicate claim BEFORE recording claim velocity attempt (R11)
    const existingOnFound = await this.repo.listMatchesForFoundItem(foundItem.id);
    const existingBySameUser = existingOnFound.find(
      (m) => m.lostReporterId === claimantUser.id && m.status !== 'dismissed',
    );
    if (existingBySameUser) {
      throw new DomainError('You already have an active claim/match on this found item.', 409);
    }

    const userAttempts = await this.repo.listClaimAttemptsForUser(claimantUser.id);
    const fraudProfile = assessUserFraudProfile(userAttempts);
    if (fraudProfile.claimRateLimited) {
      await this.audit({
        itemId: foundItem.id,
        agentName: '05 — Verification Agent',
        action: 'repeated_claim_rate_limited',
        outcome: 'blocked',
        reasoning: `Blocked direct claim from ${claimantUser.name}: ${fraudProfile.signals.join(' ')}`,
        signals: {
          recentClaims24h: fraudProfile.recentClaims24h,
        },
        actorUserId: claimantUser.id,
      });
      throw new DomainError(
        `Claim rate limit exceeded: ${fraudProfile.signals[0] || 'Too many claims in 24h.'}`,
        429,
      );
    }

    const now = new Date().toISOString();
    const claimSerialNorm = normalizeSerial(input.privateSerialNumber);
    const claimSerialIsTailOnly =
      Boolean(input.serialIsTailOnly) ||
      (claimSerialNorm.length > 0 && claimSerialNorm.length <= 5);

    const claimItemId = crypto.randomUUID();
    const occurredAt =
      input.occurredAt && !Number.isNaN(new Date(input.occurredAt).getTime())
        ? new Date(input.occurredAt).toISOString()
        : new Date(new Date(foundItem.occurredAt).getTime() - 60 * 60 * 1000).toISOString();

    const [extracted, embedding] = await Promise.all([
      ai.extractCharacteristics({
        type: 'lost',
        title: `Claim: ${foundItem.title}`,
        category: foundItem.category,
        description: input.description,
        privateNotes: input.privateNotes,
      }),
      ai.embedItem({
        textSummary: `lost ${foundItem.category} ${foundItem.title}. ${input.description}`,
      }),
    ]);

    const claimFingerprint = buildDigitalFingerprint({
      category: foundItem.category,
      title: `Claim: ${foundItem.title}`,
      extracted,
      privateSerialNumber: claimSerialNorm,
      confidentialEvidence: '',
      embeddingDimensions: embedding.length,
      generatedAt: now,
    });

    const lostClaimItem: ItemRecord = {
      id: claimItemId,
      reporterId: claimantUser.id,
      reporterName: claimantUser.name,
      type: 'lost',
      title: `Ownership Claim — ${foundItem.title}`,
      category: foundItem.category,
      description: input.description,
      privateNotes: input.privateNotes ?? '',
      privateSerialNormalized: claimSerialNorm,
      privateSerialIsTailOnly: claimSerialIsTailOnly,
      privateSerialMasked: maskSerial(claimSerialNorm),
      confidentialEvidence: '',
      idempotencyKey: null,
      processingStatus: 'ready',
      processingError: null,
      location: {
        ...(foundItem.publicLocation ?? computePublicApproximateLocation({
          itemId: foundItem.id, location: foundItem.location, secret: this.recoverySecret,
        })),
        placeName: input.placeName || (foundItem.publicLocation ?? computePublicApproximateLocation({
          itemId: foundItem.id, location: foundItem.location, secret: this.recoverySecret,
        })).placeName,
      },
      occurredAt,
      createdAt: now,
      updatedAt: now,
      status: 'matched',
      imageKey: null,
      imageMimeType: null,
      extracted,
      fingerprint: claimFingerprint,
      embedding,
      workflowTrace: createInitialWorkflowTrace(now),
    };

    const cosine = cosineSimilarity(lostClaimItem.embedding, foundItem.embedding);
    const pairwise = await ai.compareItemPair({
      sourceItem: lostClaimItem,
      candidateItem: foundItem,
      candidateImage: await this.readImageAsBase64(foundItem),
    });

    const breakdown = computeCompositeScore({
      visualSimilarity: pairwise.visualSimilarity,
      semanticSimilarity: pairwise.semanticSimilarity,
      embeddingCosine: cosine,
      lostExtracted: lostClaimItem.extracted,
      foundExtracted: foundItem.extracted,
      lostPrivateSerial: {
        value: lostClaimItem.privateSerialNormalized,
        isTailOnly: lostClaimItem.privateSerialIsTailOnly,
      },
      foundPrivateSerial: {
        value: foundItem.privateSerialNormalized,
        isTailOnly: foundItem.privateSerialIsTailOnly,
      },
      lostLocation: lostClaimItem.location,
      foundLocation: foundItem.location,
      lostOccurredAt: lostClaimItem.occurredAt,
      foundOccurredAt: foundItem.occurredAt,
    });

    const claimAttempt = { id: crypto.randomUUID(), userId: claimantUser.id,
      matchId: null, action: 'claim_created' as const, createdAt: now };

    if (breakdown.serialMatchStatus === 'mismatch_conflict') {
      await this.repo.commitDirectClaimAtomic({foundItemId, attempt: claimAttempt, item: null, match: null});
      await this.repo.recordClaimAttempt({
        id: crypto.randomUUID(),
        userId: claimantUser.id,
        matchId: null,
        action: 'verification_failed',
        createdAt: now,
      });
      await this.audit({
        itemId: foundItem.id,
        agentName: '03 — Detective Agent',
        action: 'direct_claim_serial_mismatch',
        outcome: 'blocked',
        reasoning: 'Claimant supplied a private serial number that conflicts with the found item serial.',
        signals: { claimantUserId: claimantUser.id, serialMatchStatus: 'mismatch_conflict' },
        actorUserId: claimantUser.id,
      });
      throw new DomainError(
        'Claim rejected: private serial / unique identifier conflicts with the found item on record.',
        403,
      );
    }

    const activeOthers = existingOnFound.filter(
      (m) =>
        m.lostReporterId !== claimantUser.id &&
        m.status !== 'dismissed' &&
        m.status !== 'recovered',
    );
    const conflictDetected = activeOthers.length > 0;
    const questions = await ai.generateVerificationQuestions({
      lostItem: lostClaimItem,
      foundItem,
      foundImage: await this.readImageAsBase64(foundItem),
    });

    const match: MatchRecord = {
      id: crypto.randomUUID(),
      lostItemId: lostClaimItem.id,
      foundItemId: foundItem.id,
      lostReporterId: claimantUser.id,
      foundReporterId: foundItem.reporterId,
      status: conflictDetected ? 'manual_review_required' : 'verification_pending',
      scores: breakdown,
      detectiveReasoning: pairwise.verdictSummary,
      sharedTraits: pairwise.sharedTraits,
      discrepancies: pairwise.discrepancies,
      ambiguityDetected: false,
      ambiguityReason: null,
      competingMatchIds: [],
      conflictDetected,
      conflictingMatchIds: activeOthers.map((m) => m.id),
      fraudRisk: fraudProfile.riskLevel,
      fraudSignals: fraudProfile.signals,
      additionalEvidenceRequested: false,
      additionalEvidencePrompt: null,
      additionalEvidenceEntries: [],
      manualReviewReason: conflictDetected
        ? `Multiple claimant conflict: ${activeOthers.length + 1} users claim found item "${foundItem.title}".`
        : null,
      resolutionStatus: conflictDetected ? 'unresolved_manual_review' : 'pending',
      verificationQuestions: questions,
      claimantAnswers: [],
      verificationEvaluation: null,
      safeMeetupSuggestion: `Security Desk near ${foundItem.location.placeName}`,
      recoveryIssuedToUserId: null,
      recoveryPinHash: null,
      recoveryPinSealed: null,
      recoveryTokenId: null,
      recoveryTokenSigned: null,
      recoveryExpiresAt: null,
      recoveryUsedAt: null,
      pinFailedAttempts: 0,
      recoveredAt: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.repo.commitDirectClaimAtomic({
      foundItemId, attempt: {...claimAttempt, matchId: match.id}, item: lostClaimItem, match,
    });
    const committedConflict = match.conflictDetected;

    await this.audit({
      matchId: match.id,
      itemId: foundItem.id,
      agentName: '03 — Detective Agent',
      action: committedConflict ? 'direct_claim_conflict_escalated' : 'direct_claim_initiated',
      outcome: committedConflict ? 'escalated' : 'completed',
      reasoning: conflictDetected
        ? match.manualReviewReason!
        : 'Direct ownership claim initiated; category-specific verification questions issued.',
      signals: {
        claimantUserId: claimantUser.id,
        conflictDetected: committedConflict,
        identityConfidence: breakdown.identityConfidence,
      },
      actorUserId: claimantUser.id,
    });

    await this.notifyUser({
      userId: foundItem.reporterId,
      matchId: match.id,
      itemId: foundItem.id,
      type: committedConflict ? 'conflict_detected' : 'verification_requested',
      title: conflictDetected
        ? 'Conflicting ownership claims detected'
        : 'New ownership claim on your found item',
      message: conflictDetected
        ? `${claimantUser.name} also claimed "${foundItem.title}". Routed to human-in-the-loop manual verification.`
        : `${claimantUser.name} filed a claim for "${foundItem.title}" and received private verification questions.`,
    });

    this.events.emit({
      type: 'match.updated',
      matchId: match.id,
      lostReporterId: match.lostReporterId,
      foundReporterId: match.foundReporterId,
    });

    return match;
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
        'Only the lost-item claimant can submit ownership verification answers.',
        403,
      );
    }

    if (
      match.status === 'recovered' ||
      match.status === 'dismissed' ||
      match.status === 'approved_for_recovery'
    ) {
      throw new DomainError(
        `Match is already in "${match.status}" state and cannot accept new verification answers.`,
        409,
      );
    }

    // R19: Validate complete, unique question ID coverage on server
    const expectedIds = new Set(match.verificationQuestions.map((q) => q.id));
    const seenAnswerIds = new Set<string>();
    for (const ans of answers) {
      if (!expectedIds.has(ans.questionId)) {
        throw new DomainError(`Unknown verification questionId "${ans.questionId}".`, 400);
      }
      if (seenAnswerIds.has(ans.questionId)) {
        throw new DomainError(`Duplicate answer for questionId "${ans.questionId}".`, 400);
      }
      seenAnswerIds.add(ans.questionId);
    }
    if (seenAnswerIds.size !== expectedIds.size) {
      throw new DomainError(
        `All ${expectedIds.size} verification questions must be answered.`,
        400,
      );
    }

    // R11: Enforce verification lockout ONLY on failed-verification counters, NOT unrelated claim velocity
    const attempts = await this.repo.listClaimAttemptsForUser(match.lostReporterId);
    const fraudBefore = assessUserFraudProfile(attempts, match.id);
    if (fraudBefore.verificationLocked) {
      const escalated: MatchRecord = {
        ...match,
        status: 'manual_review_required',
        resolutionStatus: 'unresolved_manual_review',
        fraudRisk: 'high',
        fraudSignals: fraudBefore.signals,
        manualReviewReason: `Repeated failed verification threshold exceeded: ${fraudBefore.signals.join(' ')}`,
        updatedAt: new Date().toISOString(),
      };
      await this.repo.updateMatch(escalated);
      await this.audit({
        matchId: match.id,
        agentName: '05 — Verification Agent',
        action: 'verification_attempt_rate_limited',
        outcome: 'blocked',
        reasoning: escalated.manualReviewReason!,
        signals: { fraudRisk: 'high', recentFailed24h: fraudBefore.recentFailedVerifications24h },
        actorUserId: claimantUser.id,
      });
      throw new DomainError(
        'Verification retry limit exceeded due to repeated failed attempts. Case routed to human-in-the-loop manual review.',
        429,
      );
    }

    const [lostItem, foundItem] = await Promise.all([
      this.repo.getItemById(match.lostItemId),
      this.repo.getItemById(match.foundItemId),
    ]);
    if (!lostItem || !foundItem) {
      throw new DomainError('Associated items could not be loaded.', 404);
    }

    const rawEvaluation = await ai.evaluateVerificationAnswers({
      lostItem,
      foundItem,
      questions: match.verificationQuestions,
      answers,
      additionalEvidence: match.additionalEvidenceEntries,
    });

    // R19: Derive final pass deterministically on server — never trust contradictory AI `passed: true`
    const hasConfidentialGroundTruth =
      foundItem.confidentialEvidence.trim().length > 0 ||
      foundItem.privateNotes.trim().length > 0 ||
      foundItem.privateSerialNormalized.length > 0 ||
      (foundItem.extracted?.privateProofCues?.length ?? 0) > 0;

    const perQMap = new Map(
      rawEvaluation.perQuestionResults.map((r) => [r.questionId, r]),
    );
    const allQuestionsScored = Array.from(expectedIds).every((qid) => perQMap.has(qid));
    const avgPerQuestion =
      allQuestionsScored && rawEvaluation.perQuestionResults.length > 0
        ? rawEvaluation.perQuestionResults.reduce((acc, r) => acc + r.score, 0) /
          rawEvaluation.perQuestionResults.length
        : rawEvaluation.overallScore;

    const boundedScore = Number(
      Math.min(
        1,
        Math.max(0, Math.min(rawEvaluation.overallScore, avgPerQuestion)),
      ).toFixed(4),
    );

    const serverInsufficientEvidence =
      rawEvaluation.insufficientEvidence ||
      !hasConfidentialGroundTruth ||
      !allQuestionsScored ||
      (boundedScore >= MATCH_THRESHOLDS.insufficientEvidenceFloor &&
        boundedScore < MATCH_THRESHOLDS.verificationPassScore);

    const serverPassed =
      hasConfidentialGroundTruth &&
      allQuestionsScored &&
      !serverInsufficientEvidence &&
      boundedScore >= MATCH_THRESHOLDS.verificationPassScore &&
      match.scores.serialMatchStatus !== 'mismatch_conflict';

    const evaluation = {
      ...rawEvaluation,
      overallScore: boundedScore,
      modelRecommendedPassed: rawEvaluation.passed,
      passed: serverPassed,
      insufficientEvidence: serverInsufficientEvidence,
    };

    const now = new Date().toISOString();
    await this.repo.recordClaimAttempt({
      id: crypto.randomUUID(),
      userId: match.lostReporterId,
      matchId: match.id,
      action: evaluation.passed ? 'verification_passed' : 'verification_failed',
      createdAt: now,
    });

    const attemptsAfter = await this.repo.listClaimAttemptsForUser(match.lostReporterId);
    const fraudAfter = assessUserFraudProfile(attemptsAfter, match.id);

    let nextStatus: MatchRecord['status'];
    let resolutionStatus = match.resolutionStatus;
    let manualReviewReason = match.manualReviewReason;

    if (match.conflictDetected || fraudAfter.verificationLocked) {
      nextStatus = 'manual_review_required';
      resolutionStatus = 'unresolved_manual_review';
      manualReviewReason = match.conflictDetected
        ? match.manualReviewReason || 'Conflicting claimants require manual review.'
        : `Repeated failed verification attempts flagged fraud risk (${fraudAfter.signals.join(' ')}).`;
    } else if (serverInsufficientEvidence) {
      nextStatus = 'manual_review_required';
      resolutionStatus = 'unresolved_manual_review';
      manualReviewReason =
        'Evidence is insufficient or inconclusive to verify ownership confidently. Marked unresolved and routed to human manual review.';
    } else if (evaluation.passed) {
      nextStatus = 'verification_passed';
    } else {
      nextStatus = 'verification_failed';
    }

    const updated: MatchRecord = {
      ...match,
      claimantAnswers: answers,
      verificationEvaluation: evaluation,
      fraudRisk: fraudAfter.riskLevel,
      fraudSignals: fraudAfter.signals,
      status: nextStatus,
      resolutionStatus,
      manualReviewReason,
      updatedAt: now,
    };
    await this.repo.updateMatch(updated);

    await this.audit({
      matchId: updated.id,
      itemId: foundItem.id,
      agentName: '05 — Verification Agent',
      action: 'ownership_answers_evaluated',
      outcome:
        nextStatus === 'manual_review_required'
          ? 'escalated'
          : evaluation.passed
            ? 'completed'
            : 'flagged',
      reasoning: evaluation.summaryRationale,
      signals: {
        overallScore: evaluation.overallScore,
        passed: evaluation.passed,
        insufficientEvidence: serverInsufficientEvidence,
        fraudRisk: fraudAfter.riskLevel,
        nextStatus,
      },
      actorUserId: claimantUser.id,
    });

    await Promise.all([
      this.notifyUser({
        userId: match.foundReporterId,
        matchId: match.id,
        itemId: match.foundItemId,
        type:
          nextStatus === 'manual_review_required'
            ? 'manual_review_routed'
            : 'verification_scored',
        title:
          nextStatus === 'manual_review_required'
            ? 'Case marked unresolved — Manual Review Required'
            : evaluation.passed
              ? `Ownership verification passed (${Math.round(evaluation.overallScore * 100)}%) — Human approval needed`
              : `Verification answers failed (${Math.round(evaluation.overallScore * 100)}%)`,
        message:
          nextStatus === 'manual_review_required'
            ? manualReviewReason || 'Insufficient evidence or conflict detected.'
            : evaluation.passed
              ? `Claimant passed private questions for "${foundItem.title}". Review and explicitly approve before a single-use handover code is issued.`
              : `Claimant answers failed confidential verification for "${foundItem.title}".`,
      }),
      this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type:
          nextStatus === 'manual_review_required'
            ? 'manual_review_routed'
            : 'verification_scored',
        title:
          nextStatus === 'manual_review_required'
            ? 'Claim marked unresolved — Routed to Manual Review'
            : evaluation.passed
              ? 'Ownership verification passed — Awaiting human approval'
              : `Verification failed (${Math.round(evaluation.overallScore * 100)}%)`,
        message:
          nextStatus === 'manual_review_required'
            ? 'Evidence is currently insufficient or contested. Submit additional identifying evidence while a steward reviews.'
            : evaluation.passed
              ? 'AI verification never auto-approves recovery; waiting for finder/steward human sign-off to issue your single-use handover code.'
              : `Your answers did not match confidential finder evidence (${Math.round(evaluation.overallScore * 100)}%).`,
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

  async submitAdditionalEvidence(
    matchId: string,
    claimantUser: UserPublic,
    input: { evidenceText: string; serialLast4?: string },
  ): Promise<MatchRecord> {
    const match = await this.repo.getMatchById(matchId);
    if (!match) throw new DomainError('Match case not found.', 404);
    if (match.lostReporterId !== claimantUser.id && claimantUser.role !== 'steward') {
      throw new DomainError('Only the claimant can submit additional evidence.', 403);
    }
    if (match.status === 'recovered' || match.status === 'dismissed') {
      throw new DomainError('Cannot add evidence to a closed match.', 409);
    }

    const [lostItem, foundItem] = await Promise.all([
      this.repo.getItemById(match.lostItemId),
      this.repo.getItemById(match.foundItemId),
    ]);
    if (!lostItem || !foundItem) throw new DomainError('Match items missing.', 404);

    const now = new Date().toISOString();
    const cleanedSerial = normalizeSerial(input.serialLast4);
    const isTailOnly = cleanedSerial.length > 0 && cleanedSerial.length <= 5;

    // R17: Store raw private evidence internally for AI Judge & authorized reviewers; expose masked representation in public field
    const entry: AdditionalEvidenceEntryInternal = {
      id: crypto.randomUUID(),
      submittedByUserId: claimantUser.id,
      submittedByName: claimantUser.name,
      promptAsked:
        match.additionalEvidencePrompt || 'Additional ownership disambiguation evidence',
      evidenceText: input.evidenceText.trim(),
      serialLast4Private: cleanedSerial || null,
      serialLast4: cleanedSerial ? maskSerial(cleanedSerial) : null,
      submittedAt: now,
    };

    let updatedScores = match.scores;
    let nextStatus: MatchRecord['status'] =
      match.status === 'additional_evidence_required'
        ? 'verification_pending'
        : match.status;
    let manualReviewReason = match.manualReviewReason;
    let resolutionStatus = match.resolutionStatus;

    if (cleanedSerial && foundItem.privateSerialNormalized) {
      const serialCheck = comparePrivateSerials(
        { value: cleanedSerial, isTailOnly },
        {
          value: foundItem.privateSerialNormalized,
          isTailOnly: foundItem.privateSerialIsTailOnly,
        },
      );
      updatedScores = computeCompositeScore({
        visualSimilarity: match.scores.visualSimilarity,
        semanticSimilarity: match.scores.semanticSimilarity,
        embeddingCosine: match.scores.embeddingCosine,
        lostExtracted: lostItem.extracted,
        foundExtracted: foundItem.extracted,
        lostPrivateSerial: { value: cleanedSerial, isTailOnly },
        foundPrivateSerial: {
          value: foundItem.privateSerialNormalized,
          isTailOnly: foundItem.privateSerialIsTailOnly,
        },
        lostLocation: lostItem.location,
        foundLocation: foundItem.location,
        lostOccurredAt: lostItem.occurredAt,
        foundOccurredAt: foundItem.occurredAt,
      });

      if (serialCheck === 'mismatch_conflict') {
        nextStatus = 'verification_failed';
        resolutionStatus = 'resolved_rejected';
        manualReviewReason = 'Additional serial evidence conflicts with found item serial number.';
      }
    }

    if (match.conflictDetected && nextStatus !== 'verification_failed') {
      nextStatus = 'manual_review_required';
      resolutionStatus = 'unresolved_manual_review';
    }

    const updated: MatchRecord = {
      ...match,
      scores: updatedScores,
      status: nextStatus,
      resolutionStatus,
      manualReviewReason,
      additionalEvidenceRequested: false,
      additionalEvidenceEntries: [...match.additionalEvidenceEntries, entry],
      updatedAt: now,
    };
    await this.repo.updateMatch(updated);

    await this.audit({
      matchId: updated.id,
      itemId: foundItem.id,
      agentName: '05 — Verification Agent',
      action: 'additional_evidence_recorded',
      outcome: nextStatus === 'verification_failed' ? 'blocked' : 'completed',
      reasoning:
        nextStatus === 'verification_failed'
          ? 'Additional serial evidence conflicted with private serial on found item.'
          : 'Claimant submitted additional disambiguation evidence.',
      signals: {
        serialMatchStatus: updatedScores.serialMatchStatus,
        identityConfidence: updatedScores.identityConfidence,
      },
      actorUserId: claimantUser.id,
    });

    await this.notifyUser({
      userId: match.foundReporterId,
      matchId: match.id,
      itemId: match.foundItemId,
      type: 'verification_scored',
      title: 'Claimant submitted additional ownership evidence',
      message: `New evidence was added for "${foundItem.title}". Review verification details before deciding.`,
    });

    this.events.emit({
      type: 'match.updated',
      matchId: updated.id,
      lostReporterId: updated.lostReporterId,
      foundReporterId: updated.foundReporterId,
    });

    return updated;
  }

  private async issueSingleUseHandoverCodeAtomic(params: {
    match: MatchRecord;
    reviewer: UserPublic;
    renewOnly: boolean;
    safeMeetupSuggestion?: string;
    privateRecoveryLocation?: RecoveryLocation | null;
    manualReviewReason?: string | null;
  }): Promise<MatchRecord> {
    const now = new Date();
    const nowIso = now.toISOString();
    const pin = generateRecoveryPin();
    const tokenId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 48).toISOString();
    const pinHash = hashRecoveryPin(pin, params.match.id, this.recoverySecret);
    const pinSealed = sealSecretText(pin, this.recoverySecret);
    const signedToken = signHandoffToken(
      {
        matchId: params.match.id,
        claimantUserId: params.match.lostReporterId,
        tokenId,
        expiresAt,
      },
      this.recoverySecret,
    );

    const outcome = await this.repo.approveRecoveryAtomic({
      matchId: params.match.id,
      reviewerId: params.reviewer.id,
      reviewerName: params.reviewer.name,
      isSteward: params.reviewer.role === 'steward',
      renewOnly: params.renewOnly,
      manualReviewReason: params.manualReviewReason,
      safeMeetupSuggestion: params.safeMeetupSuggestion,
      privateRecoveryLocation: params.privateRecoveryLocation,
      recoveryPinHash: pinHash,
      recoveryPinSealed: pinSealed,
      recoveryTokenId: tokenId,
      recoveryTokenSigned: signedToken,
      recoveryExpiresAt: expiresAt,
      nowIso,
    });

    if (!outcome.ok) {
      throw new DomainError(outcome.error, outcome.statusCode);
    }

    for (const sib of outcome.dismissedSiblings) {
      await this.notifyUser({
        userId: sib.lostReporterId,
        matchId: sib.id,
        itemId: sib.lostItemId,
        type: 'conflict_detected',
        title: 'Competing claim resolved for another owner',
        message: `Review by ${params.reviewer.name} approved another verified claimant.`,
      });
    }

    await this.audit({
      matchId: outcome.match.id,
      itemId: outcome.match.foundItemId,
      agentName: '06 — Recovery Agent',
      action: params.renewOnly
        ? 'single_use_handover_code_renewed'
        : 'single_use_handover_code_issued',
      outcome: 'approved',
      reasoning: params.manualReviewReason
        ? `${params.reviewer.name}: ${params.manualReviewReason}`
        : `Human reviewer (${params.reviewer.name}) ${params.renewOnly ? 'renewed' : 'issued'} single-use 6-digit handover code.`,
      signals: {
        reviewerRole: params.reviewer.role,
        expiresAt,
        dismissedCompetitors: outcome.dismissedSiblings.length,
      },
      actorUserId: params.reviewer.id,
    });

    await this.notifyUser({
      userId: outcome.match.lostReporterId,
      matchId: outcome.match.id,
      itemId: outcome.match.lostItemId,
      type: 'recovery_approved',
      title: params.renewOnly
        ? 'Single-use handover code renewed'
        : 'Ownership approved — Single-use handover code ready',
      message: 'Open your Match Case to view your single-use handover code and approved recovery location.',
    });

    this.events.emit({
      type: 'match.updated',
      matchId: outcome.match.id,
      lostReporterId: outcome.match.lostReporterId,
      foundReporterId: outcome.match.foundReporterId,
    });

    return outcome.match;
  }

  async reviewAndApproveRecovery(
    matchId: string,
    reviewer: UserPublic,
    input: {
      approve: boolean;
      safeMeetupSuggestion?: string;
      privateRecoveryLocation?: RecoveryLocation;
      reviewerNotes?: string;
      requestMoreEvidencePrompt?: string;
    },
  ): Promise<MatchRecord> {
    const match = await this.repo.getMatchById(matchId);
    if (!match) {
      throw new DomainError('Match case not found.', 404);
    }

    if (match.foundReporterId !== reviewer.id && reviewer.role !== 'steward') {
      throw new DomainError(
        'Only the finder or an authorized human steward/admin can review recovery.',
        403,
      );
    }

    if (match.status === 'recovered' || match.recoveryUsedAt) {
      throw new DomainError('This item has already been recovered.', 409);
    }

    const nowIso = new Date().toISOString();

    if (input.requestMoreEvidencePrompt) {
      const requested: MatchRecord = {
        ...match,
        status: 'additional_evidence_required',
        additionalEvidenceRequested: true,
        additionalEvidencePrompt: input.requestMoreEvidencePrompt,
        updatedAt: nowIso,
      };
      await this.repo.updateMatch(requested);
      await this.audit({
        matchId: requested.id,
        agentName: '06 — Recovery Agent',
        action: 'reviewer_requested_additional_evidence',
        outcome: 'flagged',
        reasoning: input.reviewerNotes
          ? `${input.requestMoreEvidencePrompt} (Note: ${input.reviewerNotes})`
          : input.requestMoreEvidencePrompt,
        actorUserId: reviewer.id,
      });
      await this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type: 'ambiguity_evidence_requested',
        title: 'Reviewer requested additional ownership evidence',
        message: input.requestMoreEvidencePrompt,
      });
      return requested;
    }

    if (!input.approve) {
      const dismissed: MatchRecord = {
        ...match,
        status: 'dismissed',
        resolutionStatus: 'resolved_rejected',
        manualReviewReason: input.reviewerNotes ?? match.manualReviewReason,
        updatedAt: nowIso,
      };
      await this.repo.updateMatch(dismissed);
      await this.audit({
        matchId: dismissed.id,
        agentName: '06 — Recovery Agent',
        action: 'ownership_rejected',
        outcome: 'rejected',
        reasoning: input.reviewerNotes || 'Finder/steward rejected ownership claim.',
        actorUserId: reviewer.id,
      });
      await this.notifyUser({
        userId: match.lostReporterId,
        matchId: match.id,
        itemId: match.lostItemId,
        type: 'verification_scored',
        title: 'Match dismissed after ownership review',
        message: 'The reviewer determined this match does not belong to your lost item.',
      });
      this.events.emit({
        type: 'match.updated',
        matchId: dismissed.id,
        lostReporterId: dismissed.lostReporterId,
        foundReporterId: dismissed.foundReporterId,
      });
      return dismissed;
    }

    return this.issueSingleUseHandoverCodeAtomic({
      match,
      reviewer,
      renewOnly: false,
      safeMeetupSuggestion:
        input.safeMeetupSuggestion ?? input.privateRecoveryLocation?.placeName,
      privateRecoveryLocation: input.privateRecoveryLocation ?? null,
      manualReviewReason: input.reviewerNotes ?? match.manualReviewReason,
    });
  }

  async renewHandoverCode(
    matchId: string,
    reviewer: UserPublic,
    input: { safeMeetupSuggestion?: string; privateRecoveryLocation?: RecoveryLocation },
  ): Promise<MatchRecord> {
    const match = await this.repo.getMatchById(matchId);
    if (!match) throw new DomainError('Match case not found.', 404);
    return this.issueSingleUseHandoverCodeAtomic({
      match,
      reviewer,
      renewOnly: true,
      safeMeetupSuggestion:
        input.safeMeetupSuggestion ?? input.privateRecoveryLocation?.placeName,
      privateRecoveryLocation: input.privateRecoveryLocation,
    });
  }

  async adminReviewDecision(
    matchId: string,
    adminUser: UserPublic,
    input: {
      decision: 'approve' | 'reject' | 'request_evidence';
      notes: string;
      safeMeetupSuggestion?: string;
      privateRecoveryLocation?: RecoveryLocation;
      evidencePrompt?: string;
    },
  ): Promise<MatchRecord> {
    if (adminUser.role !== 'steward') {
      throw new DomainError('Admin / Steward privileges required for manual review.', 403);
    }

    const match = await this.repo.getMatchById(matchId);
    if (!match) throw new DomainError('Match case not found.', 404);
    if (match.status === 'recovered' || match.recoveryUsedAt) {
      throw new DomainError('Recovered matches cannot be altered.', 409);
    }

    const nowIso = new Date().toISOString();

    if (input.decision === 'request_evidence') {
      const prompt = input.evidencePrompt || input.notes;
      const updated: MatchRecord = {
        ...match,
        status: 'additional_evidence_required',
        additionalEvidenceRequested: true,
        additionalEvidencePrompt: prompt,
        manualReviewReason: input.notes,
        updatedAt: nowIso,
      };
      await this.repo.updateMatch(updated);
      await this.audit({
        matchId: updated.id,
        itemId: updated.foundItemId,
        agentName: 'Human Steward Review',
        action: 'admin_requested_evidence',
        outcome: 'flagged',
        reasoning: `${adminUser.name}: ${prompt}`,
        actorUserId: adminUser.id,
      });
      await this.notifyUser({
        userId: match.lostReporterId,
        matchId: updated.id,
        itemId: updated.lostItemId,
        type: 'ambiguity_evidence_requested',
        title: 'Steward requested additional evidence',
        message: prompt,
      });
      return updated;
    }

    if (input.decision === 'reject') {
      const rejected: MatchRecord = {
        ...match,
        status: 'dismissed',
        resolutionStatus: 'resolved_rejected',
        manualReviewReason: input.notes,
        updatedAt: nowIso,
      };
      await this.repo.updateMatch(rejected);
      await this.audit({
        matchId: rejected.id,
        itemId: rejected.foundItemId,
        agentName: 'Human Steward Review',
        action: 'admin_rejected_claim',
        outcome: 'rejected',
        reasoning: `${adminUser.name}: ${input.notes}`,
        actorUserId: adminUser.id,
      });
      await this.notifyUser({
        userId: match.lostReporterId,
        matchId: rejected.id,
        itemId: rejected.lostItemId,
        type: 'verification_scored',
        title: 'Claim rejected during manual review',
        message: input.notes,
      });
      return rejected;
    }

    const updated = await this.issueSingleUseHandoverCodeAtomic({
      match,
      reviewer: adminUser,
      renewOnly: false,
      safeMeetupSuggestion:
        input.safeMeetupSuggestion ?? input.privateRecoveryLocation?.placeName,
      privateRecoveryLocation: input.privateRecoveryLocation ?? null,
      manualReviewReason: input.notes,
    });

    await this.audit({
      matchId: updated.id,
      itemId: updated.foundItemId,
      agentName: 'Human Steward Review',
      action: 'admin_resolved_and_approved',
      outcome: 'approved',
      reasoning: `${adminUser.name}: ${input.notes}`,
      actorUserId: adminUser.id,
    });

    return updated;
  }

  async completeRecoveryHandoff(
    matchId: string,
    finderUser: UserPublic,
    input: { pin: string; token?: string },
  ): Promise<MatchRecord> {
    const nowIso = new Date().toISOString();

    const outcome = await this.repo.completeRecoveryAtomic({
      matchId,
      verifierId: finderUser.id,
      isSteward: finderUser.role === 'steward',
      nowIso,
      maxPinAttempts: FRAUD_LIMITS.maxPinAttemptsPerMatch,
      verifyToken: input.token
        ? (m) => {
            const payload = verifyHandoffToken(input.token!, this.recoverySecret);
            return Boolean(
              payload && payload.matchId === m.id && payload.tokenId === m.recoveryTokenId,
            );
          }
        : undefined,
      verifyPin: (m) =>
        Boolean(
          m.recoveryPinHash &&
            verifyRecoveryPin(input.pin, m.id, m.recoveryPinHash, this.recoverySecret),
        ),
    });

    if (!outcome.ok) {
      if (outcome.reason === 'invalid_pin' && outcome.match) {
        await this.repo.recordClaimAttempt({
          id: crypto.randomUUID(),
          userId: outcome.match.lostReporterId,
          matchId: outcome.match.id,
          action: 'pin_failed',
          createdAt: nowIso,
        });
        await this.audit({
          matchId: outcome.match.id,
          agentName: '06 — Recovery Agent',
          action: outcome.locked
            ? 'handover_code_locked_fraud'
            : 'handover_code_invalid_attempt',
          outcome: outcome.locked ? 'escalated' : 'blocked',
          reasoning: outcome.error,
          signals: {
            pinFailedAttempts: outcome.attempts ?? 0,
            locked: Boolean(outcome.locked),
          },
          actorUserId: finderUser.id,
        });
      }
      throw new DomainError(outcome.error, outcome.statusCode);
    }

    const completed = outcome.match;

    await this.audit({
      matchId: completed.id,
      itemId: completed.foundItemId,
      agentName: '06 — Recovery Agent',
      action: 'item_successfully_reclaimed',
      outcome: 'completed',
      reasoning: 'Single-use handover code verified and consumed. Item Successfully Reclaimed.',
      signals: { recoveredAt: nowIso },
      actorUserId: finderUser.id,
    });

    await Promise.all([
      this.notifyUser({
        userId: completed.lostReporterId,
        matchId: completed.id,
        itemId: completed.lostItemId,
        type: 'item_recovered',
        title: 'Item Successfully Reclaimed!',
        message: 'Your single-use handover code was verified and this case is now closed.',
      }),
      this.notifyUser({
        userId: completed.foundReporterId,
        matchId: completed.id,
        itemId: completed.foundItemId,
        type: 'item_recovered',
        title: 'Handoff completed — Item Successfully Reclaimed!',
        message: 'Single-use handover code verified and consumed. Thank you for returning this item.',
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
