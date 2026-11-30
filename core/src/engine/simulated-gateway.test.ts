/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the simulated venues: fills, exits, marks by venue kind, the made-up transactions, and
 * the controls a test uses.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { SimulatedGateway } from './simulated-gateway.ts';

const T0 = Date.parse('2026-11-28T09:00:00Z');
const DAY = 86_400_000;

function make(opts: { feeBps?: number; seed?: number } = {}): { gateway: SimulatedGateway; advance(ms: number): void } {
  let t = T0;
  return { gateway: new SimulatedGateway({ clock: () => new Date(t), ...opts }), advance: (ms) => (t += ms) };
}

const entry = { userId: 'u', strategyId: 's', venue: 'usdc-yield', amountCents: 10_000, decisionId: 'd' };

describe('SimulatedGateway', () => {
  test('fills an entry for the amount asked less its fee, with a Base Sepolia transaction', async () => {
    const { gateway } = make({ feeBps: 30 });
    const fill = await gateway.enter(entry);
    expect(fill.amountCents).toBe(9_970);
    expect(fill.tx?.chain).toBe('base-sepolia');
    expect(fill.tx?.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fill.tx?.url).toBe(`https://sepolia.basescan.org/tx/${fill.tx?.hash ?? ''}`);
    expect(gateway.valueOf('u', 's')).toBe(9_970);
  });

  test('refuses a venue that is not live, an unknown one, and a bad amount', async () => {
    const { gateway } = make();
    await expect(gateway.enter({ ...entry, venue: 'prediction' })).rejects.toThrow(/not a live venue/);
    await expect(gateway.enter({ ...entry, venue: 'moon-dex' })).rejects.toThrow(/not a live venue/);
    await expect(gateway.enter({ ...entry, amountCents: 0 })).rejects.toThrow(/positive/);
  });

  test('exits all of a position or part, and refuses to sell what it does not hold', async () => {
    const { gateway } = make();
    await gateway.enter(entry);
    expect((await gateway.exit({ userId: 'u', strategyId: 's', venue: 'usdc-yield', amountCents: 4_000, reason: 'test' })).amountCents).toBe(4_000);
    expect((await gateway.exit({ userId: 'u', strategyId: 's', venue: 'usdc-yield', amountCents: null, reason: 'test' })).amountCents).toBe(6_000);
    await expect(gateway.exit({ userId: 'u', strategyId: 's', venue: 'usdc-yield', amountCents: null, reason: 'test' })).rejects.toThrow(/holds nothing/);
  });

  test('a yield venue compounds its rate by elapsed time, cents carried, and never loses', async () => {
    const { gateway, advance } = make();
    await gateway.enter(entry);
    const values: number[] = [];
    for (let i = 0; i < 365; i++) {
      advance(DAY);
      values.push((await gateway.marks('u'))[0].valueCents);
    }
    expect(values.every((v, i) => i === 0 || v >= values[i - 1])).toBe(true);
    expect(values.at(-1)).toBeGreaterThanOrEqual(10_511);
    expect(values.at(-1)).toBeLessThanOrEqual(10_514);
  });

  test('a swap venue moves both ways, the same for the same seed', async () => {
    const run = async (): Promise<number[]> => {
      const { gateway, advance } = make({ seed: 9 });
      await gateway.enter({ ...entry, venue: 'swap-eth' });
      const out: number[] = [];
      for (let i = 0; i < 40; i++) {
        advance(DAY / 4);
        out.push((await gateway.marks('u'))[0].valueCents);
      }
      return out;
    };
    const a = await run();
    expect(await run()).toEqual(a);
    const moves = a.map((v, i) => v - (i === 0 ? 10_000 : a[i - 1]));
    expect(moves.some((m) => m > 0)).toBe(true);
    expect(moves.some((m) => m < 0)).toBe(true);
  });

  test("marks only the user's own positions", async () => {
    const { gateway } = make();
    await gateway.enter(entry);
    await gateway.enter({ ...entry, userId: 'v' });
    expect((await gateway.marks('u')).map((m) => m.strategyId)).toEqual(['s']);
    expect(await gateway.marks('w')).toEqual([]);
  });

  test('fails the next call of a kind once, and holds calls until released', async () => {
    const { gateway } = make();
    gateway.failNext('enter', 'pool paused');
    await expect(gateway.enter(entry)).rejects.toThrow('pool paused');
    gateway.hold();
    let filled = false;
    const pending = gateway.enter(entry).then(() => {
      filled = true;
    });
    await Promise.resolve();
    expect(filled).toBe(false);
    gateway.release();
    await pending;
    expect(filled).toBe(true);
  });
});
