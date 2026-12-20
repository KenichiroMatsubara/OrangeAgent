/**
 * The Local Agent: a member's own Claude Code, on their own computer, that an
 * Operator Chat answer asks to do what OrangeAgent cannot do from Cloudflare —
 * operate an app installed there, read a file kept there, run a command.
 *
 * The computer reaches out, never OrangeAgent: a program beside Claude Code
 * (`apps/local`) holds one WebSocket open to the Account's object
 * (`local-object.ts`), admitted by the member's Operator Token. `local.ask`
 * puts a task to that object, which hands it down the socket and waits for the
 * answer. Nothing is queued: with no computer on the socket the answer is not
 * offered the tool, and a task whose computer goes away fails as it is.
 */

import type { LocalState } from '@mail/domain';

import { stands } from './credential';
import { isActiveIdentity } from './operator';
import type { AccountDatabase } from './storage/database';
import type { Bindings } from './types';

/** How long one task waits for the Local Agent's answer before it is given up. */
export const LOCAL_ASK_TIMEOUT_MS = 10 * 60_000;

/** The header the Worker names the socket's holder in, which the computer itself never writes. */
export const LOCAL_HOLDER_HEADER = 'X-OrangeAgent-Local-Holder';

/** Whose computer is on the socket: the Operator Token that admitted it and the member it acts as. */
export interface LocalHolder {
  tokenId: string;
  identityId: string;
}

/** What the Worker asks the Account's object: who is on the socket, to do a task, or to let the socket go. */
export type LocalEntrance =
  | { kind: 'present' }
  | { kind: 'ask'; task: string; conversation?: string }
  | { kind: 'dismiss' };

/** Who is on the socket and what their computer last said of itself. */
export interface LocalPresence extends LocalHolder {
  state: LocalState | null;
}

/** What one task came to: the Local Agent's own answer, or why it gave none. */
export type LocalOutcome =
  | { answer: string; conversation?: string; costUsd?: number }
  | { isError: true; message: string };

/** The Local Agent as a run holds it. */
export interface LocalAgent {
  /**
   * Hands the task over and waits for what came of it: the answer, with the
   * conversation it was done in and what it cost when the computer says, or a
   * refusal saying why there is none. `conversation` goes on with one an
   * earlier answer named.
   */
  ask: (task: string, conversation?: string) => Promise<LocalOutcome>;
}

/** The part of a Durable Object namespace the Account's object is reached through. */
export interface LocalNamespace {
  idFromName: (name: string) => DurableObjectId;
  get: (id: DurableObjectId) => { fetch: (input: string, init?: RequestInit) => Promise<Response> };
}

/** The name of the one object an Account's Local Agent connects to. */
export const localName = (accountId: string): string => `local-agent:${accountId}`;

const objectOf = (namespace: LocalNamespace, accountId: string) => namespace.get(namespace.idFromName(localName(accountId)));

/** Opens the socket of a computer the Worker has already admitted; a computer connected before it is let go. */
export const serveLocal = (input: { namespace: LocalNamespace; accountId: string; holder: LocalHolder }): Promise<Response> =>
  objectOf(input.namespace, input.accountId).fetch('https://local-calls.internal/serve', {
    headers: { Upgrade: 'websocket', [LOCAL_HOLDER_HEADER]: JSON.stringify(input.holder) },
  });

/** Whose computer is connected as the Account's Local Agent now and what it says of itself, or null when none is. */
export const presentLocal = async (input: { namespace: LocalNamespace; accountId: string }): Promise<LocalPresence | null> => {
  const present = await objectOf(input.namespace, input.accountId).fetch('https://local-calls.internal/entrance', { method: 'POST', body: JSON.stringify({ kind: 'present' } satisfies LocalEntrance) });
  return present.ok ? await present.json() as LocalPresence : null;
};

/**
 * Reaches the Account's Local Agent, or null when no computer is connected.
 * `stands` says whether the holder may still be handed work; one that may not
 * is let go, so a revoked Operator Token's computer hears nothing more.
 */
export const reachLocal = async (input: { namespace: LocalNamespace; accountId: string; stands: (holder: LocalHolder) => Promise<boolean> }): Promise<LocalAgent | null> => {
  const object = objectOf(input.namespace, input.accountId);
  const put = (entrance: LocalEntrance) => object.fetch('https://local-calls.internal/entrance', { method: 'POST', body: JSON.stringify(entrance) });
  const holder = await presentLocal(input);
  if (!holder) return null;
  if (!await input.stands(holder)) {
    await put({ kind: 'dismiss' });
    return null;
  }
  return {
    ask: async (task, conversation) => {
      const answered = await put({ kind: 'ask', task, ...(conversation ? { conversation } : {}) });
      if (answered.status === 404) return { isError: true, message: 'The Local Agent is no longer connected, so the task was not handed over. Say so, and that the computer must be on with Claude Code running.' };
      if (!answered.ok) return { isError: true, message: 'The Local Agent did not answer in ten minutes. It may still be working or may have finished without answering, so do not ask it again for the same work; say what you asked and that no answer came.' };
      return await answered.json() as LocalOutcome;
    },
  };
};

/**
 * The Local Agent a run of this Account a person is at holds, or null: no
 * object is bound, no computer is connected, or the key that admitted it was
 * revoked, has expired, or its member has left the Account.
 */
export const accountLocal = (input: { env: Bindings; accountId: string; db: AccountDatabase; at: Date }): Promise<LocalAgent | null> => {
  const { env, accountId, db, at } = input;
  if (!env.LOCAL_CALLS) return Promise.resolve(null);
  return reachLocal({
    namespace: env.LOCAL_CALLS,
    accountId,
    stands: async (holder) => await stands({ db, keyId: holder.tokenId, at })
      && await isActiveIdentity({ control: env.CONTROL_DB, accountId, identityId: holder.identityId }),
  });
};
