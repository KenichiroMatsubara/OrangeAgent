/**
 * How much of this computer's Claude an OrangeAgent Account may spend in a month, and how much
 * it has. The amounts are what the API would have charged for each answer, as Claude Code says
 * it: the computer may run on a subscription that charges nothing per answer, and this is how
 * its use by the Account is counted all the same.
 *
 * The limit is this computer's owner's, so it is kept and enforced here, never on the Account's
 * side: the Account is only told the figures.
 */

/** One answer written for the Account, and what it cost. */
export interface Spend {
  readonly at: number;
  readonly usd: number;
}

export interface Budget {
  /** The month the amounts are of, in Asia/Tokyo, as `2026-12`. */
  readonly month: string;
  /** Null when no limit is set. */
  readonly limitUsd: number | null;
  readonly spentUsd: number;
}

const TOKYO_OFFSET = 9 * 60 * 60 * 1000;

/** The month a moment is in, in Asia/Tokyo, where a month begins for every person who uses this. */
export const monthOf = (at: number): string => new Date(at + TOKYO_OFFSET).toISOString().slice(0, 7);

const spendOf = (line: string): Spend[] => {
  try {
    const read = JSON.parse(line) as Partial<Spend>;
    return typeof read.at === 'number' && typeof read.usd === 'number' && Number.isFinite(read.usd) && read.usd >= 0 ? [{ at: read.at, usd: read.usd }] : [];
  } catch {
    return [];
  }
};

/** The ledger as it is kept: one line of JSON for each answer. A line that cannot be read is no spend. */
export const readLedger = (text: string | null): Spend[] => (text ?? '').split('\n').flatMap(spendOf);

export const ledgerLine = (spend: Spend): string => `${JSON.stringify(spend)}\n`;

export const budgetAt = (ledger: ReadonlyArray<Spend>, limitUsd: number | null, at: number): Budget => {
  const month = monthOf(at);
  const spentUsd = ledger.filter((spend) => monthOf(spend.at) === month).reduce((total, spend) => total + spend.usd, 0);
  return { month, limitUsd, spentUsd: Math.round(spentUsd * 10000) / 10000 };
};

export const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

/**
 * Why a task is not begun, or null when it may be. The limit is asked before a task begins: one
 * already begun is finished, since half a change is worse than a month a little over.
 */
export const refusalOf = (budget: Budget): string | null => {
  if (budget.limitUsd === null || budget.spentUsd < budget.limitUsd) return null;
  return `この PC の持ち主が決めた今月の上限 ${dollars(budget.limitUsd)} に達しています（今月 ${dollars(budget.spentUsd)}）。来月になるか、持ち主が OrangeDesk で上限を上げるまで、この PC には頼めません。`;
};

/** A limit as a person types it: a number of dollars, or nothing for no limit. Null when it is neither. */
export const limitOf = (typed: string): { readonly limitUsd: number | null } | null => {
  const text = typed.trim().replace(/^\$/u, '');
  if (text === '') return { limitUsd: null };
  const amount = Number(text);
  return Number.isFinite(amount) && amount >= 0 ? { limitUsd: amount } : null;
};
