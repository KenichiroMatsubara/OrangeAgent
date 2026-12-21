import { describe, expect, it } from 'vitest';

import { commandOf, isCommand, type Pressed } from './keys';

const press = (key: string, held: Partial<Pressed> = {}): Pressed => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, ...held });

describe('the command a pressed key asks for', () => {
  it('takes ⌘ with the key on a Mac', () => {
    expect(commandOf(press('p', { metaKey: true }), true)).toBe('finder');
    expect(commandOf(press('B', { metaKey: true }), true)).toBe('side');
    expect(commandOf(press('F', { metaKey: true, shiftKey: true }), true)).toBe('search');
    expect(commandOf(press('w', { metaKey: true }), true)).toBe('close');
    expect(commandOf(press('O', { metaKey: true, shiftKey: true }), true)).toBe('repositories');
    expect(commandOf(press('B', { metaKey: true, shiftKey: true }), true)).toBe('branches');
  });

  it('leaves Control to the shell and the editor on a Mac', () => {
    for (const key of ['p', 'b', 'l', 'j', 'n', 't', 'w']) expect(commandOf(press(key, { ctrlKey: true }), true)).toBeNull();
    expect(commandOf(press('f', { ctrlKey: true, shiftKey: true }), true)).toBeNull();
  });

  it('takes Control as well elsewhere, but not for what a browser or a shell does with it', () => {
    expect(commandOf(press('p', { ctrlKey: true }), false)).toBe('finder');
    expect(commandOf(press('g', { ctrlKey: true, shiftKey: true }), false)).toBe('git');
    for (const key of ['n', 't', 'w']) expect(commandOf(press(key, { ctrlKey: true }), false)).toBeNull();
    expect(commandOf(press('t', { metaKey: true }), false)).toBe('terminal');
  });

  it('asks for nothing with no key held, a key that names none, or Shift where none is meant', () => {
    expect(commandOf(press('p'), true)).toBeNull();
    expect(commandOf(press('k', { metaKey: true }), true)).toBeNull();
    expect(commandOf(press('p', { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(commandOf(press('f', { metaKey: true }), true)).toBeNull();
  });

  it('knows its own names, as the menu bar sends them', () => {
    expect(isCommand('close')).toBe(true);
    expect(isCommand('quit')).toBe(false);
  });
});
