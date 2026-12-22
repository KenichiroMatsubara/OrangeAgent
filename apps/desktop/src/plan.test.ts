import { describe, expect, it } from 'vitest';

import { asked, changed, mark, messageOf, rename, sentAgain, shift, stepsOf, wrong, type Made, type Step } from './plan';

const commits: ReadonlyArray<Made> = ['a', 'b', 'c'].map((name, index) => ({ hash: name, author: 'T', time: index, message: `does ${name}`, sent: index === 0 }));
const start = stepsOf(commits);
const drawn = (steps: ReadonlyArray<Step>): string => steps.map((step) => `${step.how} ${step.hash}`).join(', ');

describe('arranging commits', () => {
  it('has nothing to do until something is changed', () => {
    expect(changed(start, commits)).toBe(false);
    expect(changed(rename(start, 1, 'does b'), commits)).toBe(false);
    expect(changed(rename(start, 1, 'other'), commits)).toBe(true);
    expect(changed(shift(start, 0, 1), commits)).toBe(true);
  });

  it('puts the messages of folded commits together, after one written by hand too', () => {
    const folded = mark(mark(start, 1, 'fold'), 2, 'fold');
    expect(messageOf(folded, 0)).toBe('does a\n\ndoes b\n\ndoes c');
    expect(messageOf(mark(rename(start, 0, 'mine'), 1, 'fold'), 0)).toBe('mine\n\ndoes b');
    expect(messageOf(mark(folded, 1, 'drop'), 0)).toBe('does a\n\ndoes c');
    expect(asked(folded).map((step) => step.message)).toEqual(['does a\n\ndoes b\n\ndoes c', null, null]);
  });

  it('never leaves the oldest kept one folded into nothing', () => {
    expect(mark(start, 0, 'fold')).toBe(start);
    expect(drawn(shift(mark(start, 1, 'fold'), 1, -1))).toBe('keep b, keep a, keep c');
    expect(drawn(mark(mark(start, 1, 'fold'), 0, 'drop'))).toBe('drop a, keep b, keep c');
  });

  it('says why it cannot be done', () => {
    expect(wrong(start)).toBeNull();
    expect(wrong(start.map((step) => ({ ...step, how: 'drop' })))).toContain('1つは');
    expect(wrong(rename(start, 1, ' '))).toContain('空');
  });

  it('counts the sent commits that would be made again', () => {
    expect(sentAgain(start, commits)).toBe(0);
    expect(sentAgain(rename(start, 1, 'x'), commits)).toBe(0);
    expect(sentAgain(rename(start, 0, 'x'), commits)).toBe(1);
    expect(sentAgain(mark(start, 1, 'fold'), commits)).toBe(1);
  });
});
