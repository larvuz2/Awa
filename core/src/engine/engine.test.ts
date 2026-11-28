/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the engine: new workspaces, the event stream and the store, the approval flow, the risk
 * engine on the agent's proposals, pausing, the paper market, and the money invariants that hold
 * through all of it.
 * @module
 */
import { describe, expect, test } from 'vitest';
import type { AwaEvent } from '../events.ts';
import { deriveTreasury } from '../treasury.ts';
import type { WorkspaceSnapshot } from '../types.ts';
import type { AgentRuntime, Turn, TurnContext } from './contract.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { ScriptedRuntime } from './scripted-runtime.ts';

/** A runtime that runs a test's function as its mind. */
class FnRuntime implements AgentRuntime {
  readonly name = 'fn';
  private readonly fn: (ctx: TurnContext, turn: Turn) => Promise<void>;
  constructor(fn: (ctx: TurnContext, turn: Turn) => Promise<void>) {
    this.fn = fn;
  }
  async run(turn: Turn, ctx: TurnContext): Promise<{ costCents: number }> {
    await this.fn(ctx, turn);
    return { costCents: 3 };
  }
}

const T0 = Date.parse('2026-11-28T09:00:00Z');

function make(runtime: AgentRuntime = new ScriptedRuntime({ speed: 0 }), store = new MemoryStore()): { engine: Engine; store: MemoryStore; advance(ms: number): void } {
  let t = T0;
  const engine = new Engine({ store, runtime, clock: () => new Date(t), incomeFlashMs: 0, seed: 3 });
  return { engine, store, advance: (ms) => (t += ms) };
}

/** The money invariants: the treasury is the fold of the ledger, deployed is what strategies hold. */
function expectReconciled(s: WorkspaceSnapshot, now = new Date(T0)): void {
  const fold = deriveTreasury(s.ledger, s.policy, s.treasury.mode, now);
  expect(s.treasury.totalCents).toBe(fold.totalCents);
  expect(s.treasury.deployedCents).toBe(fold.deployedCents);
  expect(s.treasury.availableCents).toBe(fold.availableCents);
  expect(s.treasury.netPnlCents).toBe(fold.netPnlCents);
  expect(s.treasury.deployedCents).toBe(s.strategies.reduce((a, x) => a + x.allocatedCents, 0));
  expect(s.treasury.availableCents + s.treasury.deployedCents + s.treasury.protectedCents).toBe(s.treasury.totalCents);
  for (const e of s.ledger) {
    expect(Number.isSafeInteger(e.amountCents)).toBe(true);
    expect(e.verified).toBe(true);
  }
}

/** Registers a strategy through the agent's tools, outside any narrative. */
async function withStrategy(engine: Engine, userId: string, more: Record<string, unknown> = {}): Promise<string> {
  let id = '';
  await engine.runTurn(
    userId,
    'event',
    'setup',
    new FnRuntime(async (ctx) => {
      const r = await ctx.call('register_opportunity', {
        name: 'Test template',
        category: 'digital_products',
        hypothesis: 'It sells a few copies a week.',
        expectedReturnCents: 5_000,
        maxLossCents: 2_000,
        probabilityOfSuccess: 0.6,
        ...more,
      });
      const data = r.data;
      if (typeof data === 'object' && data !== null && 'strategy' in data && typeof data.strategy === 'object' && data.strategy !== null && 'id' in data.strategy && typeof data.strategy.id === 'string') {
        id = data.strategy.id;
      }
    }),
  );
  return id;
}

/** Proposes an allocation through the agent's tool and returns the decision's id and status. */
async function propose(engine: Engine, userId: string, strategyId: string, amountCents: number, maxLossCents?: number): Promise<{ id: string; status: string }> {
  await engine.runTurn(
    userId,
    'event',
    'propose',
    new FnRuntime(async (ctx) => {
      await ctx.call('propose_allocation', { strategyId, amountCents, maxLossCents, rationale: 'Test allocation.' });
    }),
  );
  const d = engine.snapshot(userId).decisions.find((x) => x.kind === 'allocate' && x.amountCents === amountCents);
  return { id: d?.id ?? '', status: d?.status ?? '' };
}

