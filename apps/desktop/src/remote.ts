/**
 * Remote operation: an OrangeAgent Account hands the agent on this computer work, from its chat,
 * its CLI, or its API, and gets the answer back. This computer reaches out, never the Account:
 * the core holds one socket open to it (`core/src/remote.rs`), with a key this computer's owner
 * was handed for a Login Code its owner typed here.
 *
 * Each task is a conversation with the agent here, as one typed into the chat is: it appears in
 * the list of conversations, and a later task may go on with it. What the Account may spend in
 * a month is this computer's owner's to say (`budget.ts`): a task is refused here, before it
 * begins, once the month's answers have cost that much.
 */
import type { ChatMode } from '@mail/t3chat/wire';

import pack from '../package.json';
import { openConversation, startConversation, type Settled } from './agent';
import { budgetAt, ledgerLine, readLedger, refusalOf, type Budget, type Spend } from './budget';
import { call, listen, reason } from './host';
import { addressesOf, answeredLine, askOf, PING, PONG, refusedLine, retryAfter, stateLine, type Ask } from './link';
import { createStore, type Store } from './store';
import { basename, info, workspace } from './workspace';

/** What this computer keeps of its Account: where it is, the key, and what the owner set. */
interface Kept {
  readonly serverUrl: string;
  readonly key: string;
  readonly expiresAt: string | null;
  readonly limitUsd: number | null;
  /** How the agent asks before it acts on a task nobody here typed. */
  readonly mode: ChatMode;
  readonly name: string;
}

export interface Remote {
  /** Null until what is kept was read. */
  readonly ready: boolean;
  /** The Account's MCP Server address, or null when this computer is signed in to none. */
  readonly serverUrl: string | null;
  readonly expiresAt: string | null;
  readonly link: 'off' | 'connecting' | 'connected' | 'refused';
  /** Why it is not connected, in words to show, when there is something to say. */
  readonly trouble: string | null;
  readonly budget: Budget;
  readonly mode: ChatMode;
  readonly name: string;
  /** The tasks the agent is working on for the Account now. */
  readonly working: number;
}

const SETTINGS = 'remote.json';
const LEDGER = 'remote-spend.jsonl';
const PING_EVERY = 30_000;
const PONG_WITHIN = 10_000;
/** A task nobody here typed asks nobody here: the agent decides by its own rules what is safe to do unasked. */
const FIRST_MODE: ChatMode = 'auto';
const APP = `OrangeDesk ${pack.version}`;

let kept: Kept | null = null;
let ledger: Spend[] = [];
let link: number | null = null;
let tries = 0;
let retry: number | null = null;
let ping: number | null = null;
let pong: number | null = null;
let started = false;

const firstName = (): string => {
  const home = info.get()?.home;
  return home ? `${basename(home)} の Mac` : 'Mac';
};

export const remote: Store<Remote> = createStore<Remote>({
  ready: false, serverUrl: null, expiresAt: null, link: 'off', trouble: null,
  budget: budgetAt([], null, Date.now()), mode: FIRST_MODE, name: '', working: 0,
});

const show = (next: Partial<Remote> = {}): void =>
  remote.set((current) => ({
    ...current,
    ...next,
    ready: true,
    serverUrl: kept?.serverUrl ?? null,
    expiresAt: kept?.expiresAt ?? null,
    budget: budgetAt(ledger, kept?.limitUsd ?? null, Date.now()),
    mode: kept?.mode ?? FIRST_MODE,
    name: kept?.name ?? firstName(),
  }));

const keepSettings = async (next: Kept | null): Promise<void> => {
  kept = next;
  if (next === null) await call('store.remove', { name: SETTINGS });
  // The key is in it, so only the person the app runs as may read it.
  else await call('store.write', { name: SETTINGS, text: JSON.stringify(next), private: true });
  show();
};

const say = (text: string): void => void call<boolean>('remote.send', { text }).catch(() => undefined);

/** Tells the Account what this computer is and where the month stands. */
const tell = (): void => {
  if (kept === null || remote.get().link !== 'connected') return;
  say(stateLine({ name: kept.name, app: APP, budget: budgetAt(ledger, kept.limitUsd, Date.now()) }));
};

const quiet = (): void => {
  for (const timer of [retry, ping, pong]) if (timer !== null) window.clearTimeout(timer);
  retry = null;
  ping = null;
  pong = null;
};

const connect = async (): Promise<void> => {
  quiet();
  const addresses = kept === null ? null : addressesOf(kept.serverUrl);
  if (kept === null || addresses === null) return;
  show({ link: 'connecting', trouble: null });
  try {
    link = await call<number>('remote.open', { url: addresses.socket, key: kept.key });
  } catch (error) {
    show({ link: 'off', trouble: reason(error) });
  }
};

const connectLater = (trouble: string | null): void => {
  tries += 1;
  show({ link: 'connecting', trouble });
  retry = window.setTimeout(() => void connect(), retryAfter(tries));
};

/** Asks whether the socket is still there; one that does not answer is opened again. */
const beat = (): void => {
  ping = window.setTimeout(() => {
    say(PING);
    pong = window.setTimeout(() => void connect(), PONG_WITHIN);
    beat();
  }, PING_EVERY);
};

const settledOf = async (ask: Ask, root: string): Promise<{ readonly conversation: string; readonly settled: Settled } | string> => {
  const conversation = ask.conversation === null ? await startConversation(root, { mode: kept?.mode ?? FIRST_MODE }) : await openConversation(ask.conversation);
  if (conversation === null) return 'その会話はこの PC にありません。conversation を付けずに、新しく頼んでください。';
  if (conversation.busy()) return 'その会話は、いま答えを書いているところです。終わってから頼んでください。';
  const settled = await new Promise<Settled>((resolve) => {
    const stop = conversation.onSettled((ended) => {
      stop();
      resolve(ended);
    });
    conversation.transport.send(ask.task).catch((error: unknown) => {
      stop();
      resolve({ kind: 'failed', text: '', failure: reason(error), costUsd: null });
    });
  });
  return { conversation: conversation.id, settled };
};

