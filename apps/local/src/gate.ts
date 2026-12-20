/**
 * The lock a sign-in holds over this computer's browser. While `exclusive`
 * runs, every tool that `pass` would let through is turned away instead of
 * waiting, so nothing reads or touches the browser until the sign-in is over;
 * a sign-in first waits for the tools already running to finish. The lock is
 * let go however the sign-in ends.
 */

export const SIGNING_IN = 'The browser is signing in to a site; try again when browser_login has answered.';

export type Gate = {
  /** Runs an ordinary tool, or turns it away while a sign-in holds the lock. */
  pass: <T>(work: () => Promise<T>) => Promise<T>;
  /** Runs a sign-in alone: after the tools already running, with every other tool turned away. */
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
};

export const createGate = (): Gate => {
  let locked = false;
  const running = new Set<Promise<unknown>>();

  const pass = async <T>(work: () => Promise<T>): Promise<T> => {
    if (locked) throw new Error(SIGNING_IN);
    const done = work();
    running.add(done);
    try {
      return await done;
    } finally {
      running.delete(done);
    }
  };

  const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    if (locked) throw new Error(SIGNING_IN);
    locked = true;
    try {
      await Promise.allSettled(running);
      return await work();
    } finally {
      locked = false;
    }
  };

  return { pass, exclusive };
};
