import { describe, expect, it } from 'vitest';

import { addressOf } from './address';

describe('what is typed in the browser pane as an address', () => {
  it('takes a site with no scheme as https, this machine as http, and a whole address as it is', () => {
    expect(addressOf('localhost:3000')).toBe('http://localhost:3000');
    expect(addressOf(' 127.0.0.1:5173/app ')).toBe('http://127.0.0.1:5173/app');
    expect(addressOf('example.com/docs')).toBe('https://example.com/docs');
    expect(addressOf('http://example.com')).toBe('http://example.com');
  });
});
