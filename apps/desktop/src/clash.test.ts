import { describe, expect, it } from 'vitest';

import { joinParts, parseClashes, sidesOf, taken, withBases, type Clash } from './clash';

const FILE = ['top', '<<<<<<< HEAD', 'mine', '=======', 'theirs', 'more', '>>>>>>> side', 'middle', '<<<<<<< HEAD', '=======', 'added', '>>>>>>> side', ''].join('\n');

const clashes = (text: string): ReadonlyArray<Clash> => parseClashes(text).filter((part) => part.kind === 'clash');

describe('clashes', () => {
  it('reads what each side has and writes the file back as it was', () => {
    expect(clashes(FILE).map(({ ours, theirs, base, oursName, theirsName }) => ({ ours, theirs, base, oursName, theirsName }))).toEqual([
      { ours: ['mine'], theirs: ['theirs', 'more'], base: null, oursName: 'HEAD', theirsName: 'side' },
      { ours: [], theirs: ['added'], base: null, oursName: 'HEAD', theirsName: 'side' },
    ]);
    expect(joinParts(parseClashes(FILE), new Map())).toBe(FILE);
  });

  it('writes what was chosen for one and leaves the other marked', () => {
    const parts = parseClashes(FILE);
    const [first] = clashes(FILE);
    if (!first) throw new Error('no clash');
    expect(joinParts(parts, new Map([[1, taken(first, 'reverse')]]))).toBe(['top', 'theirs', 'more', 'mine', 'middle', '<<<<<<< HEAD', '=======', 'added', '>>>>>>> side', ''].join('\n'));
    expect(joinParts(parts, new Map([[1, []], [3, ['added']]]))).toBe('top\nmiddle\nadded\n');
  });

  it('reads what was there before, and keeps the ends of lines as they are', () => {
    const text = '<<<<<<< HEAD\r\na\r\n||||||| 123\r\nold\r\n=======\r\nb\r\n>>>>>>> side\r\n';
    expect(clashes(text)[0]).toMatchObject({ ours: ['a\r'], base: ['old\r'], theirs: ['b\r'], theirsName: 'side' });
    expect(joinParts(parseClashes(text), new Map([[0, ['a\r']]]))).toBe('a\r\n');
  });

  it('takes a mark with no end, and a line of equals signs, as text', () => {
    for (const text of ['<<<<<<< HEAD\nmine\n=======\n', 'Title\n=======\ntext\n']) {
      expect(clashes(text)).toEqual([]);
      expect(joinParts(parseClashes(text), new Map())).toBe(text);
    }
    expect(clashes(`<<<<<<< lone\n${FILE}`)).toHaveLength(2);
  });

  it('finds what was there before in the sides merged again', () => {
    const remade = ['top', '<<<<<<< a', 'mine', '||||||| b', 'old', '=======', 'theirs', 'more', '>>>>>>> c', 'middle', '<<<<<<< a', '||||||| b', '=======', 'added', '>>>>>>> c', ''].join('\n');
    expect(withBases(parseClashes(FILE), remade).flatMap((part) => (part.kind === 'clash' ? [part.base] : []))).toEqual([['old'], []]);
    expect(withBases(parseClashes(FILE), null)).toEqual(parseClashes(FILE));
  });

  it('names the sides the other way round in a rebase', () => {
    expect(sidesOf('merge', 'main').ours).toContain('main');
    expect(sidesOf('rebase', null)).toEqual({ ours: 'リベース先', theirs: '載せ直しているコミット' });
  });
});
