import { z } from 'zod';
import { ITEM_CATEGORIES, WORKFLOW_STAGES } from './constants.js';

export const ItemTypeSchema = z.enum(['lost', 'found']);
export type ItemType = z.infer<typeof ItemTypeSchema>;

export const ItemCategorySchema = z.enum(
  ITEM_CATEGORIES.map((c) => c.id) as [
    (typeof ITEM_CATEGORIES)[number]['id'],
    ...(typeof ITEM_CATEGORIES)[number]['id'][],
  ],
);
export type ItemCategory = z.infer<typeof ItemCategorySchema>;

export const ItemStatusSchema = z.enum([
  'open',
  'matched',
  'needs_review',
  'recovery_pending',
  'recovered',
  'closed',
]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const MatchStatusSchema = z.enum([
  'detected',
  'additional_evidence_required',
  'verification_pending',
  'verification_passed',
  'verification_failed',
  'manual_review_required',
  'approved_for_recovery',
  'recovered',
  'dismissed',
]);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

export const FraudRiskLevelSchema = z.enum(['low', 'medium', 'high']);
export type FraudRiskLevel = z.infer<typeof FraudRiskLevelSchema>;

export const WorkflowStageKeySchema = z.enum(
  WORKFLOW_STAGES.map((s) => s.key) as [
    (typeof WORKFLOW_STAGES)[number]['key'],
    ...(typeof WORKFLOW_STAGES)[number]['key'][],
  ],
);
export type WorkflowStageKey = z.infer<typeof WorkflowStageKeySchema>;

export const WorkflowStageStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'skipped',
  'failed',
]);
export type WorkflowStageStatus = z.infer<typeof WorkflowStageStatusSchema>;

export const GeoLocationSchema = z.object({
  placeName: z.string().trim().min(2).max(160),
  zone: z.string().trim().max(100).optional().default(''),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusMeters: z.number().min(25).max(25000).optional().default(250),
  isPrivateAddress: z.boolean().optional(),
});
export type GeoLocation = z.infer<typeof GeoLocationSchema>;

export const RecoveryLocationSchema = z.object({
  placeName: z.string().trim().min(2).max(160),
  address: z.string().trim().max(240).optional().default(''),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  instructions: z.string().trim().max(300).optional().default(''),
});
export type RecoveryLocation = z.infer<typeof RecoveryLocationSchema>;

export const LocationSearchResultSchema = z.object({
  displayName: z.string(),
  placeName: z.string(),
  zone: z.string(),
  lat: z.number(),
  lng: z.number(),
  source: z.enum(['preset', 'nominatim']),
});
export type LocationSearchResult = z.infer<typeof LocationSearchResultSchema>;

export const NearbyItemsQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce.number().min(0.1).max(500).default(10),
});
export type NearbyItemsQuery = z.infer<typeof NearbyItemsQuerySchema>;

export const MicroWearMarksSchema = z.object({
  scratches: z.array(z.string().max(160)).max(8).default([]),
  dents: z.array(z.string().max(160)).max(8).default([]),
  stickers: z.array(z.string().max(160)).max(8).default([]),
  customMarkings: z.array(z.string().max(160)).max(8).default([]),
  wearSummary: z.string().max(260).default('No distinct wear marks observed.'),
});
export type MicroWearMarks = z.infer<typeof MicroWearMarksSchema>;

export const ExtractedCharacteristicsSchema = z.object({
  normalizedTitle: z.string().min(2).max(140),
  category: ItemCategorySchema,
  brand: z.string().max(80).nullable(),
  modelOrEdition: z.string().max(100).nullable(),
  primaryColor: z.string().max(60),
  secondaryColors: z.array(z.string().max(60)).max(6),
  materials: z.array(z.string().max(60)).max(6),
  distinctiveFeatures: z.array(z.string().max(180)).max(10),
  microWear: MicroWearMarksSchema,
  conditionNotes: z.string().max(240),
  visibleTextOrIdentifiers: z.array(z.string().max(120)).max(8),
  privateProofCues: z.array(z.string().max(200)).max(8),
  searchKeywords: z.array(z.string().max(50)).max(15),
  visualSummary: z.string().max(500),
});
export type ExtractedCharacteristics = z.infer<typeof ExtractedCharacteristicsSchema>;

export const PublicExtractedCharacteristicsSchema = ExtractedCharacteristicsSchema.omit({
  privateProofCues: true,
  visibleTextOrIdentifiers: true,
});
export type PublicExtractedCharacteristics = z.infer<
  typeof PublicExtractedCharacteristicsSchema
>;

export const DigitalItemFingerprintPublicSchema = z.object({
  fingerprintId: z.string(),
  productSignature: z.string(),
  brand: z.string().nullable(),
  modelOrEdition: z.string().nullable(),
  primaryColor: z.string(),
  materials: z.array(z.string()),
  physicalMarkers: MicroWearMarksSchema,
  hasPrivateSerial: z.boolean(),
  hasConfidentialEvidence: z.boolean(),
  embeddingDimensions: z.number().int().nonnegative(),
  generatedAt: z.string(),
});
export type DigitalItemFingerprintPublic = z.infer<typeof DigitalItemFingerprintPublicSchema>;