describe('a new workspace', () => {
  test('starts with the paper grant as a verified deposit, the default policy, and the free plan', async () => {
    const { engine } = make();
    const s = await engine.workspace('u', { name: 'Ada', email: 'ada@example.com' });
    expect(s.ledger).toHaveLength(1);
    expect(s.ledger[0]).toMatchObject({ kind: 'deposit', amountCents: 100_000, verified: true });
    expect(s.treasury).toMatchObject({ mode: 'paper', totalCents: 100_000, protectedCents: 40_000, availableCents: 60_000 });
    expect(s.policy.autoApproveLimitCents).toBe(5_000);
    expect(s.subscription).toMatchObject({ planId: 'free', status: 'active', computeBudgetCents: 300 });
    expect(s.connectors.filter((c) => c.status === 'connected').map((c) => c.id).sort()).toEqual(['market-data', 'web']);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].role).toBe('agent');
    expect(s.messages[0].text).toContain('Ada');
    expect(s.equity).toEqual([{ at: new Date(T0).toISOString(), totalCents: 100_000 }]);
    expect(s.profile).toMatchObject({ id: 'u', email: 'ada@example.com', planId: 'free' });
  });

  test('is created once however many callers ask at the same time', async () => {
    const { engine, store } = make();
    const [a, b] = await Promise.all([engine.workspace('u'), engine.workspace('u')]);
    expect(a).toBe(b);
    expect(store.dump()).toHaveLength(1);
  });

  test('is loaded back from the store with its sequence, and a turn cut off mid-way is closed', async () => {
    const store = new MemoryStore();
    const first = make(new ScriptedRuntime({ speed: 0 }), store);
    await first.engine.workspace('u');
    await first.engine.wake('u', 'schedule', 'wake');
    await first.engine.idle('u');
    const before = first.engine.snapshot('u');
    const broken: WorkspaceSnapshot = {
      ...before,
      agentState: 'researching',
      messages: [...before.messages, { id: 'm', at: '', role: 'agent', text: 'half', tools: [{ id: 't', name: 'x', summary: '', status: 'running' }], subagentIds: [], decisionIds: [], done: false }],
    };
    const again = make(new ScriptedRuntime({ speed: 0 }), new MemoryStore({ snapshots: [broken] }));
    const s = await again.engine.workspace('u');
    expect(s.seq).toBe(before.seq);
    expect(s.agentState).toBe('idle');
    expect(s.messages.at(-1)).toMatchObject({ done: true, tools: [{ status: 'error' }] });
    await again.engine.setConnector('u', 'gumroad', true);
    expect(again.engine.snapshot('u').seq).toBe((before.seq ?? 0) + 1);
  });
});

describe('the event stream', () => {
  test('numbers events per user in order, persists them in that order, and folds them into the snapshot', async () => {
    const { engine, store } = make();
    await engine.workspace('u');
    const seen: AwaEvent[] = [];
    await engine.subscribe('u', (e) => seen.push(e));
    await engine.sendMessage('u', 'hello');
    await engine.idle('u');
    expect(seen.length).toBeGreaterThan(5);
    seen.forEach((e, i) => expect(e.seq).toBe(i + 1));
    const logged = await store.eventsSince('u', 0);
    expect(logged.map((e) => e.seq)).toEqual(seen.map((e) => e.seq));
    expect(engine.snapshot('u').seq).toBe(seen.at(-1)?.seq);
    expect(store.dump()[0]).toBe(engine.snapshot('u'));
  });

  test('a subscriber resuming from a seq gets every later event exactly once', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.sendMessage('u', 'how much did we make?');
    await engine.idle('u');
    const resumed: number[] = [];
    await engine.subscribe('u', (e) => resumed.push(e.seq), 3);
    await engine.sendMessage('u', 'status');
    await engine.idle('u');
    const last = engine.snapshot('u').seq ?? 0;
    expect(resumed).toEqual(Array.from({ length: last - 3 }, (_, i) => i + 4));
  });

  test('an unsubscribed listener hears nothing more', async () => {
    const { engine } = make();
    let n = 0;
    const off = await engine.subscribe('u', () => (n += 1));
    off();
    await engine.tick('u');
    await engine.sendMessage('u', 'hi');
    await engine.idle('u');
    expect(n).toBe(0);
  });
});

