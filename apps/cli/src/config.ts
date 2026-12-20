/**
 * Where this computer keeps how the CLI reaches an OrangeAgent Account: the
 * Account's MCP Server address and a key of the Account, in one file only its
 * owner reads. The key is never printed.
 */

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface Config {
  /** The Account's MCP Server address, as the 接続 screen shows it. */
  serverUrl: string;
  key: string;
  /** When the key stops working, or null for one that lasts until it is revoked. */
  expiresAt: string | null;
}

/** The file the configuration is kept in; `ORANGEAGENT_CLI_CONFIG` names another, for a second Account or a test. */
export const configPath = (env: NodeJS.ProcessEnv = process.env): string =>
  env.ORANGEAGENT_CLI_CONFIG || join(homedir(), '.orangeagent', 'cli.json');

const kept = async (path: string): Promise<Config | null> => {
  try {
    const read = JSON.parse(await readFile(path, 'utf8')) as Partial<Config>;
    return typeof read.serverUrl === 'string' && typeof read.key === 'string'
      ? { serverUrl: read.serverUrl, key: read.key, expiresAt: typeof read.expiresAt === 'string' ? read.expiresAt : null }
      : null;
  } catch {
    return null;
  }
};

/**
 * How the CLI reaches the Account: `ORANGEAGENT_URL` and `ORANGEAGENT_KEY`
 * when both are set, for a program that is handed its key by what runs it,
 * else what `login` kept.
 */
export const readConfig = async (env: NodeJS.ProcessEnv = process.env): Promise<Config | null> => {
  if (env.ORANGEAGENT_URL && env.ORANGEAGENT_KEY) return { serverUrl: env.ORANGEAGENT_URL, key: env.ORANGEAGENT_KEY, expiresAt: null };
  return kept(configPath(env));
};

export const writeConfig = async (path: string, config: Config): Promise<void> => {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // A file that was already there keeps its old mode, so it is set again.
  await chmod(path, 0o600);
};

export const removeConfig = async (path: string): Promise<void> => {
  await rm(path, { force: true });
};

const MCP_PATH = /\/api\/public\/organizations\/([^/]+)\/mcp\/?$/u;

export interface Addresses {
  /** The MCP Server itself. */
  server: string;
  /** Where the Account's API begins: every route's path follows it. */
  api: string;
  /** Where a Login Code is exchanged for a key. */
  exchange: string;
  /** The site's own origin, for a path given whole. */
  origin: string;
}

/**
 * The addresses an Account's MCP Server address stands for. The 接続 screen
 * shows that one address, so it is the one a person is asked for.
 */
export const addressesOf = (serverUrl: string): Addresses | null => {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return null;
  }
  const account = MCP_PATH.exec(url.pathname)?.[1];
  if (!account || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  return {
    server: `${url.origin}/api/public/organizations/${account}/mcp`,
    api: `${url.origin}/api/organizations/${account}/`,
    exchange: `${url.origin}/api/public/organizations/${account}/operator-tokens`,
    origin: url.origin,
  };
};
