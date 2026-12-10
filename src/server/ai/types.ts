import type {
  AdditionalEvidenceEntry,
  ClaimantAnswerItem,
  ExtractedCharacteristics,
  ItemCategory,
  ItemType,
  SerialMatchStatus,
  VerificationEvaluation,
  VerificationQuestionInternal,
} from '../../shared/schemas.js';
import type { ItemRecord } from '../storage/repository.js';

export interface CandidateSearchHit {
  itemId: string;
  type: ItemType;
  title: string;
  category: ItemCategory;
  description: string;
  placeName: string;
  occurredAt: string;
  extracted: ExtractedCharacteristics | null;
  embeddingCosine: number;
  attributeOverlap: number;
  physicalMarkOverlap: number;
  serialMatchStatus: SerialMatchStatus;
  identityConfidence: number;
  distanceKm: number;
  locationScore: number;
  timeDeltaHours: number;
  temporalScore: number;
  temporalDirectionValid: boolean;
  preliminaryScore: number;
  hasImage: boolean;
}

export interface PairwiseVisualComparison {
  candidateItemId: string;
  visualSimilarity: number;
  semanticSimilarity: number;
  sharedTraits: string[];
  discrepancies: string[];
  verdictSummary: string;
}

export interface RankedMatchAssessment {
  candidateItemId: string;
  visualSimilarity: number;
  semanticSimilarity: number;
  detectiveReasoning: string;
  sharedTraits: string[];
  discrepancies: string[];
  safeMeetupSuggestion: string;
}

export interface MatchingDetectiveToolset {
  searchDatabaseCandidates(args: {
    maxRadiusKm?: number;
    limit?: number;
  }): Promise<CandidateSearchHit[]>;
  inspectCandidatePair(args: {
    candidateItemId: string;
  }): Promise<PairwiseVisualComparison>;
}

export interface AIProvider {
  readonly isLive: boolean;
  readonly modelName: string;
  readonly embeddingModelName: string;

  extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
    privateNotes?: string;
    confidentialEvidence?: string;
    image?: { base64: string; mimeType: string } | null;
  }): Promise<ExtractedCharacteristics>;

  embedItem(input: {
    textSummary: string;
    image?: { base64: string; mimeType: string } | null;
  }): Promise<number[]>;

  compareItemPair(input: {
    sourceItem: ItemRecord;
    sourceImage?: { base64: string; mimeType: string } | null;
    candidateItem: ItemRecord;
    candidateImage?: { base64: string; mimeType: string } | null;
  }): Promise<PairwiseVisualComparison>;

  runMatchingDetectiveAgent(input: {
    sourceItem: ItemRecord;
    toolset: MatchingDetectiveToolset;
  }): Promise<{
    assessments: RankedMatchAssessment[];
    toolsInvoked: string[];
    agentNotes: string;
  }>;

  generateVerificationQuestions(input: {
    lostItem: ItemRecord;
    foundItem: ItemRecord;
    foundImage?: { base64: string; mimeType: string } | null;
  }): Promise<VerificationQuestionInternal[]>;

  evaluateVerificationAnswers(input: {
    lostItem: ItemRecord;
    foundItem: ItemRecord;
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
    additionalEvidence?: AdditionalEvidenceEntry[];
  }): Promise<VerificationEvaluation>;
}
