/**
 * Git as the core answers it (`core/src/git.rs`): the shapes of its answers, and the project's
 * status read again at every pulse for every part of the screen that shows it.
 */
import { call } from './host';
import { createProjectStore, type ProjectStore } from './project';

export interface Change {
  readonly path: string;
  readonly orig: string | null;
  /** The staged change (`M`, `A`, `D`, `R`, `C`), `.` for none, `?` for a file git does not track. */
  readonly index: string;
  /** The change not yet staged, written the same way. */
  readonly work: string;
  readonly conflicted: boolean;
}

export interface Status {
  readonly repository: boolean;
  /** The top of the repository, which every path is from. */
  readonly top: string;
  readonly branch: string | null;
  readonly oid: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly state: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am' | null;
  readonly files: ReadonlyArray<Change>;
}

export interface Patch {
  readonly patch: string;
  readonly truncated: boolean;
}

export interface Commit {
  readonly hash: string;
  readonly parents: ReadonlyArray<string>;
  readonly author: string;
  readonly email: string;
  readonly time: number;
  readonly refs: ReadonlyArray<string>;
  readonly subject: string;
}

export interface Changed {
  readonly path: string;
  readonly orig: string | null;
  readonly status: string;
  readonly added: number | null;
  readonly removed: number | null;
  readonly untracked: boolean;
}

export interface Branch {
  readonly name: string;
  readonly remote: boolean;
  readonly current: boolean;
  readonly hash: string;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly gone: boolean;
  readonly time: number;
  /** The folder of the other worktree that has it checked out. */
  readonly worktree: string | null;
  /** Whether the repository's main branch holds every commit of it. */
  readonly merged: boolean;
  readonly subject: string;
}

export interface Based {
  readonly branch: string | null;
  readonly fork: string | null;
}

/** Where a branch is before something moves it (`git.mark`). */
export interface Marked {
  readonly head: string;
  readonly branch: string | null;
  readonly snapshot: string | null;
}

/** Which commit each line of a file comes from (`git.blame`). */
export interface Blamed {
  readonly commits: ReadonlyArray<{ readonly hash: string; readonly author: string; readonly time: number; readonly summary: string }>;
  /** For each line, in order, which of the commits it comes from. */
  readonly lines: ReadonlyArray<number>;
}

/** A remote of the repository (`core/src/origin.rs`). */
export interface Origin {
  readonly name: string;
  readonly url: string;
  /** The address pushed to, when it is another one. */
  readonly push: string | null;
}

/** A folder with a branch of the repository checked out (`core/src/worktree.rs`). */
export interface Worktree {
  readonly path: string;
  /** The repository's own folder, which the others were made from. */
  readonly main: boolean;
  readonly current: boolean;
  readonly branch: string | null;
  readonly hash: string;
  readonly bare: boolean;
  /** Why it is kept from being removed, possibly with no words; null when it is not. */
  readonly locked: string | null;
  /** Why only git's record of it is left; null when it is all there. */
  readonly lost: string | null;
}

/** The tree with nothing in it, which a repository's first commit is compared against. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export const NO_STATUS: Status = { repository: false, top: '', branch: null, oid: null, upstream: null, ahead: 0, behind: 0, state: null, files: [] };

/** The project's status as last read; null until it has been read once. */
export const status: ProjectStore<Status | null> = createProjectStore<Status | null>(null);

const same = (a: Status | null, b: Status): boolean => a !== null && JSON.stringify(a) === JSON.stringify(b);

/** Reads the status again; what shows it is told only when it changed. */
export const readStatus = async (root: string): Promise<void> => {
  const read = await call<Status>('git.status', { root });
  const own = status.at(root);
  if (!same(own.get(), read)) own.set(read);
};

/** A change that is staged, in whole or in part. */
export const isStaged = (change: Change): boolean => !change.conflicted && change.index !== '.' && change.index !== '?';
/** A change with something not yet staged, a file git does not track among them. */
export const isUnstaged = (change: Change): boolean => !change.conflicted && change.work !== '.';
export const isUntracked = (change: Change): boolean => change.index === '?';

const LETTERS: Readonly<Record<string, string>> = { M: '変更', A: '追加', D: '削除', R: '名前変更', C: 'コピー', T: '種類変更', U: '競合', '?': '新規' };

/** A status letter of git's in a word. */
export const letterLabel = (letter: string): string => LETTERS[letter] ?? letter;

/** How long ago a time was, in the fewest words. */
export const ago = (seconds: number, now: number = Date.now() / 1000): string => {
  const passed = Math.max(0, now - seconds);
  if (passed < 60) return 'たった今';
  if (passed < 3600) return `${Math.floor(passed / 60)}分前`;
  if (passed < 86_400) return `${Math.floor(passed / 3600)}時間前`;
  if (passed < 86_400 * 30) return `${Math.floor(passed / 86_400)}日前`;
  if (passed < 86_400 * 365) return `${Math.floor(passed / (86_400 * 30))}か月前`;
  return `${Math.floor(passed / (86_400 * 365))}年前`;
};

/** The change the review shows: a file, and which of its two sides (what is staged, or what is not yet). */
export interface Picked {
  readonly path: string;
  readonly staged: boolean;
}

export const picked: ProjectStore<Picked | null> = createProjectStore<Picked | null>(null);

/** Where the project's folder is from the top of its repository, with a `/` at its end; empty when they are the same. */
export const prefixOf = (root: string, state: Status): string => (root === state.top ? '' : `${root.slice(state.top.length + 1)}/`);

/** A path under the top of the repository as a whole path. */
export const wholePath = (state: Status, path: string): string => `${state.top}/${path}`;
