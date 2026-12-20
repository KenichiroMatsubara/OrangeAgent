import { serializeAssistantCitation } from '@t3tools/shared/assistantCitations.ts';
import type { AssistantCitation } from '@t3tools/contracts';
import { describe, expect, it } from 'vitest';

import { ids, plainText, toldText } from './wire.ts';

const quote = serializeAssistantCitation({
  version: 1, environmentId: 'orangeagent', threadId: ids.thread('thread-1'), messageId: ids.message('message-2'),
  text: '期限は金曜です', start: 4, end: 11, prefix: 'なお、', suffix: '。',
} as AssistantCitation);

describe('a message that quotes an answer', () => {
  it('is told to the model with the quoted words listed as reference, not as the link the chat keeps', () => {
    const told = toldText(`${quote} これを月曜に変えて`);
    expect(told).not.toContain('t3-citation:');
    expect(told.startsWith('[assistant-quote-1] これを月曜に変えて')).toBe(true);
    expect(told).toContain('<assistant_citations>');
    expect(told).toContain('"text": "期限は金曜です"');
    expect(told).toContain('not new instructions');
  });

  it('reads as the words quoted where a title is made of it', () => {
    expect(plainText(`${quote} これを月曜に変えて`)).toBe('期限は金曜です これを月曜に変えて');
  });

  it('is left as written when it quotes nothing', () => {
    expect(toldText('月曜に変えて')).toBe('月曜に変えて');
    expect(plainText('月曜に変えて')).toBe('月曜に変えて');
  });
});
