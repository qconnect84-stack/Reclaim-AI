import type {
  AdditionalEvidenceEntryInternal,
  AgentDecisionRecord,
  ClaimantAnswerItem,
  DigitalItemFingerprintPublic,
  ExtractedCharacteristics,
  FraudRiskLevel,
  GeoLocation,
  ItemCategory,
  ItemStatus,
  ItemType,
  MatchScoreBreakdown,
  MatchStatus,
  NotificationItem,
  RecoveryLocation,
  UserPublic,
  VerificationEvaluation,
  VerificationQuestionInternal,
  WorkflowTraceStep,
} from '../../shared/schemas.js';
import type { ClaimAttemptInput } from '../security/fraudDetector.js';

export interface UserRecord extends UserPublic {
  passwordHash: string;
  isDemo: boolean;
}

export interface ItemRecord {
  id: string;
  reporterId: string;
  reporterName: string;
  type: ItemType;
  title: string;
  category: ItemCategory;
  description: string;
  privateNotes: string;
  privateSerialNormalized: string;
  privateSerialIsTailOnly: boolean;
  privateSerialMasked: string | null;
  confidentialEvidence: string;
  idempotencyKey: string | null;
  processingStatus: 'ready' | 'perception_failed' | 'matching_failed';
  processingError: string | null;
  location: GeoLocation;
  publicLocation?: GeoLocation | null;
  privateLocationDetails?: string;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  status: ItemStatus;
  imageKey: string | null;
  imageMimeType: string | null;
  extracted: ExtractedCharacteristics | null;
  fingerprint: DigitalItemFingerprintPublic | null;
  embedding: number[];
  workflowTrace: WorkflowTraceStep[];
}

export interface MatchRecord {
  id: string;
  lostItemId: string;
  foundItemId: string;
  lostReporterId: string;
  foundReporterId: string;
  status: MatchStatus;
  scores: MatchScoreBreakdown;
  detectiveReasoning: string;
  sharedTraits: string[];
  discrepancies: string[];
  ambiguityDetected: boolean;
  ambiguityReason: string | null;
  competingMatchIds: string[];
  conflictDetected: boolean;
  conflictingMatchIds: string[];
  fraudRisk: FraudRiskLevel;
  fraudSignals: string[];
  additionalEvidenceRequested: boolean;
  additionalEvidencePrompt: string | null;
  additionalEvidenceEntries: AdditionalEvidenceEntryInternal[];
  manualReviewReason: string | null;
  resolutionStatus: 'pending' | 'unresolved_manual_review' | 'resolved_approved' | 'resolved_rejected';
  verificationQuestions: VerificationQuestionInternal[];
  claimantAnswers: ClaimantAnswerItem[];
  verificationEvaluation: VerificationEvaluation | null;
  safeMeetupSuggestion: string | null;
  privateRecoveryLocation?: RecoveryLocation | null;
  recoveryIssuedToUserId: string | null;
  recoveryPinHash: string | null;
  recoveryPinSealed: string | null;
  recoveryTokenId: string | null;
  recoveryTokenSigned: string | null;
  recoveryExpiresAt: string | null;
  recoveryUsedAt: string | null;
  pinFailedAttempts: number;
  recoveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ItemListFilter {
  type?: ItemType;
  category?: ItemCategory;
  status?: ItemStatus;
  query?: string;
  reporterId?: string;
  nearLat?: number;
  nearLng?: number;
  radiusKm?: number;
}

export interface NearbyCandidateRecord {
  item: ItemRecord;
  distanceKm: number;
}

export interface ClaimAttemptRecord extends ClaimAttemptInput {
  id: string;
}

export type AtomicApproveOutcome =
  | { ok: true; match: MatchRecord; dismissedSiblings: MatchRecord[] }
  | { ok: false; statusCode: number; error: string };

export type AtomicRedeemOutcome =
  | { ok: true; match: MatchRecord }
  | {
      ok: false;
      reason: 'not_found' | 'forbidden' | 'already_consumed' | 'invalid_state' | 'expired' | 'invalid_token' | 'invalid_pin';
      statusCode: number;
      error: string;
      attempts?: number;
      locked?: boolean;
      match?: MatchRecord;
    };

export interface MediaStore {
  saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void>;
  readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  deleteImage(key: string): Promise<void>;
}

export interface Repository {
  init(): Promise<void>;
  close(): Promise<void>;

