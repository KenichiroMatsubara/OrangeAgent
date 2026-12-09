import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { addressesOf, login, readConfig, writeConfig } from './config.ts';

const SERVER = 'https://orangeagent.example.workers.dev/api/public/organizations/organization-1/mcp';

describe('how this computer reaches its OrangeAgent Account', () => {
  it('reads from the MCP Server address where a Login Code is exchanged and where the Local Agent connects', () => {
    expect(addressesOf(SERVER)).toEqual({
      exchange: 'https://orangeagent.example.workers.dev/api/public/organizations/organization-1/operator-tokens',
      local: 'wss://orangeagent.example.workers.dev/api/public/organizations/organization-1/local',
    });
    expect(addressesOf('http://localhost:8787/api/public/organizations/organization-1/mcp')?.local)
      .toBe('ws://localhost:8787/api/public/organizations/organization-1/local');
    expect(addressesOf('https://orangeagent.example.workers.dev/')).toBeNull();
    expect(addressesOf('not an address')).toBeNull();
  });

  it('exchanges a Login Code for the Operator Token it keeps', async () => {
    const asked: Array<{ url: string; body: unknown }> = [];
    const config = await login({
      serverUrl: SERVER,
      code: 'ABCD-EFGH',
      fetch: async (input, init) => {
        asked.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return Response.json({ data: { token: 'operator-token', expiresAt: '2027-03-02T00:00:00.000Z', url: SERVER } });
      },
    });

    expect(asked).toEqual([{ url: addressesOf(SERVER)?.exchange, body: { code: 'ABCD-EFGH' } }]);
    expect(config).toEqual({ url: addressesOf(SERVER)?.local, token: 'operator-token', expiresAt: '2027-03-02T00:00:00.000Z' });
  });

  it('says a Login Code was refused, and that an address is not the MCP Server\'s', async () => {
    await expect(login({ serverUrl: SERVER, code: 'used', fetch: async () => new Response(null, { status: 410 }) })).rejects.toThrow('did not accept the Login Code (410)');
    await expect(login({ serverUrl: 'https://example.com/', code: 'x', fetch: async () => new Response() })).rejects.toThrow('ending in /mcp');
  });

  it('keeps the configuration in a file only its owner reads, and reads none from a file that is missing or not one', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'orangeagent-local-')), 'nested', 'local.json');
    await expect(readConfig(path)).resolves.toBeNull();

    await writeConfig(path, { url: 'wss://example/local', token: 'operator-token', expiresAt: '2027-03-02T00:00:00.000Z' });

    await expect(readConfig(path)).resolves.toEqual({ url: 'wss://example/local', token: 'operator-token', expiresAt: '2027-03-02T00:00:00.000Z' });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});
