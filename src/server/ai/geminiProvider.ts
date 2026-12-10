import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  ExtractedCharacteristicsSchema,
  type ClaimantAnswerItem,
  type ExtractedCharacteristics,
  type ItemCategory,
  type ItemType,
  type VerificationEvaluation,
  type VerificationQuestionInternal,
} from '../../shared/schemas.js';
import type { ItemRecord } from '../storage/repository.js';
import {
  buildDetectiveAgentPrompt,
  buildExtractionPrompt,
  buildPairwiseComparisonPrompt,
  buildVerificationJudgePrompt,
  buildVerificationQuestionPrompt,
} from '../agents/prompts.js';
import type {
  AIProvider,
  MatchingDetectiveToolset,
  PairwiseVisualComparison,
  RankedMatchAssessment,
} from './types.js';

const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    normalizedTitle: { type: 'string' },
    category: {
      type: 'string',
      enum: [
        'electronics',
        'wallet_id',
        'keys',
        'bags',
        'jewelry_watches',
        'clothing',
        'documents_books',
        'accessories',
        'other',
      ],
    },
    brand: { type: ['string', 'null'] },
    modelOrEdition: { type: ['string', 'null'] },
    primaryColor: { type: 'string' },
    secondaryColors: { type: 'array', items: { type: 'string' } },
    materials: { type: 'array', items: { type: 'string' } },
    distinctiveFeatures: { type: 'array', items: { type: 'string' } },
    conditionNotes: { type: 'string' },
    visibleTextOrIdentifiers: { type: 'array', items: { type: 'string' } },
    privateProofCues: { type: 'array', items: { type: 'string' } },
    searchKeywords: { type: 'array', items: { type: 'string' } },
    visualSummary: { type: 'string' },
  },
  required: [
    'normalizedTitle',
    'category',
    'brand',
    'modelOrEdition',
    'primaryColor',
    'secondaryColors',
    'materials',
    'distinctiveFeatures',
    'conditionNotes',
    'visibleTextOrIdentifiers',
    'privateProofCues',
    'searchKeywords',
    'visualSummary',
  ],
};

const PAIRWISE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    visualSimilarity: { type: 'number' },
    semanticSimilarity: { type: 'number' },
    sharedTraits: { type: 'array', items: { type: 'string' } },
    discrepancies: { type: 'array', items: { type: 'string' } },
    verdictSummary: { type: 'string' },
  },
  required: [
    'visualSimilarity',
    'semanticSimilarity',
    'sharedTraits',
    'discrepancies',
    'verdictSummary',
  ],
};

const RANKED_AGENT_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    agentNotes: { type: 'string' },
    assessments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          candidateItemId: { type: 'string' },
          visualSimilarity: { type: 'number' },
          semanticSimilarity: { type: 'number' },
          detectiveReasoning: { type: 'string' },
          sharedTraits: { type: 'array', items: { type: 'string' } },
          discrepancies: { type: 'array', items: { type: 'string' } },
          safeMeetupSuggestion: { type: 'string' },
        },
        required: [
          'candidateItemId',
          'visualSimilarity',
          'semanticSimilarity',
          'detectiveReasoning',
          'sharedTraits',
          'discrepancies',
          'safeMeetupSuggestion',
        ],
      },
    },
  },
  required: ['agentNotes', 'assessments'],
};

const VERIFICATION_QUESTIONS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          prompt: { type: 'string' },
          category: {
            type: 'string',
            enum: ['visual_detail', 'hidden_content', 'context_history', 'identifier'],
          },
          hint: { type: ['string', 'null'] },
          expectedAnswer: { type: 'string' },
          acceptableKeywords: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'id',
          'prompt',
          'category',
          'hint',
          'expectedAnswer',
          'acceptableKeywords',
        ],
      },
    },
  },
  required: ['questions'],
};

const VERIFICATION_EVAL_JSON_SCHEMA = {
  type: 'object',
  properties: {
    overallScore: { type: 'number' },
    passed: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    summaryRationale: { type: 'string' },
    perQuestionResults: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          questionId: { type: 'string' },
          score: { type: 'number' },
          matched: { type: 'boolean' },
          reasoning: { type: 'string' },
        },
        required: ['questionId', 'score', 'matched', 'reasoning'],
      },
    },
  },
  required: [
    'overallScore',
    'passed',
    'confidence',
    'summaryRationale',
    'perQuestionResults',
  ],
};

const PairwiseResultZod = z.object({
  visualSimilarity: z.number().min(0).max(1),
  semanticSimilarity: z.number().min(0).max(1),
  sharedTraits: z.array(z.string()).max(10),
  discrepancies: z.array(z.string()).max(10),
  verdictSummary: z.string().max(500),
});

const RankedAgentOutputZod = z.object({
  agentNotes: z.string().max(500),
  assessments: z.array(
    z.object({
      candidateItemId: z.string(),
      visualSimilarity: z.number().min(0).max(1),
      semanticSimilarity: z.number().min(0).max(1),
      detectiveReasoning: z.string().max(600),
      sharedTraits: z.array(z.string()).max(10),
      discrepancies: z.array(z.string()).max(10),
      safeMeetupSuggestion: z.string().max(240),
    }),
  ),
});

