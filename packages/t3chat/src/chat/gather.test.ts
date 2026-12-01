import { ARTIFACT_CARD_TYPE } from '@mail/domain';
import { describe, expect, it } from 'vitest';

import type { TimelineEntry } from '~/session-logic';

import { cardArtifact, gatherArtifacts } from './gather.ts';

const answer = (id: string, runId: string, text: string): TimelineEntry =>
  ({ id, kind: 'message', createdAt: '2026-12-01T00:00:00.000Z', message: { id, role: 'assistant', text, runId, streaming: false } }) as unknown as TimelineEntry;

const call = (id: string, runId: string, toolName: string, input: unknown, status = 'completed'): TimelineEntry =>
  ({ id, kind: 'work', createdAt: '2026-12-01T00:00:00.000Z', entry: { id, runId, toolLifecycleStatus: status, structuredPayload: { type: 'dynamic_tool', toolName, input } } }) as unknown as TimelineEntry;

const cards = (entries: ReadonlyArray<TimelineEntry>, id: string): ReadonlyArray<unknown> => {
  const entry = entries.find((candidate) => candidate.id === id);
  return entry?.kind === 'message' ? (entry.message.attachments ?? []).map((file) => ('mimeType' in file ? cardArtifact(file) : null)) : [];
};

describe('the Artifacts an answer wrote', () => {
  it('are offered under the answer’s last words, once each, by the title it was last written under', () => {
    const entries = gatherArtifacts([
      answer('a1', 'run-1', '作ります。'),
      call('w1', 'run-1', 'artifact.write', { name: 'visitor-log', title: '来客簿', html: '<p>1</p>' }),
      call('w2', 'run-1', 'artifact.write', { name: 'visitor-log', title: '来客の記録', html: '<p>2</p>' }),
      call('w3', 'run-1', 'artifact.write', { name: 'todo', html: '<p>3</p>' }),
      answer('a2', 'run-1', '作りました。'),
      answer('b1', 'run-2', '別の答え'),
    ]);

    expect(cards(entries, 'a1')).toEqual([]);
    expect(cards(entries, 'a2')).toEqual([{ name: 'visitor-log', title: '来客の記録' }, { name: 'todo', title: 'todo' }]);
    expect(cards(entries, 'b1')).toEqual([]);
  });

  it('are not offered for a call that failed, was declined, or is still running, nor for any other tool', () => {
    const entries = [
      call('w1', 'run-1', 'artifact.write', { name: 'failed', title: 'x' }, 'failed'),
      call('w2', 'run-1', 'artifact.write', { name: 'running', title: 'x' }, 'inProgress'),
      call('w3', 'run-1', 'artifact.save', { name: 'saved', changes: [] }),
      call('w4', 'run-1', 'artifact.write', { title: 'no name' }),
      answer('a1', 'run-1', '終わりました。'),
    ];

    expect(gatherArtifacts(entries)).toBe(entries);
  });

  it('are told from a file by the card’s type', () => {
    expect(cardArtifact({ id: 'artifact:visitor-log', name: '来客の記録', mimeType: ARTIFACT_CARD_TYPE })).toEqual({ name: 'visitor-log', title: '来客の記録' });
    expect(cardArtifact({ id: 'artifact:visitor-log', name: '来客の記録.html', mimeType: 'text/html' })).toBeNull();
  });
});
