/**
 * The commands. Each is one of four things: signing in, asking a route,
 * calling a tool, or listing what there is to ask and call. None names a
 * route or a tool of its own, so whatever the Account's API and its MCP
 * Server have, the CLI has.
 */

import { extname } from 'node:path';

import { Refused, createClient, exchange, type Client, type Part, type Tool } from './client.ts';
import { addressesOf, configPath, readConfig, removeConfig, writeConfig, type Config } from './config.ts';
import { UsageError, bodyOf, readWords, type Words } from './words.ts';

/** Everything a command touches outside itself, so a test hands it its own. */
export interface Io {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  /** One line to standard output. */
  out: (line: string) => void;
  /** One line to standard error. */
  err: (line: string) => void;
  /** Bytes to standard output, as they are. */
  write: (bytes: Uint8Array) => void;
  readFile: (path: string) => Promise<Uint8Array>;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  stdin: () => Promise<string>;
  /** Runs a program of this computer and answers its exit code. */
  spawn: (command: string, arguments_: string[]) => Promise<number>;
}

export const HELP = `orange: OrangeAgent の Account を、鍵でそのまま使う

  orange login <MCP Server の URL> <ログインコード>   接続画面のログインコードでログインする
  orange login <MCP Server の URL> --key               発行した鍵を標準入力から受け取ってログインする
  orange logout                                        この PC から鍵を消す
  orange whoami                                        どの Account に、だれとしてつながっているか

  orange routes [絞り込み]                             API のルートをすべて出す
  orange api <METHOD> <パス> [引数…]                   ルートを1つ呼ぶ（get / post / put / patch / delete でも同じ）
  orange tools [絞り込み]                              ツールをすべて出す
  orange tool <名前>                                   ツール1つの説明と引数
  orange call <ツール> [引数…]                         ツールを1つ呼ぶ（orange <ツール> [引数…] でも同じ）
  orange skills                                        公開している Skill
  orange skill <名前>                                  Skill の中身
  orange claude [名前]                                 この鍵で Claude Code に MCP サーバーとして登録する

引数
  名前=値        文字列
  名前:=JSON     数、true、配列、オブジェクト
  名前==値       クエリ（GET と DELETE では 名前=値 もクエリ）
  --data <JSON>  本文や引数の全体。@ファイル でファイルから、- で標準入力から
  --file <パス>  このファイルの中身を本文として送る
  --out <パス>   返ってきたものの保存先（ツールが返すファイルはこのフォルダへ）
  --raw          応答を整えずにそのまま出す

パスは Account の下から書きます（contacts、skills/abc）。パスの :名前 は 名前=値 で埋まります。
鍵は ORANGEAGENT_URL と ORANGEAGENT_KEY でも渡せます。`;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/markdown', '.html': 'text/html', '.csv': 'text/csv',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
};

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const decoder = new TextDecoder();

/** JSON as a person reads it; text that is JSON is laid out the same way. */
const laidOut = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text) as unknown, null, 2);
  } catch {
    return text;
  }
};

const matches = (filters: readonly string[], ...texts: string[]): boolean => {
  const text = texts.join(' ').toLowerCase();
  return filters.every((filter) => text.includes(filter.toLowerCase()));
};

/** What `--data` names: the text itself, a file's, or standard input's. */
const dataText = async (words: Words, io: Io): Promise<string | null> => {
  if (words.data === null) return null;
  if (words.data === '-') return io.stdin();
  if (words.data.startsWith('@')) return decoder.decode(await io.readFile(words.data.slice(1)));
  return words.data;
};

const signedIn = async (io: Io): Promise<{ client: Client; config: Config }> => {
  const config = await readConfig(io.env);
  if (!config) throw new UsageError('ログインしていません。接続画面でログインコードを出し、orange login <MCP Server の URL> <ログインコード> を実行してください。');
  const addresses = addressesOf(config.serverUrl);
  if (!addresses) throw new UsageError('保存されている MCP Server の URL が正しくありません。orange login でログインし直してください。');
  return { client: createClient({ addresses, key: config.key, fetch: io.fetch }), config };
};

const login = async (words: Words, io: Io): Promise<number> => {
  const [serverUrl, code] = words.plain;
  const addresses = serverUrl ? addressesOf(serverUrl) : null;
  if (!addresses) throw new UsageError('接続画面に出る MCP Server の URL（/mcp で終わるもの）を渡してください。');
  const held = words.flags.has('key')
    ? { key: (await io.stdin()).trim(), expiresAt: null }
    : code ? await exchange({ addresses, code, fetch: io.fetch }) : null;
  if (!held?.key) throw new UsageError('ログインコードを渡すか、--key を付けて鍵を標準入力から渡してください。');
  const client = createClient({ addresses, key: held.key, fetch: io.fetch });
  const caller = await client.caller();
  await writeConfig(configPath(io.env), { serverUrl: addresses.server, key: held.key, expiresAt: held.expiresAt });
  io.out(`${caller.account.name} に ${caller.person.email} としてログインしました${held.expiresAt ? `（${held.expiresAt} まで）` : ''}。`);
  return 0;
};

