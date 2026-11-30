/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the risk engine: every check passing and failing, and the approval threshold.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { DEFAULT_POLICY, evaluate, stopLossCents, stopLossHit, type Proposal } from './risk.ts';
import { deriveTreasury } from './treasury.ts';
import type { RiskPolicy, Treasury } from './types.ts';

const NOW = new Date('2026-11-28T15:00:00Z');

function treasury(extra: { allocated?: number; today?: number; compute?: number } = {}, mode: 'paper' | 'live' = 'paper'): Treasury {
  const ledger = [
    { id: 'd', at: '2026-11-01T00:00:00Z', kind: 'deposit' as const, amountCents: 100_000, description: '', verified: true },
    ...(extra.allocated ? [{ id: 'a', at: '2026-11-02T00:00:00Z', kind: 'allocation' as const, amountCents: extra.allocated, description: '', verified: true }] : []),
    ...(extra.today ? [{ id: 't', at: '2026-11-28T09:00:00Z', kind: extra.today > 0 ? ('income' as const) : ('loss' as const), amountCents: extra.today, description: '', verified: true }] : []),
    ...(extra.compute ? [{ id: 'c', at: '2026-11-28T09:00:00Z', kind: 'compute' as const, amountCents: -extra.compute, description: '', verified: true }] : []),
  ];
  return deriveTreasury(ledger.map((e) => ({ ...e, mode })), DEFAULT_POLICY, mode, NOW);
}

function allocate(amountCents: number, more: Partial<Proposal> = {}): Proposal {
  return {
    kind: 'allocate',
    title: 'test',
    rationale: 'test',
    strategy: { id: 's', category: 'yield', allocatedCents: 0, venue: 'usdc-yield' },
    amountCents,
    maxLossCents: Math.min(amountCents, 2_000),
    confidence: 0.6,
    ...more,
  };
}

function check(name: string, p: Proposal, t: Treasury, policy: RiskPolicy = DEFAULT_POLICY): boolean | undefined {
  return evaluate(p, t, policy).checks.find((c) => c.name === name)?.passed;
}

describe('evaluate', () => {
  test('a small move within every limit is approved without the user', () => {
    const v = evaluate(allocate(4_000), treasury(), DEFAULT_POLICY);
    expect(v.status).toBe('approved');
    expect(v.requiresApproval).toBe(false);
    expect(v.checks.every((c) => c.passed)).toBe(true);
  });

  test('a move above the auto-approve limit waits for the user', () => {
    const v = evaluate(allocate(6_000), treasury(), DEFAULT_POLICY);
    expect(v.status).toBe('awaiting_approval');
    expect(v.requiresApproval).toBe(true);
  });

  test('any live money waits for the user, however small', () => {
    expect(evaluate(allocate(500), treasury({}, 'live'), DEFAULT_POLICY).status).toBe('awaiting_approval');
  });

  test('more than the available cash fails the available capital check', () => {
    const t = treasury({ allocated: 55_000 });
    expect(check('Available capital', allocate(10_000, { strategy: { id: 's', category: 'x', allocatedCents: 0 } }), t)).toBe(false);
    expect(check('Available capital', allocate(4_000), t)).toBe(true);
  });

  test('over-concentration in one strategy is blocked', () => {
    const p = allocate(5_000, { strategy: { id: 's', category: 'x', allocatedCents: 18_000 } });
    expect(check('Concentration', p, treasury())).toBe(false);
    expect(evaluate(p, treasury(), DEFAULT_POLICY).status).toBe('blocked');
    expect(check('Concentration', allocate(20_000), treasury())).toBe(true);
  });

  test('a move into the protected reserve is blocked', () => {
    const t = treasury({ allocated: 58_000 });
    expect(check('Protected reserve', allocate(3_000), t)).toBe(false);
    expect(check('Protected reserve', allocate(2_000), t)).toBe(true);
  });

  test('a worst case beyond what is left of the daily loss limit is blocked', () => {
    expect(check('Daily loss limit', allocate(4_000, { maxLossCents: 4_000 }), treasury({ today: -2_000 }))).toBe(false);
    expect(check('Daily loss limit', allocate(4_000, { maxLossCents: 3_000 }), treasury({ today: -2_000 }))).toBe(true);
    expect(check('Daily loss limit', allocate(6_000, { maxLossCents: undefined }), treasury())).toBe(false);
  });

  test('a blocked category is refused whatever the amount', () => {
    const policy = { ...DEFAULT_POLICY, blockedCategories: ['prediction'] };
    const v = evaluate(allocate(100, { strategy: { id: 's', category: 'prediction', allocatedCents: 0 } }), treasury(), policy);
    expect(v.status).toBe('blocked');
    expect(v.checks.find((c) => c.name === 'Allowed category')?.passed).toBe(false);
  });

  test('research beyond the compute budget is blocked, and so is research that cannot pay for itself', () => {
    const r: Proposal = { kind: 'research', title: 'r', rationale: 'r', confidence: 0.5, computeCostCents: 200, expectedReturnCents: 100 };
    const v = evaluate(r, treasury({ compute: 2_900 }), DEFAULT_POLICY);
    expect(v.checks.find((c) => c.name === 'Compute budget')?.passed).toBe(false);
    expect(v.checks.find((c) => c.name === 'Return on intelligence')?.passed).toBe(false);
    const ok = evaluate({ ...r, expectedReturnCents: 500 }, treasury(), DEFAULT_POLICY);
    expect(ok.status).toBe('approved');
  });

  test('a confidence outside 0..1 is blocked', () => {
    expect(evaluate(allocate(100, { confidence: 1.5 }), treasury(), DEFAULT_POLICY).status).toBe('blocked');
  });

  test('decisions that move no capital skip the capital checks and never need approval', () => {
    const v = evaluate({ kind: 'research', title: 'r', rationale: 'r', confidence: 0.9 }, treasury(), DEFAULT_POLICY);
    expect(v.checks.map((c) => c.name)).toEqual(['Confidence']);
    expect(v.status).toBe('approved');
  });

  test('the same proposal against the same state always gets the same verdict', () => {
    const t = treasury({ allocated: 10_000 });
    expect(evaluate(allocate(7_000), t, DEFAULT_POLICY)).toEqual(evaluate(allocate(7_000), t, DEFAULT_POLICY));
  });
});

