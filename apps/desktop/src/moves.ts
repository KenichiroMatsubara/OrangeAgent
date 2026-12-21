/**
 * What the history offers to do to the branch checked out from a commit or another branch
 * (merge, rebase, cherry-pick, revert, reset): which of them mean anything as things stand, what
 * a hard reset throws away, and where a branch's newest commit is among the commits read so far.
 */
import type { Branch, Commit, Status } from './git';

/** Why nothing can be brought into the branch checked out now; null when it can. */
export const held = (state: Status): string | null => {
  if (state.state !== null) return '途中の操作を先に終えてください';
  if (state.branch === null) return 'ブランチをチェックアウトしていません';
  return null;
};

/** Whether a hash, possibly cut short as git prints it for a branch, names the commit. */
const names = (short: string, hash: string | null): boolean => hash !== null && short !== '' && hash.startsWith(short);

export interface CommitMoves {
  readonly merge: boolean;
  readonly rebase: boolean;
  readonly pick: boolean;
  readonly revert: boolean;
  readonly reset: boolean;
  /** Why none of them is offered; null when some are. */
  readonly why: string | null;
}

/** What can be done to the branch checked out from a commit. The commit it is at already can only be reverted. */
export const commitMoves = (state: Status, hash: string): CommitMoves => {
  const why = held(state);
  const free = why === null;
  const elsewhere = free && state.oid !== hash;
  return { merge: elsewhere, rebase: elsewhere, pick: elsewhere, revert: free, reset: elsewhere, why };
};

export interface BranchMoves {
  readonly checkout: boolean;
  readonly merge: boolean;
  readonly rebase: boolean;
  readonly remove: boolean;
  readonly why: string | null;
}

/** What can be done with a branch of the list. The one checked out, and one at the same commit, bring nothing in. */
export const branchMoves = (state: Status, branch: Branch): BranchMoves => {
  const why = held(state);
  const elsewhere = why === null && !branch.current && !names(branch.hash, state.oid);
  return { checkout: !branch.current && state.state === null, merge: elsewhere, rebase: elsewhere, remove: !branch.current && branch.worktree === null, why };
};

const LISTED = 8;

/** The changes not committed that a hard reset throws away, as lines to show; a file git does not track stays. */
export const lost = (state: Status): string => {
  const paths = state.files.filter((change) => change.index !== '?').map((change) => change.path);
  if (paths.length === 0) return 'コミットしていない変更はありません。';
  const more = paths.length > LISTED ? [`ほか ${paths.length - LISTED} 個`] : [];
  return [`コミットしていない変更も消えます（${paths.length} 個）：`, ...paths.slice(0, LISTED), ...more].join('\n');
};

/** Where the commit a hash names is in the list, the hash possibly cut short; -1 when it is not there. */
export const indexOf = (commits: ReadonlyArray<{ readonly hash: string }>, hash: string): number => commits.findIndex((commit) => names(hash, commit.hash));

export interface Sought<T> {
  readonly commits: ReadonlyArray<T>;
  /** Where the commit is; -1 when the history ended, or `limit` was passed, without it. */
  readonly index: number;
  /** Whether there are commits after those read. */
  readonly more: boolean;
}

/** Reads on from the commits already read, a page at a time, until the one named is among them. */
export const seek = async <T extends { readonly hash: string }>(
  hash: string,
  read: ReadonlyArray<T>,
  more: boolean,
  next: (skip: number) => Promise<ReadonlyArray<T>>,
  page: number,
  limit: number,
): Promise<Sought<T>> => {
  let commits = read;
  let index = indexOf(commits, hash);
  let rest = more;
  while (index < 0 && rest && commits.length < limit) {
    const added = await next(commits.length);
    const at = indexOf(added, hash);
    if (at >= 0) index = commits.length + at;
    commits = [...commits, ...added];
    rest = added.length === page;
  }
  return { commits, index, more: rest };
};

/** Whether changes were put aside on a branch: git begins what it says of each with where it was made. */
export const asideOn = (stashes: ReadonlyArray<Pick<Commit, 'subject'>>, branch: string): boolean =>
  stashes.some((stash) => stash.subject.startsWith(`On ${branch}: `) || stash.subject.startsWith(`WIP on ${branch}: `));