describe('turns', () => {
  test('a message turn writes the reply, closes it, charges compute, and returns to idle', async () => {
    const { engine } = make();
    const events: AwaEvent[] = [];
    await engine.subscribe('u', (e) => events.push(e));
    const { messageId } = await engine.sendMessage('u', 'how much did we make?');
    await engine.idle('u');
    const s = engine.snapshot('u');
    const user = s.messages.find((m) => m.id === messageId);
    expect(user).toMatchObject({ role: 'user', text: 'how much did we make?', done: true });
    const reply = s.messages.at(-1);
    expect(reply?.role).toBe('agent');
    expect(reply?.done).toBe(true);
    expect(reply?.text).toMatch(/Nothing verified yet/);
    expect(reply?.tools.map((t) => [t.name, t.status])).toEqual([['get_treasury', 'ok']]);
    const compute = s.ledger.filter((e) => e.kind === 'compute');
    expect(compute).toHaveLength(1);
    expect(compute[0].amountCents).toBeLessThan(0);
    expect(s.subscription.computeUsedCents).toBe(-compute[0].amountCents);
    expect(s.agentState).toBe('idle');
    const types = events.map((e) => e.type);
    expect(types.indexOf('run.started')).toBeLessThan(types.indexOf('run.finished'));
    expect(types.at(-1)).toBe('agent.state');
    expectReconciled(s);
  });

  test('turns run one at a time in the order they were asked for', async () => {
    const order: string[] = [];
    const runtime = new FnRuntime(async (ctx, turn) => {
      order.push(`start ${turn.prompt}`);
      await new Promise((r) => setTimeout(r, 5));
      ctx.emit({ type: 'message.delta', messageId: turn.messageId, text: 'ok' });
      order.push(`end ${turn.prompt}`);
    });
    const { engine } = make(runtime);
    await engine.workspace('u');
    await Promise.all([engine.sendMessage('u', 'one'), engine.sendMessage('u', 'two')]);
    await engine.idle('u');
    expect(order).toEqual(['start one', 'end one', 'start two', 'end two']);
  });

  test('ctx.call emits the tool row around every call, and invalid input throws after marking it failed', async () => {
    let thrown: unknown;
    const { engine } = make(
      new FnRuntime(async (ctx) => {
        await ctx.call('get_policy', {});
        try {
          await ctx.call('propose_allocation', { strategyId: 'x', amountCents: 1.5, rationale: 'bad' });
        } catch (err) {
          thrown = err;
        }
        await expect(ctx.call('no_such_tool', {})).rejects.toThrow(/Unknown tool/);
      }),
    );
    await engine.sendMessage('u', 'go');
    await engine.idle('u');
    expect(thrown).toBeInstanceOf(Error);
    const tools = engine.snapshot('u').messages.at(-1)?.tools ?? [];
    expect(tools.map((t) => [t.name, t.status])).toEqual([
      ['get_policy', 'ok'],
      ['propose_allocation', 'error'],
    ]);
  });

  test('a runtime cannot publish money: ledger, treasury, and decision events from ctx.emit are dropped', async () => {
    const { engine } = make(
      new FnRuntime(async (ctx) => {
        ctx.emit({ type: 'ledger.entry', entry: { id: 'fake', at: '', kind: 'income', amountCents: 1_000_000, description: 'I made a million', verified: true } });
        const s = ctx.snapshot();
        ctx.emit({ type: 'treasury.updated', treasury: { ...s.treasury, totalCents: 99_999_999 } });
      }),
    );
    await engine.sendMessage('u', 'go');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.ledger.some((e) => e.id === 'fake')).toBe(false);
    expect(s.treasury.totalCents).toBe(100_000 - 3);
    expectReconciled(s);
  });

  test('an agent-reported outcome is kept as an unverified note and never reaches the ledger', async () => {
    const { engine } = make(
      new FnRuntime(async (ctx) => {
        await ctx.call('record_outcome', { note: 'I think three copies sold.', amountCents: 3_600 });
      }),
    );
    await engine.sendMessage('u', 'go');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.library[0]).toMatchObject({ kind: 'report', tags: expect.arrayContaining(['unverified']) });
    expect(s.ledger.filter((e) => e.kind === 'income')).toHaveLength(0);
    expect(s.treasury.netPnlCents).toBe(-3);
  });

  test('a runtime that throws still leaves the message done, the agent idle, and an error event', async () => {
    const { engine } = make(
      new FnRuntime(async () => {
        throw new Error('model unavailable');
      }),
    );
    const events: AwaEvent[] = [];
    await engine.subscribe('u', (e) => events.push(e));
    await engine.sendMessage('u', 'go');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.messages.at(-1)).toMatchObject({ done: true });
    expect(s.messages.at(-1)?.text).toContain('Nothing moved');
    expect(s.agentState).toBe('idle');
    expect(events.some((e) => e.type === 'error')).toBe(true);
  });

  test('empty and oversized messages are refused', async () => {
    const { engine } = make();
    await expect(engine.sendMessage('u', '   ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.sendMessage('u', 'x'.repeat(8001))).rejects.toMatchObject({ code: 'invalid' });
  });

  test('scheduled wake-ups stop once the month’s compute budget is used up', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.deposit('u', 1, 'tiny');
    for (let i = 0; i < 300 && engine.snapshot('u').treasury.computeSpentCents < 300; i++) {
      await engine.wake('u', 'schedule', 'wake');
    }
    const before = engine.snapshot('u').messages.length;
    await engine.wake('u', 'schedule', 'wake');
    expect(engine.snapshot('u').messages.length).toBe(before);
  });
});

