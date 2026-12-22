import { describe, expect, it } from 'vitest';

import { addressOf, shownAddress } from './address';

describe('what is typed in the browser pane as an address', () => {
  it('takes a site with no scheme as https, this machine as http, and a whole address as it is', () => {
    expect(addressOf('localhost:3000')).toBe('http://localhost:3000');
    expect(addressOf(' 127.0.0.1:5173/app ')).toBe('http://127.0.0.1:5173/app');
    expect(addressOf('example.com/docs')).toBe('https://example.com/docs');
    expect(addressOf('http://example.com')).toBe('http://example.com');
  });
});

describe('shownAddress', () => {
  it('shows a remote without the password or key written in its address', () => {
    expect(shownAddress('https://ken:secret@example.com/a.git')).toBe('https://•••@example.com/a.git');
    expect(shownAddress('https://token@example.com/a.git')).toBe('https://•••@example.com/a.git');
    expect(shownAddress('ssh://git@example.com:22/a.git')).toBe('ssh://git@example.com:22/a.git');
    expect(shownAddress('git@github.com:owner/a.git')).toBe('git@github.com:owner/a.git');
    expect(shownAddress('/Users/ken/a@b.git')).toBe('/Users/ken/a@b.git');
  });
});
