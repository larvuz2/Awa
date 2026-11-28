/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the allocator's weights, caps, and edge cases.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { allocate } from './allocator.ts';
import { DEFAULT_POLICY } from './risk.ts';
import type { Strategy } from './types.ts';

function strategy(id: string, more: Partial<Strategy> = {}): Strategy {
  return {
    id,
    name: id,
    category: 'digital_products',
    status: 'active',
    hypothesis: '',
    allocatedCents: 0,
    expectedReturnCents: 5_000,
    maxLossCents: 2_000,
    probabilityOfSuccess: 0.6,
    realizedRevenueCents: 0,
    realizedExpensesCents: 0,
    createdAt: '',
    updatedAt: '',
    ...more,
  };
}

describe('allocate', () => {
  test('retired, paused, and blocked-category strategies get nothing', () => {
    const policy = { ...DEFAULT_POLICY, blockedCategories: ['prediction'] };
    const out = allocate(
      [strategy('a', { status: 'retired' }), strategy('b', { status: 'paused' }), strategy('c', { category: 'prediction' }), strategy('d')],
      60_000,
      100_000,
      policy,
    );
    expect(out.slice(0, 3).map((t) => t.targetCents)).toEqual([0, 0, 0]);
    expect(out[3].targetCents).toBeGreaterThan(0);
  });

  test('a strategy with a negative edge gets nothing, and cash may stay idle', () => {
    const out = allocate([strategy('bad', { probabilityOfSuccess: 0.1 })], 60_000, 100_000, DEFAULT_POLICY);
    expect(out[0].targetCents).toBe(0);
    expect(out[0].score).toBe(0);
  });

  test('every target is capped by the concentration limit', () => {
    const out = allocate([strategy('a')], 60_000, 100_000, DEFAULT_POLICY, { a: 50 });
    expect(out[0].targetCents).toBe(20_000);
  });

  test('evidence raises the weight of a strategy with an edge', () => {
    const out = allocate([strategy('new'), strategy('proven')], 60_000, 100_000, { ...DEFAULT_POLICY, maxStrategyFraction: 1 }, { proven: 20 });
    expect(out[1].targetCents).toBeGreaterThan(out[0].targetCents);
    expect(out[0].targetCents).toBeGreaterThan(0);
  });

  test('targets never add up to more than the deployable capital', () => {
    const list = Array.from({ length: 6 }, (_, i) => strategy(`s${i}`, { probabilityOfSuccess: 0.5 + i * 0.05 }));
    const out = allocate(list, 30_000, 100_000, DEFAULT_POLICY, { s0: 3, s5: 12 });
    expect(out.reduce((a, t) => a + t.targetCents, 0)).toBeLessThanOrEqual(30_000);
  });

  test('the delta is what moves the current allocation to the target', () => {
    const out = allocate([strategy('a', { allocatedCents: 25_000 })], 60_000, 100_000, DEFAULT_POLICY, { a: 10 });
    expect(out[0].deltaCents).toBe(out[0].targetCents - 25_000);
  });

  test('nothing to choose from returns nothing', () => {
    expect(allocate([], 60_000, 100_000, DEFAULT_POLICY)).toEqual([]);
  });
});