describe('pausing', () => {
  test('pause aborts the running turn, holds new messages, and resume runs them', async () => {
    const { engine } = make(new ScriptedRuntime({ speed: 1 }));
    await engine.workspace('u');
    const turn = engine.runTurn('u', 'schedule', 'wake');
    await new Promise((r) => setTimeout(r, 80));
    expect(engine.busy('u')).toBe(true);
    const started = Date.now();
    await engine.setPaused('u', true);
    await turn;
    expect(Date.now() - started).toBeLessThan(1_000);
    let s = engine.snapshot('u');
    expect(s.paused).toBe(true);
    expect(s.agentState).toBe('idle');
    expect(s.messages.at(-1)?.done).toBe(true);
    expect(s.messages.at(-1)?.text).toContain('Paused');
    expect(s.subagents.every((a) => a.status === 'done' || a.status === 'failed')).toBe(true);

    await engine.wake('u', 'schedule', 'ignored while paused');
    const count = engine.snapshot('u').messages.length;
    await engine.sendMessage('u', 'hello');
    await new Promise((r) => setTimeout(r, 30));
    s = engine.snapshot('u');
    expect(s.messages.length).toBe(count + 1);
    expect(s.messages.at(-1)?.role).toBe('user');

    await engine.setPaused('u', false);
    await engine.idle('u');
    s = engine.snapshot('u');
    expect(s.paused).toBe(false);
    expect(s.messages.at(-1)).toMatchObject({ role: 'agent', done: true });
    expectReconciled(s);
  }, 10_000);
});

