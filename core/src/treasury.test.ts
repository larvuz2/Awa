/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the treasury fold over every ledger kind, and of money formatting and parsing.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { deriveTreasury, formatUsd, parseUsd } from './treasury.ts';
import type { LedgerEntry, LedgerKind } from './types.ts';

const NOW = new Date('2026-11-28T15:00:00Z');
let n = 0;
function entry(kind: LedgerKind, amountCents: number, at = '2026-11-28T10:00:00Z'): LedgerEntry {
  n += 1;
  return { id: `e${n}`, at, kind, amountCents, description: kind, verified: true };
}

describe('deriveTreasury', () => {
  test('deposits and withdrawals change what the user contributed and the total', () => {
    const t = deriveTreasury([entry('deposit', 100_000), entry('withdrawal', -20_000)], { protectedFraction: 0 }, 'paper', NOW);
    expect(t.contributedCents).toBe(80_000);
    expect(t.totalCents).toBe(80_000);
    expect(t.netPnlCents).toBe(0);
  });

  test('an allocation moves cash to deployed and a release moves it back, leaving the total alone', () => {
    const t = deriveTreasury([entry('deposit', 100_000), entry('allocation', 30_000), entry('release', 10_000)], { protectedFraction: 0 }, 'paper', NOW);
    expect(t.deployedCents).toBe(20_000);
    expect(t.totalCents).toBe(100_000);
    expect(t.availableCents).toBe(80_000);
  });

  test('income, losses, expenses, and compute are realized profit and loss', () => {
    const t = deriveTreasury(
      [entry('deposit', 100_000), entry('income', 1_500), entry('loss', -400), entry('expense', -100), entry('compute', -25)],
      { protectedFraction: 0 },
      'paper',
      NOW,
    );
    expect(t.netPnlCents).toBe(975);
    expect(t.totalCents).toBe(100_975);
    expect(t.computeSpentCents).toBe(25);
  });

  test('today counts only entries since midnight UTC, and compute only this month', () => {
    const t = deriveTreasury(
      [entry('deposit', 100_000), entry('income', 500, '2026-11-27T23:59:00Z'), entry('income', 200), entry('compute', -9, '2026-10-31T12:00:00Z'), entry('compute', -3)],
      { protectedFraction: 0 },
      'paper',
      NOW,
    );
    expect(t.todayPnlCents).toBe(197);
    expect(t.netPnlCents).toBe(688);
    expect(t.computeSpentCents).toBe(3);
  });

  test('the protected reserve is a share of the total that never exceeds undeployed cash', () => {
    const a = deriveTreasury([entry('deposit', 100_000)], { protectedFraction: 0.4 }, 'paper', NOW);
    expect(a.protectedCents).toBe(40_000);
    expect(a.availableCents).toBe(60_000);
    const b = deriveTreasury([entry('deposit', 100_000), entry('allocation', 80_000)], { protectedFraction: 0.4 }, 'paper', NOW);
    expect(b.protectedCents).toBe(20_000);
    expect(b.availableCents).toBe(0);
    expect(b.availableCents + b.deployedCents + b.protectedCents).toBe(b.totalCents);
  });

  test('a fee lowers the total and leaves the result, today, the peak, and the drawdown alone', () => {
    const t = deriveTreasury([entry('deposit', 100_000), entry('income', 1_000), entry('fee', -2_900)], { protectedFraction: 0 }, 'paper', NOW);
    expect(t).toMatchObject({ totalCents: 98_100, contributedCents: 100_000, netPnlCents: 1_000, todayPnlCents: 1_000, peakPnlCents: 1_000, drawdownCents: 0, feesPaidCents: 2_900 });
    expect(deriveTreasury([entry('deposit', 100)], { protectedFraction: 0 }, 'paper', NOW).feesPaidCents).toBeUndefined();
  });

  test('the mode is carried through', () => {
    expect(deriveTreasury([], { protectedFraction: 0.4 }, 'live', NOW).mode).toBe('live');
  });

  test('a live treasury folds only live entries, so paper results never count as real money', () => {
    const ledger = [entry('deposit', 100_000), entry('income', 4_000), entry('withdrawal', -104_000), { ...entry('deposit', 25_000), mode: 'live' as const }, { ...entry('income', 120), mode: 'live' as const }];
    const live = deriveTreasury(ledger, { protectedFraction: 0 }, 'live', NOW);
    expect(live).toMatchObject({ contributedCents: 25_000, netPnlCents: 120, todayPnlCents: 120, totalCents: 25_120 });
    expect(deriveTreasury(ledger.slice(0, 3), { protectedFraction: 0 }, 'paper', NOW).totalCents).toBe(0);
  });
});

describe('formatUsd and parseUsd', () => {
  test('formats cents as dollars with an optional sign', () => {
    expect(formatUsd(128_420)).toBe('$1,284.20');
    expect(formatUsd(1_200, { sign: true })).toBe('+$12.00');
    expect(formatUsd(-310)).toBe('−$3.10');
    expect(formatUsd(0, { sign: true })).toBe('$0.00');
  });

  test('parses typed dollars and refuses what is not money', () => {
    expect(parseUsd('25')).toBe(2_500);
    expect(parseUsd('25.5')).toBe(2_550);
    expect(parseUsd('$1,000.00')).toBe(100_000);
    expect(parseUsd('-5')).toBeNull();
    expect(parseUsd('1.234')).toBeNull();
    expect(parseUsd('abc')).toBeNull();
  });
});

describe('high-water mark and drawdown', () => {
  const base = { description: '', verified: true };
  test('follow the result in time order, whatever order the ledger lists it in', () => {
    const ledger = [
      { ...base, id: 'c', at: '2026-11-03T00:00:00Z', kind: 'loss' as const, amountCents: -700 },
      { ...base, id: 'b', at: '2026-11-02T00:00:00Z', kind: 'income' as const, amountCents: 1_000 },
      { ...base, id: 'a', at: '2026-11-01T00:00:00Z', kind: 'deposit' as const, amountCents: 10_000 },
    ];
    const t = deriveTreasury(ledger, { protectedFraction: 0 }, 'paper', new Date('2026-11-28T00:00:00Z'));
    expect(t).toMatchObject({ netPnlCents: 300, peakPnlCents: 1_000, drawdownCents: 700 });
  });

  test('never read a deposit or a withdrawal as a gain or a loss', () => {
    const ledger = [
      { ...base, id: 'a', at: '2026-11-01T00:00:00Z', kind: 'deposit' as const, amountCents: 10_000 },
      { ...base, id: 'b', at: '2026-11-02T00:00:00Z', kind: 'withdrawal' as const, amountCents: -6_000 },
    ];
    const t = deriveTreasury(ledger, { protectedFraction: 0 }, 'paper', new Date('2026-11-28T00:00:00Z'));
    expect(t).toMatchObject({ peakPnlCents: 0, drawdownCents: 0 });
  });

  test('take entries of the same instant together, so their listed order invents no peak', () => {
    const at = '2026-11-02T00:00:00Z';
    const ledger = [
      { ...base, id: 'w', at, kind: 'income' as const, amountCents: 500 },
      { ...base, id: 'l', at, kind: 'loss' as const, amountCents: -500 },
    ];
    const t = deriveTreasury(ledger, { protectedFraction: 0 }, 'paper', new Date('2026-11-28T00:00:00Z'));
    expect(t).toMatchObject({ peakPnlCents: 0, drawdownCents: 0 });
  });
});
