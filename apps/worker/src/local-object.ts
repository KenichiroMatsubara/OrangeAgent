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
 */

import { DurableObject } from 'cloudflare:workers';
import { LOCAL_PING, LOCAL_PONG, type LocalAnswer, type LocalAsk } from '@mail/domain';

import { LOCAL_ASK_TIMEOUT_MS, LOCAL_HOLDER_HEADER, type LocalEntrance, type LocalHolder } from './local';
import type { Bindings } from './types';

/** Who is on the socket, and the tag of the socket they are on. */
interface Held extends LocalHolder {
  connection: string;
}

/** What one task came to: the Local Agent's own answer, or why it gave none. */
type Outcome = { answer: string } | { isError: true; message: string };

const HELD = 'held';
const GONE = 'The Local Agent went away before it answered, so whether it did the work is not known. Say so rather than asking again.';

const readHolder = (header: string | null): LocalHolder | null => {
  if (!header) return null;
  const holder = JSON.parse(header) as Partial<LocalHolder>;
  return typeof holder.tokenId === 'string' && typeof holder.identityId === 'string' ? { tokenId: holder.tokenId, identityId: holder.identityId } : null;
};

const readAnswer = (data: string): LocalAnswer | null => {
  try {
    const message = JSON.parse(data) as Partial<LocalAnswer>;
    return message.type === 'answer' && typeof message.id === 'string' ? message as LocalAnswer : null;
  } catch {
    return null;
  }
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
    if (asked.kind === 'present') return Response.json({ tokenId: held.tokenId, identityId: held.identityId } satisfies LocalHolder);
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
      socket.send(JSON.stringify({ type: 'ask', id, task: asked.task } satisfies LocalAsk));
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
    await this.ctx.storage.put(HELD, { ...holder, connection } satisfies Held);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(_socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== 'string') return;
    const message = readAnswer(data);
    if (!message) return;
    this.waiting.get(message.id)?.('error' in message
      ? { isError: true, message: `The Local Agent could not do it: ${message.error}` }
      : { answer: message.text });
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
