import { describe, expect, it } from 'vitest';

import { createGate } from './gate.ts';

const later = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('the lock a sign-in holds over the browser', () => {
  it('turns every other tool away while a sign-in holds it', async () => {
    const gate = createGate();
    const signing = later();
    const held = gate.exclusive(() => signing.promise);

    await expect(gate.pass(async () => 'read')).rejects.toThrow('signing in');
    signing.resolve();
    await held;
    await expect(gate.pass(async () => 'read')).resolves.toBe('read');
  });

  it('lets go when the sign-in fails', async () => {
    const gate = createGate();

    await expect(gate.exclusive(async () => {
      throw new Error('no password field');
    })).rejects.toThrow('no password field');
    await expect(gate.pass(async () => 'read')).resolves.toBe('read');
  });

  it('waits for a tool already running before it signs in, and turns new ones away meanwhile', async () => {
    const gate = createGate();
    const reading = later();
    const order: string[] = [];
    const read = gate.pass(async () => {
      await reading.promise;
      order.push('read');
    });
    const held = gate.exclusive(async () => {
      order.push('sign in');
    });

    await expect(gate.pass(async () => 'click')).rejects.toThrow('signing in');
    expect(order).toEqual([]);
    reading.resolve();
    await read;
    await held;
    expect(order).toEqual(['read', 'sign in']);
  });

  it('signs in once at a time', async () => {
    const gate = createGate();
    const signing = later();
    const first = gate.exclusive(() => signing.promise);

    await expect(gate.exclusive(async () => 'again')).rejects.toThrow('signing in');
    signing.resolve();
    await first;
  });

  it('still lets go when a tool that was running fails', async () => {
    const gate = createGate();
    await expect(gate.pass(async () => {
      throw new Error('timeout');
    })).rejects.toThrow('timeout');
    await expect(gate.exclusive(async () => 'signed in')).resolves.toBe('signed in');
  });
});
