/**
 * The tabs of the main area. A file has a tab of its own; the changes, the history, and the
 * branch comparison have one tab each, which shows whatever was last chosen in it. Each project
 * has tabs of its own; opening one opens it in the project in front.
 */
import { createProjectStore, type ProjectStore } from './project';

export type Tab =
  | { readonly id: string; readonly kind: 'file'; readonly path: string }
  | { readonly id: 'changes'; readonly kind: 'changes' }
  | { readonly id: 'history'; readonly kind: 'history' }
  | { readonly id: 'compare'; readonly kind: 'compare' }
  | { readonly id: string; readonly kind: 'browser'; readonly url: string };

/** A place in a file to show: a line from 1, and the columns of a match in it when there is one. */
export interface Place {
  readonly line: number;
  readonly start?: number;
  readonly end?: number;
}

interface Tabs {
  readonly open: ReadonlyArray<Tab>;
  readonly active: string | null;
  /** Where each file's tab should go when it next shows, by the tab's id; taken once shown. */
  readonly places: Readonly<Record<string, Place>>;
  /** Which files have changes not yet saved, by the tab's id. */
  readonly dirty: Readonly<Record<string, boolean>>;
  /** How many times a tab was asked to show, so the pane that holds the tabs comes into sight each time. */
  readonly asks: number;
}

export const tabs: ProjectStore<Tabs> = createProjectStore<Tabs>({ open: [], active: null, places: {}, dirty: {}, asks: 0 });

const fileId = (path: string): string => `file:${path}`;

const show = (tab: Tab): void => {
  const current = tabs.get();
  const open = current.open.some((existing) => existing.id === tab.id) ? current.open : [...current.open, tab];
  tabs.set({ ...current, open, active: tab.id, asks: current.asks + 1 });
};

/** Opens a file by its whole path, at a place in it when one is given. */
export const openFile = (path: string, place?: Place): void => {
  const id = fileId(path);
  show({ id, kind: 'file', path });
  if (place) tabs.set((current) => ({ ...current, places: { ...current.places, [id]: place } }));
};

export const openChanges = (): void => show({ id: 'changes', kind: 'changes' });
export const openHistory = (): void => show({ id: 'history', kind: 'history' });
export const openCompare = (): void => show({ id: 'compare', kind: 'compare' });

let browsers = 0;

export const openBrowser = (url: string): void => {
  browsers += 1;
  show({ id: `browser-${browsers}`, kind: 'browser', url });
};

export const activate = (id: string): void => tabs.set((current) => ({ ...current, active: id }));

/** Takes the place a file's tab was asked to show, so it is shown once. */
export const takePlace = (root: string | null, id: string): Place | null => {
  const own = tabs.at(root);
  const place = own.get().places[id] ?? null;
  if (place === null) return null;
  own.set((current) => {
    const { [id]: _taken, ...places } = current.places;
    return { ...current, places };
  });
  return place;
};

export const markDirty = (root: string | null, id: string, dirty: boolean): void => {
  const own = tabs.at(root);
  if ((own.get().dirty[id] ?? false) === dirty) return;
  own.set((current) => ({ ...current, dirty: { ...current.dirty, [id]: dirty } }));
};

/** Closes a tab; the one beside it comes to the front. */
export const closeTab = (id: string): void => {
  const current = tabs.get();
  const index = current.open.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const open = current.open.filter((tab) => tab.id !== id);
  const beside = open[Math.min(index, open.length - 1)]?.id ?? null;
  const { [id]: _closed, ...dirty } = current.dirty;
  tabs.set({ ...current, open, active: current.active === id ? beside : current.active, dirty });
};

/** A file that was renamed or deleted: its tab follows the new path, or closes. */
export const moveFile = (from: string, to: string | null): void => {
  const current = tabs.get();
  for (const tab of current.open) {
    if (tab.kind !== 'file' || (tab.path !== from && !tab.path.startsWith(`${from}/`))) continue;
    closeTab(tab.id);
    if (to !== null) openFile(`${to}${tab.path.slice(from.length)}`);
  }
};