describe('decisions', () => {
  test('a small allocation passes the risk engine and executes at once', async () => {
    const { engine } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 4_000);
    expect(d.status).toBe('executed');
    const s = engine.snapshot('u');
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'active', allocatedCents: 4_000 });
    expect(s.ledger[1]).toBeDefined();
    expect(s.ledger.find((e) => e.kind === 'allocation')).toMatchObject({ amountCents: 4_000, strategyId: id, decisionId: d.id, verified: true });
    expectReconciled(s);
  });

  test('an allocation above the auto-approve limit waits, and approval executes it', async () => {
    const { engine } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 8_000, 2_000);
    expect(d.status).toBe('awaiting_approval');
    expect(engine.snapshot('u').strategies.find((x) => x.id === id)?.status).toBe('awaiting_approval');
    expect(engine.snapshot('u').treasury.deployedCents).toBe(0);
    const approved = await engine.approve('u', d.id);
    expect(approved.status).toBe('executed');
    expect(approved.resolvedAt).toBeDefined();
    const s = engine.snapshot('u');
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'active', allocatedCents: 8_000 });
    expect(s.treasury.deployedCents).toBe(8_000);
    expectReconciled(s);
    await expect(engine.approve('u', d.id)).rejects.toMatchObject({ code: 'conflict' });
  });

  test('rejecting a decision moves nothing', async () => {
    const { engine } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 8_000, 2_000);
    const rejected = await engine.reject('u', d.id);
    expect(rejected.status).toBe('rejected');
    const s = engine.snapshot('u');
    expect(s.treasury.deployedCents).toBe(0);
    expect(s.strategies.find((x) => x.id === id)?.status).toBe('simulating');
    await expect(engine.approve('u', d.id)).rejects.toMatchObject({ code: 'conflict' });
    await expect(engine.approve('u', 'nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  test('over-concentration in one strategy is blocked by the risk engine and moves nothing', async () => {
    const { engine } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 25_000, 2_000);
    expect(d.status).toBe('blocked');
    const s = engine.snapshot('u');
    const dec = s.decisions.find((x) => x.id === d.id);
    expect(dec?.checks.find((c) => c.name === 'Concentration')?.passed).toBe(false);
    expect(s.treasury.deployedCents).toBe(0);
    expect(s.ledger.filter((e) => e.kind === 'allocation')).toHaveLength(0);
  });

  test('approval re-runs the risk checks against the treasury as it is then', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.updatePolicy('u', { maxStrategyFraction: 0.5 });
    const a = await withStrategy(engine, 'u', { name: 'First' });
    const b = await withStrategy(engine, 'u', { name: 'Second' });
    const big = await propose(engine, 'u', a, 45_000, 2_000);
    const other = await propose(engine, 'u', b, 40_000, 2_000);
    expect(big.status).toBe('awaiting_approval');
    expect(other.status).toBe('awaiting_approval');
    expect((await engine.approve('u', big.id)).status).toBe('executed');
    const late = await engine.approve('u', other.id);
    expect(late.status).toBe('blocked');
    expect(late.checks.find((c) => c.name === 'Available capital')?.passed).toBe(false);
    expectReconciled(engine.snapshot('u'));
  });

  test('a policy change the agent asks for applies only when the user approves it', async () => {
    const { engine } = make();
    await engine.sendMessage('u', 'be more aggressive');
    await engine.idle('u');
    const d = engine.snapshot('u').decisions.find((x) => x.policyPatch);
    expect(d?.status).toBe('awaiting_approval');
    expect(engine.snapshot('u').policy.maxStrategyFraction).toBe(0.2);
    await engine.approve('u', d?.id ?? '');
    expect(engine.snapshot('u').policy.maxStrategyFraction).toBe(0.25);
    expect(engine.snapshot('u').policy.autoApproveLimitCents).toBe(7_500);
  });
});

describe('the paper market', () => {
  test('ticks write verified income and losses for active strategies and keep the books reconciled', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    await propose(engine, 'u', id, 4_000);
    for (let i = 0; i < 200; i++) {
      advance(60_000);
      await engine.tick('u');
    }
    const s = engine.snapshot('u');
    const settled = s.ledger.filter((e) => e.strategyId === id && (e.kind === 'income' || e.kind === 'expense'));
    expect(settled.length).toBeGreaterThan(5);
    expect(settled.every((e) => e.verified && e.amountCents !== 0)).toBe(true);
    const st = s.strategies.find((x) => x.id === id);
    expect(st?.trials).toBe(settled.length);
    expect((st?.realizedRevenueCents ?? 0) - (st?.realizedExpensesCents ?? 0)).toBe(settled.reduce((a, e) => a + e.amountCents, 0));
    expect(s.equity.length).toBeGreaterThan(5);
    expectReconciled(s, new Date(T0 + 200 * 60_000));
  });

  test('a tick with nothing deployed writes no money', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.tick('u');
    expect(engine.snapshot('u').ledger).toHaveLength(1);
  });

  test('income lands with the income state, then the agent returns to idle', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u', { probabilityOfSuccess: 1 });
    await propose(engine, 'u', id, 4_000);
    const states: string[] = [];
    await engine.subscribe('u', (e) => {
      if (e.type === 'agent.state') states.push(e.state);
    });
    for (let i = 0; i < 60; i++) {
      advance(60_000);
      await engine.tick('u');
    }
    expect(states).toContain('income');
    expect(engine.snapshot('u').agentState).toBe('idle');
  });

  test('reaching the daily loss limit pauses every active strategy and releases its capital', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    await engine.updatePolicy('u', { dailyLossLimitCents: 100 });
    const id = await withStrategy(engine, 'u', { probabilityOfSuccess: 0, maxLossCents: 200 });
    const d = await propose(engine, 'u', id, 4_000, 90);
    expect(d.status).toBe('executed');
    for (let i = 0; i < 400 && engine.snapshot('u').strategies.find((x) => x.id === id)?.status === 'active'; i++) {
      advance(60_000);
      await engine.tick('u');
    }
    const s = engine.snapshot('u');
    const st = s.strategies.find((x) => x.id === id);
    expect(st?.status).toBe('paused');
    expect(st?.allocatedCents).toBe(0);
    expect(s.decisions[0].title).toMatch(/Daily loss limit/);
    expect(s.treasury.todayPnlCents).toBeLessThanOrEqual(-100);
    expect(s.treasury.deployedCents).toBe(0);
    expectReconciled(s, new Date(T0 + 400 * 60_000));
  });
});

