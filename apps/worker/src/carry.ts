/**
 * What an answer of Operator Chat leaves for the answers after it (尺取):
 * the harness's rule (`@mail/harness`, which the desktop's agent follows
 * too) applied to this engine's messages. A turn the model wrote is kept as
 * the provider wrote it, reasoning and signatures and all, wherever the level
 * keeps its reasoning and every call; otherwise it is told as its words and
 * the calls kept.
 *
 * Every function here is pure.
 */

import { carryFilesNote, carryKeeps, carryOpening, type CarryLevel, type CarryPart } from '@mail/harness';

import type { TurnMessage } from './turns';

/** What one answer carries on: the person's message as the model was told it, and what the answer said and was told after it. */
export interface Carried {
  /** The person's message, with whatever OrangeAgent wrote after it, as the model read it. */
  request: string;
  messages: TurnMessage[];
}

/** A result cut to its opening, the files it handed named rather than carried. */
const opening = (message: TurnMessage): TurnMessage => {
  const { attachments, ...rest } = message;
  const content = carryOpening(rest.content);
  return { ...rest, content: attachments?.length ? `${content}${carryFilesNote(attachments.map((file) => file.filename))}` : content };
};

/**
 * What an answer carries on at `level`, from everything it said and was told
 * after the person's message. `acts` says whether a tool writes or acts; one
 * the answer no longer knows is taken to.
 */
export const carried = (level: CarryLevel, messages: readonly TurnMessage[], acts: (tool: string) => boolean): TurnMessage[] => {
  const keeps = (part: CarryPart): ReturnType<typeof carryKeeps> => carryKeeps(level, part);
  const call = (tool: string): CarryPart => acts(tool) ? 'act_call' : 'read_call';
  const result = (tool: string): CarryPart => acts(tool) ? 'act_result' : 'read_result';
  // The provider's own record of a turn holds its reasoning and every call, so it is kept only where both are.
  const asWritten = keeps('reasoning') === 'whole' && keeps('read_call') === 'whole' && keeps('act_call') === 'whole';
  const kept: TurnMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const much = keeps(result(message.name ?? ''));
      if (much !== 'nothing') kept.push(much === 'opening' ? opening(message) : message);
      continue;
    }
    if (message.role !== 'assistant' || asWritten) {
      kept.push(message);
      continue;
    }
    const calls = (message.toolCalls ?? []).filter((entry) => keeps(call(entry.name)) !== 'nothing');
    if (!message.content.trim() && !calls.length) continue;
    const last = kept.at(-1);
    // Two turns with nothing kept between them are one turn's words.
    const joined = last?.role === 'assistant' && !last.toolCalls?.length ? kept.pop() : undefined;
    kept.push({ role: 'assistant', content: [joined?.content ?? '', message.content].filter((text) => text.trim()).join('\n\n'), ...(calls.length ? { toolCalls: calls } : {}) });
  }
  return kept;
};
