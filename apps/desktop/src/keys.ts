/**
 * The window's own commands, each asked for by a key. On a Mac they are also the items of the
 * menu bar, which hears a key held with ⌘ before the screen does and tells the screen the
 * command by its name here (`src-tauri/src/main.rs`).
 */
export const COMMANDS = ['repositories', 'branches', 'finder', 'search', 'files', 'git', 'side', 'dock', 'tools', 'thread', 'terminal', 'close'] as const;

export type Command = (typeof COMMANDS)[number];

export const isCommand = (name: unknown): name is Command => COMMANDS.some((command) => command === name);

/** What of a pressed key says which command it asks for. */
export interface Pressed {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

const PLAIN: Readonly<Record<string, Command>> = { p: 'finder', b: 'side', j: 'dock', l: 'tools' };
const SHIFTED: Readonly<Record<string, Command>> = { o: 'repositories', b: 'branches', f: 'search', e: 'files', g: 'git' };
/** Asked with ⌘ alone on every system: with Control these are a browser's and a shell's own. */
const META: Readonly<Record<string, Command>> = { n: 'thread', t: 'terminal', w: 'close' };

/**
 * The command a pressed key asks for, if any. On a Mac only ⌘ asks: Control there belongs to
 * the shell and the editor (⌃P, ⌃B, ⌃L, ⌃J), and must reach them untouched.
 */
export const commandOf = (pressed: Pressed, mac: boolean): Command | null => {
  const held = mac ? pressed.metaKey : pressed.metaKey || pressed.ctrlKey;
  if (!held) return null;
  const key = pressed.key.toLowerCase();
  if (pressed.shiftKey) return SHIFTED[key] ?? null;
  if (pressed.metaKey && key in META) return META[key] ?? null;
  return PLAIN[key] ?? null;
};
