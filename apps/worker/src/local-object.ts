/**
 * The Durable Object an Account's Local Agent connects to (`local.ts`). The
 * member's computer holds one hibernating WebSocket to it for as long as its
 * Claude Code runs; an Operator Chat answer puts each task to it at
 * `/entrance`, and it hands the task down the socket and waits for the answer.
 *
 * One computer is on it at a time: a later connection lets the earlier one go,
 * so a computer that slept and woke takes its place back without waiting for
 * the dead socket to be noticed. With no computer on the socket it answers
 * 404, and it keeps nothing once the computer is gone.
 *
 * A computer may say what it is and how much of its own Claude the Account may
 * spend in a month (`LocalState`); the object keeps the last it said, for the
 * screens to show, and enforces none of it: the computer itself refuses a task
 * its owner's limit does not allow, since the limit is the owner's and is kept
 * where the owner is.
 */

import { DurableObject } from 'cloudflare:workers';
import { LOCAL_PING, LOCAL_PONG, type LocalAnswer, type LocalAsk, type LocalBudget, type LocalState } from '@mail/domain';

import { LOCAL_ASK_TIMEOUT_MS, LOCAL_HOLDER_HEADER, type LocalEntrance, type LocalHolder, type LocalOutcome, type LocalPresence } from './local';
import type { Bindings } from './types';

/** Who is on the socket, and the tag of the socket they are on. */
interface Held extends LocalHolder {
  connection: string;
}

type Outcome = LocalOutcome;

const HELD = 'held';
/** What the computer on the socket last said of itself. */
const STATE = 'state';
const GONE = 'The Local Agent went away before it answered, so whether it did the work is not known. Say so rather than asking again.';

const readHolder = (header: string | null): LocalHolder | null => {
  if (!header) return null;
  const holder = JSON.parse(header) as Partial<LocalHolder>;
  return typeof holder.tokenId === 'string' && typeof holder.identityId === 'string' ? { tokenId: holder.tokenId, identityId: holder.identityId } : null;
};

const readMessage = (data: string): Record<string, unknown> | null => {
  try {
    const message = JSON.parse(data) as unknown;
    return typeof message === 'object' && message !== null ? message as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

const readAnswer = (message: Record<string, unknown>): LocalAnswer | null =>
  message.type === 'answer' && typeof message.id === 'string' ? message as unknown as LocalAnswer : null;

const amount = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const readBudget = (value: unknown): LocalBudget | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { month, limitUsd, spentUsd } = value as Record<string, unknown>;
  const spent = amount(spentUsd);
  return typeof month === 'string' && /^\d{4}-\d{2}$/u.test(month) && spent !== null ? { month, limitUsd: amount(limitUsd), spentUsd: spent } : null;
};

/** What a computer says of itself, read as no more than it may say: short names, and amounts that are amounts. */
const readState = (message: Record<string, unknown>): LocalState | null => {
  if (message.type !== 'state' || typeof message.name !== 'string' || typeof message.app !== 'string') return null;
  return { type: 'state', name: message.name.slice(0, 80), app: message.app.slice(0, 80), budget: readBudget(message.budget) };
};

const closeQuietly = (socket: WebSocket, reason: string): void => {
  try {
    socket.close(1000, reason);
  } catch {
    // Already closed from the computer's side.
  }
};

export class LocalCalls extends DurableObject<Bindings> {
  private readonly waiting = new Map<string, (outcome: Outcome | null) => void>();

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    // The computer's ping is answered without waking the object, so an idle connection costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LOCAL_PING, LOCAL_PONG));
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === '/serve') return this.serve(request);
    const asked = await request.json() as LocalEntrance;
    const held = await this.ctx.storage.get<Held>(HELD);
    const socket = held ? this.ctx.getWebSockets(held.connection)[0] : undefined;
    if (!held || !socket) return new Response(null, { status: 404 });
    if (asked.kind === 'present') {
      const state = await this.ctx.storage.get<LocalState>(STATE) ?? null;
      return Response.json({ tokenId: held.tokenId, identityId: held.identityId, state } satisfies LocalPresence);
    }
    if (asked.kind === 'dismiss') {
      closeQuietly(socket, 'The Operator Token that admitted this computer no longer stands.');
      await this.forget();
      return new Response(null, { status: 204 });
    }
    const id = crypto.randomUUID();
    const outcome = await new Promise<Outcome | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve(null);
      }, LOCAL_ASK_TIMEOUT_MS);
      this.waiting.set(id, (answered) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(answered);
      });
      socket.send(JSON.stringify({ type: 'ask', id, task: asked.task, ...(asked.conversation ? { conversation: asked.conversation } : {}) } satisfies LocalAsk));
    });
    if (!outcome) return new Response(null, { status: 504 });
    return Response.json(outcome);
  }

  /** Takes the socket of a computer the Worker admitted, and lets go of the one that held it before. */
  private async serve(request: Request): Promise<Response> {
    const holder = readHolder(request.headers.get(LOCAL_HOLDER_HEADER));
    if (!holder) return new Response('The Worker names who holds the socket.', { status: 400 });
    for (const earlier of this.ctx.getWebSockets()) closeQuietly(earlier, 'This computer connected again.');
    this.fail();
    const connection = crypto.randomUUID();
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [connection]);
    // What the computer before this one said of itself is not this one's.
    await this.ctx.storage.delete(STATE);
    await this.ctx.storage.put(HELD, { ...holder, connection } satisfies Held);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(_socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== 'string') return;
    const read = readMessage(data);
    if (!read) return;
    const state = readState(read);
    if (state) {
      await this.ctx.storage.put(STATE, state);
      return;
    }
    const message = readAnswer(read);
    if (!message) return;
    this.waiting.get(message.id)?.('error' in message
      ? { isError: true, message: `The Local Agent could not do it: ${message.error}` }
      : {
        answer: message.text,
        ...(typeof message.conversation === 'string' ? { conversation: message.conversation } : {}),
        ...(amount(message.costUsd) === null ? {} : { costUsd: message.costUsd }),
      });
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    closeQuietly(socket, 'The Local Agent disconnected.');
    await this.left(socket);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.left(socket);
  }

  /** Forgets the holder when the socket that went away is theirs, not one a later connection replaced. */
  private async left(socket: WebSocket): Promise<void> {
    const held = await this.ctx.storage.get<Held>(HELD);
    if (held && !this.ctx.getTags(socket).includes(held.connection)) return;
    await this.forget();
  }

  /** Ends every task still waiting, since the computer that was doing it is no longer there to answer. */
  private fail(): void {
    for (const resolve of [...this.waiting.values()]) resolve({ isError: true, message: GONE });
  }

  private async forget(): Promise<void> {
    this.fail();
    await this.ctx.storage.deleteAll();
  }
}
