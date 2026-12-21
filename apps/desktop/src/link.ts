/**
 * What this computer and an OrangeAgent Account say to each other over the socket the app holds
 * open (`remote.ts`), read and written without touching the machine: the addresses an Account's
 * one address stands for, what a task is, and what is answered when an answer ends.
 *
 * The messages are the Account's (`packages/domain/src/local.ts`); they are written out here
 * because the app reads no package of OrangeAgent's but the chat.
 */
import type { Settled } from './agent';
import type { Budget } from './budget';

/** One piece of work the Account hands this computer, in words. */
export interface Ask {
  readonly id: string;
  readonly task: string;
  /** A conversation an earlier answer named, to go on with. */
  readonly conversation: string | null;
}

/** What the socket's own keeping-alive says and hears. */
export const PING = 'ping';
export const PONG = 'pong';

const MCP_PATH = /\/api\/public\/organizations\/([^/]+)\/mcp\/?$/u;

export interface Addresses {
  /** The Account's MCP Server address, as it is kept. */
  readonly server: string;
  /** Where a Login Code is exchanged for a key. */
  readonly exchange: string;
  /** Where the Account takes this computer's socket. */
  readonly socket: string;
}

/** The addresses an Account's MCP Server address stands for, which is the one the 接続 screen shows; null when it is not one. */
export const addressesOf = (serverUrl: string): Addresses | null => {
  let url: URL;
  try {
    url = new URL(serverUrl.trim());
  } catch {
    return null;
  }
  const account = MCP_PATH.exec(url.pathname)?.[1];
  if (!account || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  const base = `${url.host}/api/public/organizations/${account}`;
  return {
    server: `${url.protocol}//${base}/mcp`,
    exchange: `${url.protocol}//${base}/operator-tokens`,
    socket: `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${base}/local`,
  };
};

/** A task as it arrives, or null for anything else the socket carries. */
export const askOf = (text: string): Ask | null => {
  try {
    const read = JSON.parse(text) as { type?: unknown; id?: unknown; task?: unknown; conversation?: unknown };
    if (read.type !== 'ask' || typeof read.id !== 'string' || typeof read.task !== 'string') return null;
    return { id: read.id, task: read.task, conversation: typeof read.conversation === 'string' && read.conversation ? read.conversation : null };
  } catch {
    return null;
  }
};

export const refusedLine = (id: string, error: string): string => JSON.stringify({ type: 'answer', id, error });

/** What is answered for a task whose answer ended: the agent's words with the conversation and the cost, or why there are none. */
export const answeredLine = (id: string, conversation: string, settled: Settled): string => {
  if (settled.kind === 'failed') return refusedLine(id, settled.failure || 'エージェントが答えを書き終えられませんでした。');
  if (settled.kind === 'interrupted') return refusedLine(id, 'この PC で止められました。どこまで進んだかは分かりません。');
  return JSON.stringify({
    type: 'answer', id, conversation,
    text: settled.text.trim() || '（エージェントは作業を終えましたが、答えの文はありませんでした。）',
    ...(settled.costUsd === null ? {} : { costUsd: settled.costUsd }),
  });
};

/** What this computer says of itself, when it connects and whenever it changes. */
export const stateLine = (input: { readonly name: string; readonly app: string; readonly budget: Budget }): string =>
  JSON.stringify({ type: 'state', name: input.name, app: input.app, budget: input.budget });

/** How long to wait before connecting again after the `tries`th failure in a row: a second, doubling to a minute. */
export const retryAfter = (tries: number): number => Math.min(60_000, 1000 * 2 ** Math.max(0, tries - 1));
