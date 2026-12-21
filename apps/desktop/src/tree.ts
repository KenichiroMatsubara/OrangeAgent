/**
 * The branches as a tree: the parts of a name between its `/` are folders, as many deep as the
 * name has. A remote's branches are under the remote's own name.
 */
import type { Branch } from './git';

/** How the branches of a folder are ordered: by name, or the one committed to last first. */
export type Order = 'name' | 'recent';

export type Row =
  | { readonly kind: 'folder'; readonly key: string; readonly name: string; readonly depth: number; readonly closed: boolean; readonly branches: ReadonlyArray<Branch> }
  | { readonly kind: 'branch'; readonly key: string; readonly name: string; readonly depth: number; readonly branch: Branch };

/** What a branch is known by among all of them: a local and a remote one may have the same name. */
export const keyOf = (branch: Pick<Branch, 'name' | 'remote'>): string => `${branch.remote ? 'remote' : 'local'}:${branch.name}`;

interface Folder {
  readonly folders: Map<string, Folder>;
  readonly branches: { readonly name: string; readonly branch: Branch }[];
}

const empty = (): Folder => ({ folders: new Map(), branches: [] });

const grow = (branches: ReadonlyArray<Branch>): Folder => {
  const top = empty();
  for (const branch of branches) {
    const parts = branch.name.split('/');
    const name = parts.pop() ?? branch.name;
    let at = top;
    for (const part of parts) {
      const next = at.folders.get(part) ?? empty();
      at.folders.set(part, next);
      at = next;
    }
    at.branches.push({ name, branch });
  }
  return top;
};

const every = (folder: Folder): ReadonlyArray<Branch> => [...[...folder.folders.values()].flatMap(every), ...folder.branches.map((entry) => entry.branch)];

const byName = (a: string, b: string): number => a.localeCompare(b, 'ja', { numeric: true });

interface Shown {
  /** The folders closed, by their keys. */
  readonly closed: ReadonlySet<string>;
  readonly order: Order;
  /** Words every branch shown has in its name; with some typed, no folder is closed. */
  readonly query: string;
}

/** The rows in sight of either the local branches or the remotes', in order. */
export const treeRows = (branches: ReadonlyArray<Branch>, { closed, order, query }: Shown): ReadonlyArray<Row> => {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const wanted = branches.filter((branch) => words.every((word) => branch.name.toLowerCase().includes(word)));
  const side = wanted[0]?.remote ? 'remote' : 'local';
  const rows = (folder: Folder, path: string, depth: number): ReadonlyArray<Row> => {
    const parts: { readonly name: string; readonly time: number; readonly rows: () => ReadonlyArray<Row> }[] = [];
    for (const [name, inside] of folder.folders) {
      const own = path === '' ? name : `${path}/${name}`;
      const key = `${side}:${own}/`;
      const held = every(inside);
      const shut = words.length === 0 && closed.has(key);
      parts.push({ name, time: Math.max(...held.map((branch) => branch.time)), rows: () => [{ kind: 'folder', key, name, depth, closed: shut, branches: held }, ...(shut ? [] : rows(inside, own, depth + 1))] });
    }
    for (const { name, branch } of folder.branches) parts.push({ name, time: branch.time, rows: () => [{ kind: 'branch', key: keyOf(branch), name, depth, branch }] });
    parts.sort((a, b) => (order === 'recent' && a.time !== b.time ? b.time - a.time : byName(a.name, b.name)));
    return parts.flatMap((part) => part.rows());
  };
  return rows(grow(wanted), '', 0);
};

/** The branches chosen after a press on one: that one alone, one more or less (⌘), or all from the last pressed to it (Shift). */
export const choose = (chosen: ReadonlySet<string>, keys: ReadonlyArray<string>, key: string, last: string | null, how: 'one' | 'toggle' | 'range'): ReadonlySet<string> => {
  if (how === 'toggle') {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    return next;
  }
  const [from, to] = [last === null ? -1 : keys.indexOf(last), keys.indexOf(key)];
  if (how === 'one' || from < 0 || to < 0) return new Set([key]);
  return new Set(keys.slice(Math.min(from, to), Math.max(from, to) + 1));
};

/** The local branches whose work is done: the main branch holds all of it, or the remote's branch was deleted. One checked out anywhere is left. */
export const finished = (branches: ReadonlyArray<Branch>): ReadonlyArray<Branch> => branches.filter((branch) => !branch.remote && !branch.current && branch.worktree === null && (branch.merged || branch.gone));