const whoami = async (io: Io): Promise<number> => {
  const { client, config } = await signedIn(io);
  const caller = await client.caller();
  io.out(`Account  ${caller.account.name}（${caller.account.id}）`);
  io.out(`本人     ${caller.person.displayName.trim() || caller.person.email} <${caller.person.email}>`);
  io.out(`鍵       ${caller.key?.kind === 'access' ? `発行した鍵「${caller.key.name ?? ''}」` : `CLI のログイン${caller.key?.name ? `（${caller.key.name}）` : ''}`}${config.expiresAt ? ` ・ ${config.expiresAt} まで` : ''}`);
  io.out(`MCP      ${caller.serverUrl}`);
  return 0;
};

const routes = async (words: Words, io: Io): Promise<number> => {
  const { client } = await signedIn(io);
  for (const route of await client.routes()) {
    if (matches(words.plain, route.method, route.path)) io.out(`${route.method.padEnd(7)}${route.path}`);
  }
  return 0;
};

/** Fills each `:name` of a path from the field or the query of that name, which then goes nowhere else. */
const filled = (path: string, words: Words): string => path.split('/').map((segment) => {
  if (!segment.startsWith(':')) return segment;
  const name = segment.slice(1);
  const value = words.fields[name] ?? words.query[name];
  if (value === undefined) throw new UsageError(`パスの ${segment} に入れる値がありません。${name}=値 を付けてください。`);
  delete words.fields[name];
  delete words.query[name];
  return encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value));
}).join('/');

const api = async (method: string, words: Words, io: Io): Promise<number> => {
  const [given] = words.plain;
  if (!METHODS.has(method) || !given) throw new UsageError('orange api <METHOD> <パス> [引数…] の形で呼びます。ルートは orange routes で分かります。');
  const { client } = await signedIn(io);
  const path = filled(given, words);
  const reads = method === 'GET' || method === 'DELETE';
  // A route that reads takes its fields in the query, since it has no body to take them in.
  const query = reads
    ? { ...Object.fromEntries(Object.entries(words.fields).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)])), ...words.query }
    : words.query;
  const json = reads || words.file ? undefined : bodyOf(words, await dataText(words, io)) ?? undefined;
  const file = words.file
    ? { bytes: await io.readFile(words.file), mediaType: MEDIA_TYPES[extname(words.file).toLowerCase()] ?? 'application/octet-stream' }
    : undefined;
  const answer = await client.request({ method, path, query, ...(json === undefined ? {} : { json }), ...(file ? { file } : {}) });
  if (words.out) {
    await io.writeFile(words.out, answer.bytes);
    io.err(`${words.out} に保存しました（${answer.bytes.length} バイト）。`);
    return 0;
  }
  if (answer.mediaType === 'application/json' && !words.flags.has('raw')) {
    const read = JSON.parse(decoder.decode(answer.bytes)) as { data?: unknown };
    io.out(JSON.stringify('data' in read ? read.data : read, null, 2));
    return 0;
  }
  if (answer.mediaType === 'application/json' || answer.mediaType.startsWith('text/') || words.flags.has('raw')) {
    io.write(answer.bytes);
    return 0;
  }
  io.err(`${answer.mediaType || '種類の分からないデータ'}が ${answer.bytes.length} バイト返りました。--out <パス> を付けると保存します。`);
  return 0;
};

const named = (tools: readonly Tool[], name: string): Tool | undefined =>
  tools.find((tool) => tool.name === name) ?? tools.find((tool) => tool.name === name.replaceAll('.', '_'));

const tools = async (words: Words, io: Io): Promise<number> => {
  const { client } = await signedIn(io);
  for (const tool of await client.tools()) {
    if (matches(words.plain, tool.name, tool.description)) io.out(`${tool.name}\n    ${tool.description.split('\n')[0] ?? ''}`);
  }
  return 0;
};

