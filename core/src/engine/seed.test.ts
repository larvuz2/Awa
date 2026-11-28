/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the seeded history.
 * @module
 */
import { expect, test } from 'vitest';
import { deriveTreasury } from '../treasury.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { ScriptedRuntime } from './scripted-runtime.ts';
import { seedHistory } from './seed.ts';

const NOW = new Date('2026-11-28T15:00:00Z');

function make(): Engine {
  return new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 1 }), clock: () => new Date(NOW), incomeFlashMs: 0 });
}

test('a seeded week is lived-in, verified, reconciled, and dated in the past', async () => {
  const engine = make();
  const s = await seedHistory(engine, 'demo', 7, { profile: { name: 'Demo' } });
  expect(s.strategies.filter((x) => x.status === 'active').length).toBeGreaterThanOrEqual(3);
  const settlements = s.ledger.filter((e) => e.kind === 'income' || e.kind === 'loss' || e.kind === 'expense');
  expect(settlements.length).toBeGreaterThanOrEqual(15);
  expect(s.ledger.length).toBeLessThanOrEqual(80);
  expect(settlements.some((e) => e.amountCents < 0)).toBe(true);
  expect(s.ledger.every((e) => e.verified)).toBe(true);
  expect(s.decisions.length).toBeGreaterThanOrEqual(5);
  expect(s.library.length).toBeGreaterThanOrEqual(4);
  expect(s.messages.filter((m) => m.role === 'user').length).toBe(2);
  expect(s.messages.every((m) => m.done)).toBe(true);
  expect(s.equity.length).toBeGreaterThan(10);
  const grant = s.ledger.at(-1);
  expect(grant?.kind).toBe('deposit');
  expect(Date.parse(grant?.at ?? '')).toBeLessThan(NOW.getTime() - 6 * 24 * 3_600_000);
  const fold = deriveTreasury(s.ledger, s.policy, s.treasury.mode, NOW);
  expect(s.treasury).toEqual(fold);
  expect(s.treasury.deployedCents).toBe(s.strategies.reduce((a, x) => a + x.allocatedCents, 0));
  const ret = s.treasury.netPnlCents / s.treasury.contributedCents;
  expect(ret).toBeGreaterThan(0.01);
  expect(ret).toBeLessThan(0.15);
  expect(s.agentState).toBe('idle');
});

test('a workspace opened before seeding keeps its profile and is dated at the start of the replay', async () => {
  const engine = make();
  await engine.workspace('demo', { name: 'Alex', email: 'demo@example.com' });
  const s = await seedHistory(engine, 'demo', 7);
  expect(s.profile).toMatchObject({ name: 'Alex', email: 'demo@example.com' });
  expect(Date.parse(s.messages[0].at)).toBeLessThan(NOW.getTime() - 6 * 24 * 3_600_000);
  const times = s.equity.map((p) => Date.parse(p.at));
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test('seeding is a no-op for a workspace that already has history', async () => {
  const engine = make();
  const a = await seedHistory(engine, 'demo', 3);
  const b = await seedHistory(engine, 'demo', 3);
  expect(b.seq).toBe(a.seq);
});
