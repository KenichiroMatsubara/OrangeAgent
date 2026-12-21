/**
 * How a command line is read. One grammar serves every route and every tool,
 * so nothing here knows any of them by name:
 *
 *   name=value     a string
 *   name:=json     a value written as JSON: a number, true, a list, an object
 *   name==value    a query parameter, whatever the method
 *   --data <json>  the whole body or the whole arguments, as JSON; `@file` reads a file, `-` reads standard input
 *   --file <path>  the body is this file's bytes
 *   --out <path>   where what comes back is written instead of the terminal
 */

export interface Words {
  /** What is neither an option nor a field, in order. */
  plain: string[];
  /** `name=value` and `name:=json`, read. */
  fields: Record<string, unknown>;
  /** `name==value`. */
  query: Record<string, string>;
  data: string | null;
  file: string | null;
  out: string | null;
  /** Options that take no value, by their name without the dashes. */
  flags: Set<string>;
}

const VALUE_OPTIONS = new Set(['data', 'file', 'out']);
const FIELD = /^([A-Za-z_][\w.-]*)(:=|==|=)(.*)$/su;

export class UsageError extends Error {}

export const readWords = (words: readonly string[]): Words => {
  const read: Words = { plain: [], fields: {}, query: {}, data: null, file: null, out: null, flags: new Set() };
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (word.startsWith('--') && word.length > 2) {
      const name = word.slice(2);
      if (!VALUE_OPTIONS.has(name)) {
        read.flags.add(name);
        continue;
      }
      const value = words[index + 1];
      if (value === undefined) throw new UsageError(`--${name} needs a value.`);
      if (name === 'data') read.data = value;
      if (name === 'file') read.file = value;
      if (name === 'out') read.out = value;
      index += 1;
      continue;
    }
    const field = FIELD.exec(word);
    if (!field) {
      read.plain.push(word);
      continue;
    }
    const [, name = '', kind, value = ''] = field;
    if (kind === '==') read.query[name] = value;
    if (kind === '=') read.fields[name] = value;
    if (kind === ':=') read.fields[name] = jsonOf(value, name);
  }
  return read;
};

const jsonOf = (text: string, name: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UsageError(`${name}:= takes JSON, and ${JSON.stringify(text)} is not. Write ${name}=… for a string.`);
  }
};

/**
 * The JSON a command sends: `--data` when it is given, with each field laid
 * over it, or the fields alone. `text` is what `--data` named, already read.
 */
export const bodyOf = (words: Words, text: string | null): Record<string, unknown> | unknown[] | null => {
  if (text === null) return Object.keys(words.fields).length ? words.fields : null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new UsageError('--data takes JSON.');
  }
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed !== 'object' || parsed === null) throw new UsageError('--data takes a JSON object or list.');
  return { ...(parsed as Record<string, unknown>), ...words.fields };
};
