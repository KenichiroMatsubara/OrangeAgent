import { afterEach, describe, expect, it } from 'vitest';

import { run, type Io } from '../apps/cli/src/run.ts';
import { app } from '../apps/worker/src/app';
import { createTestApp, type TestApp } from '../apps/worker/test/app';
import { createAutomationTestApp } from '../apps/worker/test/automation';

/**
 * The CLI against the Worker itself: every request the CLI makes is answered
 * by the app the Worker serves, so what passes here is what a person's
 * terminal gets.
 */

let fixture: TestApp | undefined;

afterEach(() => {
  fixture?.close();
  fixture = undefined;
});

const SERVER = 'https://app.example.com/api/public/organizations/organization-1/mcp';

interface Terminal {
  io: Io;
  out: string[];
  err: string[];
  files: Map<string, Uint8Array>;
  spawned: Array<{ command: string; arguments: string[] }>;
}

const terminal = (app_: TestApp, input: { stdin?: string; files?: Record<string, string> } = {}): Terminal => {
  const out: string[] = [];
  const err: string[] = [];
  const files = new Map<string, Uint8Array>(Object.entries(input.files ?? {}).map(([path, text]) => [path, new TextEncoder().encode(text)]));
  const spawned: Terminal['spawned'] = [];
  const io: Io = {
    env: { ORANGEAGENT_CLI_CONFIG: '/home/cli.json' },
    fetch: async (url, init) => app.fetch(new Request(url as string | URL, init), app_.environment),
    out: (line) => { out.push(line); },
    err: (line) => { err.push(line); },
    write: (bytes) => { out.push(new TextDecoder().decode(bytes)); },
    readFile: async (path) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error(`${path} does not exist.`);
      return bytes;
    },
    writeFile: async (path, bytes) => { files.set(path, bytes); },
    stdin: async () => input.stdin ?? '',
    spawn: async (command, arguments_) => {
      spawned.push({ command, arguments: arguments_ });
      return 0;
    },
  };
  return { io, out, err, files, spawned };
};

const data = async <T>(response: Response): Promise<T> => ((await response.json()) as { data: T }).data;

/** A terminal already signed in: the key travels in the environment, as a program handed one holds it. */
const signedIn = async (app_: TestApp): Promise<Terminal> => {
  const { token } = await data<{ token: string }>(await app.fetch(app_.jsonRequest('/api/organizations/organization-1/access-tokens', { name: 'cli' }), app_.environment));
  const held = terminal(app_);
  held.io.env = { ORANGEAGENT_URL: SERVER, ORANGEAGENT_KEY: token };
  return held;
};

describe('orange', () => {
  it('says how it is used when it is run with nothing', async () => {
    fixture = createTestApp();
    const { io, out } = terminal(fixture);

    expect(await run([], io)).toBe(0);
    expect(out.join('\n')).toContain('orange api <METHOD> <パス>');
  });

  it('refuses every command until it is signed in, saying how to', async () => {
    fixture = createTestApp();
    const { io, err } = terminal(fixture);

    expect(await run(['routes'], io)).toBe(2);
    expect(err.join('\n')).toContain('orange login');
  });
});

describe('signing in', () => {
  it('exchanges a Login Code for a key, keeps it in the file only its owner reads, and never prints it', async () => {
    fixture = createTestApp();
    const { code } = await data<{ code: string }>(await app.fetch(fixture.jsonRequest('/api/organizations/organization-1/login-codes', {}), fixture.environment));
    const { io, out, err } = terminal(fixture);
    const kept = { ...io, env: { ORANGEAGENT_CLI_CONFIG: `${process.env.TMPDIR ?? '/tmp'}/orange-cli-${crypto.randomUUID()}.json` } };

    expect(await run(['login', SERVER, code], kept)).toBe(0);
    expect(out).toEqual([expect.stringContaining('Account One に owner@example.com としてログインしました')]);
    expect(await run(['whoami'], kept)).toBe(0);
    expect(out.join('\n')).toContain('Account  Account One（organization-1）');
    expect(await run(['logout'], kept)).toBe(0);
    expect(await run(['whoami'], kept)).toBe(2);
    const key = fixture.account.rows<{ token_hash: string }>('SELECT token_hash FROM operator_tokens')[0]?.token_hash ?? '';
    expect(key).toBeTruthy();
    expect([...out, ...err].join('\n')).not.toMatch(/[A-Za-z0-9_-]{43}/u);
  });

  it('takes an issued key from standard input, and keeps nothing when the Account does not know it', async () => {
    fixture = createTestApp();
    const { io, err } = terminal(fixture, { stdin: 'not-a-key\n' });

    expect(await run(['login', SERVER, '--key'], io)).toBe(1);
    expect(err.join('\n')).toContain('401');
    expect(await run(['whoami'], io)).toBe(2);
  });

  it('refuses an address that is not an MCP Server’s before it sends anything', async () => {
    fixture = createTestApp();
    const { io, err } = terminal(fixture);

    expect(await run(['login', 'https://app.example.com', 'ABCD-EFGH'], io)).toBe(2);
    expect(err.join('\n')).toContain('/mcp');
  });
});

