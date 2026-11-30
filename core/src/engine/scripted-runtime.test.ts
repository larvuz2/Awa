/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the scripted runtime: intent routing, message turns, and the autonomous cycle.
 * @module
 */
import { describe, expect, test } from 'vitest';
import type { AwaEvent } from '../events.ts';
import { formatUsd } from '../treasury.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { ScriptedRuntime, routeIntent } from './scripted-runtime.ts';
import { SimulatedGateway } from './simulated-gateway.ts';

function make(seed = 7): Engine {
  let t = Date.parse('2026-11-28T09:00:00Z');
  return new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0, seed }), clock: () => new Date((t += 1000)), incomeFlashMs: 0 });
}

describe('routeIntent', () => {
  test.each([
    ['How much did we make this week?', 'earnings'],
    ['what is my profit', 'earnings'],
    ['What are you working on?', 'status'],
    ['give me a status update', 'status'],
    ['be more aggressive', 'aggressive'],
    ['can you make it safer', 'safer'],
    ['I want to withdraw my money', 'withdraw'],
    ['anything pending for me to approve?', 'approvals'],
    ['what are my limits', 'policy'],
    ['find ways to make money', 'discover'],
    ['look into Notion templates', 'discover'],
    ['prediction markets?', 'discover'],
    ['hi', 'other'],
  ])('routes “%s” to %s', (text, intent) => {
    expect(routeIntent(text)).toBe(intent);
  });
});