describe('account operations', () => {
  test('a deposit is recorded once per payment reference', async () => {
    const { engine } = make();
    await engine.deposit('u', 2_500, 'pi_123');
    await engine.deposit('u', 2_500, 'pi_123');
    const s = engine.snapshot('u');
    expect(s.ledger.filter((e) => e.kind === 'deposit')).toHaveLength(2);
    expect(s.treasury.contributedCents).toBe(102_500);
    await expect(engine.deposit('u', 0, 'x')).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.deposit('u', 1.5, 'y')).rejects.toMatchObject({ code: 'invalid' });
  });

  test('a plan change updates the subscription and the profile', async () => {
    const { engine } = make();
    await engine.setPlan('u', 'pro', 'active', '2026-12-28T00:00:00Z');
    const s = engine.snapshot('u');
    expect(s.subscription).toMatchObject({ planId: 'pro', status: 'active', computeBudgetCents: 3_000, renewsAt: '2026-12-28T00:00:00Z' });
    expect(s.profile.planId).toBe('pro');
  });

  test('connectors connect and disconnect, and an unknown one is not found', async () => {
    const { engine } = make();
    const c = await engine.setConnector('u', 'gumroad', true);
    expect(c).toMatchObject({ status: 'connected' });
    expect(c.connectedAt).toBeDefined();
    expect((await engine.setConnector('u', 'gumroad', false)).status).toBe('available');
    await expect(engine.setConnector('u', 'nope', true)).rejects.toMatchObject({ code: 'not_found' });
  });

  test('a policy update is validated and re-derives the protected reserve', async () => {
    const { engine } = make();
    const p = await engine.updatePolicy('u', { protectedFraction: 0.5 });
    expect(p.protectedFraction).toBe(0.5);
    expect(engine.snapshot('u').treasury.protectedCents).toBe(50_000);
    await expect(engine.updatePolicy('u', { protectedFraction: 2 })).rejects.toMatchObject({ code: 'invalid' });
    expect(engine.snapshot('u').policy.protectedFraction).toBe(0.5);
  });
});

