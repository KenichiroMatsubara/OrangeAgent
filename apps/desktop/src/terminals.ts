/**
 * The terminals. Each is a shell the core runs on a pseudo-terminal and a screen (xterm.js) that
 * stays alive whether or not it is shown, so a terminal out of sight keeps its output and its
 * place. The list says, for each, whether it is running and whether it wrote since it was last
 * looked at, which is how many are kept an eye on at once. Each belongs to the project it was
 * started in and goes on while another project is in front.
 */
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';

import { call, listen, openExternal } from './host';
import { fail } from './notice';
import { front } from './project';
import { createStore, type Store } from './store';

export interface Session {
  readonly id: number;
  /** The project it belongs to. */
  readonly root: string;
  /** The name shown: the command it was started for, or what the shell names itself. */
  readonly title: string;
  /** Whether the name was given by the app and is kept whatever the shell says. */
  readonly named: boolean;
  readonly cwd: string;
  /** The command line it runs, for one started to run a script. */
  readonly command: string | null;
  readonly running: boolean;
  readonly code: number | null;
  /** Whether it wrote while it was not in front. */
  readonly unread: boolean;
}

interface Terminals {
  readonly sessions: ReadonlyArray<Session>;
  /** The terminal shown in each project, by the project's folder. */
  readonly active: Readonly<Record<string, number>>;
}

interface Screen {
  readonly terminal: Terminal;
  readonly fit: FitAddon;
  /** The element the screen draws in, moved into whichever place shows it. */
  readonly element: HTMLDivElement;
  pty: number | null;
  /** Starts the shell, once: left until the screen has the size of its place, or a moment has passed with none. */
  start: () => void;
}

export const terminals: Store<Terminals> = createStore<Terminals>({ sessions: [], active: {} });

const screens = new Map<number, Screen>();
const byPty = new Map<number, number>();
/** What a pseudo-terminal wrote before the app knew which terminal it belongs to. */
const early = new Map<number, Uint8Array[]>();
let next = 1;

const decode = (data: string): Uint8Array => Uint8Array.from(atob(data), (character) => character.charCodeAt(0));

const variable = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const DARK: ITheme = {
  black: '#1d1f23', red: '#e5534b', green: '#57ab5a', yellow: '#c69026', blue: '#539bf5', magenta: '#b083f0', cyan: '#39c5cf', white: '#adbac7',
  brightBlack: '#636e7b', brightRed: '#ff938a', brightGreen: '#6bc46d', brightYellow: '#daaa3f', brightBlue: '#6cb6ff', brightMagenta: '#dcbdfb', brightCyan: '#56d4dd', brightWhite: '#cdd9e5',
};

/** The same sixteen colours on a light ground, each dark enough to read there. */
const LIGHT: ITheme = {
  black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
  brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
};

/** The terminal's colours, taken from the app's own so the two never part. */
const theme = (): ITheme => ({
  background: variable('--desk-panel'),
  foreground: variable('--desk-text'),
  cursor: variable('--desk-accent'),
  cursorAccent: variable('--desk-panel'),
  selectionBackground: variable('--desk-selection'),
  ...(window.matchMedia('(prefers-color-scheme: dark)').matches ? DARK : LIGHT),
});

const update = (id: number, change: Partial<Session>): void =>
  terminals.set((current) => ({ ...current, sessions: current.sessions.map((session) => (session.id === id ? { ...session, ...change } : session)) }));

/** Whether a terminal is the one its project shows, and its project is in front. */
const looked = (id: number): boolean => {
  const root = front.get();
  return root !== null && terminals.get().active[root] === id;
};

const write = (id: number, bytes: Uint8Array): void => {
  screens.get(id)?.terminal.write(bytes);
  if (looked(id) || terminals.get().sessions.find((session) => session.id === id)?.unread !== false) return;
  update(id, { unread: true });
};

let listening = false;

const startListening = (): void => {
  if (listening) return;
  listening = true;
  listen<{ id: number; data: string }>('pty:data', ({ id, data }) => {
    const session = byPty.get(id);
    const bytes = decode(data);
    if (session === undefined) {
      early.set(id, [...(early.get(id) ?? []), bytes]);
      return;
    }
    write(session, bytes);
  });
  listen<{ id: number; code: number | null }>('pty:exit', ({ id, code }) => {
    const session = byPty.get(id);
    if (session === undefined) return;
    byPty.delete(id);
    const screen = screens.get(session);
    if (screen) screen.pty = null;
    screen?.terminal.write(`\r\n\x1b[2m[終了しました${code === null || code === 0 ? '' : `: ${code}`}]\x1b[0m\r\n`);
    update(session, { running: false, code });
  });
};

interface Start {
  /** The project it belongs to. */
  readonly root: string;
  readonly cwd: string;
  readonly command?: string;
  readonly title?: string;
}

const shellName = (cwd: string): string => cwd.split('/').pop() || 'ターミナル';

