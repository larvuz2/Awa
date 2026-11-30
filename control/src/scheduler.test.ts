/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The scheduler on a memory store and the scripted runtime: the market ticks at its cadence, the
 * agent wakes at its plan's, and a paused or out-of-budget agent stays asleep.
 * @module
 */
import { afterEach, describe, expect, test } from 'vitest';
import type { ControlPlane } from './app.ts';
import { WAKE_INTERVAL_MS, wakePrompt } from './scheduler.ts';
import { testPlane } from './testkit.ts';

let plane: ControlPlane | undefined;
afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

const t0 = new Date('2026-11-28T12:00:00Z');
const later = (ms: number): Date => new Date(t0.getTime() + ms);

describe('the scheduler', () => {
  test('ticks every few minutes and wakes a Starter agent once a day', async () => {
    plane = await testPlane({ env: { AWA_TICK_MINUTES: '5' } });
    await plane.engine.workspace('local');
    expect(await plane.scheduler.runOnce(t0)).toEqual({ users: 1, ticked: 1, woke: 1, skipped: 0, deposits: 0 });
    await plane.engine.idle('local');
    expect(await plane.scheduler.runOnce(later(60_000))).toEqual({ users: 1, ticked: 0, woke: 0, skipped: 0, deposits: 0 });
    expect(await plane.scheduler.runOnce(later(5 * 60_000))).toMatchObject({ ticked: 1, woke: 0 });
    expect(await plane.scheduler.runOnce(later(WAKE_INTERVAL_MS.free))).toMatchObject({ woke: 1 });
    await plane.engine.idle('local');
  });

  test('wakes a Max agent every fifteen minutes', async () => {
    plane = await testPlane();
    await plane.engine.workspace('local');
    await plane.engine.setPlan('local', 'max', 'active');
    expect(await plane.scheduler.runOnce(t0)).toMatchObject({ woke: 1 });
    await plane.engine.idle('local');
    expect(await plane.scheduler.runOnce(later(14 * 60_000))).toMatchObject({ woke: 0 });
    expect(await plane.scheduler.runOnce(later(15 * 60_000))).toMatchObject({ woke: 1 });
    await plane.engine.idle('local');
  });

  test('a paused agent is not woken, while its market still ticks', async () => {
    plane = await testPlane();
    await plane.engine.workspace('local');
    await plane.engine.setPaused('local', true);
    expect(await plane.scheduler.runOnce(t0)).toEqual({ users: 1, ticked: 1, woke: 0, skipped: 1, deposits: 0 });
  });

  test('an agent whose compute budget is spent is not woken', async () => {
    plane = await testPlane();
    await plane.engine.workspace('local');
    await plane.engine.updatePolicy('local', { monthlyComputeBudgetCents: 0 });
    expect(await plane.scheduler.runOnce(t0)).toMatchObject({ woke: 0, skipped: 1 });
  });

  test('the wake-up names the plan’s cadence and what compute is left', async () => {
    plane = await testPlane();
    const s = await plane.engine.workspace('local');
    const text = wakePrompt(s, false, t0);
    expect(text).toContain('daily check-in');
    expect(text).toContain('$3.00 left this month');
  });
});
