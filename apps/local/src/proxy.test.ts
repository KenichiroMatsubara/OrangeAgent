import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';

import { createGate } from './gate.ts';
import { createProxy, LOGIN_TOOL, SITES_TOOL } from './proxy.ts';

const tool = (name: string): Tool => ({ name, inputSchema: { type: 'object' } });
const said = (result: CallToolResult): string => result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

const later = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const proxy = (login: (site: string, username?: string) => Promise<string> = async () => 'signed in') => {
  const forwarded: string[] = [];
  const made = createProxy({
    gate: createGate(),
    listTools: async () => [tool('browser_snapshot'), tool('browser_click'), tool('browser_run_code_unsafe')],
    callTool: async (name) => {
      forwarded.push(name);
      return { content: [{ type: 'text', text: `did ${name}` }] };
    },
    login,
    sites: async () => [{ site: 'https://www.example.com', username: 'me@example.com' }],
  });
  return { ...made, forwarded };
};

describe("the agent's browser, with a sign-in it cannot watch", () => {
  it("offers Playwright's tools and the sign-in, but not running code in the process that holds the keychain's key", async () => {
    const { listTools, callTool, forwarded } = proxy();

    expect((await listTools()).map((entry) => entry.name)).toEqual(['browser_snapshot', 'browser_click', LOGIN_TOOL.name, SITES_TOOL.name]);
    const refused = await callTool('browser_run_code_unsafe', { code: 'async () => process.env' });
    expect(refused.isError).toBe(true);
    expect(forwarded).toEqual([]);
  });

  it('turns every browser tool away while a sign-in runs, and lets them through again after', async () => {
    const signing = later();
    const { callTool, forwarded } = proxy(async () => {
      await signing.promise;
      return 'signed in';
    });

    const login = callTool(LOGIN_TOOL.name, { site: 'www.example.com' });
    const snapshot = await callTool('browser_snapshot', {});
    expect(snapshot.isError).toBe(true);
    expect(said(snapshot)).toContain('signing in');
    expect(said(await callTool(SITES_TOOL.name, {}))).toContain('signing in');
    signing.resolve();
    expect(said(await login)).toBe('signed in');
    expect(said(await callTool('browser_snapshot', {}))).toBe('did browser_snapshot');
    expect(forwarded).toEqual(['browser_snapshot']);
  });

  it('answers a sign-in that failed as an error, and lets the browser go', async () => {
    const { callTool } = proxy(async () => {
      throw new Error('The keychain did not hand over Chrome\'s key.');
    });

    const failed = await callTool(LOGIN_TOOL.name, { site: 'www.example.com', username: 'me@example.com' });
    expect(failed.isError).toBe(true);
    expect(said(failed)).toContain('keychain');
    expect((await callTool('browser_click', {})).isError).toBeFalsy();
  });

  it('needs the site to sign in to', async () => {
    const { callTool } = proxy();

    expect((await callTool(LOGIN_TOOL.name, {})).isError).toBe(true);
  });

  it('lists the sites with saved passwords, and the usernames, without the passwords', async () => {
    const { callTool } = proxy();

    expect(JSON.parse(said(await callTool(SITES_TOOL.name, {})))).toEqual([{ site: 'https://www.example.com', username: 'me@example.com' }]);
  });
});
