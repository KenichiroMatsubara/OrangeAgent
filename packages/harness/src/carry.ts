/**
 * 尺取: how much of an answer's work the answers after it are told. While an answer is written the
 * model reads everything it did; once it ends, only what the level its message named keeps is
 * carried into the conversation the next answer continues from. What was carried is written once
 * and never rewritten, so every later request begins with the same words and the provider serves
 * them from its cache.
 *
 * This file is the one rule both agents follow: OrangeAgent's own engine on the Worker, which
 * carries its messages (the Worker's carry.ts), and Claude Code on the desktop, whose session the
 * app carries (the desktop's carry.ts). It names the levels, says what each keeps of each part of
 * an answer, and cuts a result to its opening. It reads no message itself, and imports nothing.
 * The chat's screen (`packages/t3chat`) knows none of it: it is handed the levels and their words.
 */

/**
 * The levels, the fullest first. No level keeps an answer's words alone: an agent that is told
 * only what it said, and not what it did, takes its own "I sent it" back, or does it again. At
 * the least, every call that wrote or acted is kept, with the opening of what it answered.
 */
export const CARRY_LEVELS = ['all', 'fold', 'ledger', 'gist'] as const;

export type CarryLevel = typeof CARRY_LEVELS[number];

/** The level an answer is carried at when its message names none. */
export const DEFAULT_CARRY: CarryLevel = 'fold';

/** Each level as a person reads it, and what it keeps, in one line. */
export const CARRY_LABELS: Readonly<Record<CarryLevel, { readonly label: string; readonly description: string }>> = {
  all: { label: '圧縮なし', description: '考えた内容もツールの結果も、すべてそのまま次に渡す' },
  fold: { label: 'A 連携だけ畳む', description: '考えた内容は残し、調べた結果は冒頭だけ残す' },
  ledger: { label: 'B 変更だけ残す', description: '答えの文と、書き込み・送信などの操作をそのまま残す' },
  gist: { label: 'C 要点だけ残す', description: '答えの文と、行った操作を短く残す' },
};

export const isCarryLevel = (value: unknown): value is CarryLevel =>
  typeof value === 'string' && (CARRY_LEVELS as readonly string[]).includes(value);

/**
 * A part of an answer: what the model reasoned, the words it wrote, a call of a tool that only
 * read and that call's result, and a call of a tool that wrote or acted and its result.
 */
export type CarryPart = 'reasoning' | 'words' | 'read_call' | 'read_result' | 'act_call' | 'act_result';

/** How much of a part a level keeps: all of it, its opening alone, or nothing. */
export type CarryKept = 'whole' | 'opening' | 'nothing';

const KEPT: Readonly<Record<CarryLevel, Readonly<Record<CarryPart, CarryKept>>>> = {
  all: { reasoning: 'whole', words: 'whole', read_call: 'whole', read_result: 'whole', act_call: 'whole', act_result: 'whole' },
  fold: { reasoning: 'whole', words: 'whole', read_call: 'whole', read_result: 'opening', act_call: 'whole', act_result: 'whole' },
  ledger: { reasoning: 'nothing', words: 'whole', read_call: 'nothing', read_result: 'nothing', act_call: 'whole', act_result: 'whole' },
  gist: { reasoning: 'nothing', words: 'whole', read_call: 'nothing', read_result: 'nothing', act_call: 'whole', act_result: 'opening' },
};

/** How much of `part` an answer carried at `level` keeps. */
export const carryKeeps = (level: CarryLevel, part: CarryPart): CarryKept => KEPT[level][part];

/** How much of a result is its opening. */
export const OPENING_CHARACTERS = 800;

/** A result shorter than its opening and this much more is kept whole: cutting it would save less than the note costs. */
const SLACK_CHARACTERS = 200;

/**
 * A result cut to its opening, with a note in the agent's own brackets saying how much was left
 * out and how to read it again; one short enough is returned as it is.
 */
export const carryOpening = (text: string): string => {
  if (text.length <= OPENING_CHARACTERS + SLACK_CHARACTERS) return text;
  return `${text.slice(0, OPENING_CHARACTERS)}\n[OrangeAgent: ${text.length - OPENING_CHARACTERS} more characters of this result were not carried into later turns. Call the tool again if you need them.]`;
};

/** What stands in place of the files a result handed, which are not carried. */
export const carryFilesNote = (names: readonly string[]): string => `\n[OrangeAgent: this result handed ${names.join(', ')}, not carried into later turns.]`;
