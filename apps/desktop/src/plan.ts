/**
 * The last commits of a branch as they are being arranged before they are made again: oldest
 * first, each kept, put together with the one kept before it, or left out.
 */
export interface Made {
  readonly hash: string;
  readonly author: string;
  readonly time: number;
  readonly message: string;
  /** Whether a branch of a remote has it already. */
  readonly sent: boolean;
}

export interface Step extends Made {
  readonly how: 'keep' | 'fold' | 'drop';
  /** The message written for it by hand; null while it has the one it came with. */
  readonly text: string | null;
}

export const stepsOf = (commits: ReadonlyArray<Made>): ReadonlyArray<Step> => commits.map((commit) => ({ ...commit, how: 'keep', text: null }));

/** The one with none kept before it has nothing to be put together with, so it is kept itself. */
const settled = (steps: ReadonlyArray<Step>): ReadonlyArray<Step> => {
  const first = steps.findIndex((step) => step.how !== 'drop');
  return steps.map((step, index) => (index === first && step.how === 'fold' ? { ...step, how: 'keep' } : step));
};

/** Where the commit that this one is put together with is; -1 when none is kept before it. */
export const headOf = (steps: ReadonlyArray<Step>, index: number): number => {
  for (let at = index - 1; at >= 0; at -= 1) if (steps[at]?.how === 'keep') return at;
  return -1;
};

/** The message a kept commit will have: the one written, or its own with those of the commits put together with it. */
export const messageOf = (steps: ReadonlyArray<Step>, index: number): string => {
  const step = steps[index];
  if (!step) return '';
  if (step.text !== null) return step.text;
  const end = steps.findIndex((other, at) => at > index && other.how === 'keep');
  const folded = steps.slice(index + 1, end < 0 ? undefined : end).filter((other) => other.how === 'fold');
  return [step, ...folded].map((one) => one.text ?? one.message).join('\n\n');
};

const change = (steps: ReadonlyArray<Step>, index: number, next: Partial<Step>): ReadonlyArray<Step> => steps.map((step, at) => (at === index ? { ...step, ...next } : step));

export const rename = (steps: ReadonlyArray<Step>, index: number, text: string): ReadonlyArray<Step> => change(steps, index, { text: text === steps[index]?.message ? null : text });

/** Keeps, folds, or drops one. A message already written for what it is folded into has this one's put after it. */
export const mark = (steps: ReadonlyArray<Step>, index: number, how: Step['how']): ReadonlyArray<Step> => {
  const head = headOf(steps, index);
  const into = steps[head];
  const step = steps[index];
  if (!step || (how === 'fold' && !into)) return steps;
  const marked = settled(change(steps, index, { how }));
  return how === 'fold' && into && into.text !== null ? change(marked, head, { text: `${into.text}\n\n${messageOf(steps, index)}` }) : marked;
};

/** Moves one towards the newest (1) or the oldest (-1). */
export const shift = (steps: ReadonlyArray<Step>, index: number, by: 1 | -1): ReadonlyArray<Step> => {
  const step = steps[index];
  const other = steps[index + by];
  if (!step || !other) return steps;
  const moved = [...steps];
  moved[index] = other;
  moved[index + by] = step;
  return settled(moved);
};

/** Whether anything would come out other than it is. */
export const changed = (steps: ReadonlyArray<Step>, commits: ReadonlyArray<Made>): boolean =>
  steps.some((step, index) => step.how !== 'keep' || step.hash !== commits[index]?.hash || (step.text !== null && step.text.trimEnd() !== step.message));

/** Why the steps cannot be done as they are; null when they can. */
export const wrong = (steps: ReadonlyArray<Step>): string | null => {
  if (steps.every((step) => step.how === 'drop')) return 'コミットを1つは残してください。';
  if (steps.some((step, index) => step.how === 'keep' && messageOf(steps, index).trim() === '')) return 'メッセージが空のコミットがあります。';
  return null;
};

/** The commits already on a remote whose place there the new ones would not take: from the oldest that changes on. */
export const sentAgain = (steps: ReadonlyArray<Step>, commits: ReadonlyArray<Made>): number => {
  const from = commits.findIndex((_, index) => changed(steps.slice(index, index + 1), commits.slice(index, index + 1)));
  if (from < 0) return 0;
  // One folded changes the commit it goes into as well.
  const first = steps[from]?.how === 'fold' ? headOf(steps, from) : from;
  return commits.slice(first).filter((commit) => commit.sent).length;
};

/** What the core is asked for (`core/src/rework.rs`). */
export const asked = (steps: ReadonlyArray<Step>): ReadonlyArray<{ readonly hash: string; readonly how: Step['how']; readonly message: string | null }> =>
  steps.map((step, index) => ({ hash: step.hash, how: step.how, message: step.how === 'keep' ? messageOf(steps, index) : null }));
