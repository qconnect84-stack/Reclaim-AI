import type { AgentDecisionRecord, VerificationQuestionInternal } from '../../shared/schemas.js';
import type { ItemRecord } from '../storage/repository.js';
import { computePublicApproximateLocation } from '../matching/geo.js';

export function buildSafePublicSearchText(item: ItemRecord): string {
  const location = item.publicLocation ?? computePublicApproximateLocation({
    itemId: item.id, location: item.location,
  });
  return [item.title, item.description, item.category, location.placeName, location.zone]
    .filter(Boolean).join(' ').toLowerCase();
}

export function publicDecision(decision: AgentDecisionRecord): AgentDecisionRecord {
  return { ...decision, reasoning: 'Workflow activity recorded. Private evidence is available to authorized reviewers.', signals: {} };
}

// No prompts or hints produced from private evidence cross the claimant boundary.
// Each question category retains its own expected answer on the server.
export function publicQuestion(question: VerificationQuestionInternal) {
  const prompts: Record<VerificationQuestionInternal['category'], string> = {
    visual_detail: 'Describe a distinctive visible feature of your item.',
    hidden_content: 'Describe concealed contents or hidden markings on your item.',
    context_history: 'Describe where and when you last had this item.',
    identifier: 'Provide the serial number or unique identifier of your item.',
    category_specific: 'Describe a detail about this item that only its owner would know.',
  };
  return { id: question.id, category: question.category, prompt: prompts[question.category], hint: null };
}