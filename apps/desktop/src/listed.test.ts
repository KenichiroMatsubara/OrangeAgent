import { describe, expect, it } from 'vitest';

import { add, addGroup, changeGroup, move, moveGroup, NOTHING, remove, removeGroup, rowsOf, sortGroup, type Listed } from './listed';

const LIST: Listed = add(add(addGroup(addGroup(NOTHING, 'w', '仕事'), 'p', '個人'), ['/d/one', '/d/two']), ['/d/web', '/d/api'], 'w');

/** The list as it is read down the screen. */
const read = (listed: Listed, query = ''): string[] => rowsOf(listed, query).map((row) => (row.kind === 'group' ? `[${row.group.name} ${row.count}]` : row.root));

describe('the list of repositories', () => {
  it('lists those in no group first, then each group with its own', () => {
    expect(read(LIST)).toEqual(['/d/one', '/d/two', '[仕事 2]', '/d/web', '/d/api', '[個人 0]']);
  });

  it('keeps one listed already where it is', () => {
    expect(add(LIST, ['/d/web'])).toBe(LIST);
    expect(read(add(LIST, ['/d/new', '/d/new']))).toEqual(['/d/one', '/d/two', '/d/new', '[仕事 2]', '/d/web', '/d/api', '[個人 0]']);
  });

  it('moves a repository before another, into another group, or to its end', () => {
    expect(read(move(LIST, '/d/two', null, '/d/one')).slice(0, 2)).toEqual(['/d/two', '/d/one']);
    expect(read(move(LIST, '/d/one', 'w', '/d/api'))).toEqual(['/d/two', '[仕事 3]', '/d/web', '/d/one', '/d/api', '[個人 0]']);
    expect(read(move(LIST, '/d/web', 'p'))).toEqual(['/d/one', '/d/two', '[仕事 1]', '/d/api', '[個人 1]', '/d/web']);
    expect(move(LIST, '/d/one', null, '/d/one')).toBe(LIST);
  });

  it('moves a group, and leaves its repositories in the list when it is taken away', () => {
    expect(read(moveGroup(LIST, 'p', 'w'))).toEqual(['/d/one', '/d/two', '[個人 0]', '[仕事 2]', '/d/web', '/d/api']);
    expect(read(removeGroup(LIST, 'w'))).toEqual(['/d/one', '/d/two', '/d/web', '/d/api', '[個人 0]']);
    expect(read(remove(LIST, '/d/web'))).toEqual(['/d/one', '/d/two', '[仕事 1]', '/d/api', '[個人 0]']);
  });

  it('sorts one group by name and leaves the others as they are', () => {
    expect(read(sortGroup(LIST, 'w'))).toEqual(['/d/one', '/d/two', '[仕事 2]', '/d/api', '/d/web', '[個人 0]']);
  });

  it('hides what a closed group holds, but still finds it by typing', () => {
    const closed = changeGroup(LIST, 'w', { closed: true });
    expect(read(closed)).toEqual(['/d/one', '/d/two', '[仕事 2]', '[個人 0]']);
    expect(read(closed, 'd API')).toEqual(['[仕事 1]', '/d/api']);
  });
});
