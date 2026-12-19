/**
 * The words a test hands the chat in a product's place (`setChatWords`), so the chat's own tests
 * need no product: a few tools, Claude's models by family and version, and the levels of effort,
 * each said as OrangeAgent says it.
 */
import type { ChatWords } from './words.ts';

const TOOLS: Readonly<Record<string, string>> = {
  'mail.search': 'メールを検索する',
  'mail.send': 'メールを送る',
  'drive.search': 'Drive を探す',
  'drive.read': 'Drive のファイルを読む',
  'calendar.search': 'カレンダーを調べる',
  update_scheduled_event: 'カレンダーの予定を変える',
};

const EFFORTS: Readonly<Record<string, string>> = {
  none: '考えない',
  minimal: '最小限',
  low: '低い',
  medium: 'ふつう',
  high: '高い',
  xhigh: 'とても高い',
  max: '最大',
};

/** `claude-opus-5-5` as its family and version; any other model has no parts. */
const claude = (model: string): string | null => {
  const parts = /^claude-([a-z]+)-(\d+)-(\d+)$/u.exec(model);
  if (!parts?.[1]) return null;
  return `${parts[1].charAt(0).toUpperCase()}${parts[1].slice(1)} ${parts[2]}.${parts[3]}`;
};

export const SAMPLE_WORDS: ChatWords = {
  toolLabels: TOOLS,
  toolLabel: (name: string): string => TOOLS[name] ?? name,
  modelLabel: (model: string): string => {
    const short = claude(model);
    return short === null ? model : `Claude ${short}`;
  },
  shortModelLabel: (model: string): string => claude(model) ?? model,
  effortLabel: (effort: string): string => EFFORTS[effort] ?? effort,
};