describe('the Account’s API from a terminal', () => {
  it('lists every route the Account has, narrowed by the words given', async () => {
    fixture = createTestApp();
    const { io, out } = await signedIn(fixture);

    expect(await run(['routes', 'access-tokens'], io)).toBe(0);
    expect(out).toEqual(['GET    access-tokens', 'POST   access-tokens', 'DELETE access-tokens/:tokenId']);
  });

  it('asks any of them: a read, a write with its fields as the body, and a path whose parameter a field fills', async () => {
    fixture = createTestApp();
    const { io, out } = await signedIn(fixture);

    expect(await run(['post', 'access-tokens', 'name=second'], io)).toBe(0);
    const issued = JSON.parse(out.pop() ?? '{}') as { id: string; name: string };
    expect(issued.name).toBe('second');
    expect(await run(['api', 'get', 'access-tokens'], io)).toBe(0);
    expect((JSON.parse(out.pop() ?? '[]') as Array<{ name: string }>).map((token) => token.name)).toEqual(['cli', 'second']);
    expect(await run(['delete', 'access-tokens/:tokenId', `tokenId=${issued.id}`], io)).toBe(0);
    expect(JSON.parse(out.pop() ?? '{}')).toEqual({ id: issued.id, revoked: true });
  });

  it('reads the body from --data, a file, or standard input, with fields laid over it', async () => {
    fixture = createTestApp();
    const { io, out } = await signedIn(fixture);
    const piped = { ...io, stdin: async () => '{"name":"piped"}' };
    const filed = { ...io, readFile: async () => new TextEncoder().encode('{"name":"filed"}') };

    await run(['post', 'access-tokens', '--data', '{"name":"inline"}'], io);
    await run(['post', 'access-tokens', '--data', '-'], piped);
    await run(['post', 'access-tokens', '--data', '@key.json', 'name=over'], filed);

    expect(out.map((line) => (JSON.parse(line) as { name: string }).name)).toEqual(['inline', 'piped', 'over']);
  });

  it('says what the Account refused, with its status and code, and exits 1', async () => {
    fixture = createTestApp();
    const { io, err } = await signedIn(fixture);

    expect(await run(['post', 'access-tokens'], io)).toBe(1);
    expect(err).toEqual(['400 invalid: 鍵の名前を入力してください。']);
  });

  it('refuses a path whose parameter was given no value before it sends anything', async () => {
    fixture = createTestApp();
    const { io, err } = await signedIn(fixture);

    expect(await run(['delete', 'access-tokens/:tokenId'], io)).toBe(2);
    expect(err.join('\n')).toContain('tokenId=値');
  });

  it('saves what a route answers to --out instead of printing it', async () => {
    fixture = createTestApp();
    const { io, out, files } = await signedIn(fixture);

    expect(await run(['get', 'caller', '--out', 'caller.json'], io)).toBe(0);
    expect(out).toEqual([]);
    expect(new TextDecoder().decode(files.get('caller.json'))).toContain('owner@example.com');
  });
});

describe('the Account’s tools from a terminal', () => {
  it('lists every tool the key is offered and describes one with its parameters', async () => {
    fixture = await createAutomationTestApp();
    const { io, out } = await signedIn(fixture);

    expect(await run(['tools', 'contacts'], io)).toBe(0);
    expect(out.join('\n')).toContain('query_contacts');
    out.length = 0;
    expect(await run(['tool', 'channel.send'], io)).toBe(0);
    expect(out[0]).toBe('channel_send');
    expect(out.join('\n')).toContain('channel（必須）');
  });

  it('calls a tool by name, with call or as a command of its own, and lays out what it answers', async () => {
    fixture = await createAutomationTestApp();
    fixture.account.execute(
      `INSERT INTO contacts (id, organization_id, name, email, state, tags, created_at, updated_at)
       VALUES ('contact-1', 'organization-1', '田中', '', 'active', '[]', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z')`,
    );
    const { io, out } = await signedIn(fixture);

    expect(await run(['call', 'query_contacts'], io)).toBe(0);
    expect(await run(['query_contacts'], io)).toBe(0);

    expect(out).toHaveLength(2);
    expect(out[0]).toBe(out[1]);
    expect((JSON.parse(out[0] ?? '[]') as Array<{ name: string }>)[0]?.name).toBe('田中');
  });

  it('says a tool’s refusal on standard error and exits 1', async () => {
    fixture = await createAutomationTestApp();
    const { io, out, err } = await signedIn(fixture);

    expect(await run(['memory.search'], io)).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('memory.search requires query');
  });

  it('says so when no tool has the name', async () => {
    fixture = await createAutomationTestApp();
    const { io, err } = await signedIn(fixture);

    expect(await run(['no.such.tool'], io)).toBe(1);
    expect(err.join('\n')).toContain('no.such.tool is not one of this server’s tools.');
  });
});

describe('registering with Claude Code', () => {
  it('hands claude the MCP Server and the key as its header, and prints neither', async () => {
    fixture = await createAutomationTestApp();
    const { io, out, err, spawned } = await signedIn(fixture);

    expect(await run(['claude'], io)).toBe(0);

    expect(spawned).toEqual([{ command: 'claude', arguments: ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'orangeagent', SERVER, '--header', `Authorization: Bearer ${io.env.ORANGEAGENT_KEY}`] }]);
    expect([...out, ...err].join('\n')).not.toContain(io.env.ORANGEAGENT_KEY);
  });
});