const tool = async (words: Words, io: Io): Promise<number> => {
  const [name] = words.plain;
  if (!name) throw new UsageError('orange tool <名前> の形で呼びます。名前は orange tools で分かります。');
  const { client } = await signedIn(io);
  const found = named(await client.tools(), name);
  if (!found) throw new UsageError(`${name} というツールはありません。orange tools で確かめてください。`);
  io.out(found.name);
  io.out(found.description);
  const required = new Set(found.inputSchema.required ?? []);
  for (const [parameter, schema] of Object.entries(found.inputSchema.properties ?? {})) {
    const type = typeof schema.type === 'string' ? schema.type : Array.isArray(schema.type) ? schema.type.join(' | ') : '';
    io.out(`  ${parameter}${required.has(parameter) ? '（必須）' : ''}${type ? ` ${type}` : ''}${schema.description ? `\n      ${schema.description}` : ''}`);
  }
  return 0;
};

/** Says what a tool or a Skill answered: its words to the terminal, its files into `--out` when one is named. */
const show = async (parts: readonly Part[], words: Words, io: Io, say: (line: string) => void): Promise<void> => {
  for (const part of parts) {
    if (part.kind === 'text') {
      say(words.flags.has('raw') ? part.text : laidOut(part.text));
      continue;
    }
    if (!words.out) {
      io.err(`ファイル ${part.name}（${part.mediaType}、${part.bytes.length} バイト）が返りました。--out <フォルダ> を付けると保存します。`);
      continue;
    }
    const path = `${words.out.replace(/\/$/u, '')}/${part.name.replaceAll('/', '_')}`;
    await io.writeFile(path, part.bytes);
    io.err(`${path} に保存しました。`);
  }
};

const call = async (words: Words, io: Io): Promise<number> => {
  const [name] = words.plain;
  if (!name) throw new UsageError('orange call <ツール> [引数…] の形で呼びます。ツールは orange tools で分かります。');
  const { client } = await signedIn(io);
  const arguments_ = bodyOf(words, await dataText(words, io)) ?? {};
  if (Array.isArray(arguments_)) throw new UsageError('ツールの引数は JSON のオブジェクトで渡します。');
  const answer = await client.call(name, arguments_);
  await show(answer.parts, words, io, answer.refused ? io.err : io.out);
  return answer.refused ? 1 : 0;
};

const skills = async (io: Io): Promise<number> => {
  const { client } = await signedIn(io);
  for (const skill of await client.skills()) io.out(`${skill.name}\n    ${skill.description}`);
  return 0;
};

const skill = async (words: Words, io: Io): Promise<number> => {
  const [name] = words.plain;
  if (!name) throw new UsageError('orange skill <名前> の形で呼びます。名前は orange skills で分かります。');
  const { client } = await signedIn(io);
  await show(await client.skill(name), { ...words, flags: new Set([...words.flags, 'raw']) }, io, io.out);
  return 0;
};

/** Registers the Account's MCP Server with Claude Code under this key, which goes to `claude` and nowhere else. */
const claude = async (words: Words, io: Io): Promise<number> => {
  const { config } = await signedIn(io);
  const name = words.plain[0] ?? 'orangeagent';
  const code = await io.spawn('claude', ['mcp', 'add', '--transport', 'http', '--scope', 'user', name, config.serverUrl, '--header', `Authorization: Bearer ${config.key}`]);
  if (code === 0) io.out(`Claude Code に ${name} として登録しました。`);
  return code;
};

const SHORTHANDS = new Set(['get', 'post', 'put', 'patch', 'delete']);

const dispatch = async (argv: readonly string[], io: Io): Promise<number> => {
  const [command = 'help', ...rest] = argv;
  if (command === 'help' || command === '--help' || command === '-h') {
    io.out(HELP);
    return 0;
  }
  if (command === 'api') return api((rest[0] ?? '').toUpperCase(), readWords(rest.slice(1)), io);
  const words = readWords(rest);
  if (SHORTHANDS.has(command)) return api(command.toUpperCase(), words, io);
  if (command === 'login') return login(words, io);
  if (command === 'logout') {
    await removeConfig(configPath(io.env));
    io.out('この PC から鍵を消しました。サーバーの側で止めるには、接続画面で失効してください。');
    return 0;
  }
  if (command === 'whoami') return whoami(io);
  if (command === 'routes') return routes(words, io);
  if (command === 'tools') return tools(words, io);
  if (command === 'tool') return tool(words, io);
  if (command === 'call') return call(words, io);
  if (command === 'skills') return skills(io);
  if (command === 'skill') return skill(words, io);
  if (command === 'claude') return claude(words, io);
  // Anything else is a tool by its name, so a tool the Account gains tomorrow is a command tomorrow.
  return call(readWords(argv), io);
};

export const run = async (argv: readonly string[], io: Io): Promise<number> => {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    if (error instanceof Refused) {
      io.err(`${error.status} ${error.code}: ${error.message}`);
      return 1;
    }
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
};
