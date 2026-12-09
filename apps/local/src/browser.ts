/**
 * This computer's own browser, signed in where the Account's browser is: the
 * Account's saved sign-ins are taken once each time Claude Code starts it, and
 * Playwright MCP opens the computer's Chrome with them in a profile kept in
 * memory. Nothing runs on Browser Run, and the computer's everyday Chrome
 * profile is not touched.
 *
 *   claude mcp add -s user orangeagent-browser -- node <repository>/apps/local/src/index.ts browser
 *
 * Anything after `browser` is handed to Playwright MCP as it is, such as
 * `--headless`.
 */

import { spawn } from 'node:child_process';
import { access, chmod, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type { BrowserStorageState } from '@mail/domain';

import type { Config } from './config.ts';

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

/** What Playwright MCP is started with: a profile in memory that starts with the sign-ins, then the person's own options. */
export const playwrightArguments = (path: string | null, extra: readonly string[]): string[] =>
  ['--isolated', ...(path ? ['--storage-state', path] : []), ...extra];

const playwrightCli = (): string => {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js');
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Takes the sign-ins and starts Playwright MCP on standard input and output,
 * as Claude Code started this program. When they cannot be taken, the ones
 * taken last time are used, or none, so the browser still starts.
 */
export const serveBrowser = async (input: { config: Config | null; extra: readonly string[]; say: (message: string) => void }): Promise<number> => {
  const path = statePath();
  let usable: string | null = null;
  try {
    if (!input.config) throw new Error('This computer is not signed in to OrangeAgent; run `node src/index.ts login <MCP Server address> <Login Code>`.');
    const state = await takeLogins({ config: input.config, fetch });
    await writeState(path, state);
    usable = path;
    input.say(`the browser starts signed in with ${state.cookies.length} cookies of the Account's saved sign-ins`);
  } catch (error) {
    input.say(error instanceof Error ? error.message : String(error));
    if (await exists(path)) {
      usable = path;
      input.say(`using the sign-ins taken last time, in ${path}`);
    } else {
      input.say('the browser starts signed in nowhere');
    }
  }
  const child = spawn(process.execPath, [playwrightCli(), ...playwrightArguments(usable, input.extra)], { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
  return await new Promise<number>((resolve) => {
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    child.on('error', (error) => {
      input.say(`Playwright MCP did not start: ${error.message}`);
      resolve(1);
    });
  });
};
