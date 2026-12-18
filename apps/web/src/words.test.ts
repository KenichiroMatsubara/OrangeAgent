import { MODEL_EFFORTS, TOOL_LABELS } from '@mail/domain';
import { labelPhrase } from '@mail/t3chat/words';
import { describe, expect, it } from 'vitest';

import { words } from './words';

describe("OrangeAgent's words for the chat", () => {
  it("gives every tool a label the chat can say as what a call is doing, did, or failed to do", () => {
    const unsaid = Object.values(TOOL_LABELS).filter((label) => labelPhrase(label) === null);
    expect(unsaid).toEqual([]);
  });

  it('reads a tool, a model, and a level of effort as every other screen does', () => {
    expect(words.toolLabels['mail.send']).toBe('メールを送る');
    expect(words.toolLabel('notion.search')).toBe('notion の search');
    expect(words.modelLabel('claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(words.shortModelLabel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(MODEL_EFFORTS.map(words.effortLabel)).toEqual(['考えない', '最小限', '低い', 'ふつう', '高い', 'とても高い', '最大']);
  });

  it('shows a level it has no word for by its own name', () => {
    expect(words.effortLabel('turbo')).toBe('turbo');
  });
});
