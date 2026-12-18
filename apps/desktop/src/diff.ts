/**
 * One file's change as git prints it (a unified diff), read into hunks and lines, and written
 * back as a patch of only some of it: that is how one hunk, or a few chosen lines, are staged,
 * unstaged, or thrown away (`git apply`).
 */

export interface DiffLine {
  /** `note` is git's own remark on the line before it, such as "\ No newline at end of file". */
  readonly kind: 'context' | 'add' | 'remove' | 'note';
  readonly text: string;
  readonly old: number | null;
  readonly new: number | null;
}

export interface Hunk {
  /** The whole `@@ -a,b +c,d @@ words` line. */
  readonly header: string;
  readonly oldStart: number;
  readonly newStart: number;
  readonly lines: ReadonlyArray<DiffLine>;
}

export interface FileDiff {
  /** The lines before the first hunk: `diff --git`, the modes, `---`, and `+++`. */
  readonly header: ReadonlyArray<string>;
  readonly hunks: ReadonlyArray<Hunk>;
  /** Whether git says the file is not text, and so shows no lines. */
  readonly binary: boolean;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

/** Reads the diff of one file. Text before its first hunk is its header, whatever it holds. */
export const parseDiff = (patch: string): FileDiff => {
  const header: string[] = [];
  const hunks: Hunk[] = [];
  let lines: DiffLine[] | null = null;
  let old = 0;
  let fresh = 0;
  let binary = false;
  for (const raw of patch.split('\n')) {
    const start = HUNK.exec(raw);
    if (start) {
      old = Number(start[1]);
      fresh = Number(start[2]);
      lines = [];
      hunks.push({ header: raw, oldStart: old, newStart: fresh, lines });
      continue;
    }
    if (lines === null) {
      if (raw.startsWith('Binary files ') || raw.startsWith('GIT binary patch')) binary = true;
      if (raw !== '') header.push(raw);
      continue;
    }
    const mark = raw[0];
    if (mark === '+') lines.push({ kind: 'add', text: raw.slice(1), old: null, new: fresh++ });
    else if (mark === '-') lines.push({ kind: 'remove', text: raw.slice(1), old: old++, new: null });
    else if (mark === ' ') lines.push({ kind: 'context', text: raw.slice(1), old: old++, new: fresh++ });
    else if (mark === '\\') lines.push({ kind: 'note', text: raw, old: null, new: null });
    // An empty string is the end of the text, or a context line whose single space an editor stripped.
    else if (raw === '' && lines.length > 0 && hunks.length > 0) continue;
  }
  return { header, hunks, binary };
};

const MARKS: Readonly<Record<DiffLine['kind'], string>> = { context: ' ', add: '+', remove: '-', note: '' };

const written = (line: DiffLine): string => `${MARKS[line.kind]}${line.text}`;

/**
 * A patch of one hunk holding only the changed lines `chosen` names by their index in the hunk;
 * with no `chosen`, the whole hunk. A change left out stays as it is on the side the patch is
 * applied to: when the patch is put in (`reverse` false) an added line left out is dropped and a
 * removed one becomes context; when it is taken out, the other way round.
 *
 * Null when nothing of the hunk is chosen.
 */
export const hunkPatch = (file: FileDiff, hunk: Hunk, chosen: ReadonlySet<number> | null, reverse: boolean): string | null => {
  const body: string[] = [];
  let kept = false;
  let changed = false;
  let oldCount = 0;
  let newCount = 0;
  hunk.lines.forEach((line, index) => {
    if (line.kind === 'note') {
      // git's remark belongs to the line before it and goes where that line went.
      if (kept) body.push(line.text);
      return;
    }
    const picked = line.kind === 'context' || chosen === null || chosen.has(index);
    const dropped = line.kind === (reverse ? 'remove' : 'add');
    if (!picked && dropped) {
      kept = false;
      return;
    }
    kept = true;
    const kind: DiffLine['kind'] = picked ? line.kind : 'context';
    if (kind !== 'context') changed = true;
    if (kind !== 'add') oldCount += 1;
    if (kind !== 'remove') newCount += 1;
    body.push(written({ ...line, kind }));
  });
  if (!changed) return null;
  const words = hunk.header.replace(HUNK, '').trimStart();
  const head = `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@${words ? ` ${words}` : ''}`;
  return `${[...file.header, head, ...body].join('\n')}\n`;
};

/** How many lines a file's change adds and removes. */
export const countLines = (file: FileDiff): { readonly added: number; readonly removed: number } => {
  let added = 0;
  let removed = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') added += 1;
      if (line.kind === 'remove') removed += 1;
    }
  }
  return { added, removed };
};

export interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * The part of a line that differs from the line it replaced: what is left between the two lines'
 * common start and common end. Null when one of them is the whole line, or nearly all of both
 * differ, since marking that would say nothing.
 */
export const changedSpan = (before: string, after: string): { readonly before: Span; readonly after: Span } | null => {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < limit - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  if (start + end < Math.max(4, limit * 0.3)) return null;
  return { before: { start, end: before.length - end }, after: { start, end: after.length - end } };
};

/**
 * Which removed line each added line of a hunk replaced, by the lines' indexes: a run of removed
 * lines followed at once by a run of as many added lines pairs them in order.
 */
export const pairLines = (hunk: Hunk): ReadonlyMap<number, number> => {
  const pairs = new Map<number, number>();
  let index = 0;
  while (index < hunk.lines.length) {
    if (hunk.lines[index]?.kind !== 'remove') {
      index += 1;
      continue;
    }
    const removedFrom = index;
    while (hunk.lines[index]?.kind === 'remove') index += 1;
    const addedFrom = index;
    while (hunk.lines[index]?.kind === 'add') index += 1;
    if (addedFrom - removedFrom !== index - addedFrom) continue;
    for (let offset = 0; offset < addedFrom - removedFrom; offset += 1) {
      pairs.set(removedFrom + offset, addedFrom + offset);
      pairs.set(addedFrom + offset, removedFrom + offset);
    }
  }
  return pairs;
};
