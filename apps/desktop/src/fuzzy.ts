/**
 * Finding a file by a few letters of its path, typed in order but not next to each other. A
 * match scores higher when its letters sit together, start a name or a word, and fall in the
 * file's own name rather than its folders'.
 */

export interface Scored {
  readonly path: string;
  readonly score: number;
  /** The indexes of the path's characters the query matched. */
  readonly hits: ReadonlyArray<number>;
}

const boundary = (path: string, index: number): boolean => {
  if (index === 0) return true;
  const before = path[index - 1] ?? '';
  const at = path[index] ?? '';
  return before === '/' || before === '.' || before === '-' || before === '_' || (before === before.toLowerCase() && at !== at.toLowerCase());
};

/** How well a path matches a query, or null when the query's letters are not all there in order. */
export const scorePath = (path: string, query: string): Scored | null => {
  const lower = path.toLowerCase();
  const wanted = query.toLowerCase();
  const name = path.lastIndexOf('/') + 1;
  const hits: number[] = [];
  let score = 0;
  let from = 0;
  // The file's own name is tried first for the whole query, so `app` finds `src/app.tsx` before `apps/x`.
  const whole = lower.indexOf(wanted, name);
  if (whole >= 0) {
    for (let index = 0; index < wanted.length; index += 1) hits.push(whole + index);
    return { path, score: 1000 - (whole - name) * 2 - (path.length - name) + (whole === name ? 60 : 0), hits };
  }
  for (const letter of wanted) {
    if (letter === ' ') continue;
    const found = lower.indexOf(letter, from);
    if (found < 0) return null;
    score += 10;
    if (found === from && hits.length > 0) score += 18;
    if (boundary(path, found)) score += 14;
    if (found >= name) score += 8;
    hits.push(found);
    from = found + 1;
  }
  return { path, score: score - path.length * 0.2, hits };
};

/** The best matches of a query among paths, the best first. With no query, the first paths as they are. */
export const findPaths = (paths: ReadonlyArray<string>, query: string, limit: number): ReadonlyArray<Scored> => {
  const wanted = query.trim();
  if (wanted === '') return paths.slice(0, limit).map((path) => ({ path, score: 0, hits: [] }));
  const scored: Scored[] = [];
  for (const path of paths) {
    const result = scorePath(path, wanted);
    if (result !== null) scored.push(result);
  }
  return scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length).slice(0, limit);
};