describe('YOLO mode', () => {
  const yolo: RiskPolicy = { ...DEFAULT_POLICY, autopilot: true };

  /** A live treasury whose result rose to `peak` and then fell to `now`. */
  function afterDrop(peak: number, now: number): Treasury {
    const ledger = [
      { id: 'd', at: '2026-11-01T00:00:00Z', kind: 'deposit' as const, amountCents: 100_000, description: '', verified: true, mode: 'live' as const },
      { id: 'w', at: '2026-11-10T00:00:00Z', kind: 'income' as const, amountCents: peak, description: '', verified: true, mode: 'live' as const },
      { id: 'l', at: '2026-11-20T00:00:00Z', kind: 'loss' as const, amountCents: now - peak, description: '', verified: true, mode: 'live' as const },
    ];
    return deriveTreasury(ledger, DEFAULT_POLICY, 'live', NOW);
  }

  test('lets a live move that passes every check run without the user, and says YOLO mode waived the approval', () => {
    const v = evaluate(allocate(15_000), treasury({}, 'live'), yolo);
    expect(v).toMatchObject({ status: 'approved', requiresApproval: false, autopilot: true });
    expect(v.checks.find((c) => c.name === 'Stop loss')?.passed).toBe(true);
  });

  test('does not mark a move YOLO mode had nothing to waive', () => {
    expect(evaluate(allocate(1_000), treasury(), yolo)).toMatchObject({ status: 'approved', autopilot: false });
  });

  test('waives the approval, never a failed check', () => {
    expect(evaluate(allocate(30_000), treasury({}, 'live'), yolo)).toMatchObject({ status: 'blocked', autopilot: false });
  });

  test('blocks every move once the result has fallen to the stop loss', () => {
    const t = afterDrop(10_000, -20_000);
    expect(t.peakPnlCents).toBe(10_000);
    expect(t.drawdownCents).toBe(30_000);
    const v = evaluate(allocate(1_000), t, yolo);
    expect(v.status).toBe('blocked');
    expect(v.checks.find((c) => c.name === 'Stop loss')).toMatchObject({ passed: false });
  });

  test('lets moves run while the drawdown is short of the stop loss', () => {
    const t = afterDrop(10_000, 0);
    expect(stopLossCents(t, yolo)).toBe(16_500);
    expect(stopLossHit(t, yolo)).toBe(false);
    expect(evaluate(allocate(1_000), t, yolo).status).toBe('approved');
  });

  test('without YOLO mode, live money waits for the user and there is no stop-loss check', () => {
    const v = evaluate(allocate(1_000), afterDrop(10_000, -20_000), DEFAULT_POLICY);
    expect(v).toMatchObject({ status: 'awaiting_approval', requiresApproval: true, autopilot: false });
    expect(v.checks.some((c) => c.name === 'Stop loss')).toBe(false);
    expect(stopLossHit(afterDrop(10_000, -20_000), DEFAULT_POLICY)).toBe(false);
  });

  test('is off by default', () => {
    expect(DEFAULT_POLICY.autopilot).toBe(false);
  });

  test('never waives the venue check: live money without a venue is blocked', () => {
    const v = evaluate(allocate(1_000, { strategy: { id: 's', category: 'yield', allocatedCents: 0 } }), treasury({}, 'live'), yolo);
    expect(v).toMatchObject({ status: 'blocked', autopilot: false });
  });
});

