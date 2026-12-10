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
  'recovery_pending',
  'recovered',
  'closed',
]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const MatchStatusSchema = z.enum([
  'detected',
  'verification_pending',
  'verification_passed',
  'verification_failed',
  'approved_for_recovery',
  'recovered',
  'dismissed',
]);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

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
});
export type GeoLocation = z.infer<typeof GeoLocationSchema>;

export const ExtractedCharacteristicsSchema = z.object({
  normalizedTitle: z.string().min(2).max(140),
  category: ItemCategorySchema,
  brand: z.string().max(80).nullable(),
  modelOrEdition: z.string().max(100).nullable(),
  primaryColor: z.string().max(60),
  secondaryColors: z.array(z.string().max(60)).max(6),
  materials: z.array(z.string().max(60)).max(6),
  distinctiveFeatures: z.array(z.string().max(180)).max(10),
  conditionNotes: z.string().max(240),
  visibleTextOrIdentifiers: z.array(z.string().max(120)).max(8),
  privateProofCues: z.array(z.string().max(200)).max(8),
  searchKeywords: z.array(z.string().max(50)).max(15),
  visualSummary: z.string().max(500),
});
export type ExtractedCharacteristics = z.infer<typeof ExtractedCharacteristicsSchema>;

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
  category: z.enum(['visual_detail', 'hidden_content', 'context_history', 'identifier']),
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

export const VerificationEvaluationSchema = z.object({
  overallScore: z.number().min(0).max(1),
  passed: z.boolean(),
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

export const MatchScoreBreakdownSchema = z.object({
  overall: z.number().min(0).max(1),
  visualSimilarity: z.number().min(0).max(1),
  semanticSimilarity: z.number().min(0).max(1),
  embeddingCosine: z.number().min(-1).max(1),
  locationScore: z.number().min(0).max(1),
  distanceKm: z.number().min(0),
  temporalScore: z.number().min(0).max(1),
  timeDeltaHours: z.number(),
  temporalDirectionValid: z.boolean(),
});
export type MatchScoreBreakdown = z.infer<typeof MatchScoreBreakdownSchema>;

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
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  status: ItemStatus;
  imageUrl: string | null;
  extracted: ExtractedCharacteristics | null;
  hasPrivateNotes: boolean;
  privateNotes: string | null;
  workflowTrace: WorkflowTraceStep[];
}

export interface MatchPublicView {
  id: string;
  lostItemId: string;
  foundItemId: string;
  lostItem: ItemPublicView;
  foundItem: ItemPublicView;
  status: MatchStatus;
  scores: MatchScoreBreakdown;
  detectiveReasoning: string;
  sharedTraits: string[];
  discrepancies: string[];
  verificationQuestions: VerificationQuestionPublic[];
  claimantAnswers: ClaimantAnswerItem[];
  verificationEvaluation: VerificationEvaluation | null;
  safeMeetupSuggestion: string | null;
  recoveryIssuedToUserId: string | null;
  recoveryClaimPin: string | null; // Returned ONLY to verified claimant after finder approval
  recoveryTokenPreview: string | null; // Signed short code shown to claimant for QR/handoff
  recoveryExpiresAt: string | null;
  recoveredAt: string | null;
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
  occurredAt: z.string().datetime({ offset: true }).or(z.string().min(10).max(40)),
  placeName: z.string().trim().min(2).max(160),
  zone: z.string().trim().max(100).optional().default(''),
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusMeters: z.coerce.number().min(25).max(25000).optional().default(250),
});

export const SubmitVerificationSchema = z.object({
  answers: z.array(ClaimantAnswerItemSchema).min(1).max(10),
});

export const ApproveRecoverySchema = z.object({
  safeMeetupSuggestion: z.string().trim().min(3).max(240).optional(),
  approve: z.boolean(),
  reviewerNotes: z.string().trim().max(500).optional(),
});

export const CompleteRecoverySchema = z.object({
  pin: z.string().trim().regex(/^\d{6}$/, 'Recovery PIN must be a 6-digit code'),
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
