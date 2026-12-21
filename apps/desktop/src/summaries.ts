/** How each repository of the list stands: its branch, what is changed, and how far it is from its remote. */
import { call } from './host';
import { createStore, type Store } from './store';
import { listed } from './workspace';

export interface Summary {
  readonly root: string;
  readonly exists: boolean;
  readonly repository: boolean;
  readonly branch: string | null;
  readonly changed: number;
  readonly ahead: number;
  readonly behind: number;
  readonly state: string | null;
}

export const summaries: Store<Readonly<Record<string, Summary>>> = createStore<Readonly<Record<string, Summary>>>({});

let reading: Promise<void> | null = null;

/** Reads every repository of the list again; asked twice at once, it is read once. */
export const readSummaries = (): Promise<void> => {
  reading ??= call<Summary[]>('repositories.read', { roots: listed.get().places.map((place) => place.root) })
    .then((read) => {
      const next = Object.fromEntries(read.map((summary) => [summary.root, summary]));
      summaries.set((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    })
    .finally(() => {
      reading = null;
    });
  return reading;
};

/** How far a repository is from its remote, and how much is changed in it, in a few marks. */
export const standing = (summary: Summary | undefined): string => {
  if (!summary) return '';
  if (!summary.exists) return '見つかりません';
  return [summary.ahead ? `↑${summary.ahead}` : '', summary.behind ? `↓${summary.behind}` : '', summary.changed ? `●${summary.changed}` : ''].filter(Boolean).join(' ');
};
