/**
 * Which project a part of the screen belongs to. Several projects are open at once and one is
 * in front; the others stay as they were left, drawn out of sight. What the screen keeps for a
 * project (its tabs, its git status, the conversation shown) is kept apart for each, and a
 * component reads its own project's wherever that project stands. Something a person does is
 * done to the project in front, which is what a project store's own `get` and `set` reach.
 */
import { createContext, useContext } from 'react';

import { createStore, useStore, type Store } from './store';

/** The folder of the project in front; null while none is open. */
export const front: Store<string | null> = createStore<string | null>(null);

/** The project a component is drawn in; null outside every project. */
export const ProjectRoot = createContext<string | null>(null);

export interface ProjectStore<T> extends Store<T> {
  /** One project's value, whether it is in front or not. */
  readonly at: (root: string | null) => Store<T>;
  /** Forgets a project's value, when the project is closed. */
  readonly drop: (root: string) => void;
}

/** A value each project has its own of, starting from `initial`. */
export const createProjectStore = <T>(initial: T): ProjectStore<T> => {
  const stores = new Map<string | null, Store<T>>();
  const at = (root: string | null): Store<T> => {
    const before = stores.get(root);
    if (before) return before;
    const made = createStore(initial);
    stores.set(root, made);
    return made;
  };
  return {
    at,
    get: () => at(front.get()).get(),
    set: (next) => at(front.get()).set(next),
    // Heard for the project in front now; a component reads through `useProject`, which names its own.
    subscribe: (listener) => at(front.get()).subscribe(listener),
    // Set back rather than taken away: something still being read for the project may yet write to it.
    drop: (root) => stores.get(root)?.set(initial),
  };
};

/** The part of a project store a component shows, of the project it is drawn in. */
export const useProject = <T, S>(store: ProjectStore<T>, select: (state: T) => S): S => useStore(store.at(useContext(ProjectRoot)), select);

/** Whether the project a component is drawn in is in front; true outside every project. */
export const useFront = (): boolean => {
  const root = useContext(ProjectRoot);
  return useStore(front, (current) => root === null || current === root);
};
