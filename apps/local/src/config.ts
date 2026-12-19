/**
 * Where this computer keeps how it reaches its OrangeAgent Account: the
 * Account's Local Agent address and the member's Operator Token, in one file
 * only its owner reads. The Token is never printed.
 */

import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface Config {
  /** The WebSocket address the Local Agent connects to. */
  url: string;
  token: string;
  /** When the Operator Token stops working. */
  expiresAt: string;
}

/** The file the configuration is kept in; `ORANGEAGENT_LOCAL_CONFIG` names another, for a second Account or a test. */
export const configPath = (env: NodeJS.ProcessEnv = process.env): string =>
  env.ORANGEAGENT_LOCAL_CONFIG || join(homedir(), '.orangeagent', 'local.json');

export const readConfig = async (path: string): Promise<Config | null> => {
  try {
    const read = JSON.parse(await readFile(path, 'utf8')) as Partial<Config>;
    return typeof read.url === 'string' && typeof read.token === 'string' && typeof read.expiresAt === 'string'
      ? { url: read.url, token: read.token, expiresAt: read.expiresAt }
      : null;
  } catch {
    return null;
  }
};

export const writeConfig = async (path: string, config: Config): Promise<void> => {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // A file that was already there keeps its old mode, so it is set again.
  await chmod(path, 0o600);
};

const MCP_PATH = /\/mcp\/?$/u;

/**
 * The two addresses a member's MCP Server address stands for: where a Login
 * Code is exchanged, and where the Local Agent connects. The 接続 screen shows
 * the MCP Server address, so that is the one a person is asked for.
 */
export const addressesOf = (serverUrl: string): { exchange: string; local: string } | null => {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return null;
  }
  if (!MCP_PATH.test(url.pathname) || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  const base = url.pathname.replace(MCP_PATH, '');
  const socket = new URL(url.href);
  socket.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  socket.pathname = `${base}/local`;
  const exchange = new URL(url.href);
  exchange.pathname = `${base}/operator-tokens`;
  return { exchange: exchange.href, local: socket.href };
};

/** Exchanges a Login Code for the Operator Token this computer connects with, and answers what to keep. */
export const login = async (input: { serverUrl: string; code: string; fetch: typeof fetch }): Promise<Config> => {
  const addresses = addressesOf(input.serverUrl);
  if (!addresses) throw new Error('The address must be the MCP Server address the 接続 screen shows, ending in /mcp.');
  const response = await input.fetch(addresses.exchange, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: input.code }),
  });
  if (!response.ok) throw new Error(`OrangeAgent did not accept the Login Code (${response.status}). Show a new one on the 接続 screen; each works once, for ten minutes.`);
  // OrangeAgent answers inside `data`, as every route of its own does.
  const answered = await response.json() as { data?: { token?: unknown; expiresAt?: unknown }; token?: unknown; expiresAt?: unknown };
  const granted = answered.data ?? answered;
  if (typeof granted.token !== 'string' || typeof granted.expiresAt !== 'string') throw new Error('OrangeAgent answered without an Operator Token.');
  return { url: addresses.local, token: granted.token, expiresAt: granted.expiresAt };
};
