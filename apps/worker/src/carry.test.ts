import { describe, expect, it } from 'vitest';

import { OPENING_CHARACTERS } from '@mail/harness';

import { carried } from './carry';
import type { TurnMessage } from './turns';

const acts = (tool: string): boolean => tool === 'mail.send';
const long = 'あ'.repeat(OPENING_CHARACTERS * 3);

/** One answer: it searched, read a long mail with a file, sent a mail, and answered. */
const exchange = (): TurnMessage[] => [
  { role: 'assistant', content: '探します。', toolCalls: [{ id: 'c1', name: 'mail.search', arguments: '{"query":"総会"}' }], replay: { kind: 'pi', message: { role: 'assistant' } as never } },
  { role: 'tool', name: 'mail.search', toolCallId: 'c1', content: '{"messages":[{"id":"m1"}]}' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'mail.read', arguments: '{"id":"m1"}' }], replay: { kind: 'pi', message: { role: 'assistant' } as never } },
  { role: 'tool', name: 'mail.read', toolCallId: 'c2', content: long, attachments: [{ filename: '議案.pdf', mediaType: 'application/pdf', bytes: new Uint8Array([1]) }] },
  { role: 'user', content: '返信もしておいて' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'mail.send', arguments: '{"to":"a@example.com"}' }], replay: { kind: 'pi', message: { role: 'assistant' } as never } },
  { role: 'tool', name: 'mail.send', toolCallId: 'c3', content: long },
  { role: 'assistant', content: '返信しました。', replay: { kind: 'pi', message: { role: 'assistant' } as never } },
];

describe('what an answer carries on', () => {
  it('carries everything as it was at the fullest level', () => {
    expect(carried('all', exchange(), acts)).toEqual(exchange());
  });

  it('keeps every turn as the provider wrote it and cuts only the results of calls that read, naming the files they handed', () => {
    const kept = carried('fold', exchange(), acts);
    expect(kept.map((message) => message.role)).toEqual(exchange().map((message) => message.role));
    // Reasoning and signatures travel in the provider's own record, which stays on every turn.
    expect(kept.filter((message) => message.role === 'assistant').every((message) => message.replay !== undefined)).toBe(true);
    expect(kept[1]?.content).toBe('{"messages":[{"id":"m1"}]}');
    const read = kept[3];
    expect(read?.content.startsWith('あ'.repeat(OPENING_CHARACTERS))).toBe(true);
    expect(read?.content).toContain(`${OPENING_CHARACTERS * 2} more characters of this result were not carried`);
    expect(read?.content).toContain('議案.pdf');
    expect(read?.attachments).toBeUndefined();
    // A call that wrote keeps its whole result.
    expect(kept[6]?.content).toBe(long);
  });

  it('keeps the words and the calls that wrote, without reasoning or the calls that read', () => {
    expect(carried('ledger', exchange(), acts)).toEqual([
      { role: 'assistant', content: '探します。' },
      { role: 'user', content: '返信もしておいて' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'mail.send', arguments: '{"to":"a@example.com"}' }] },
      { role: 'tool', name: 'mail.send', toolCallId: 'c3', content: long },
      { role: 'assistant', content: '返信しました。' },
    ]);
  });

  it('joins words left side by side into one turn', () => {
    const kept = carried('ledger', [
      { role: 'assistant', content: '調べます。', toolCalls: [{ id: 'c1', name: 'mail.search', arguments: '{}' }] },
      { role: 'tool', name: 'mail.search', toolCallId: 'c1', content: '[]' },
      { role: 'assistant', content: '見つかりませんでした。' },
    ], acts);
    expect(kept).toEqual([{ role: 'assistant', content: '調べます。\n\n見つかりませんでした。' }]);
  });

  it('keeps, at the last level too, each call that wrote with the opening of what it answered: no level carries the words alone', () => {
    const kept = carried('gist', exchange(), acts);
    expect(kept.map((message) => [message.role, message.toolCalls?.map((call) => call.name)])).toEqual([
      ['assistant', undefined], ['user', undefined], ['assistant', ['mail.send']], ['tool', undefined], ['assistant', undefined],
    ]);
    expect(kept[3]?.content).toContain('were not carried into later turns');
  });
});
