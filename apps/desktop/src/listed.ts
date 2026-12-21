/**
 * The person's own list of repositories: the order they put them in and the groups they made.
 * What is here only rearranges the list; how each repository stands, and which are open, is
 * read elsewhere (`repositories.tsx`, `workspace.ts`).
 */

export interface Group {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
}

/** One repository's place: its folder, and the group it is in, or null for none. */
export interface Place {
  readonly root: string;
  readonly group: string | null;
}

export interface Listed {
  readonly groups: ReadonlyArray<Group>;
  /** Every repository in the order it is listed, those of one group in order among themselves. */
  readonly places: ReadonlyArray<Place>;
}

export const NOTHING: Listed = { groups: [], places: [] };

/** Puts repositories at the end of a group, or of those in none; one listed already stays where it is. */
export const add = (listed: Listed, roots: ReadonlyArray<string>, group: string | null = null): Listed => {
  const there = new Set(listed.places.map((place) => place.root));
  const added = [...new Set(roots)].filter((root) => !there.has(root));
  return added.length === 0 ? listed : { ...listed, places: [...listed.places, ...added.map((root) => ({ root, group }))] };
};

export const remove = (listed: Listed, root: string): Listed => ({ ...listed, places: listed.places.filter((place) => place.root !== root) });

/** Moves a repository into a group, before another of it, or to its end when `before` is null. */
export const move = (listed: Listed, root: string, group: string | null, before: string | null = null): Listed => {
  if (before === root || !listed.places.some((place) => place.root === root)) return listed;
  const rest = listed.places.filter((place) => place.root !== root);
  const at = before === null ? -1 : rest.findIndex((place) => place.root === before);
  const place: Place = { root, group };
  return { ...listed, places: at < 0 ? [...rest, place] : [...rest.slice(0, at), place, ...rest.slice(at)] };
};

export const addGroup = (listed: Listed, id: string, name: string): Listed => ({ ...listed, groups: [...listed.groups, { id, name, closed: false }] });

export const changeGroup = (listed: Listed, id: string, change: Partial<Omit<Group, 'id'>>): Listed => ({ ...listed, groups: listed.groups.map((group) => (group.id === id ? { ...group, ...change } : group)) });

/** Takes a group away; its repositories stay in the list, in none. */
export const removeGroup = (listed: Listed, id: string): Listed => ({
  groups: listed.groups.filter((group) => group.id !== id),
  places: listed.places.map((place) => (place.group === id ? { ...place, group: null } : place)),
});

/** Moves a group before another, or to the end when `before` is null. */
export const moveGroup = (listed: Listed, id: string, before: string | null): Listed => {
  const moved = listed.groups.find((group) => group.id === id);
  if (!moved || before === id) return listed;
  const rest = listed.groups.filter((group) => group.id !== id);
  const at = before === null ? -1 : rest.findIndex((group) => group.id === before);
  return { ...listed, groups: at < 0 ? [...rest, moved] : [...rest.slice(0, at), moved, ...rest.slice(at)] };
};

const nameOf = (root: string): string => root.split('/').pop() ?? root;

/** Puts the repositories of one group, or of none, in the order of their names. */
export const sortGroup = (listed: Listed, group: string | null): Listed => {
  const sorted = listed.places.filter((place) => place.group === group).sort((a, b) => nameOf(a.root).localeCompare(nameOf(b.root), 'ja', { numeric: true }));
  let next = 0;
  return { ...listed, places: listed.places.map((place) => (place.group === group ? sorted[next++] ?? place : place)) };
};

export type Row =
  | { readonly kind: 'group'; readonly group: Group; readonly count: number }
  | { readonly kind: 'repository'; readonly root: string; readonly group: string | null };

/**
 * The rows in sight, in order: the repositories in no group, then each group with its own. With
 * words typed, only the repositories whose path holds every word, whether their group is closed or not.
 */
export const rowsOf = (listed: Listed, query: string): ReadonlyArray<Row> => {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const inGroup = (group: string | null): ReadonlyArray<Row> =>
    listed.places
      .filter((place) => place.group === group && words.every((word) => place.root.toLowerCase().includes(word)))
      .map((place) => ({ kind: 'repository', root: place.root, group }));
  const groups = listed.groups.flatMap((group): ReadonlyArray<Row> => {
    const own = inGroup(group.id);
    if (words.length > 0 && own.length === 0) return [];
    return [{ kind: 'group', group, count: own.length }, ...(group.closed && words.length === 0 ? [] : own)];
  });
  return [...inGroup(null), ...groups];
};
