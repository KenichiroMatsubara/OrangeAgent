/**
 * This computer's own browser, signed in where the Account's browser is: the
 * Account's saved sign-ins are taken once each time Claude Code starts it, and
 * the computer's Chrome opens with them in a profile kept in memory, driven by
 * Playwright MCP's tools. Nothing runs on Browser Run, and the computer's
 * everyday Chrome profile is not used to browse.
 *
 * `browser_login` signs in to a site with a password the person saved in that
 * everyday Chrome (`chrome.ts`, `signin.ts`), holding every other tool off
 * until it is done (`gate.ts`, `proxy.ts`).
 *
 *   claude mcp add -s user orangeagent-browser -- node <repository>/apps/local/src/index.ts browser
 *
 * `browser --headless` runs Chrome without a window.
 */

import { access, chmod, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createConnection } from '@playwright/mcp';
import { chromium, type Browser } from 'playwright';

import type { BrowserStorageState } from '@mail/domain';

import { decrypt, keychainKey, loginDataFiles, pick, readSaved, siteOf, sitesOf } from './chrome.ts';
import type { Config } from './config.ts';
import { createGate } from './gate.ts';
import { createProxy } from './proxy.ts';
import { carry, signIn } from './signin.ts';

/** Where the saved sign-ins are kept between the program taking them and Playwright reading them; `ORANGEAGENT_BROWSER_STATE` names another. */
export const statePath = (env: NodeJS.ProcessEnv = process.env): string =>
  env.ORANGEAGENT_BROWSER_STATE || join(homedir(), '.orangeagent', 'browser-state.json');

/** Where the sign-ins are taken from: beside the Local Agent's own address. */
export const loginsUrl = (localUrl: string): string | null => {
  let url: URL;
  try {
    url = new URL(localUrl);
  } catch {
    return null;
  }
  if (!url.pathname.endsWith('/local')) return null;
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  url.pathname = url.pathname.replace(/\/local$/u, '/browser-logins');
  return url.href;
};

const isState = (value: unknown): value is BrowserStorageState => {
  if (typeof value !== 'object' || value === null) return false;
  const state = value as Partial<BrowserStorageState>;
  return Array.isArray(state.cookies) && Array.isArray(state.origins);
};

/** Takes the Account's saved sign-ins with this computer's Operator Token. */
export const takeLogins = async (input: { config: Config; fetch: typeof fetch }): Promise<BrowserStorageState> => {
  const url = loginsUrl(input.config.url);
  if (!url) throw new Error(`The kept address ${input.config.url} is not a Local Agent address; sign this computer in again.`);
  const response = await input.fetch(url, { headers: { Authorization: `Bearer ${input.config.token}` } });
  if (!response.ok) {
    const said = (await response.text().catch(() => '')).trim();
    throw new Error(`OrangeAgent did not hand over the browser's sign-ins (${response.status}${said ? `: ${said}` : ''}).`);
  }
  const state: unknown = await response.json();
  if (!isState(state)) throw new Error('OrangeAgent answered without the browser\'s sign-ins.');
  return state;
};

/** Keeps the sign-ins in a file only this computer's owner reads. */
export const writeState = async (path: string, state: BrowserStorageState): Promise<void> => {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  // A file that was already there keeps its old mode, so it is set again.
  await chmod(path, 0o600);
};

/** The options after `browser`: `--headless` alone is known; the rest are named back to the person. */
export const browserOptions = (extra: readonly string[]): { headless: boolean; unknown: string[] } => ({
  headless: extra.includes('--headless'),
  unknown: extra.filter((option) => option !== '--headless'),
});

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** The sign-ins to start with: taken now, else the ones taken last time, else none. */
const startingState = async (config: Config | null, say: (message: string) => void): Promise<string | null> => {
  const path = statePath();
  try {
    if (!config) throw new Error('This computer is not signed in to OrangeAgent; run `node src/index.ts login <MCP Server address> <Login Code>`.');
    const state = await takeLogins({ config, fetch });
    await writeState(path, state);
    say(`the browser starts signed in with ${state.cookies.length} cookies of the Account's saved sign-ins`);
    return path;
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    if (await exists(path)) {
      say(`using the sign-ins taken last time, in ${path}`);
      return path;
    }
    say('the browser starts signed in nowhere');
    return null;
  }
};

const SIGN_IN_WAIT_MS = 20_000;
const TOOL_TIMEOUT_MS = 10 * 60_000;

/**
 * Starts this computer's Chrome with the sign-ins, Playwright MCP's tools on
 * it, and `browser_login` beside them, and serves them on standard input and
 * output, as Claude Code started this program.
 */
export const serveBrowser = async (input: { config: Config | null; extra: readonly string[]; say: (message: string) => void }): Promise<number> => {
  const options = browserOptions(input.extra);
  if (options.unknown.length > 0) input.say(`ignoring ${options.unknown.join(' ')}: only --headless is understood`);
  const usable = await startingState(input.config, input.say);

  const launch = (): Promise<Browser> => chromium.launch({ channel: 'chrome', headless: options.headless });
  const browser = await launch();
  const context = await browser.newContext(usable ? { storageState: usable } : {});

  const playwright = await createConnection({ browser: { isolated: false } }, async () => context);
  const [inner, outer] = InMemoryTransport.createLinkedPair();
  await playwright.connect(outer);
  const client = new Client({ name: 'orangeagent-browser', version: '0.1.0' });
  await client.connect(inner);

  let key: Buffer | null = null;
  const login = async (site: string, username?: string): Promise<string> => {
    if (!siteOf(site)) throw new Error(`${site} is not the address of a site.`);
    const entry = pick(await readSaved(loginDataFiles()), site, username);
    if (typeof entry === 'string') throw new Error(entry);
    key ??= await keychainKey();
    const outcome = await signIn({ launch, entry, password: decrypt(entry.sealed, key), waitMs: SIGN_IN_WAIT_MS });
    if (!outcome.signedIn) throw new Error(outcome.reason);
    await carry(context, outcome.state);
    return `Signed in to ${entry.site} as ${entry.username || 'the saved user'}; the site went on to ${outcome.url}.`;
  };

  const proxy = createProxy({
    gate: createGate(),
    listTools: async () => (await client.listTools()).tools,
    callTool: async (name, args) => (await client.callTool({ name, arguments: args }, CallToolResultSchema, { timeout: TOOL_TIMEOUT_MS })) as CallToolResult,
    login,
    sites: async () => sitesOf(await readSaved(loginDataFiles())),
  });

  const server = new Server({ name: 'orangeagent-browser', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await proxy.listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => await proxy.callTool(request.params.name, request.params.arguments ?? {}));

  const ended = new Promise<number>((resolve) => {
    const end = (): void => {
      void browser.close().catch(() => {}).finally(() => resolve(0));
    };
    process.stdin.on('end', end);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, end);
  });
  await server.connect(new StdioServerTransport());
  return await ended;
};