describe('going live', () => {
  test('the first real deposit after paper history retires the paper book and starts the live treasury at the deposit', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    const a = await withStrategy(engine, 'u');
    await propose(engine, 'u', a, 4_000);
    const b = await withStrategy(engine, 'u', { name: 'Waiting one' });
    const pending = await propose(engine, 'u', b, 8_000, 2_000);
    for (let i = 0; i < 200; i++) {
      advance(60_000);
      await engine.tick('u');
    }
    const paper = engine.snapshot('u');
    expect(paper.treasury.netPnlCents).not.toBe(0);
    const paperLedger = paper.ledger.length;

    await engine.deposit('u', 25_000, 'cs_live_1', { live: true });
    const s = engine.snapshot('u');
    const now = new Date(T0 + 200 * 60_000);
    expect(s.treasury).toMatchObject({ mode: 'live', totalCents: 25_000, contributedCents: 25_000, netPnlCents: 0, deployedCents: 0 });
    expectReconciled(s, now);
    expect(s.ledger.length).toBeGreaterThan(paperLedger);
    expect(s.ledger.slice(-paperLedger).map((e) => e.id)).toEqual(paper.ledger.map((e) => e.id));
    expect(s.ledger.find((e) => e.kind === 'withdrawal')?.amountCents).toBe(-paper.treasury.totalCents);
    expect(s.ledger[0]).toMatchObject({ id: 'dep_cs_live_1', kind: 'deposit', mode: 'live' });
    expect(deriveTreasury(s.ledger, s.policy, 'paper', now).totalCents).toBe(25_000);
    expect(s.strategies.find((x) => x.id === a)).toMatchObject({ status: 'retired', allocatedCents: 0 });
    expect(s.strategies.find((x) => x.id === b)?.status).toBe('simulating');
    expect(s.decisions.find((d) => d.id === pending.id)?.status).toBe('rejected');
    expect(s.equity).toEqual([{ at: now.toISOString(), totalCents: 25_000 }]);
    expect(s.messages.at(-1)?.text).toMatch(/You're live/);

    await engine.deposit('u', 25_000, 'cs_live_1', { live: true });
    expect(engine.snapshot('u').treasury.totalCents).toBe(25_000);
    await engine.deposit('u', 5_000, 'cs_live_2', { live: true });
    expect(engine.snapshot('u').treasury.totalCents).toBe(30_000);
    expect(engine.snapshot('u').ledger.filter((e) => e.kind === 'withdrawal')).toHaveLength(1);
  });

  test('every move of live money waits for the user, however small', async () => {
    const { engine } = make();
    await engine.deposit('u', 50_000, 'cs_1', { live: true });
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 1_000, 500);
    expect(d.status).toBe('awaiting_approval');
    expect((await engine.approve('u', d.id)).status).toBe('executed');
    const s = engine.snapshot('u');
    expect(s.ledger[0]?.mode).toBe('live');
    expectReconciled(s);
  });

  test('a deposit without the live flag stays paper', async () => {
    const { engine } = make();
    await engine.deposit('u', 5_000, 'paper_topup');
    expect(engine.snapshot('u').treasury).toMatchObject({ mode: 'paper', totalCents: 105_000 });
  });
});

describe('durability', () => {
  /** A store whose writes take a while and whose own buffer is flushed separately. */
  class SlowStore extends MemoryStore {
    written = 0;
    flushed = 0;
    fail = false;
    override async persist(userId: string, event: AwaEvent, next: WorkspaceSnapshot): Promise<void> {
      await new Promise((r) => setTimeout(r, 2));
      if (this.fail) throw new Error('database away');
      this.written += 1;
      return super.persist(userId, event, next);
    }
    async flush(): Promise<void> {
      this.flushed += 1;
    }
  }

  test('money-moving calls resolve only once their events are written and the store is flushed', async () => {
    const store = new SlowStore();
    const { engine } = make(new ScriptedRuntime({ speed: 0 }), store);
    await engine.workspace('u');
    await engine.deposit('u', 2_500, 'pi_1');
    expect(store.written).toBe(engine.snapshot('u').seq);
    expect(store.flushed).toBeGreaterThan(0);
    await engine.updatePolicy('u', { autoApproveLimitCents: 1_000 });
    expect(store.written).toBe(engine.snapshot('u').seq);
    await engine.setPlan('u', 'pro', 'active');
    expect(store.written).toBe(engine.snapshot('u').seq);
    await engine.setConnector('u', 'stripe', true);
    expect(store.written).toBe(engine.snapshot('u').seq);
  });

  test('a failed write makes the money-moving call reject, so a webhook is retried', async () => {
    const store = new SlowStore();
    const { engine } = make(new ScriptedRuntime({ speed: 0 }), store);
    await engine.workspace('u');
    store.fail = true;
    await expect(engine.deposit('u', 2_500, 'pi_2')).rejects.toThrow('database away');
    store.fail = false;
    await expect(engine.flush('u')).resolves.toBeUndefined();
  });

  test('a turn stopped by a pause is still charged for the compute it spent', async () => {
    const { engine } = make(new ScriptedRuntime({ speed: 1 }));
    await engine.workspace('u');
    const turn = engine.runTurn('u', 'schedule', 'wake');
    await new Promise((r) => setTimeout(r, 120));
    await engine.setPaused('u', true);
    await turn;
    const compute = engine.snapshot('u').ledger.filter((e) => e.kind === 'compute');
    expect(compute).toHaveLength(1);
    expect(compute[0].amountCents).toBeLessThanOrEqual(-2);
  }, 10_000);
});

