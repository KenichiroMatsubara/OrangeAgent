import { describe, expect, it } from 'vitest';

import type { Branch } from './git';
import { choose, finished, keyOf, treeRows } from './tree';

const branch = (name: string, more: Partial<Branch> = {}): Branch => ({ name, remote: false, current: false, hash: 'abc1234', upstream: null, ahead: 0, behind: 0, gone: false, time: 0, worktree: null, merged: false, subject: '', ...more });

const LOCAL = [branch('main', { time: 5 }), branch('feature/b', { time: 9 }), branch('feature/a', { time: 1 }), branch('claude/fix/x', { time: 3 })];

/** The rows as they are read, each indented by its depth. */
const read = (branches: ReadonlyArray<Branch>, shown: Partial<Parameters<typeof treeRows>[1]> = {}): string[] =>
  treeRows(branches, { closed: new Set(), order: 'name', query: '', ...shown }).map((row) => `${'  '.repeat(row.depth)}${row.name}${row.kind === 'folder' ? `/ ${row.branches.length}` : ''}`);

describe('the branches as a tree', () => {
  it('makes a folder of each part of a name, as deep as the name goes', () => {
    expect(read(LOCAL)).toEqual(['claude/ 1', '  fix/ 1', '    x', 'feature/ 2', '  a', '  b', 'main']);
  });

  it('puts the folder or branch committed to last first when asked to', () => {
    expect(read(LOCAL, { order: 'recent' })).toEqual(['feature/ 2', '  b', '  a', 'main', 'claude/ 1', '  fix/ 1', '    x']);
  });

  it('keeps what a closed folder holds out of sight, until something is typed', () => {
    const closed = new Set(['local:feature/', 'local:claude/']);
    expect(read(LOCAL, { closed })).toEqual(['claude/ 1', 'feature/ 2', 'main']);
    expect(read(LOCAL, { closed, query: 'feature/A' })).toEqual(['feature/ 1', '  a']);
  });

  it('keeps a remote apart from a local folder of the same name', () => {
    const rows = treeRows([branch('origin/main', { remote: true })], { closed: new Set(['local:origin/']), order: 'name', query: '' });
    expect(rows.map((row) => row.key)).toEqual(['remote:origin/', 'remote:origin/main']);
  });

  it('chooses one, one more or less, or all between two', () => {
    const keys = ['a', 'b', 'c', 'd'];
    expect([...choose(new Set(['a']), keys, 'c', 'a', 'one')]).toEqual(['c']);
    expect([...choose(new Set(['a']), keys, 'c', 'a', 'toggle')]).toEqual(['a', 'c']);
    expect([...choose(new Set(['a', 'c']), keys, 'c', 'a', 'toggle')]).toEqual(['a']);
    expect([...choose(new Set(['d']), keys, 'b', 'd', 'range')]).toEqual(['b', 'c', 'd']);
    expect([...choose(new Set(), keys, 'b', null, 'range')]).toEqual(['b']);
  });

  it('names the branches whose work is done, but none checked out anywhere', () => {
    const list = [branch('merged', { merged: true }), branch('gone', { gone: true }), branch('here', { merged: true, current: true }), branch('there', { gone: true, worktree: '/w' }), branch('open'), branch('origin/x', { remote: true, merged: true })];
    expect(finished(list).map(keyOf)).toEqual(['local:merged', 'local:gone']);
  });
});
