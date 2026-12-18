/**
 * The project the window shows: one folder at a time, with the folders opened before kept to
 * open again. Everything else on the screen (the tree, git, terminals, the agent) belongs to it.
 */
import { open } from '@tauri-apps/plugin-dialog';

import { call, callWindow, native } from './host';
import { createStore, keep, kept, type Store } from './store';

export interface Workspace {
  /** The folder's whole path, or null until one is opened. */
  readonly root: string | null;
  readonly recent: ReadonlyArray<string>;
}

interface Info {
  readonly home: string;
  readonly start: string | null;
  readonly platform: string;
  readonly shell: string;
}

const KEY = 'desk:workspace';
const RECENT_LIMIT = 12;

export const workspace: Store<Workspace> = createStore<Workspace>(kept<Workspace>(KEY, { root: null, recent: [] }));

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

export const openWorkspace = (root: string): void => {
  const clean = root.length > 1 ? root.replace(/\/+$/u, '') : root;
  const recent = [clean, ...workspace.get().recent.filter((path) => path !== clean)].slice(0, RECENT_LIMIT);
  workspace.set({ root: clean, recent });
  keep(KEY, workspace.get());
};

export const closeWorkspace = (): void => {
  workspace.set({ ...workspace.get(), root: null });
  keep(KEY, workspace.get());
};

export const forgetWorkspace = (root: string): void => {
  workspace.set({ ...workspace.get(), recent: workspace.get().recent.filter((path) => path !== root) });
  keep(KEY, workspace.get());
};

/** Lets the person choose a folder with the system's own dialog; null when they chose none or there is no dialog. */
export const chooseFolder = async (): Promise<string | null> => {
  if (!native) return null;
  const chosen = await open({ directory: true, multiple: false, title: 'プロジェクトのフォルダを開く' });
  return typeof chosen === 'string' ? chosen : null;
};

/** Reads the machine, and opens the folder the app was started with when it names one. */
export const startWorkspace = async (): Promise<void> => {
  // The screen starts knowing no terminal, agent, or browser pane; what an earlier screen left behind is ended.
  await call('app.reset');
  await callWindow('browser_reset', {});
  const read = await call<Info>('app.info');
  info.set(read);
  if (read.start) openWorkspace(read.start);
};