const work = async (ask: Ask): Promise<void> => {
  const refusal = refusalOf(budgetAt(ledger, kept?.limitUsd ?? null, Date.now()));
  if (refusal !== null) return say(refusedLine(ask.id, refusal));
  const root = workspace.get().root;
  if (root === null) return say(refusedLine(ask.id, 'この PC の OrangeDesk でプロジェクトのフォルダが開かれていません。開いてから頼んでください。'));
  remote.set((current) => ({ ...current, working: current.working + 1 }));
  try {
    const done = await settledOf(ask, root);
    if (typeof done === 'string') return say(refusedLine(ask.id, done));
    const usd = done.settled.costUsd;
    if (usd !== null && usd > 0) {
      const spend: Spend = { at: Date.now(), usd };
      ledger = [...ledger, spend];
      await call('store.append', { name: LEDGER, text: ledgerLine(spend) }).catch(() => undefined);
    }
    say(answeredLine(ask.id, done.conversation, done.settled));
  } catch (error) {
    say(refusedLine(ask.id, reason(error)));
  } finally {
    remote.set((current) => ({ ...current, working: Math.max(0, current.working - 1) }));
    show();
    tell();
  }
};

interface Event {
  readonly link: number;
  readonly kind: 'opened' | 'message' | 'closed';
  readonly text?: string;
  readonly detail?: { readonly status: number | null; readonly reason: string };
}

const hear = (event: Event): void => {
  // An earlier socket's last words are not this one's.
  if (event.link !== link) return;
  if (event.kind === 'opened') {
    tries = 0;
    show({ link: 'connected', trouble: null });
    tell();
    beat();
    return;
  }
  if (event.kind === 'message') {
    const text = event.text ?? '';
    if (text === PONG) {
      if (pong !== null) window.clearTimeout(pong);
      pong = null;
      return;
    }
    const ask = askOf(text);
    if (ask !== null) void work(ask);
    return;
  }
  quiet();
  link = null;
  if (kept === null) return show({ link: 'off', trouble: null });
  const status = event.detail?.status ?? null;
  // The Account said no: asking again would be told the same, so the person is told instead.
  if (status === 401) return show({ link: 'refused', trouble: '鍵が取り消されたか、期限が切れています。ログインし直してください。' });
  if (status === 403) return show({ link: 'refused', trouble: 'この鍵の持ち主は、もうこのアカウントに参加していません。' });
  if (status !== null && status >= 500) return connectLater('OrangeAgent が手元の PC を受け付けていません。あとでつなぎ直します。');
  connectLater(null);
};

/** Reads what is kept and, when this computer is signed in, connects. Asked once, when the app starts. */
export const startRemote = async (): Promise<void> => {
  if (started) return;
  started = true;
  listen<Event>('remote', hear);
  const [settings, spent] = await Promise.all([call<string | null>('store.read', { name: SETTINGS }), call<string | null>('store.read', { name: LEDGER })]);
  ledger = readLedger(spent);
  try {
    kept = settings === null ? null : (JSON.parse(settings) as Kept);
  } catch {
    kept = null;
  }
  show();
  await connect();
};

/** Signs this computer in with a Login Code the 接続 screen showed, and connects. */
export const signIn = async (serverUrl: string, code: string): Promise<void> => {
  const addresses = addressesOf(serverUrl);
  if (addresses === null) throw new Error('接続画面に出る MCP Server の URL（/mcp で終わるもの）を入れてください。');
  if (!code.trim()) throw new Error('ログインコードを入れてください。');
  const answered = await call<{ status: number; body: string }>('remote.post', { url: addresses.exchange, body: { code: code.trim() }, bearer: null });
  if (answered.status < 200 || answered.status >= 300) throw new Error('ログインコードが違うか、期限が切れたか、すでに使われています。接続画面で新しいコードを表示してください。');
  const granted = (JSON.parse(answered.body) as { data?: { token?: unknown; expiresAt?: unknown } }).data ?? {};
  if (typeof granted.token !== 'string') throw new Error('OrangeAgent から鍵が届きませんでした。');
  await signedInWith(addresses.server, granted.token, typeof granted.expiresAt === 'string' ? granted.expiresAt : null);
};

const signedInWith = async (serverUrl: string, key: string, expiresAt: string | null): Promise<void> => {
  await keepSettings({ serverUrl, key, expiresAt, limitUsd: kept?.limitUsd ?? null, mode: kept?.mode ?? FIRST_MODE, name: kept?.name ?? firstName() });
  tries = 0;
  await connect();
};

/** Forgets the key and lets the socket go. What was spent stays counted, so signing in again does not begin the month anew. */
export const signOut = async (): Promise<void> => {
  quiet();
  link = null;
  await keepSettings(null);
  await call('remote.close').catch(() => undefined);
  show({ link: 'off', trouble: null });
};

const change = async (next: Partial<Pick<Kept, 'limitUsd' | 'mode' | 'name'>>): Promise<void> => {
  if (kept === null) return;
  await keepSettings({ ...kept, ...next });
  tell();
};

export const setLimit = (limitUsd: number | null): Promise<void> => change({ limitUsd });
export const setMode = (mode: ChatMode): Promise<void> => change({ mode });
export const setName = (name: string): Promise<void> => change({ name: name.trim() || firstName() });