describe('the plan', () => {
  const starter = { name: 'Starter', live: false };
  const pro = { name: 'Pro', live: true };

  test('a live move on a paper-only plan fails the plan check, and YOLO mode does not waive it', () => {
    const v = evaluate(allocate(500), treasury({}, 'live'), { ...DEFAULT_POLICY, autopilot: true }, starter);
    expect(v).toMatchObject({ status: 'blocked', autopilot: false });
    expect(v.checks.find((c) => c.name === 'Plan')).toEqual({
      name: 'Plan',
      passed: false,
      detail: 'Starter runs paper money only; choose Pro or Max to let your agent work with real money',
    });
  });

  test('a live plan passes, and paper money has no plan check', () => {
    expect(check('Plan', allocate(500), treasury({}, 'live'), DEFAULT_POLICY)).toBeUndefined();
    expect(evaluate(allocate(500), treasury({}, 'live'), DEFAULT_POLICY, pro).checks.find((c) => c.name === 'Plan')?.passed).toBe(true);
    expect(evaluate(allocate(500), treasury(), DEFAULT_POLICY, starter).checks.some((c) => c.name === 'Plan')).toBe(false);
  });
});

describe('venues', () => {
  const plain = { id: 's', category: 'digital_products', allocatedCents: 0 };

  test('a live move whose strategy names no venue fails the venue check', () => {
    const v = evaluate(allocate(500, { strategy: plain }), treasury({}, 'live'), DEFAULT_POLICY);
    expect(v.status).toBe('blocked');
    expect(v.checks.find((c) => c.name === 'Venue')).toMatchObject({ passed: false, detail: expect.stringMatching(/names none/) });
  });

  test('a live move through a live venue passes the venue check and waits for the user', () => {
    const v = evaluate(allocate(500), treasury({}, 'live'), DEFAULT_POLICY);
    expect(v.checks.find((c) => c.name === 'Venue')).toMatchObject({ passed: true });
    expect(v.status).toBe('awaiting_approval');
  });

  test('a venue that is not live yet, or that the catalog does not list, is blocked on paper too', () => {
    const soon = allocate(500, { strategy: { ...plain, category: 'prediction', venue: 'prediction' } });
    expect(check('Venue', soon, treasury())).toBe(false);
    const unknown = allocate(500, { strategy: { ...plain, venue: 'moon-dex' } });
    expect(check('Venue', unknown, treasury())).toBe(false);
  });

  test('a paper strategy without a venue has no venue check', () => {
    expect(evaluate(allocate(500, { strategy: plain }), treasury(), DEFAULT_POLICY).checks.some((c) => c.name === 'Venue')).toBe(false);
  });

  test("a venue whose category the policy blocks is blocked, whatever the strategy's own category", () => {
    const p = allocate(500, { strategy: { ...plain, venue: 'swap-eth' } });
    expect(check('Allowed category', p, treasury(), { ...DEFAULT_POLICY, blockedCategories: ['markets'] })).toBe(false);
  });

  test('held cash is out of reach: a move larger than available after a hold fails', () => {
    const ledger = [{ id: 'd', at: '2026-11-01T00:00:00Z', kind: 'deposit' as const, amountCents: 100_000, description: '', verified: true, mode: 'live' as const }];
    const out = deriveTreasury(ledger, DEFAULT_POLICY, 'live', NOW, { outgoingCents: 50_000, enteringCents: 0 });
    expect(out).toMatchObject({ availableCents: 30_000, protectedCents: 20_000, heldCents: 50_000, totalCents: 100_000 });
    expect(check('Available capital', allocate(30_000), out)).toBe(true);
    expect(check('Available capital', allocate(30_001), out)).toBe(false);
    const entering = deriveTreasury(ledger, DEFAULT_POLICY, 'live', NOW, { outgoingCents: 0, enteringCents: 50_000 });
    expect(entering).toMatchObject({ availableCents: 10_000, protectedCents: 40_000, heldCents: 50_000 });
    expect(check('Available capital', allocate(10_001), entering)).toBe(false);
    expect(check('Protected reserve', allocate(10_001), entering)).toBe(false);
  });
});
