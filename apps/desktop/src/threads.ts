/**
 * The conversations with the agent, kept in the app's own folder: each as the chat's own record
 * of it, with what is needed to go on with the agent's session, and a list of all of them.
 */
import type { CarryLevel } from '@mail/harness';
import { decodeProjection, encodeProjection, runtimeModeOf, type ChatMode, type Projection } from '@mail/t3chat/wire';

import { call } from './host';
import { createProjectStore, type ProjectStore } from './project';
import { createStore, type Store } from './store';

/** Where the agent's session stood around one answer, by the ids the agent gives its messages. */
export interface Anchor {
  /** The last message before the answer's own; null for a session's first. */
  before: string | null;
  /** The last message of the answer; null until it ended. */
  after: string | null;
  /** The level the answer is carried at (carry.ts), once it ended by answering; left out by one that ended otherwise, or before answers were carried. */
  carry?: CarryLevel;
  /** Whether the session the conversation goes on with holds the answer as carried already. */
  carried?: boolean;
}

export interface ThreadMeta {
  readonly id: string;
  /** The project's folder, which the agent works in. */
  readonly root: string;
  title: string;
  readonly createdAt: number;
  /** When the person last wrote to it, which the list is ordered by: what the agent does in between does not move it. */
  updatedAt: number;
  /** The agent's session to go on with; null before the first answer. */
  session: string | null;
  /** The message of that session to go on from, when the conversation was rewound or continued from an answer. */
  resumeAt: string | null;
  /** Whether going on starts a session of its own, leaving the one named as it is. */
  fork: boolean;
  mode: ChatMode;
  /** The model and the level of effort this conversation goes on with. Left out by a conversation kept before each kept its own. */
  model?: string;
  effort?: string | null;
  /** The level this conversation's answers are carried at. Left out by a conversation kept before answers were carried. */
  carry?: CarryLevel;
  anchors: Record<string, Anchor>;
  /** The agent's latest message. */
  last: string | null;
}

export interface Summary {
  readonly id: string;
  readonly root: string;
  readonly title: string;
  readonly updatedAt: number;
}

interface Kept {
  readonly meta: ThreadMeta;
  readonly projection: string;
  /** Each subagent's own conversation, by its id; left out by a conversation kept before subagents had one. */
  readonly children?: Readonly<Record<string, string>>;
  /** How its mode is written: left out by a conversation kept before the agent's own `auto` could be chosen. */
  readonly modes?: number;
}

/** How modes are written now. */
const MODES = 2;

/**
 * A mode kept before the agent's own `auto` could be chosen, read as it was meant: `auto` then
 * stood for edits unasked, which is `edits` now. So no conversation comes to ask less than its
 * person chose.
 */
export const formerMode = (mode: ChatMode): ChatMode => (mode === 'auto' ? 'edits' : mode);

const INDEX = 'threads.json';
const fileOf = (id: string): string => `thread-${id}.json`;

/** Every conversation kept, the latest first; null until the list was read. */
export const threads: Store<ReadonlyArray<Summary> | null> = createStore<ReadonlyArray<Summary> | null>(null);

const sorted = (list: ReadonlyArray<Summary>): ReadonlyArray<Summary> => [...list].sort((a, b) => b.updatedAt - a.updatedAt);

export const loadThreads = async (): Promise<void> => {
  const text = await call<string | null>('store.read', { name: INDEX });
  try {
    threads.set(sorted(text === null ? [] : (JSON.parse(text) as Summary[])));
  } catch {
    threads.set([]);
  }
};

const keepIndex = (list: ReadonlyArray<Summary>): Promise<unknown> => {
  threads.set(sorted(list));
  return call('store.write', { name: INDEX, text: JSON.stringify(threads.get()) });
};

/** Each subagent's own conversation, by its id. */
export type Children = ReadonlyMap<string, Projection>;

export const saveThread = async (meta: ThreadMeta, projection: Projection, children: Children = new Map()): Promise<void> => {
  const kept: Kept = { meta, projection: encodeProjection(projection), children: Object.fromEntries([...children].map(([id, child]) => [id, encodeProjection(child)])), modes: MODES };
  await call('store.write', { name: fileOf(meta.id), text: JSON.stringify(kept) });
  const summary: Summary = { id: meta.id, root: meta.root, title: meta.title, updatedAt: meta.updatedAt };
  const current = threads.get() ?? [];
  const before = current.find((entry) => entry.id === meta.id);
  if (before && before.title === summary.title && before.updatedAt === summary.updatedAt) return;
  await keepIndex([summary, ...current.filter((entry) => entry.id !== meta.id)]);
};

export interface Loaded {
  readonly meta: ThreadMeta;
  readonly projection: Projection;
  readonly children: Children;
}

export const loadThread = async (id: string): Promise<Loaded | null> => {
  const text = await call<string | null>('store.read', { name: fileOf(id) });
  if (text === null) return null;
  const kept = JSON.parse(text) as Kept;
  const projection = decodeProjection(kept.projection);
  const children: Children = new Map(Object.entries(kept.children ?? {}).map(([child, text]) => [child, decodeProjection(text)]));
  if (kept.modes === MODES || kept.meta.mode === formerMode(kept.meta.mode)) return { meta: kept.meta, projection, children };
  const meta: ThreadMeta = { ...kept.meta, mode: formerMode(kept.meta.mode) };
  return { meta, projection: { ...projection, thread: { ...projection.thread, runtimeMode: runtimeModeOf(meta.mode) } }, children };
};

export const removeThread = async (id: string): Promise<void> => {
  await call('store.remove', { name: fileOf(id) });
  await keepIndex((threads.get() ?? []).filter((entry) => entry.id !== id));
};

/** The conversation each project shows; null until one is opened. */
export const shown: ProjectStore<string | null> = createProjectStore<string | null>(null);

/** What the list of conversations asks of the chat: to show one kept before, or (`id` null) to start a new one. */
export interface Wanted {
  readonly id: string | null;
  /** Counts up with each asking, so asking twice for a new conversation is two askings. */
  readonly turn: number;
}

export const wanted: ProjectStore<Wanted | null> = createProjectStore<Wanted | null>(null);

export const wantThread = (id: string | null): void => wanted.set((current) => ({ id, turn: (current?.turn ?? 0) + 1 }));
