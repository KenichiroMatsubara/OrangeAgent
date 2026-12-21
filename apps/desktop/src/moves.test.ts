import { describe, expect, it } from 'vitest';

import type { Branch, Change, Status } from './git';
import { asideOn, branchMoves, commitMoves, indexOf, lost, seek } from './moves';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const on: Status = { repository: true, top: '/repo', branch: 'main', oid: HEAD, upstream: null, ahead: 0, behind: 0, state: null, files: [] };
const branch = (name: string, extra: Partial<Branch> = {}): Branch => ({ name, remote: false, current: false, hash: OTHER.slice(0, 7), upstream: null, ahead: 0, behind: 0, gone: false, worktree: null, merged: false, time: 0, subject: '', ...extra });
const change = (path: string, index: string, work: string): Change => ({ path, orig: null, index, work, conflicted: false });

describe('what a commit offers the branch checked out', () => {
  it('offers everything from a commit the branch is not at', () => {
    expect(commitMoves(on, OTHER)).toEqual({ merge: true, rebase: true, pick: true, revert: true, reset: true, why: null });
  });

  it('offers only a revert of the commit the branch is at', () => {
    expect(commitMoves(on, HEAD)).toEqual({ merge: false, rebase: false, pick: false, revert: true, reset: false, why: null });
  });

  it('offers nothing with no branch checked out, or in the middle of a merge, and says why', () => {
    const detached = commitMoves({ ...on, branch: null }, OTHER);
    expect(detached).toMatchObject({ merge: false, rebase: false, pick: false, revert: false, reset: false });
    expect(detached.why).toContain('チェックアウト');
    const merging = commitMoves({ ...on, state: 'merge' }, OTHER);
    expect(merging).toMatchObject({ merge: false, revert: false, reset: false });
    expect(merging.why).toContain('途中');
  });
});

describe('what a branch of the list offers', () => {
  it('offers another branch to check out, merge, rebase onto, and delete', () => {
    expect(branchMoves(on, branch('side'))).toEqual({ checkout: true, merge: true, rebase: true, remove: true, why: null });
  });

  it('offers nothing of the branch checked out', () => {
    expect(branchMoves(on, branch('main', { current: true, hash: HEAD.slice(0, 7) }))).toEqual({ checkout: false, merge: false, rebase: false, remove: false, why: null });
  });

  it('does not merge a branch at the same commit, and does not delete one another worktree has checked out', () => {
    expect(branchMoves(on, branch('same', { hash: HEAD.slice(0, 7) }))).toMatchObject({ checkout: true, merge: false, rebase: false, remove: true });
    expect(branchMoves(on, branch('origin/side', { remote: true }))).toMatchObject({ checkout: true, merge: true, rebase: true, remove: true });
    expect(branchMoves(on, branch('there', { worktree: '/w' }))).toMatchObject({ merge: true, remove: false });
  });

  it('still checks a branch out with none checked out, which is the way back to one', () => {
    expect(branchMoves({ ...on, branch: null }, branch('side'))).toMatchObject({ checkout: true, merge: false, rebase: false, remove: true });
    expect(branchMoves({ ...on, state: 'rebase' }, branch('side'))).toMatchObject({ checkout: false, merge: false, rebase: false });
  });
});

describe('what a hard reset throws away', () => {
  it('lists the changes not committed, without the files git does not track', () => {
    const text = lost({ ...on, files: [change('a.ts', 'M', '.'), change('b.ts', '.', 'M'), change('new.ts', '?', '?')] });
    expect(text.split('\n')).toEqual(['コミットしていない変更も消えます（2 個）：', 'a.ts', 'b.ts']);
  });

  it('cuts a long list short and says how many more', () => {
    const files = Array.from({ length: 11 }, (_, index) => change(`f${index}.ts`, '.', 'M'));
    const lines = lost({ ...on, files }).split('\n');
    expect(lines).toHaveLength(10);
    expect(lines[9]).toBe('ほか 3 個');
  });

  it('says so when nothing is changed', () => {
    expect(lost({ ...on, files: [change('new.ts', '?', '?')] })).toBe('コミットしていない変更はありません。');
  });
});

describe('finding a branch\'s newest commit', () => {
  const history = Array.from({ length: 7 }, (_, index) => ({ hash: `${index}`.repeat(40) }));
  const pages = (size: number, calls: number[] = []): ((skip: number) => Promise<ReadonlyArray<{ readonly hash: string }>>) => (skip) => {
    calls.push(skip);
    return Promise.resolve(history.slice(skip, skip + size));
  };

  it('finds a commit by the short hash git prints for a branch', () => {
    expect(indexOf(history, '2222222')).toBe(2);
    expect(indexOf(history, 'abc')).toBe(-1);
    expect(indexOf(history, '')).toBe(-1);
  });

  it('reads nothing when the commit is already there', async () => {
    const calls: number[] = [];
    const sought = await seek('1111111', history.slice(0, 3), true, pages(3, calls), 3, 100);
    expect(sought).toMatchObject({ index: 1, more: true });
    expect(calls).toEqual([]);
  });

  it('reads on page by page until the commit is there', async () => {
    const calls: number[] = [];
    const sought = await seek('5555555', history.slice(0, 2), true, pages(2, calls), 2, 100);
    expect(calls).toEqual([2, 4]);
    expect(sought.index).toBe(5);
    expect(sought.commits).toHaveLength(6);
    expect(sought.more).toBe(true);
  });

  it('stops at the end of the history without the commit', async () => {
    const sought = await seek('fffffff', history.slice(0, 2), true, pages(2), 2, 100);
    expect(sought).toMatchObject({ index: -1, more: false });
    expect(sought.commits).toHaveLength(7);
  });

  it('stops reading once past the limit', async () => {
    const calls: number[] = [];
    const sought = await seek('6666666', history.slice(0, 2), true, pages(2, calls), 2, 4);
    expect(calls).toEqual([2]);
    expect(sought).toMatchObject({ index: -1, more: true });
  });
});

describe('changes put aside on a branch', () => {
  it('knows the branch by how git words it, with a message or without', () => {
    const stashes = [{ subject: 'WIP on feature/a: abc1234 Add a thing' }, { subject: 'On main: later' }];
    expect(asideOn(stashes, 'feature/a')).toBe(true);
    expect(asideOn(stashes, 'main')).toBe(true);
    expect(asideOn(stashes, 'feature')).toBe(false);
    expect(asideOn([], 'main')).toBe(false);
  });
});
