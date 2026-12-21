/**
 * When to look at the project again. Files change under the app all the time (the agent edits,
 * a terminal runs git), and the app keeps no watch on the disk: what shows the project reads it
 * again at each pulse. A pulse comes every few seconds while the window is in front, when the
 * window comes to the front, and whenever the app itself changes something.
 */
import { useEffect, useRef } from 'react';

import { useFront } from './project';
import { createStore, useStore, type Store } from './store';

const INTERVAL = 3000;

const beat: Store<number> = createStore(0);

/** Says the project changed, so everything showing it reads it again now. */
export const pulse = (): void => beat.set((count) => count + 1);

let started = false;

export const startPulse = (): void => {
  if (started) return;
  started = true;
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && document.hasFocus()) pulse();
  }, INTERVAL);
  window.addEventListener('focus', pulse);
};

/** The number of the latest pulse, for an effect to depend on. In a project not in front it stands still, and catches up when the project comes to the front. */
export const usePulse = (): number => {
  const inFront = useFront();
  const last = useRef(beat.get());
  const count = useStore(beat, (current) => (inFront ? current : last.current));
  last.current = count;
  return count;
};

/**
 * Runs `load` now, at every pulse, and whenever `keys` change, never two at once: a pulse that
 * comes while one is running is answered by one more run after it.
 */
export const useRefresh = (load: () => Promise<void>, keys: ReadonlyArray<unknown>): void => {
  const count = usePulse();
  const running = useRef(false);
  const again = useRef(false);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const run = async (): Promise<void> => {
      if (running.current) {
        again.current = true;
        return;
      }
      running.current = true;
      try {
        await latest.current();
      } catch {
        // What could not be read stays as it was shown; the next pulse reads it again.
      } finally {
        running.current = false;
        if (again.current) {
          again.current = false;
          void run();
        }
      }
    };
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, ...keys]);
};
