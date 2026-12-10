import { describe, expect, it } from 'vitest';
import { GeminiAIProvider } from '../../src/server/ai/geminiProvider.js';
import { loadConfig } from '../../src/server/config.js';

const config = loadConfig();
const hasLiveKey = Boolean(config.geminiApiKey);

describe.skipIf(!hasLiveKey)('Live Gemini API Integration Smoke Tests', () => {
  it('extracts structured characteristics with gemini-4-hydrogen and embeds with gemini-embedding-2', async () => {
    const provider = new GeminiAIProvider({
      apiKey: config.geminiApiKey!,
      reasoningModel: config.geminiReasoningModel,
      embeddingModel: config.geminiEmbeddingModel,
    });

    const extracted = await provider.extractCharacteristics({
      type: 'lost',
      title: 'Blue Leather Passport Holder',
      category: 'wallet_id',
      description: 'Navy blue leather passport wallet with brass corner clip lost near Gate 2.',
      privateNotes: 'Contains library receipt from Dec 9 inside inner pocket.',
      image: null,
    });

    expect(extracted.normalizedTitle.length).toBeGreaterThan(2);
    expect(extracted.primaryColor.toLowerCase()).toContain('blue');
    expect(extracted.privateProofCues.length).toBeGreaterThan(0);

    const embedding = await provider.embedItem({
      textSummary: `${extracted.normalizedTitle}. ${extracted.visualSummary}`,
      image: null,
    });

    expect(embedding.length).toBe(768);
  });
});