const VerificationQuestionsZod = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1),
        prompt: z.string().min(5).max(300),
        category: z.enum(['visual_detail', 'hidden_content', 'context_history', 'identifier']),
        hint: z.string().nullable().default(null),
        expectedAnswer: z.string().min(1).max(300),
        acceptableKeywords: z.array(z.string()).max(12),
      }),
    )
    .min(1)
    .max(5),
});

const VerificationJudgeZod = z.object({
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
});

export class GeminiNotConfiguredError extends Error {
  readonly statusCode = 503;
  constructor() {
    super(
      'GEMINI_API_KEY is not configured. Configure GEMINI_API_KEY to execute the live Gemini AI detective workflow.',
    );
    this.name = 'GeminiNotConfiguredError';
  }
}

function parseJsonOutput<T>(rawText: string | null | undefined, schema: z.ZodType<T>): T {
  if (!rawText) {
    throw new Error('Gemini returned empty structured output');
  }
  const trimmed = rawText.trim();
  const unwrapped = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim()
    : trimmed;
  return schema.parse(JSON.parse(unwrapped));
}

export class GeminiAIProvider implements AIProvider {
  readonly isLive = true;
  readonly modelName: string;
  readonly embeddingModelName: string;
  private readonly client: GoogleGenAI;

  constructor(options: {
    apiKey: string;
    reasoningModel?: string;
    embeddingModel?: string;
  }) {
    if (!options.apiKey) {
      throw new GeminiNotConfiguredError();
    }
    this.client = new GoogleGenAI({ apiKey: options.apiKey });
    this.modelName = options.reasoningModel || 'gemini-4-hydrogen';
    this.embeddingModelName = options.embeddingModel || 'gemini-embedding-2';
  }

  async extractCharacteristics(input: {
    type: ItemType;
    title: string;
    category: ItemCategory;
    description: string;
    privateNotes?: string;
    image?: { base64: string; mimeType: string } | null;
  }): Promise<ExtractedCharacteristics> {
    const prompt = buildExtractionPrompt(input);
    const contentParts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: string }
    > = [{ type: 'text', text: prompt }];

    if (input.image) {
      contentParts.push({
        type: 'image',
        data: input.image.base64,
        mime_type: input.image.mimeType,
      });
    }