export const WorkflowTraceStepSchema = z.object({
  stage: WorkflowStageKeySchema,
  status: WorkflowStageStatusSchema,
  agentName: z.string(),
  summary: z.string(),
  toolsInvoked: z.array(z.string()).default([]),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});
export type WorkflowTraceStep = z.infer<typeof WorkflowTraceStepSchema>;

export const VerificationQuestionPublicSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  category: z.enum([
    'visual_detail',
    'hidden_content',
    'context_history',
    'identifier',
    'category_specific',
  ]),
  hint: z.string().nullable().default(null),
});
export type VerificationQuestionPublic = z.infer<typeof VerificationQuestionPublicSchema>;

export const VerificationQuestionInternalSchema = VerificationQuestionPublicSchema.extend({
  expectedAnswer: z.string(),
  acceptableKeywords: z.array(z.string()),
});
export type VerificationQuestionInternal = z.infer<typeof VerificationQuestionInternalSchema>;

export const ClaimantAnswerItemSchema = z.object({
  questionId: z.string().min(1).max(64),
  answer: z.string().trim().min(1).max(600),
});
export type ClaimantAnswerItem = z.infer<typeof ClaimantAnswerItemSchema>;

export const AdditionalEvidenceEntryInternalSchema = z.object({
  id: z.string(),
  submittedByUserId: z.string(),
  submittedByName: z.string(),
  promptAsked: z.string(),
  evidenceText: z.string().trim().min(3).max(1000),
  serialLast4Private: z.string().max(24).nullable().default(null),
  serialLast4: z.string().max(24).nullable().default(null),
  submittedAt: z.string(),
});
export type AdditionalEvidenceEntryInternal = z.infer<
  typeof AdditionalEvidenceEntryInternalSchema
>;

export const AdditionalEvidenceEntryPublicSchema = AdditionalEvidenceEntryInternalSchema.omit({
  serialLast4Private: true,
});
export type AdditionalEvidenceEntry = z.infer<typeof AdditionalEvidenceEntryPublicSchema> & {
  serialLast4Private?: string | null;
};

export const VerificationEvaluationSchema = z.object({
  overallScore: z.number().min(0).max(1),
  passed: z.boolean(),
  modelRecommendedPassed: z.boolean().optional(),
  insufficientEvidence: z.boolean().default(false),
  confidence: z.enum(['high', 'medium', 'low']),
  summaryRationale: z.string().max(600),
  perQuestionResults: z.array(
    z.object({
      questionId: z.string(),
      score: z.number().min(0).max(1),
      matched: z.boolean(),
      reasoning: z.string().max(300),
    }),
  ),
  evaluatedAt: z.string(),
});
export type VerificationEvaluation = z.infer<typeof VerificationEvaluationSchema>;

export const SerialMatchStatusSchema = z.enum([
  'exact_match',
  'partial_tail_match',
  'mismatch_conflict',
  'not_available',
]);
export type SerialMatchStatus = z.infer<typeof SerialMatchStatusSchema>;

export const MatchScoreBreakdownSchema = z.object({
  overall: z.number().min(0).max(1),
  productSimilarity: z.number().min(0).max(1),
  visualSimilarity: z.number().min(0).max(1),
  semanticSimilarity: z.number().min(0).max(1),
  physicalMarkOverlap: z.number().min(0).max(1),
  identityConfidence: z.number().min(0).max(1),
  serialMatchStatus: SerialMatchStatusSchema,
  embeddingCosine: z.number().min(-1).max(1),
  locationScore: z.number().min(0).max(1),
  distanceKm: z.number().min(0),
  temporalScore: z.number().min(0).max(1),
  timeDeltaHours: z.number(),
  temporalDirectionValid: z.boolean(),
});
export type MatchScoreBreakdown = z.infer<typeof MatchScoreBreakdownSchema>;

export interface AgentDecisionRecord {
  id: string;
  itemId: string | null;
  matchId: string | null;
  agentName: string;
  action: string;
  outcome: 'completed' | 'flagged' | 'escalated' | 'blocked' | 'approved' | 'rejected';
  reasoning: string;
  signals: Record<string, string | number | boolean | null>;
  actorUserId: string | null;
  createdAt: string;
}

export interface UserPublic {
  id: string;
  name: string;
  email: string;
  role: 'member' | 'steward';
  createdAt: string;
}

export interface ItemPublicView {
  id: string;
  reporterId: string;
  reporterName: string;
  type: ItemType;
  title: string;
  category: ItemCategory;
  description: string;
  location: GeoLocation;
  locationPrecision?: 'exact' | 'approximate';
  privateLocationDetails?: string | null;
  distanceKm?: number | null;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  status: ItemStatus;
  processingStatus: 'ready' | 'perception_failed' | 'matching_failed';
  processingError: string | null;
  imageUrl: string | null;
  extracted: PublicExtractedCharacteristics | null;
  privateProofCues: string[] | null;
  fingerprint: DigitalItemFingerprintPublic | null;
  hasPrivateNotes: boolean;
  privateNotes: string | null;
  privateSerialMasked: string | null;
  confidentialEvidence: string | null;
  workflowTrace: WorkflowTraceStep[];
}

