import { describe, expect, it } from 'vitest';

import { OPENING_CHARACTERS } from '@mail/harness';

import { carrySession } from './carry';

const FROM = 'aaaaaaaa-0000-4000-8000-000000000001';
const TO = 'bbbbbbbb-0000-4000-8000-000000000002';
const long = 'x'.repeat(OPENING_CHARACTERS * 3);

const line = (value: Record<string, unknown>): string => JSON.stringify({ sessionId: FROM, ...value });
const said = (uuid: string, parent: string | null, content: unknown[]): string => line({ type: 'assistant', uuid, parentUuid: parent, message: { role: 'assistant', content } });
const told = (uuid: string, parent: string | null, content: unknown, more: Record<string, unknown> = {}): string => line({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content }, ...more });

/** One answer of Claude Code's: it thought, read a file, ran a command, edited the file, and answered; then a second answer. */
const session = (): string => [
  line({ type: 'session-owner' }),
  told('u1', null, [{ type: 'text', text: '直して' }]),
  said('a1', 'u1', [{ type: 'thinking', thinking: '読む', signature: 's' }]),
  said('a2', 'a1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }]),
  told('r1', 'a2', [{ type: 'tool_result', tool_use_id: 't1', content: long }], { toolUseResult: { file: long }, sourceToolAssistantUUID: 'a2' }),
  said('a3', 'r1', [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm test' } }]),
  told('r2', 'a3', [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: long }] }], { toolUseResult: { stdout: long } }),
  said('a4', 'r2', [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'a.ts' } }]),
  told('r3', 'a4', [{ type: 'tool_result', tool_use_id: 't3', content: 'The file a.ts has been updated.' }], { toolUseResult: { ok: true } }),
  said('a5', 'r3', [{ type: 'text', text: '直しました。' }]),
  line({ type: 'last-prompt', leafUuid: 'a5' }),
  told('u2', 'a5', '次も'),
  said('a6', 'u2', [{ type: 'tool_use', id: 't4', name: 'Grep', input: { pattern: 'x' } }]),
  told('r4', 'a6', [{ type: 'tool_result', tool_use_id: 't4', content: long }]),
  said('a7', 'r4', [{ type: 'text', text: 'ありました。' }]),
  '',
].join('\n');

const read = (text: string): Array<Record<string, unknown>> => text.split('\n').filter(Boolean).map((entry) => JSON.parse(entry) as Record<string, unknown>);
const content = (entry: Record<string, unknown> | undefined): Array<Record<string, unknown>> => ((entry?.['message'] as { content: Array<Record<string, unknown>> }).content);
const byId = (text: string, uuid: string): Record<string, unknown> | undefined => read(text).find((entry) => entry['uuid'] === uuid);

describe('a session of the agent\'s, carried', () => {
  it('keeps the reasoning and every call and cuts the results that report what a call saw, under a new session of the same ids', () => {
    const carried = carrySession({ text: session(), from: FROM, to: TO, turns: [{ before: null, after: 'a5', level: 'fold' }] });
    if (!carried) throw new Error('nothing carried');
    const lines = read(carried.text);
    expect(lines.every((entry) => entry['sessionId'] === TO)).toBe(true);
    expect(lines.map((entry) => entry['uuid'] ?? entry['type'])).toEqual(['session-owner', 'u1', 'a1', 'a2', 'r1', 'a3', 'r2', 'a4', 'r3', 'a5', 'last-prompt', 'u2', 'a6', 'r4', 'a7']);
    expect(carried.gone.size).toBe(0);
    const file = content(byId(carried.text, 'r1'))[0];
    expect(String(file?.['content']).startsWith('x'.repeat(OPENING_CHARACTERS))).toBe(true);
    expect(String(file?.['content'])).toContain('were not carried into later turns');
    expect(byId(carried.text, 'r1')?.['toolUseResult']).toBeUndefined();
    // A command's output is a report too, and is cut the same way.
    expect(String(content(byId(carried.text, 'r2'))[0]?.['content']).length).toBeLessThan(long.length / 2);
    // An edit's result is kept as it is, and the answer after the one carried is not touched.
    expect(byId(carried.text, 'r3')).toEqual(byId(session(), 'r3') && { ...byId(session(), 'r3'), sessionId: TO });
    expect(content(byId(carried.text, 'r4'))[0]?.['content']).toBe(long);
  });

  it('leaves out the reasoning and the calls that only read, joining what is kept to the message kept before', () => {
    const carried = carrySession({ text: session(), from: FROM, to: TO, turns: [{ before: null, after: 'a5', level: 'ledger' }] });
    if (!carried) throw new Error('nothing carried');
    const lines = read(carried.text);
    expect(lines.flatMap((entry) => (entry['uuid'] ? [[entry['uuid'], entry['parentUuid']]] : []))).toEqual([
      ['u1', null], ['a3', 'u1'], ['r2', 'a3'], ['a4', 'r2'], ['r3', 'a4'], ['a5', 'r3'], ['u2', 'a5'], ['a6', 'u2'], ['r4', 'a6'], ['a7', 'r4'],
    ]);
    expect([...carried.gone]).toEqual([['a1', 'u1'], ['a2', 'u1'], ['r1', 'u1']]);
    // The command's call is kept, so its result is too, as its opening.
    expect(String(content(byId(carried.text, 'r2'))[0]?.['content'])).toContain('were not carried into later turns');
  });

  it('keeps, at the last level, the words and each call that wrote or acted with the opening of what it answered, and stands the message kept before in for one left out wherever it is named', () => {
    const carried = carrySession({ text: session(), from: FROM, to: TO, turns: [{ before: null, after: 'a5', level: 'gist' }, { before: 'a5', after: 'a7', level: 'gist' }] });
    if (!carried) throw new Error('nothing carried');
    expect(read(carried.text).flatMap((entry) => (entry['uuid'] ? [[entry['uuid'], entry['parentUuid']]] : []))).toEqual([
      ['u1', null], ['a3', 'u1'], ['r2', 'a3'], ['a4', 'r2'], ['r3', 'a4'], ['a5', 'r3'], ['u2', 'a5'], ['a7', 'u2'],
    ]);
    expect(carried.gone.get('r4')).toBe('u2');
  });

  it('carries nothing when every answer is carried whole, or its messages are not in the record', () => {
    expect(carrySession({ text: session(), from: FROM, to: TO, turns: [{ before: null, after: 'a5', level: 'all' }] })).toBeNull();
    expect(carrySession({ text: session(), from: FROM, to: TO, turns: [{ before: 'nowhere', after: 'a5', level: 'gist' }] })).toBeNull();
    expect(carrySession({ text: session(), from: FROM, to: TO, turns: [] })).toBeNull();
  });
});
