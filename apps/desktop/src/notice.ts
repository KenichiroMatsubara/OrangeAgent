/** Short messages shown over the screen for a few seconds: what went wrong, or what was done. */
import { reason } from './host';
import { createStore, type Store } from './store';

export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly kind: 'error' | 'done';
}

export const notices: Store<ReadonlyArray<Notice>> = createStore<ReadonlyArray<Notice>>([]);

let next = 1;

const show = (text: string, kind: Notice['kind'], lasts: number): void => {
  const id = next++;
  notices.set((current) => [...current.slice(-3), { id, text, kind }]);
  window.setTimeout(() => dismiss(id), lasts);
};

export const dismiss = (id: number): void => notices.set((current) => current.filter((notice) => notice.id !== id));

/** Says what went wrong. */
export const fail = (error: unknown): void => show(reason(error), 'error', 9000);

/** Says what was done. */
export const say = (text: string): void => show(text, 'done', 3500);

/** Runs something a person asked for and says why if it fails; answers whether it was done. */
export const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
  try {
    await work();
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
};
