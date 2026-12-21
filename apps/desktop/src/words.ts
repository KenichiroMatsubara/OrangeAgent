/**
 * The words the chat reads the agent's tools, models, and modes by. The chat
 * (`packages/t3chat`) keeps no words of a product's own; the app hands it these once, before it
 * shows a conversation. The agent is Claude Code, so the tools are Claude Code's.
 */
import { CARRY_LABELS, isCarryLevel } from '@mail/harness';
import type { ChatWords } from '@mail/t3chat/words';

import { workspace } from './workspace';

/** Each tool as what it does, ending in a verb the chat can say as doing, done, and failed. */
const TOOLS: Readonly<Record<string, string>> = {
  Bash: 'コマンドを実行する',
  BashOutput: 'コマンドの出力を読む',
  KillShell: 'コマンドを停止する',
  KillBash: 'コマンドを停止する',
  Read: 'ファイルを読む',
  Edit: 'ファイルを書き換える',
  MultiEdit: 'ファイルを書き換える',
  Write: 'ファイルを保存する',
  NotebookEdit: 'ノートブックを書き換える',
  Glob: 'ファイルを探す',
  Grep: 'コードを検索する',
  WebFetch: 'ページを読む',
  WebSearch: 'ウェブを検索する',
  Task: 'サブエージェントに任せる',
  Agent: 'サブエージェントに任せる',
  TodoWrite: 'やることを整理する',
  ExitPlanMode: '計画を確認する',
  AskUserQuestion: '質問する',
  Skill: 'スキルを利用する',
  ToolSearch: 'ツールを探す',
};

const MODELS: Readonly<Record<string, string>> = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const EFFORTS: Readonly<Record<string, string>> = { low: '低', medium: '中', high: '高', xhigh: '特高', max: '最大' };

/**
 * The models a message may be answered by, by Claude Code's aliases, the strongest at the top. A
 * conversation always names one, so the model shown is the model that answers.
 */
export const MODEL_CHOICES: ReadonlyArray<string> = ['fable', 'opus', 'sonnet', 'haiku'];
/** The levels of effort Claude Code takes, the lowest first. */
export const EFFORT_CHOICES: ReadonlyArray<string> = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The level a conversation starts at until one is chosen; it is always passed, so the level shown is the level it thinks at. */
export const START_EFFORT = 'high';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const field = (input: unknown, name: string): string =>
  typeof input === 'object' && input !== null ? text((input as Readonly<Record<string, unknown>>)[name]) : '';

/** Words short enough for one row: their first line, cut. */
const brief = (words: string, limit = 64): string => {
  const line = words.trim().split('\n')[0] ?? '';
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};

/** A path as a person names it: from the project's folder when it is inside it. */
const named = (path: string): string => {
  const root = workspace.get().root;
  return root !== null && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
};

const host = (address: string): string => {
  try {
    return new URL(address).host;
  } catch {
    return brief(address, 40);
  }
};

/** One call as what it does, from what it was asked; null to say it by the tool's own label. */
const callLabel = (name: string, input: unknown): string | null => {
  const path = named(field(input, 'file_path') || field(input, 'notebook_path'));
  if (name === 'Bash' && field(input, 'command')) return `${brief(field(input, 'command'))} を実行する`;
  if (name === 'Read' && path) return `${path} を読む`;
  if ((name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') && path) return `${path} を書き換える`;
  if (name === 'Write' && path) return `${path} を保存する`;
  if (name === 'Glob' && field(input, 'pattern')) return `${brief(field(input, 'pattern'), 40)} に合うファイルを探す`;
  if (name === 'Grep' && field(input, 'pattern')) return `「${brief(field(input, 'pattern'), 40)}」を検索する`;
  if (name === 'WebFetch' && field(input, 'url')) return `${host(field(input, 'url'))} のページを読む`;
  if (name === 'WebSearch' && field(input, 'query')) return `「${brief(field(input, 'query'), 40)}」をウェブで検索する`;
  if ((name === 'Task' || name === 'Agent') && field(input, 'description')) return `「${brief(field(input, 'description'), 40)}」をサブエージェントに任せる`;
  return null;
};

/** A tool of an MCP server is named `mcp__<server>__<tool>`. */
const toolLabel = (name: string): string => {
  const own = TOOLS[name];
  if (own !== undefined) return own;
  const parts = /^mcp__(.+?)__(.+)$/u.exec(name);
  return parts ? `${parts[1]} の ${parts[2]}` : name;
};

export const words: ChatWords = {
  toolLabels: TOOLS,
  toolLabel,
  callLabel,
  modelLabel: (model: string): string => MODELS[model] ?? model,
  shortModelLabel: (model: string): string => MODELS[model] ?? model,
  effortLabel: (effort: string): string => EFFORTS[effort] ?? effort,
  carryLabel: (carry: string) => (isCarryLevel(carry) ? CARRY_LABELS[carry] : null),
  modes: {
    read_only: { label: 'プラン', description: '計画だけを立てます。ファイルは変えず、コマンドも実行しません。' },
    ask: { label: '要承認', description: 'ファイルを変える前とコマンドを実行する前に、毎回確認します。' },
    edits: { label: '編集を自動承認', description: 'ファイルの編集は確認せずに行い、コマンドの実行は確認します。' },
    auto: { label: '自動', description: '確認せずに進めます。Claude Code が危ないと判定した操作だけ止めます。' },
    unrestricted: { label: '無制限', description: '確認せずにファイルを変え、コマンドを実行します。' },
  },
};

/** The call as the person is asked about it: what it does, then what it was asked in full. */
export const callPrompt = (name: string, input: unknown): string => {
  const head = callLabel(name, input) ?? toolLabel(name);
  if (name === 'Bash') return [head, '', field(input, 'command'), ...(field(input, 'description') ? ['', field(input, 'description')] : [])].join('\n');
  if (name === 'Edit') return [head, '', '− 置き換える前', field(input, 'old_string'), '', '＋ 置き換えたあと', field(input, 'new_string')].join('\n');
  if (name === 'Write') return [head, '', field(input, 'content').slice(0, 4000)].join('\n');
  if (name === 'ExitPlanMode') return [head, '', field(input, 'plan')].join('\n');
  const shown = JSON.stringify(input, null, 2) ?? '';
  return [head, '', shown.length > 4000 ? `${shown.slice(0, 4000)}…` : shown].join('\n');
};
