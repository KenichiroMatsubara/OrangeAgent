import { describe, expect, it } from 'vitest';

import { budgetAt, ledgerLine, limitOf, monthOf, readLedger, refusalOf } from './budget';

const at = (iso: string): number => Date.parse(iso);

describe('the month an answer is counted in', () => {
  it('is the month in Asia/Tokyo, which begins nine hours before it does in UTC', () => {
    expect(monthOf(at('2026-12-31T14:59:59Z'))).toBe('2026-12');
    expect(monthOf(at('2026-12-31T15:00:00Z'))).toBe('2027-01');
  });
});

describe('the ledger of what the Account spent here', () => {
  it('is read back as it was kept, and a line that cannot be read is no spend', () => {
    const text = `${ledgerLine({ at: 1, usd: 0.25 })}not json\n{"at":"x","usd":1}\n{"at":2,"usd":-1}\n${ledgerLine({ at: 3, usd: 1 })}`;

    expect(readLedger(text)).toEqual([{ at: 1, usd: 0.25 }, { at: 3, usd: 1 }]);
    expect(readLedger(null)).toEqual([]);
  });

  it('counts only this month’s answers', () => {
    const ledger = [{ at: at('2026-11-30T14:00:00Z'), usd: 5 }, { at: at('2026-12-01T03:00:00Z'), usd: 1.25 }, { at: at('2026-12-20T03:00:00Z'), usd: 0.5 }];

    expect(budgetAt(ledger, 20, at('2026-12-21T00:00:00Z'))).toEqual({ month: '2026-12', limitUsd: 20, spentUsd: 1.75 });
    expect(budgetAt(ledger, null, at('2027-01-05T00:00:00Z'))).toEqual({ month: '2027-01', limitUsd: null, spentUsd: 0 });
  });
});

describe('whether a task may begin', () => {
  it('may while the month’s spend is under the limit, and always when no limit is set', () => {
    expect(refusalOf({ month: '2026-12', limitUsd: 20, spentUsd: 19.99 })).toBeNull();
    expect(refusalOf({ month: '2026-12', limitUsd: null, spentUsd: 9999 })).toBeNull();
  });

  it('may not once the spend has reached the limit, and says the limit, the spend, and whose limit it is', () => {
    const refusal = refusalOf({ month: '2026-12', limitUsd: 20, spentUsd: 20 });

    expect(refusal).toContain('$20.00');
    expect(refusal).toContain('持ち主');
    expect(refusalOf({ month: '2026-12', limitUsd: 0, spentUsd: 0 })).not.toBeNull();
  });
});

describe('a limit as a person types it', () => {
  it('is a number of dollars, with or without the sign, or nothing for no limit', () => {
    expect(limitOf('20')).toEqual({ limitUsd: 20 });
    expect(limitOf(' $7.5 ')).toEqual({ limitUsd: 7.5 });
    expect(limitOf('')).toEqual({ limitUsd: null });
    expect(limitOf('0')).toEqual({ limitUsd: 0 });
  });

  it('is nothing a limit can be when it is not a number, or is below nothing', () => {
    expect(limitOf('たくさん')).toBeNull();
    expect(limitOf('-1')).toBeNull();
  });
});
