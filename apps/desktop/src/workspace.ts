/**
 * The projects: the folders the person keeps in their list, the ones open now, and the one in
 * front. A project stays open, with its tabs, terminals, and agents, while another is in front;
 * it is closed only when the person closes it. Which was in front, and the list, are kept
 * between runs; the others open again when they are next gone to.
 */
import { open } from '@tauri-apps/plugin-dialog';

import { call, callWindow, native } from './host';
import { add, NOTHING, remove, type Listed } from './listed';
import { front } from './project';
import { createStore, keep, kept, type Store } from './store';

export interface Workspace {
  /** The whole path of the folder in front, or null until one is opened. */
  readonly root: string | null;
  /** The folders gone to, the latest first. */
  readonly recent: ReadonlyArray<string>;
}

interface Info {
  readonly home: string;
  readonly start: string | null;
  readonly platform: string;
  readonly shell: string;
}

const KEY = 'desk:workspace';
const LISTED_KEY = 'desk:repositories';
const RECENT_LIMIT = 50;

export const workspace: Store<Workspace> = createStore<Workspace>(kept<Workspace>(KEY, { root: null, recent: [] }));

/** The projects open now, in the order they were opened. */
export const opened: Store<ReadonlyArray<string>> = createStore<ReadonlyArray<string>>([]);

/** The person's list of repositories. Before there was one, it begins as the folders opened before. */
export const listed: Store<Listed> = createStore<Listed>(kept<Listed>(LISTED_KEY, add(NOTHING, workspace.get().recent)));

/** Rearranges the list, and keeps it. */
export const arrange = (change: (current: Listed) => Listed): void => {
  listed.set(change);
  keep(LISTED_KEY, listed.get());
};

/** The machine as the core sees it, asked once. */
export const info: Store<Info | null> = createStore<Info | null>(null);

/** The last part of a path, as a folder or file is named. */
export const basename = (path: string): string => path.replace(/\/+$/u, '').split('/').pop() ?? path;

/** The folder a path is in, or an empty string for a bare name. */
export const dirname = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** A path with the home folder written as `~`. */
export const short = (path: string): string => {
  const home = info.get()?.home;
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
};

const goTo = (root: string | null, recent: ReadonlyArray<string>): void => {
  front.set(root);
  workspace.set({ root, recent });
  keep(KEY, workspace.get());
};

/** Brings a project to the front, opening it when it is not open. */
export const openWorkspace = (root: string): void => {
  const clean = root.length > 1 ? root.replace(/\/+$/u, '') : root;
  arrange((current) => add(current, [clean]));
  opened.set((current) => (current.includes(clean) ? current : [...current, clean]));
  goTo(clean, [clean, ...workspace.get().recent.filter((path) => path !== clean)].slice(0, RECENT_LIMIT));
};

/** Takes a project off the ones open; the one gone to before it comes to the front. */
export const closeWorkspace = (root: string): void => {
  const left = opened.get().filter((path) => path !== root);
  opened.set(left);
  const { root: current, recent } = workspace.get();
  if (current === root) goTo(recent.find((path) => left.includes(path)) ?? null, recent);
};

/** Takes a folder off the list. The folder itself is left as it is. */
export const forgetWorkspace = (root: string): void => {
  arrange((current) => remove(current, root));
  workspace.set({ ...workspace.get(), recent: workspace.get().recent.filter((path) => path !== root) });
  keep(KEY, workspace.get());
};

/** Lets the person choose a folder with the system's own dialog; null when they chose none or there is no dialog. */
export const chooseFolder = async (title = 'プロジェクトのフォルダを開く'): Promise<string | null> => {
  if (!native) return null;
  const chosen = await open({ directory: true, multiple: false, title });
  return typeof chosen === 'string' ? chosen : null;
};

/** Reads the machine, and opens the folder the app was started with when it names one, or the one last in front. */
export const startWorkspace = async (): Promise<void> => {
  // The screen starts knowing no terminal, agent, or browser pane; what an earlier screen left behind is ended.
  await call('app.reset');
  await callWindow('browser_reset', {});
  const read = await call<Info>('app.info');
  info.set(read);
  const root = read.start ?? workspace.get().root;
  if (root !== null) openWorkspace(root);
};