/** Opens a terminal in a folder, to wait for a person or to run one command, and brings it to the front. */
export const startTerminal = ({ root, cwd, command, title }: Start): number => {
  startListening();
  const id = next++;
  const terminal = new Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans Mono CJK JP", monospace',
    fontSize: 12.5,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 8000,
    allowProposedApi: true,
    macOptionIsMeta: true,
    theme: theme(),
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  // A link a program prints opens in the person's default browser.
  terminal.loadAddon(new WebLinksAddon((_event, address) => void openExternal(address).catch(fail)));
  const element = document.createElement('div');
  element.className = 'terminal-screen';
  const screen: Screen = { terminal, fit, element, pty: null, start: () => undefined };
  screens.set(id, screen);
  terminal.open(element);
  terminal.onData((data) => {
    if (screen.pty !== null) void call('pty.write', { id: screen.pty, data });
  });
  terminal.onResize(({ cols, rows }) => {
    if (screen.pty !== null) void call('pty.resize', { id: screen.pty, cols, rows });
  });
  terminal.onTitleChange((shown) => {
    const session = terminals.get().sessions.find((entry) => entry.id === id);
    if (session && !session.named && shown.trim()) update(id, { title: shown.trim() });
  });
  const session: Session = { id, root, title: title ?? command ?? shellName(cwd), named: title !== undefined, cwd, command: command ?? null, running: true, code: null, unread: false };
  terminals.set((current) => ({ sessions: [...current.sessions, session], active: { ...current.active, [root]: id } }));

  // The shell is started at the size the screen is shown at. zsh, a Mac's shell, ends its first
  // line with a mark and a row of spaces as wide as the terminal it was told of; started at a
  // width the screen then turns out not to have, that row wraps and the mark stays on the screen.
  let started = false;
  screen.start = (): void => {
    if (started || screens.get(id) !== screen) return;
    started = true;
    void call<{ id: number }>('pty.open', { cwd, cols: terminal.cols, rows: terminal.rows, command: command ?? null })
      .then(({ id: pty }) => {
        // Closed while its shell was starting: the shell is ended with it.
        if (screens.get(id) !== screen) return void call('pty.close', { id: pty });
        screen.pty = pty;
        byPty.set(pty, id);
        for (const bytes of early.get(pty) ?? []) write(id, bytes);
        early.delete(pty);
        // The screen may have been sized again while the shell was starting; say the size it has now.
        void call('pty.resize', { id: pty, cols: terminal.cols, rows: terminal.rows });
      })
      .catch((error: unknown) => {
        terminal.write(`\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m\r\n`);
        update(id, { running: false, code: -1 });
      });
  };
  // A terminal started where none is shown (a script run with the terminals hidden) is never sized: it starts all the same.
  window.setTimeout(screen.start, 250);
  return id;
};

/** The element a terminal draws in, to place where it is shown. */
export const screenOf = (id: number): HTMLDivElement | null => screens.get(id)?.element ?? null;

/** Sizes a terminal to the place it is shown in, once that place has a size. */
export const fitTerminal = (id: number): void => {
  const screen = screens.get(id);
  if (!screen || screen.element.clientWidth < 20 || screen.element.clientHeight < 20) return;
  try {
    screen.fit.fit();
  } catch {
    // A screen not laid out yet has nothing to fit to; it is fitted when it next shows.
    return;
  }
  screen.start();
};

export const focusTerminal = (id: number): void => screens.get(id)?.terminal.focus();

export const showTerminal = (id: number): void => {
  terminals.set((current) => {
    const session = current.sessions.find((entry) => entry.id === id);
    return session ? { ...current, active: { ...current.active, [session.root]: id } } : current;
  });
  update(id, { unread: false });
};

/** Types a line into a terminal as a person would. */
export const typeInto = (id: number, text: string): void => {
  const screen = screens.get(id);
  if (screen?.pty != null) void call('pty.write', { id: screen.pty, data: text });
};

/** Ends a terminal's shell and takes it off the list. */
export const closeTerminal = (id: number): void => {
  const screen = screens.get(id);
  if (screen?.pty != null) {
    byPty.delete(screen.pty);
    void call('pty.close', { id: screen.pty });
  }
  screen?.terminal.dispose();
  screen?.element.remove();
  screens.delete(id);
  terminals.set((current) => {
    const root = current.sessions.find((session) => session.id === id)?.root;
    if (root === undefined) return current;
    const own = current.sessions.filter((session) => session.root === root);
    const left = own.filter((session) => session.id !== id);
    const beside = left[Math.min(own.findIndex((session) => session.id === id), left.length - 1)]?.id;
    const { [root]: shown, ...others } = current.active;
    const next = shown === id ? beside : shown;
    return { sessions: current.sessions.filter((session) => session.id !== id), active: next === undefined ? others : { ...others, [root]: next } };
  });
};

/** Ends every terminal of a project, when the project is closed. */
export const closeTerminals = (root: string): void => {
  for (const session of terminals.get().sessions) if (session.root === root) closeTerminal(session.id);
};

/** Runs the same command again in the same terminal's place: the old one is closed and a new one takes its name. */
export const restartTerminal = (id: number): number | null => {
  const session = terminals.get().sessions.find((entry) => entry.id === id);
  if (!session) return null;
  closeTerminal(id);
  return startTerminal({ root: session.root, cwd: session.cwd, ...(session.command ? { command: session.command } : {}), ...(session.named ? { title: session.title } : {}) });
};
