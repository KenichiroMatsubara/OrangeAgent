import { describe, expect, it } from 'vitest';

import { besides, changedSpan, countLines, hunkPatch, lineMarks, pairLines, parseDiff, patchName } from './diff';

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,5 +1,6 @@ const top = 1;',
  ' one',
  '-two',
  '+TWO',
  '+two and a half',
  ' three',
  '-four',
  ' five',
  '@@ -20,2 +21,3 @@',
  ' twenty',
  '+added',
  ' last',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('a file\'s diff', () => {
  it('reads hunks, the number of each line on each side, and git\'s remark on the last line', () => {
    const file = parseDiff(PATCH);
    expect(file.header).toHaveLength(4);
    expect(file.hunks.map((hunk) => [hunk.oldStart, hunk.newStart, hunk.lines.length])).toEqual([[1, 1, 7], [20, 21, 4]]);
    expect(file.hunks[0]?.lines.map((line) => [line.kind, line.old, line.new])).toEqual([
      ['context', 1, 1], ['remove', 2, null], ['add', null, 2], ['add', null, 3], ['context', 3, 4], ['remove', 4, null], ['context', 5, 5],
    ]);
    expect(file.hunks[1]?.lines[3]).toEqual({ kind: 'note', text: '\\ No newline at end of file', old: null, new: null });
    expect(countLines(file)).toEqual({ added: 3, removed: 2 });
    expect(file.binary).toBe(false);
  });

  it('knows a file that is not text', () => {
    expect(parseDiff('diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\n').binary).toBe(true);
  });

  it('writes a whole hunk back as a patch git can apply', () => {
    const file = parseDiff(PATCH);
    const hunk = file.hunks[1];
    if (!hunk) throw new Error('no hunk');
    expect(hunkPatch(file, hunk, null, false)).toBe([
      'diff --git a/src/a.ts b/src/a.ts', 'index 1111111..2222222 100644', '--- a/src/a.ts', '+++ b/src/a.ts',
      '@@ -20,2 +21,3 @@', ' twenty', '+added', ' last', '\\ No newline at end of file', '',
    ].join('\n'));
  });

  it('puts in only the lines chosen: an added line left out is dropped, a removed one stays as it is', () => {
    const file = parseDiff(PATCH);
    const hunk = file.hunks[0];
    if (!hunk) throw new Error('no hunk');
    // Chosen: "-two" and "+TWO". Left out: "+two and a half" and "-four".
    const patch = hunkPatch(file, hunk, new Set([1, 2]), false);
    expect(patch?.split('\n').slice(4)).toEqual(['@@ -1,5 +1,5 @@ const top = 1;', ' one', '-two', '+TWO', ' three', ' four', ' five', '']);
  });

  it('takes out only the lines chosen: a removed line left out is dropped, an added one stays', () => {
    const file = parseDiff(PATCH);
    const hunk = file.hunks[0];
    if (!hunk) throw new Error('no hunk');
    const patch = hunkPatch(file, hunk, new Set([3]), true);
    expect(patch?.split('\n').slice(4)).toEqual(['@@ -1,4 +1,5 @@ const top = 1;', ' one', ' TWO', '+two and a half', ' three', ' five', '']);
  });

  it('writes no patch when nothing of the hunk is chosen', () => {
    const file = parseDiff(PATCH);
    const hunk = file.hunks[0];
    if (!hunk) throw new Error('no hunk');
    expect(hunkPatch(file, hunk, new Set(), false)).toBeNull();
  });

  it('pairs a removed line with the added line that replaced it, and marks what differs between them', () => {
    const hunk = parseDiff('@@ -1,2 +1,2 @@\n-const total = count + 1;\n-b\n+const total = count + 2;\n+B\n').hunks[0];
    if (!hunk) throw new Error('no hunk');
    expect([...pairLines(hunk)]).toEqual([[0, 2], [2, 0], [1, 3], [3, 1]]);
    expect(changedSpan('const total = count + 1;', 'const total = count + 2;')).toEqual({ before: { start: 22, end: 23 }, after: { start: 22, end: 23 } });
    expect(changedSpan('b', 'B')).toBeNull();
  });
});

describe('the lines a change touched', () => {
  it('tells a line written over from one added, and marks the line after ones taken out', () => {
    expect(lineMarks(parseDiff(PATCH))).toEqual([
      { line: 2, kind: 'change', was: 'two' },
      { line: 3, kind: 'change', was: '' },
      { line: 5, kind: 'gone', was: 'four' },
      { line: 22, kind: 'add', was: '' },
    ]);
  });

  it('marks the last line when the end of the file was taken out, and every line of a new file', () => {
    const tail = ['@@ -3,3 +3,1 @@', ' kept', '-gone one', '-gone two', ''].join('\n');
    expect(lineMarks(parseDiff(tail))).toEqual([{ line: 3, kind: 'gone', was: 'gone one\ngone two' }]);
    const fresh = ['@@ -0,0 +1,2 @@', '+a', '+b', ''].join('\n');
    expect(lineMarks(parseDiff(fresh)).map((mark) => [mark.line, mark.kind])).toEqual([[1, 'add'], [2, 'add']]);
  });
});

describe('besides', () => {
  it('stands lines taken out beside the ones put in their place, and git\'s remark with its line', () => {
    const { hunks } = parseDiff(['--- a/x', '+++ b/x', '@@ -1,4 +1,3 @@', ' same', '-one', '-two', '\\ No newline at end of file', '+ONE', ' end', '+more'].join('\n'));
    const [hunk] = hunks;
    if (!hunk) throw new Error('no hunk');
    expect(besides(hunk)).toEqual([
      { before: 0, after: 0 },
      { before: 1, after: 4 },
      { before: 2, after: null },
      { before: 3, after: null },
      { before: 5, after: 5 },
      { before: null, after: 6 },
    ]);
  });
});

describe('a patch written to a file', () => {
  it('is called after its commit, without what a file name cannot have', () => {
    expect(patchName('Fix a/b: "it"  now')).toBe('Fix-a-b-it-now.patch');
    expect(patchName('競合を直す')).toBe('競合を直す.patch');
    expect(patchName('//')).toBe('changes.patch');
  });
});
