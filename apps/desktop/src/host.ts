/**
 * The way to the core, which does everything the app does on the machine (terminals, git, files,
 * search, the agent's process). A command is asked by name and answered with JSON; the core's
 * events are heard by name.
 *
 * In the app the core is in the window's own process and is reached through Tauri. In an ordinary
 * browser, for development and tests, it is the development host behind a WebSocket, named by
 * `?host=` in the address.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen as listenTauri } from '@tauri-apps/api/event';

type Handler = (payload: unknown) => void;

interface Reply {
  readonly id?: number;
  readonly ok?: boolean;
  readonly value?: unknown;
  readonly error?: string;
  readonly event?: string;
  readonly payload?: unknown;
}

const handlers = new Map<string, Set<Handler>>();

const dispatch = (event: string, payload: unknown): void => {
  for (const handler of handlers.get(event) ?? []) handler(payload);
};

/** Whether the screen runs in the app's window rather than a browser. */
export const native: boolean = '__TAURI_INTERNALS__' in window;

interface Waiting {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** The development host's socket: asked once it is open, and answered by the number each question carries. */
const createSocket = (address: string): ((command: string, args: object) => Promise<unknown>) => {
  const waiting = new Map<number, Waiting>();
  let next = 1;
  const socket = new WebSocket(address);
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error('開発用ホストにつながりません。')));
  });
  socket.addEventListener('message', (message: MessageEvent<string>) => {
    const reply = JSON.parse(message.data) as Reply;
    if (reply.event !== undefined) return dispatch(reply.event, reply.payload);
    const asked = reply.id === undefined ? undefined : waiting.get(reply.id);
    if (!asked || reply.id === undefined) return;
    waiting.delete(reply.id);
    if (reply.ok) asked.resolve(reply.value);
    else asked.reject(new Error(reply.error ?? '失敗しました。'));
  });
  socket.addEventListener('close', () => {
    for (const asked of waiting.values()) asked.reject(new Error('開発用ホストとの接続が切れました。'));
    waiting.clear();
  });
  return async (command, args) => {
    await opened;
    const id = next++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, command, args }));
    });
  };
};

const hostAddress = new URLSearchParams(window.location.search).get('host');
const ask = native || hostAddress === null ? null : createSocket(hostAddress);

/** Whether there is a core to ask at all: false in a browser opened without a development host. */
export const connected: boolean = native || ask !== null;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Asks the core a command; rejects with why it failed, in words a person reads. */
export const call = async <T>(command: string, args: object = {}): Promise<T> => {
  if (ask) return (await ask(command, args)) as T;
  if (!native) throw new Error('コアにつながっていません。');
  try {
    return await invoke<T>('call', { command, args });
  } catch (error) {
    throw new Error(message(error));
  }
};

/**
 * Opens a page of the web in the person's default browser, where they are signed in and keep
 * their tabs. In an ordinary browser, for development, it opens in a new tab of that browser.
 */
export const openExternal = async (url: string): Promise<void> => {
  if (!/^https?:\/\//iu.test(url)) return;
  if (!native) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  await call('app.open', { url });
};

/** Asks the window itself (the browser pane), which only the app has. */
export const callWindow = async (command: string, args: Record<string, unknown>): Promise<void> => {
  if (!native) return;
  try {
    await invoke(command, args);
  } catch (error) {
    throw new Error(message(error));
  }
};

/** Asks the window itself for an answer, which only the app has; null in a browser. */
export const askWindow = async <T>(command: string, args: Record<string, unknown> = {}): Promise<T | null> => {
  if (!native) return null;
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new Error(message(error));
  }
};

const heard = new Set<string>();

/** Hears one of the core's events until the returned function is called. */
export const listen = <T>(event: string, handler: (payload: T) => void): (() => void) => {
  const set = handlers.get(event) ?? new Set<Handler>();
  handlers.set(event, set);
  const own: Handler = (payload) => handler(payload as T);
  set.add(own);
  // Tauri is asked for each event once; every handler of the event is then called from here.
  if (native && !heard.has(event)) {
    heard.add(event);
    void listenTauri(event, (emitted) => dispatch(event, emitted.payload));
  }
  return () => {
    set.delete(own);
  };
};

/** What went wrong, as a sentence to show. */
export const reason = message;