describe('ScriptedRuntime', () => {
  test('a scheduled cycle researches with subagents, keeps evidence, proposes through the risk engine, and schedules the next wake', async () => {
    const engine = make();
    await engine.workspace('u');
    const events: AwaEvent[] = [];
    await engine.subscribe('u', (e) => events.push(e));
    await engine.wake('u', 'schedule', 'Scheduled wake-up');
    const s = engine.snapshot('u');
    const reply = s.messages.at(-1);
    expect(reply?.done).toBe(true);
    expect(reply?.text).toMatch(/Scheduled cycle/);
    expect(reply?.text).toMatch(/Sleeping/);
    expect(reply?.subagentIds.length).toBeGreaterThanOrEqual(3);
    const roles = s.subagents.map((a) => a.role);
    expect(roles).toEqual(expect.arrayContaining(['researcher', 'risk', 'analyst']));
    expect(s.subagents.every((a) => a.status === 'done' && a.result)).toBe(true);
    expect(s.library.some((l) => l.kind === 'screenshot' && l.url.startsWith('data:image/svg+xml'))).toBe(true);
    expect(s.decisions.some((d) => d.kind === 'allocate')).toBe(true);
    expect(s.decisions.some((d) => d.kind === 'research' && d.scheduledFor)).toBe(true);
    expect(engine.nextWakeAt('u')).toBeDefined();
    expect(reply?.tools.every((t) => t.status === 'ok')).toBe(true);
    const states = new Set(events.flatMap((e) => (e.type === 'agent.state' ? [e.state] : [])));
    for (const st of ['thinking', 'researching', 'spawning', 'deep_reasoning', 'executing', 'idle']) expect(states).toContain(st);
    const deltas = events.filter((e) => e.type === 'message.delta').length;
    expect(deltas).toBeGreaterThan(30);
    const compute = s.ledger.find((e) => e.kind === 'compute');
    expect(compute?.amountCents).toBeLessThanOrEqual(-2);
    expect(compute?.amountCents).toBeGreaterThanOrEqual(-12);
  });

  test('over several cycles the agent auto-executes small moves, asks for larger ones, and gets some blocked', async () => {
    const statuses = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const engine = make(seed);
      for (let i = 0; i < 3; i++) {
        await engine.wake('u', 'schedule', 'wake');
        for (const d of engine.snapshot('u').decisions) if (d.status === 'awaiting_approval' && i < 2) await engine.approve('u', d.id);
      }
      for (const d of engine.snapshot('u').decisions) statuses.add(d.status);
    }
    expect(statuses).toContain('executed');
    expect(statuses).toContain('awaiting_approval');
    expect(statuses).toContain('blocked');
  });

  test('the earnings answer quotes the verified ledger', async () => {
    const engine = make();
    await engine.wake('u', 'schedule', 'wake');
    for (let i = 0; i < 40; i++) await engine.tick('u');
    const before = engine.snapshot('u').treasury;
    expect(before.netPnlCents).not.toBe(0);
    await engine.sendMessage('u', 'how much did we make?');
    await engine.idle('u');
    const text = engine.snapshot('u').messages.at(-1)?.text ?? '';
    expect(text).toContain(formatUsd(before.netPnlCents, { sign: true }));
    expect(text).toContain(formatUsd(before.totalCents));
    expect(text).toContain('verified');
  });

  test('every intent produces a finished reply', async () => {
    const engine = make();
    await engine.wake('u', 'schedule', 'wake');
    for (const text of ['what are you working on', 'be safer', 'withdraw', 'anything to approve?', 'what are my limits', 'hello', 'find freelance work']) {
      await engine.sendMessage('u', text);
      await engine.idle('u');
      const m = engine.snapshot('u').messages.at(-1);
      expect(m?.role).toBe('agent');
      expect(m?.done).toBe(true);
      expect(m?.text.length).toBeGreaterThan(40);
    }
  });

  test('an approval turn confirms what the approval executed', async () => {
    let t = Date.parse('2026-11-28T09:00:00Z');
    const engine = new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0, seed: 2 }), clock: () => new Date((t += 1000)), incomeFlashMs: 0, wakeOnApproval: true });
    await engine.workspace('u');
    for (let i = 0; i < 4 && !engine.snapshot('u').decisions.some((d) => d.status === 'awaiting_approval' && d.kind === 'allocate'); i++) {
      await engine.wake('u', 'schedule', 'wake');
    }
    const pending = engine.snapshot('u').decisions.find((d) => d.status === 'awaiting_approval' && d.kind === 'allocate');
    expect(pending).toBeDefined();
    await engine.approve('u', pending?.id ?? '');
    await engine.idle('u');
    expect(engine.snapshot('u').messages.at(-1)?.text).toMatch(/Thanks, done/);
  });

  test('a live cycle parks idle cash in savings and proposes only through venues, in plain words', async () => {
    let t = Date.parse('2026-11-28T09:00:00Z');
    const clock = (): Date => new Date((t += 1000));
    const gateway = new SimulatedGateway({ clock: () => new Date(t) });
    const engine = new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0, seed: 7 }), clock, incomeFlashMs: 0, gateway });
    await engine.workspace('u');
    await engine.setPlan('u', 'pro', 'active');
    await engine.deposit('u', 100_000, 'live_1', { live: true });
    for (let i = 0; i < 3; i++) await engine.wake('u', 'schedule', 'wake');
    let s = engine.snapshot('u');
    const live = s.strategies.filter((x) => x.status !== 'retired');
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((x) => x.venue !== undefined)).toBe(true);
    expect(live.some((x) => x.venue === 'usdc-yield')).toBe(true);
    expect(s.messages.some((m) => m.role === 'agent' && /digital-dollar savings/.test(m.text))).toBe(true);
    for (const d of s.decisions.filter((x) => x.status === 'awaiting_approval' && x.kind === 'allocate')) await engine.approve('u', d.id);
    await engine.idle('u');
    s = engine.snapshot('u');
    const fills = s.ledger.filter((e) => e.kind === 'allocation' && e.mode === 'live');
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((e) => e.tx !== undefined)).toBe(true);
    await engine.sendMessage('u', 'what are you working on');
    await engine.idle('u');
    expect(engine.snapshot('u').messages.at(-1)?.done).toBe(true);
  });
});