export interface MatchPublicView {
  id: string;
  lostItemId: string;
  foundItemId: string;
  lostItem: ItemPublicView;
  foundItem: ItemPublicView;
  claimantUserId: string;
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
  additionalEvidenceEntries: AdditionalEvidenceEntry[];
  manualReviewReason: string | null;
  resolutionStatus: 'pending' | 'unresolved_manual_review' | 'resolved_approved' | 'resolved_rejected';
  verificationQuestions: VerificationQuestionPublic[];
  claimantAnswers: ClaimantAnswerItem[];
  verificationEvaluation: VerificationEvaluation | null;
  safeMeetupSuggestion: string | null;
  privateRecoveryLocation?: RecoveryLocation | null;
  recoveryIssuedToUserId: string | null;
  recoveryClaimPin: string | null;
  recoveryTokenPreview: string | null;
  recoveryExpiresAt: string | null;
  recoveryCodeExpired: boolean;
  recoveryCodeConsumed: boolean;
  recoveredAt: string | null;
  decisionHistory: AgentDecisionRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  userId: string;
  matchId: string | null;
  itemId: string | null;
  type:
    | 'match_detected'
    | 'ambiguity_evidence_requested'
    | 'conflict_detected'
    | 'fraud_alert'
    | 'manual_review_routed'
    | 'verification_requested'
    | 'verification_scored'
    | 'recovery_approved'
    | 'item_recovered';
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export const CreateItemRequestSchema = z.object({
  type: ItemTypeSchema,
  title: z.string().trim().min(3).max(120),
  category: ItemCategorySchema,
  description: z.string().trim().min(10).max(2000),
  privateNotes: z.string().trim().max(1000).optional().default(''),
  privateSerialNumber: z.string().trim().max(80).optional().default(''),
  serialIsTailOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  confidentialEvidence: z.string().trim().max(1000).optional().default(''),
  idempotencyKey: z.string().trim().max(100).optional(),
  occurredAt: z.string().datetime({ offset: true }).or(z.string().min(10).max(40)),
  placeName: z.string().trim().min(2).max(160),
  zone: z.string().trim().max(100).optional().default(''),
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusMeters: z.coerce.number().min(25).max(25000).optional().default(250),
  isPrivateAddress: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
  privateLocationDetails: z.string().trim().max(300).optional().default(''),
  uploadedImagePath: z.string().trim().min(1).max(260).optional(),
});

export const SignedUploadRequestSchema = z.object({
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  sizeBytes: z.coerce.number().int().min(1).max(5 * 1024 * 1024),
});

export const DirectClaimRequestSchema = z.object({
  description: z.string().trim().min(10).max(1200),
  privateSerialNumber: z.string().trim().max(80).optional().default(''),
  serialIsTailOnly: z.boolean().optional().default(false),
  privateNotes: z.string().trim().max(800).optional().default(''),
  placeName: z.string().trim().min(2).max(160).optional(),
  occurredAt: z.string().optional(),
});

export const SubmitVerificationSchema = z.object({
  answers: z.array(ClaimantAnswerItemSchema).min(1).max(10),
});

export const SubmitAdditionalEvidenceSchema = z.object({
  evidenceText: z.string().trim().min(5).max(1000),
  serialLast4: z.string().trim().max(24).optional().default(''),
});

export const ApproveRecoverySchema = z.object({
  safeMeetupSuggestion: z.string().trim().min(3).max(240).optional(),
  privateRecoveryLocation: RecoveryLocationSchema.optional(),
  approve: z.boolean(),
  reviewerNotes: z.string().trim().max(500).optional(),
  requestMoreEvidencePrompt: z.string().trim().min(5).max(400).optional(),
});

export const RenewHandoverCodeSchema = z.object({
  safeMeetupSuggestion: z.string().trim().min(3).max(240).optional(),
  privateRecoveryLocation: RecoveryLocationSchema.optional(),
});

export const AdminDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject', 'request_evidence']),
  notes: z.string().trim().min(3).max(600),
  safeMeetupSuggestion: z.string().trim().min(3).max(240).optional(),
  privateRecoveryLocation: RecoveryLocationSchema.optional(),
  evidencePrompt: z.string().trim().min(5).max(400).optional(),
});

export const CompleteRecoverySchema = z.object({
  pin: z.string().trim().regex(/^\d{6}$/, 'Recovery handover code must be a 6-digit number'),
  token: z.string().trim().min(8).max(256).optional(),
});

export const RegisterRequestSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(140),
  password: z.string().min(8).max(128),
});

export const LoginRequestSchema = z.object({
  email: z.string().trim().email().max(140),
  password: z.string().min(1).max(128),
});
