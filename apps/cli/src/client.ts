/**
 * The Account as a key reaches it: every route of its API by method and path,
 * and every tool of its MCP Server by name. Nothing here lists a route or a
 * tool; each is asked of the Account, so the CLI offers whatever the Account
 * has the day it is run.
 */

import type { ApiRoute, Caller } from '@mail/domain';

import type { Addresses } from './config.ts';

export interface Tool {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, { type?: unknown; description?: string }>; required?: string[] };
}

/** One part of what a tool answered: its words, or a file handed over as itself. */
export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; mediaType: string; bytes: Uint8Array };

export interface Skill {
  name: string;
  description: string;
}

/** What the Account refused, as it said it. */
export class Refused extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Answer {
  status: number;
  mediaType: string;
  bytes: Uint8Array;
}

export interface Client {
  caller(): Promise<Caller>;
  routes(): Promise<ApiRoute[]>;
  /**
   * Asks one route. `path` is the route's path under the Account, or a whole
   * path beginning with `/`. A JSON answer is the route's `data`; anything
   * else is its bytes.
   */
  request(input: { method: string; path: string; query?: Record<string, string>; json?: unknown; file?: { bytes: Uint8Array; mediaType: string } }): Promise<Answer>;
  tools(): Promise<Tool[]>;
  call(name: string, arguments_: Record<string, unknown>): Promise<{ refused: boolean; parts: Part[] }>;
  skills(): Promise<Skill[]>;
  skill(name: string): Promise<Part[]>;
}

interface RpcAnswer {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

type Content =
  | { type: 'text'; text?: string }
  | { type: 'image'; data?: string; mimeType?: string }
  | { type: 'resource'; resource?: { uri?: string; mimeType?: string; text?: string; blob?: string } };

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'base64'));

const nameOf = (uri: string | undefined, fallback: string): string => {
  const last = (uri ?? '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(last) || fallback;
  } catch {
    return last || fallback;
  }
};

const partOf = (content: Content, index: number): Part => {
  if (content.type === 'text') return { kind: 'text', text: content.text ?? '' };
  if (content.type === 'image') return { kind: 'file', name: `image-${index + 1}`, mediaType: content.mimeType ?? 'application/octet-stream', bytes: fromBase64(content.data ?? '') };
  const resource = content.resource ?? {};
  return {
    kind: 'file',
    name: nameOf(resource.uri, `file-${index + 1}`),
    mediaType: resource.mimeType ?? 'application/octet-stream',
    bytes: resource.blob !== undefined ? fromBase64(resource.blob) : new TextEncoder().encode(resource.text ?? ''),
  };
};

export const createClient = (input: { addresses: Addresses; key: string; fetch: typeof fetch }): Client => {
  const authorization = { Authorization: `Bearer ${input.key}` };

  const request: Client['request'] = async ({ method, path, query, json, file }) => {
    const url = new URL(path.startsWith('/') ? `${input.addresses.origin}${path}` : `${input.addresses.api}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
    const body: Blob | string | undefined = file ? new Blob([new Uint8Array(file.bytes)]) : json === undefined ? undefined : JSON.stringify(json);
    const response = await input.fetch(url, {
      method,
      headers: { ...authorization, ...(file ? { 'Content-Type': file.mediaType } : json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body }),
    });
    const mediaType = (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim() ?? '';
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (response.ok) return { status: response.status, mediaType, bytes };
    const refusal = mediaType === 'application/json' ? refusalOf(bytes) : null;
    throw new Refused(response.status, refusal?.code ?? String(response.status), refusal?.message ?? (new TextDecoder().decode(bytes).trim() || response.statusText));
  };

  const data = async <T>(path: string): Promise<T> => {
    const answer = await request({ method: 'GET', path });
    return (JSON.parse(new TextDecoder().decode(answer.bytes)) as { data: T }).data;
  };

  let asked = 0;
  const rpc = async (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    asked += 1;
    const response = await input.fetch(input.addresses.server, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: asked, method, ...(params ? { params } : {}) }),
    });
    const answer = await response.json().catch(() => ({})) as RpcAnswer;
    if (answer.error) throw new Refused(response.status, String(answer.error.code), answer.error.message);
    if (!response.ok || !answer.result) throw new Refused(response.status, String(response.status), response.statusText || 'The MCP Server did not answer.');
    return answer.result;
  };

  return {
    caller: () => data<Caller>('caller'),
    routes: () => data<ApiRoute[]>('routes'),
    request,
    tools: async () => ((await rpc('tools/list')).tools ?? []) as Tool[],
    call: async (name, arguments_) => {
      const result = await rpc('tools/call', { name, arguments: arguments_ });
      return { refused: result.isError === true, parts: ((result.content ?? []) as Content[]).map(partOf) };
    },
    skills: async () => ((await rpc('prompts/list')).prompts ?? []) as Skill[],
    skill: async (name) => {
      const result = await rpc('prompts/get', { name });
      return ((result.messages ?? []) as Array<{ content: Content }>).map(({ content }, index) => partOf(content, index));
    },
  };
};

const refusalOf = (bytes: Uint8Array): { code: string; message: string } | null => {
  try {
    const read = JSON.parse(new TextDecoder().decode(bytes)) as { error?: { code?: unknown; message?: unknown } };
    return typeof read.error?.message === 'string' ? { code: typeof read.error.code === 'string' ? read.error.code : '', message: read.error.message } : null;
  } catch {
    return null;
  }
};

/** Exchanges a Login Code for the key the CLI keeps. */
export const exchange = async (input: { addresses: Addresses; code: string; fetch: typeof fetch }): Promise<{ key: string; expiresAt: string }> => {
  const response = await input.fetch(input.addresses.exchange, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: input.code }),
  });
  if (!response.ok) throw new Refused(response.status, String(response.status), 'OrangeAgent did not accept the Login Code. Show a new one on the 接続 screen; each works once, for ten minutes.');
  const answered = await response.json() as { data?: { token?: unknown; expiresAt?: unknown } };
  const granted = answered.data ?? {};
  if (typeof granted.token !== 'string' || typeof granted.expiresAt !== 'string') throw new Refused(response.status, 'invalid', 'OrangeAgent answered without a key.');
  return { key: granted.token, expiresAt: granted.expiresAt };
};
