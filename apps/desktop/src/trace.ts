/**
 * What one part of the screen asks of the history, and what the history keeps for another: a
 * commit to go to, one file's commits to show, and the last thing done to a branch that can
 * still be put back.
 */
import { createProjectStore, type ProjectStore } from './project';
import { openHistory } from './tabs';

export interface Asked {
  /** The commit to go to. */
  readonly hash: string | null;
  /** The file whose commits are shown, by its path from the top of the repository. */
  readonly path: string | null;
  /** Counts the askings, so the same thing asked twice is two askings. */
  readonly turn: number;
}

export const asked: ProjectStore<Asked> = createProjectStore<Asked>({ hash: null, path: null, turn: 0 });

/** Opens the history at a commit. */
export const showCommit = (hash: string): void => {
  asked.set((current) => ({ hash, path: null, turn: current.turn + 1 }));
  openHistory();
};

/** Opens the history with only the commits that changed a file. */
export const showFileHistory = (path: string): void => {
  asked.set((current) => ({ hash: null, path, turn: current.turn + 1 }));
  openHistory();
};

/** Something done to a branch that can be put back for as long as the branch stays where it left it. */
export interface Undoable {
  /** What was done, in a word, as the screen names it. */
  readonly name: string;
  readonly branch: string;
  readonly before: string;
  /** Where the branch came to; null while git is still in the middle of it. */
  readonly after: string | null;
  /** How it is put back: `soft` and `mixed` for a reset of that kind, `keep` for the rest. */
  readonly mode: 'keep' | 'soft' | 'mixed';
  /** The changes not committed that it threw away, kept as a commit. */
  readonly snapshot: string | null;
}

export const undoable: ProjectStore<Undoable | null> = createProjectStore<Undoable | null>(null);
