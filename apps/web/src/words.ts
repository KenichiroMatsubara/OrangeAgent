import { CHAT_CARRY_LABELS, EFFORT_LABELS, TOOL_LABELS, isChatCarry, isModelEffort, modelLabel, shortModelLabel, toolLabel } from '@mail/domain';
import type { ChatWords } from '@mail/t3chat/words';

/**
 * OrangeAgent's words for what the chat shows by name: its tools, its models, and their levels of
 * effort. The chat (`packages/t3chat`) keeps none of them and knows nothing of OrangeAgent's
 * domain; `main.tsx` hands it these once, so a conversation reads a tool as every other screen does.
 */
export const words: ChatWords = {
  toolLabels: TOOL_LABELS,
  toolLabel,
  modelLabel,
  shortModelLabel,
  effortLabel: (effort: string): string => (isModelEffort(effort) ? EFFORT_LABELS[effort] : effort),
  carryLabel: (carry: string) => (isChatCarry(carry) ? CHAT_CARRY_LABELS[carry] : null),
};
