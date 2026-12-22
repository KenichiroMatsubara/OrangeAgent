/**
 * A file with git's marks of conflict in it, read into the parts both sides agree on and the
 * places where they clash, and written back with what was chosen for each place.
 */

/** Lines both sides agree on. */
export interface Agreed {
  readonly kind: 'agreed';
  readonly lines: ReadonlyArray<string>;
}

/** A place both sides changed. */
export interface Clash {
  readonly kind: 'clash';
  readonly ours: ReadonlyArray<string>;
  readonly theirs: ReadonlyArray<string>;
  /** What was there before either side changed it; null when git's marks do not say. */
  readonly base: ReadonlyArray<string> | null;
  /** What git calls each side beside its marks. */
  readonly oursName: string;
  readonly theirsName: string;
  /** The place as it stands in the file, marks and all, for one not decided yet. */
  readonly raw: ReadonlyArray<string>;
}

export type Part = Agreed | Clash;

const MARK = /^(<{7}|\|{7}|={7}|>{7})(?: (.*?))?\r?$/u;

interface Open {
  readonly raw: string[];
  readonly ours: string[];
  readonly theirs: string[];
  base: string[] | null;
  readonly oursName: string;
  into: 'ours' | 'base' | 'theirs';
}

/** Reads a file. A mark with no end to it is text like any other. */
export const parseClashes = (text: string): ReadonlyArray<Part> => {
  const parts: Part[] = [];
  let agreed: string[] = [];
  let open: Open | null = null;
  const close = (): void => {
    if (agreed.length > 0) parts.push({ kind: 'agreed', lines: agreed });
    agreed = [];
  };
  for (const line of text.split('\n')) {
    const mark = MARK.exec(line);
    const sign = mark?.[1]?.[0];
    if (open === null) {
      if (sign === '<') open = { raw: [line], ours: [], theirs: [], base: null, oursName: mark?.[2] ?? '', into: 'ours' };
      else agreed.push(line);
      continue;
    }
    if (sign === '<') {
      // One begun inside another: the first never ended, so it was not a mark.
      agreed.push(...open.raw);
      open = { raw: [line], ours: [], theirs: [], base: null, oursName: mark?.[2] ?? '', into: 'ours' };
      continue;
    }
    open.raw.push(line);
    if (sign === '|' && open.into === 'ours') {
      open.base = [];
      open.into = 'base';
      continue;
    }
    if (sign === '=' && open.into !== 'theirs') {
      open.into = 'theirs';
      continue;
    }
    if (sign === '>' && open.into === 'theirs') {
      close();
      parts.push({ kind: 'clash', ours: open.ours, theirs: open.theirs, base: open.base, oursName: open.oursName, theirsName: mark?.[2] ?? '', raw: open.raw });
      open = null;
      continue;
    }
    if (open.into === 'ours') open.ours.push(line);
    else if (open.into === 'theirs') open.theirs.push(line);
    else open.base?.push(line);
  }
  if (open !== null) agreed.push(...open.raw);
  close();
  return parts;
};

/** The file with what was chosen for each clash, by its place among the parts; one not chosen for stays as it is, marks and all. */
export const joinParts = (parts: ReadonlyArray<Part>, chosen: ReadonlyMap<number, ReadonlyArray<string>>): string =>
  parts.flatMap((part, index) => (part.kind === 'agreed' ? part.lines : chosen.get(index) ?? part.raw)).join('\n');

const bare = (lines: ReadonlyArray<string>): ReadonlyArray<string> => lines.map((line) => line.replace(/\r$/u, ''));

/** Whether the lines are somewhere in the others, one after another. */
const within = (lines: ReadonlyArray<string>, others: ReadonlyArray<string>): boolean => {
  if (lines.length === 0) return true;
  return others.some((_, start) => lines.every((line, offset) => others[start + offset] === line));
};

/**
 * The parts with what was there before each clash, where the file's own marks leave it out: found
 * in the same sides merged again with it written. Git may mark a little more there than in the
 * file, so a clash is looked for inside the ones of that merge, in order.
 */
export const withBases = (parts: ReadonlyArray<Part>, remade: string | null): ReadonlyArray<Part> => {
  if (remade === null) return parts;
  const known = parseClashes(remade).filter((part) => part.kind === 'clash');
  let from = 0;
  return parts.map((part) => {
    if (part.kind === 'agreed' || part.base !== null) return part;
    const [ours, theirs] = [bare(part.ours), bare(part.theirs)];
    const at = known.findIndex((other, index) => index >= from && within(ours, bare(other.ours)) && within(theirs, bare(other.theirs)));
    if (at < 0) return part;
    from = at;
    return { ...part, base: known[at]?.base ?? null };
  });
};

/** The ways a clash is settled with one press. */
export type Taking = 'ours' | 'theirs' | 'both' | 'reverse' | 'base';

export const taken = (clash: Clash, how: Taking): ReadonlyArray<string> => {
  if (how === 'ours') return clash.ours;
  if (how === 'theirs') return clash.theirs;
  if (how === 'both') return [...clash.ours, ...clash.theirs];
  if (how === 'reverse') return [...clash.theirs, ...clash.ours];
  return clash.base ?? [];
};

/** What the two sides are to the person, by what git is in the middle of: in a rebase, "ours" is where the commits are put, and "theirs" the person's own. */
export const sidesOf = (state: string | null, branch: string | null): { readonly ours: string; readonly theirs: string } => {
  if (state === 'rebase') return { ours: 'リベース先', theirs: '載せ直しているコミット' };
  const ours = branch === null ? 'いまの内容' : `いまのブランチ（${branch}）`;
  if (state === 'merge') return { ours, theirs: 'マージする相手' };
  if (state === 'cherry-pick') return { ours, theirs: '取り込むコミット' };
  if (state === 'am') return { ours, theirs: 'パッチの内容' };
  if (state === 'revert') return { ours, theirs: '打ち消したあと' };
  return { ours, theirs: '戻そうとした変更' };
};