    const interaction = await this.client.interactions.create({
      model: this.modelName,
      input: contentParts,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: EXTRACTION_JSON_SCHEMA,
      },
    });

    return parseJsonOutput(interaction.output_text, ExtractedCharacteristicsSchema);
  }

  async embedItem(input: {
    textSummary: string;
    image?: { base64: string; mimeType: string } | null;
  }): Promise<number[]> {
    const parts: Array<
      string | { inlineData: { mimeType: string; data: string } }
    > = [input.textSummary];

    if (input.image) {
      parts.push({
        inlineData: {
          mimeType: input.image.mimeType,
          data: input.image.base64,
        },
      });
    }

    const response = await this.client.models.embedContent({
      model: this.embeddingModelName,
      contents: parts,
      config: { outputDimensionality: 768 },
    });

    const values = response.embeddings?.[0]?.values;
    if (!values || values.length === 0) {
      throw new Error('Gemini Embedding 2 returned an empty embedding vector');
    }
    return values;
  }

  async compareItemPair(input: {
    sourceItem: ItemRecord;
    sourceImage?: { base64: string; mimeType: string } | null;
    candidateItem: ItemRecord;
    candidateImage?: { base64: string; mimeType: string } | null;
  }): Promise<PairwiseVisualComparison> {
    const parts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: string }
    > = [
      {
        type: 'text',
        text: buildPairwiseComparisonPrompt(input.sourceItem, input.candidateItem),
      },
    ];

    if (input.sourceImage) {
      parts.push({ type: 'text', text: 'Photo of Item A (Source Report):' });
      parts.push({
        type: 'image',
        data: input.sourceImage.base64,
        mime_type: input.sourceImage.mimeType,
      });
    }
    if (input.candidateImage) {
      parts.push({ type: 'text', text: 'Photo of Item B (Candidate Report):' });
      parts.push({
        type: 'image',
        data: input.candidateImage.base64,
        mime_type: input.candidateImage.mimeType,
      });
    }

    const interaction = await this.client.interactions.create({
      model: this.modelName,
      input: parts,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: PAIRWISE_JSON_SCHEMA,
      },
    });

    const parsed = parseJsonOutput(interaction.output_text, PairwiseResultZod);
    return {
      candidateItemId: input.candidateItem.id,
      ...parsed,
    };
  }

  async runMatchingDetectiveAgent(input: {
    sourceItem: ItemRecord;
    toolset: MatchingDetectiveToolset;
  }): Promise<{
    assessments: RankedMatchAssessment[];
    toolsInvoked: string[];
    agentNotes: string;
  }> {
    const tools = [
      {
        type: 'function' as const,
        name: 'search_database_candidates',
        description:
          'Searches the database for opposite-type lost/found items using multimodal embedding cosine similarity, Haversine geospatial proximity, and temporal compatibility.',
        parameters: {
          type: 'object',
          properties: {
            maxRadiusKm: {
              type: 'number',
              description: 'Maximum search radius in kilometers (default 50).',
            },
            limit: {
              type: 'integer',
              description: 'Maximum number of candidates to return (default 8).',
            },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'inspect_candidate_pair',
        description:
          'Runs side-by-side multimodal visual and semantic comparison between the source report and a specific candidate item.',
        parameters: {
          type: 'object',
          properties: {
            candidateItemId: {
              type: 'string',
              description: 'The ID of the candidate item from search_database_candidates.',
            },
          },
          required: ['candidateItemId'],
        },
      },
    ];

    const toolsInvoked: string[] = [];
    let interaction = await this.client.interactions.create({
      model: this.modelName,
      input: buildDetectiveAgentPrompt(input.sourceItem),
      tools,
    });

    for (let turn = 0; turn < 6; turn += 1) {
      const fnSteps = (interaction.steps ?? []).filter(
        (step) => step.type === 'function_call',
      );
      if (fnSteps.length === 0) {
        break;
      }

      const functionResults: Array<{
        type: 'function_result';
        name: string;
        call_id: string;
        result: Array<{ type: 'text'; text: string }>;
      }> = [];

      for (const step of fnSteps) {
        const fnName = step.name ?? '';
        const callId = step.id ?? '';
        const args = (step.arguments ?? {}) as Record<string, unknown>;
        toolsInvoked.push(fnName);

        let resultObj: unknown;
        if (fnName === 'search_database_candidates') {
          resultObj = await input.toolset.searchDatabaseCandidates({
            maxRadiusKm: typeof args.maxRadiusKm === 'number' ? args.maxRadiusKm : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
        } else if (fnName === 'inspect_candidate_pair') {
          const candidateId =
            typeof args.candidateItemId === 'string' ? args.candidateItemId : '';
          resultObj = await input.toolset.inspectCandidatePair({
            candidateItemId: candidateId,
          });
        } else {
          resultObj = { error: `Unknown tool: ${fnName}` };
        }

        functionResults.push({
          type: 'function_result',
          name: fnName,
          call_id: callId,
          result: [{ type: 'text', text: JSON.stringify(resultObj) }],
        });
      }

      interaction = await this.client.interactions.create({
        model: this.modelName,
        previous_interaction_id: interaction.id,
        input: functionResults,
        tools,
      });
    }

    const finalStructured = await this.client.interactions.create({
      model: this.modelName,
      previous_interaction_id: interaction.id,
      input:
        'Now return your final ranked match assessments as strict JSON matching the schema. Include only valid matches you investigated.',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: RANKED_AGENT_OUTPUT_JSON_SCHEMA,
      },
    });

    const parsed = parseJsonOutput(finalStructured.output_text, RankedAgentOutputZod);
    return {
      assessments: parsed.assessments,
      toolsInvoked,
      agentNotes: parsed.agentNotes,
    };
  }

  async generateVerificationQuestions(input: {
    lostItem: ItemRecord;
    foundItem: ItemRecord;
    foundImage?: { base64: string; mimeType: string } | null;
  }): Promise<VerificationQuestionInternal[]> {
    const parts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: string }
    > = [
      {
        type: 'text',
        text: buildVerificationQuestionPrompt(input.lostItem, input.foundItem),
      },
    ];

    if (input.foundImage) {
      parts.push({ type: 'text', text: 'Found Item Photo (for hidden detail inspection):' });
      parts.push({
        type: 'image',
        data: input.foundImage.base64,
        mime_type: input.foundImage.mimeType,
      });
    }

    const interaction = await this.client.interactions.create({
      model: this.modelName,
      input: parts,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: VERIFICATION_QUESTIONS_JSON_SCHEMA,
      },
    });

    const parsed = parseJsonOutput(interaction.output_text, VerificationQuestionsZod);
    return parsed.questions.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      category: q.category,
      hint: q.hint ?? null,
      expectedAnswer: q.expectedAnswer,
      acceptableKeywords: q.acceptableKeywords,
    }));
  }

  async evaluateVerificationAnswers(input: {
    lostItem: ItemRecord;
    foundItem: ItemRecord;
    questions: VerificationQuestionInternal[];
    answers: ClaimantAnswerItem[];
  }): Promise<VerificationEvaluation> {
    const interaction = await this.client.interactions.create({
      model: this.modelName,
      input: buildVerificationJudgePrompt(input),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: VERIFICATION_EVAL_JSON_SCHEMA,
      },
    });

    const parsed = parseJsonOutput(interaction.output_text, VerificationJudgeZod);
    return {
      ...parsed,
      evaluatedAt: new Date().toISOString(),
    };
  }
}