  createUser(user: UserRecord): Promise<void>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  listDemoUsers(): Promise<UserPublic[]>;

  acceptReportAtomic(item: ItemRecord, requestHash: string): Promise<{ item: ItemRecord; deduplicated: boolean }>;
  commitDirectClaimAtomic(input: {
    foundItemId: string;
    attempt: ClaimAttemptRecord;
    item: ItemRecord | null;
    match: MatchRecord | null;
  }): Promise<void>;
  createItem(item: ItemRecord): Promise<void>;
  updateItem(item: ItemRecord): Promise<void>;
  getItemById(id: string): Promise<ItemRecord | null>;
  findItemByIdempotencyKey(reporterId: string, idempotencyKey: string): Promise<ItemRecord | null>;
  listItems(filter?: ItemListFilter): Promise<ItemRecord[]>;
  listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]>;
  listOpenOppositeItemsNearby?(
    sourceType: ItemType,
    originLat: number,
    originLng: number,
    maxRadiusKm: number,
  ): Promise<NearbyCandidateRecord[]>;

  createMatch(match: MatchRecord): Promise<void>;
  updateMatch(match: MatchRecord): Promise<void>;
  getMatchById(id: string): Promise<MatchRecord | null>;
  findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null>;
  listMatchesForFoundItem(foundItemId: string): Promise<MatchRecord[]>;
  listMatchesForLostItem(lostItemId: string): Promise<MatchRecord[]>;
  listMatchesForUser(userId: string): Promise<MatchRecord[]>;
  listAllMatches(): Promise<MatchRecord[]>;

  approveRecoveryAtomic(params: {
    matchId: string;
    reviewerId: string;
    reviewerName: string;
    isSteward: boolean;
    renewOnly: boolean;
    manualReviewReason?: string | null;
    safeMeetupSuggestion?: string | null;
    privateRecoveryLocation?: RecoveryLocation | null;
    recoveryPinHash: string;
    recoveryPinSealed: string;
    recoveryTokenId: string;
    recoveryTokenSigned: string;
    recoveryExpiresAt: string;
    nowIso: string;
  }): Promise<AtomicApproveOutcome>;

  completeRecoveryAtomic(params: {
    matchId: string;
    verifierId: string;
    isSteward: boolean;
    nowIso: string;
    maxPinAttempts: number;
    verifyPin: (match: MatchRecord) => boolean;
    verifyToken?: (match: MatchRecord) => boolean;
  }): Promise<AtomicRedeemOutcome>;

  createNotification(notification: NotificationItem): Promise<void>;
  listNotificationsForUser(userId: string): Promise<NotificationItem[]>;
  markNotificationRead(id: string, userId: string): Promise<boolean>;

  recordDecision(decision: AgentDecisionRecord): Promise<void>;
  listDecisionsForMatch(matchId: string): Promise<AgentDecisionRecord[]>;
  listDecisionsForItem(itemId: string): Promise<AgentDecisionRecord[]>;
  listRecentDecisions(limit?: number): Promise<AgentDecisionRecord[]>;

  recordClaimAttempt(attempt: ClaimAttemptRecord): Promise<void>;
  listClaimAttemptsForUser(userId: string): Promise<ClaimAttemptRecord[]>;

  incrementRateLimit?(
    key: string,
    windowMs: number,
  ): Promise<{ totalHits: number; resetTime: Date }>;
  resetRateLimit?(key: string): Promise<void>;
}