describe('YOLO mode', () => {
  test('only the user can turn it on: an agent asking for it is refused', async () => {
    const { engine } = make();
    await engine.workspace('u');
    let refused: unknown;
    await engine.runTurn(
      'u',
      'event',
      'ask',
      new FnRuntime(async (ctx) => {
        try {
          await ctx.call('request_approval', { kind: 'rebalance', title: 'Go YOLO', rationale: 'Faster execution.', policyPatch: { autopilot: true } });
        } catch (e) {
          refused = e;
        }
      }),
    );
    expect(refused).toMatchObject({ code: 'invalid' });
    expect(engine.snapshot('u').policy.autopilot).toBe(false);
    expect(engine.snapshot('u').decisions.some((d) => d.policyPatch?.autopilot)).toBe(false);
    const p = await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.2 });
    expect(p).toMatchObject({ autopilot: true, stopLossFraction: 0.2 });
  });

  test('turns off when the workspace goes live, so real money needs a fresh yes', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.updatePolicy('u', { autopilot: true });
    await engine.deposit('u', 50_000, 'pi_first', { live: true });
    const s = engine.snapshot('u');
    expect(s.treasury.mode).toBe('live');
    expect(s.policy.autopilot).toBe(false);
    expect(s.messages.at(-1)?.text).toMatch(/turned YOLO mode off/);
  });

  test('the stop loss cannot be switched off', async () => {
    const { engine } = make();
    await expect(engine.updatePolicy('u', { stopLossFraction: 0 })).rejects.toMatchObject({ code: 'invalid' });
  });

  test('executes a live move above the auto-approve limit at once, and marks it as a YOLO decision', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.deposit('u', 100_000, 'pi_live', { live: true });
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u');
    const d = await propose(engine, 'u', id, 8_000, 1_000);
    expect(d.status).toBe('executed');
    const s = engine.snapshot('u');
    expect(s.treasury.mode).toBe('live');
    expect(s.decisions.find((x) => x.id === d.id)).toMatchObject({ autopilot: true, requiresApproval: false });
    expect(s.treasury.deployedCents).toBe(8_000);
    expectReconciled(s);
  });

  test('with YOLO mode off, the same live move waits for the user', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.deposit('u', 100_000, 'pi_live', { live: true });
    const id = await withStrategy(engine, 'u');
    expect((await propose(engine, 'u', id, 8_000, 1_000)).status).toBe('awaiting_approval');
  });

  test('the stop loss sells every strategy back to cash, turns YOLO mode off, and reports it', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.01, dailyLossLimitCents: 100_000 });
    const id = await withStrategy(engine, 'u', { probabilityOfSuccess: 0, maxLossCents: 8_000 });
    expect((await propose(engine, 'u', id, 10_000, 1_000)).status).toBe('executed');
    let ticks = 0;
    for (; ticks < 3_000 && engine.snapshot('u').policy.autopilot; ticks++) {
      advance(60_000);
      await engine.tick('u');
    }
    const s = engine.snapshot('u');
    expect(s.policy.autopilot).toBe(false);
    expect(s.treasury.drawdownCents).toBeGreaterThanOrEqual(1_000);
    expect(s.treasury.deployedCents).toBe(0);
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'paused', allocatedCents: 0 });
    expect(s.decisions[0]).toMatchObject({ kind: 'rebalance', status: 'executed', autopilot: true });
    expect(s.decisions[0].title).toMatch(/Stop loss hit/);
    expect(s.messages.at(-1)?.text).toMatch(/Stop loss hit/);
    expectReconciled(s, new Date(T0 + ticks * 60_000));
    const again = await withStrategy(engine, 'u');
    expect((await propose(engine, 'u', again, 6_000, 500)).status).toBe('awaiting_approval');
  });

  test('a workspace stored before YOLO mode existed loads with it off', async () => {
    const store = new MemoryStore();
    const s = await make(new ScriptedRuntime({ speed: 0 }), store).engine.workspace('u');
    const legacy = { ...s, policy: { ...s.policy } };
    Reflect.deleteProperty(legacy.policy, 'autopilot');
    Reflect.deleteProperty(legacy.policy, 'stopLossFraction');
    await store.create(legacy);
    const loaded = await make(new ScriptedRuntime({ speed: 0 }), store).engine.workspace('u');
    expect(loaded.policy).toMatchObject({ autopilot: false, stopLossFraction: 0.15 });
  });
});
