import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { browserOptions, loginsUrl, takeLogins, writeState } from './browser.ts';

const LOCAL = 'wss://orangeagent.example.workers.dev/api/public/organizations/organization-1/local';
const CONFIG = { url: LOCAL, token: 'operator-token', expiresAt: '2027-03-02T00:00:00.000Z' };
const STATE = {
  cookies: [{ name: 'sid', value: 'signed-in', domain: '.example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' as const }],
  origins: [{ origin: 'https://www.example.com', localStorage: [{ name: 'token', value: 't-1' }] }],
};

describe("this computer's browser, signed in as the Account's is", () => {
  it('takes the sign-ins from beside the Local Agent address', () => {
    expect(loginsUrl(LOCAL)).toBe('https://orangeagent.example.workers.dev/api/public/organizations/organization-1/browser-logins');
    expect(loginsUrl('ws://localhost:8787/api/public/organizations/organization-1/local'))
      .toBe('http://localhost:8787/api/public/organizations/organization-1/browser-logins');
    expect(loginsUrl('wss://example.com/elsewhere')).toBeNull();
  });

  it('presents the Operator Token, and says why the sign-ins were refused', async () => {
    const asked: Array<{ url: string; authorization: string | null }> = [];
    const state = await takeLogins({
      config: CONFIG,
      fetch: async (input, init) => {
        asked.push({ url: String(input), authorization: new Headers(init?.headers).get('Authorization') });
        return Response.json(STATE);
      },
    });

    expect(state).toEqual(STATE);
    expect(asked).toEqual([{ url: loginsUrl(LOCAL), authorization: 'Bearer operator-token' }]);
    await expect(takeLogins({ config: CONFIG, fetch: async () => new Response('Turn it on on the ブラウザ screen.', { status: 403 }) }))
      .rejects.toThrow('(403: Turn it on on the ブラウザ screen.)');
    await expect(takeLogins({ config: CONFIG, fetch: async () => Response.json({ data: [] }) })).rejects.toThrow('without the browser');
  });

  it('keeps the sign-ins in a file only its owner reads', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'orangeagent-browser-')), 'nested', 'state.json');

    await writeState(path, STATE);

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(STATE);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('runs without a window when asked, and names back the options it does not know', () => {
    expect(browserOptions(['--headless'])).toEqual({ headless: true, unknown: [] });
    expect(browserOptions(['--caps', 'vision'])).toEqual({ headless: false, unknown: ['--caps', 'vision'] });
  });
});
