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
import { deriveTreasury, holdsOf } from '../treasury.ts';
import type { ChainTx, Deposit, WorkspaceSnapshot } from '../types.ts';
import type { AgentRuntime, Turn, TurnContext, VenueGateway } from './contract.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { ScriptedRuntime } from './scripted-runtime.ts';
import { SimulatedGateway } from './simulated-gateway.ts';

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

function make(
  runtime: AgentRuntime = new ScriptedRuntime({ speed: 0 }),
  store = new MemoryStore(),
  gateway?: VenueGateway,
): { engine: Engine; store: MemoryStore; advance(ms: number): void } {
  let t = T0;
  const engine = new Engine({ store, runtime, clock: () => new Date(t), incomeFlashMs: 0, seed: 3, gateway });
  return { engine, store, advance: (ms) => (t += ms) };
}

/**
 * The money invariants: the treasury is the fold of the ledger (less what is held), deployed is
 * what strategies hold, and the parts add up to the total.
 */
function expectReconciled(s: WorkspaceSnapshot, now = new Date(T0)): void {
  const fold = deriveTreasury(s.ledger, s.policy, s.treasury.mode, now, holdsOf(s));
  expect(s.treasury.totalCents).toBe(fold.totalCents);
  expect(s.treasury.deployedCents).toBe(fold.deployedCents);
  expect(s.treasury.availableCents).toBe(fold.availableCents);
  expect(s.treasury.netPnlCents).toBe(fold.netPnlCents);
  expect(s.treasury.deployedCents).toBe(s.strategies.reduce((a, x) => a + x.allocatedCents, 0));
  expect(s.treasury.heldCents).toBe(fold.heldCents);
  expect(s.treasury.availableCents + s.treasury.deployedCents + s.treasury.protectedCents + (s.treasury.heldCents ?? 0)).toBe(s.treasury.totalCents);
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

describe('the paper market on venues', () => {
  test('digital-dollar savings accrues 4–6% a year by elapsed time and never loses', async () => {
    const { engine, advance } = make();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u', { name: 'Savings test', venue: 'usdc-yield', expectedReturnCents: 300, maxLossCents: 60, probabilityOfSuccess: 0.97 });
    const d = await propose(engine, 'u', id, 15_000, 60);
    await engine.approve('u', d.id);
    for (let i = 0; i < 30 * 24; i++) {
      advance(3_600_000);
      await engine.tick('u');
    }
    const s = engine.snapshot('u');
    const mine = s.ledger.filter((e) => e.strategyId === id && e.kind !== 'allocation');
    const interest = mine.reduce((a, e) => a + e.amountCents, 0);
    expect(mine.every((e) => e.kind === 'income' && e.amountCents > 0)).toBe(true);
    expect(interest).toBeGreaterThanOrEqual(Math.floor((15_000 * 0.04 * 30) / 365) - 1);
    expect(interest).toBeLessThanOrEqual(Math.ceil((15_000 * 0.06 * 30) / 365));
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'active', allocatedCents: 15_000 });
    expectReconciled(s, new Date(T0 + 30 * 24 * 3_600_000));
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
    const { engine } = make(undefined, undefined, new SimulatedGateway({ clock: () => new Date(T0) }));
    await engine.setPlan('u', 'pro', 'active');
    await engine.deposit('u', 50_000, 'cs_1', { live: true });
    const id = await withStrategy(engine, 'u', { venue: 'usdc-yield' });
    const d = await propose(engine, 'u', id, 1_000, 500);
    expect(d.status).toBe('awaiting_approval');
    expect((await engine.approve('u', d.id)).status).toBe('executing');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.decisions.find((x) => x.id === d.id)?.status).toBe('executed');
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
    const { engine } = make(undefined, undefined, new SimulatedGateway({ clock: () => new Date(T0) }));
    await engine.workspace('u');
    await engine.setPlan('u', 'pro', 'active');
    await engine.deposit('u', 100_000, 'pi_live', { live: true });
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
    const d = await propose(engine, 'u', id, 8_000, 1_000);
    await engine.idle('u');
    expect(engine.snapshot('u').decisions.find((x) => x.id === d.id)?.status).toBe('executed');
    const s = engine.snapshot('u');
    expect(s.treasury.mode).toBe('live');
    expect(s.decisions.find((x) => x.id === d.id)).toMatchObject({ autopilot: true, requiresApproval: false });
    expect(s.treasury.deployedCents).toBe(8_000);
    expectReconciled(s);
  });

  test('with YOLO mode off, the same live move waits for the user', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.setPlan('u', 'pro', 'active');
    await engine.deposit('u', 100_000, 'pi_live', { live: true });
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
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

// Crypto rails and venues ---------------------------------------------------------------------

const TX: ChainTx = { chain: 'base', hash: '0xfeed', url: 'https://basescan.org/tx/0xfeed' };
const ADDRESS = `0x${'ab'.repeat(20)}`;

/** An engine on a live-capable deployment: a simulated gateway on the engine's own clock. */
function makeLive(gatewayOpts: { feeBps?: number } = {}): { engine: Engine; gateway: SimulatedGateway; advance(ms: number): void } {
  let t = T0;
  const gateway = new SimulatedGateway({ clock: () => new Date(t), ...gatewayOpts });
  const engine = new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0 }), clock: () => new Date(t), incomeFlashMs: 0, seed: 3, gateway });
  return { engine, gateway, advance: (ms) => (t += ms) };
}

/** A deposit report as the provider sends it. */
function report(ref: string, status: Deposit['status'], creditedCents?: number): Deposit {
  return { id: `dep-${ref}`, at: new Date(T0).toISOString(), asset: 'BTC', method: 'invoice', status, requestedCents: creditedCents, creditedCents, ref, ...(status === 'credited' ? { tx: TX } : {}) };
}

/** Takes a workspace live with a credited deposit, on a plan that runs real money unless told otherwise. */
async function fund(engine: Engine, cents = 100_000, ref = 'np_1', plan: 'free' | 'pro' = 'pro'): Promise<void> {
  await engine.workspace('u');
  if (plan !== 'free') await engine.setPlan('u', plan, 'active');
  await engine.trackDeposit('u', report(ref, 'credited', cents));
}

/** Proposes and, where it waits for the user, approves an allocation; then waits for its fill. */
async function enter(engine: Engine, strategyId: string, amountCents: number, maxLossCents = 1_000): Promise<string> {
  const d = await propose(engine, 'u', strategyId, amountCents, maxLossCents);
  if (d.status === 'awaiting_approval') await engine.approve('u', d.id);
  await engine.idle('u');
  return d.id;
}

function statusOf(engine: Engine, decisionId: string): string | undefined {
  return engine.snapshot('u').decisions.find((x) => x.id === decisionId)?.status;
}

describe('deposits', () => {
  test('a deposit is tracked through its progress and credited once per reference, which takes the workspace live', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    await engine.trackDeposit('u', report('np_9', 'awaiting_payment'));
    await engine.trackDeposit('u', report('np_9', 'confirming'));
    let s = engine.snapshot('u');
    expect(s.treasury.mode).toBe('paper');
    expect(s.deposits).toHaveLength(1);
    expect(s.deposits?.[0]).toMatchObject({ id: 'dep-np_9', status: 'confirming' });

    await engine.trackDeposit('u', report('np_9', 'credited', 25_000));
    await engine.trackDeposit('u', report('np_9', 'credited', 25_000));
    await engine.trackDeposit('u', report('np_9', 'confirming'));
    s = engine.snapshot('u');
    expect(s.treasury).toMatchObject({ mode: 'live', totalCents: 25_000, contributedCents: 25_000 });
    expect(s.deposits).toHaveLength(1);
    expect(s.deposits?.[0].status).toBe('credited');
    const credits = s.ledger.filter((e) => e.kind === 'deposit' && e.mode === 'live');
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({ id: 'dep_np_9', amountCents: 25_000, verified: true, tx: TX });
    expect(credits[0].description).toMatch(/BTC, settled as USDC/);
    expectReconciled(s);
  });

  test('a stale report never moves a deposit back', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    await engine.trackDeposit('u', report('np_2', 'converting'));
    const back = await engine.trackDeposit('u', report('np_2', 'awaiting_payment'));
    expect(back.status).toBe('converting');
  });

  test('a credited report must say what settled', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    await expect(engine.trackDeposit('u', report('np_3', 'credited'))).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.trackDeposit('u', report('np_4', 'credited', 10.5))).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.trackDeposit('u', { ...report('np_5', 'confirming'), ref: '' })).rejects.toMatchObject({ code: 'invalid' });
    expect(engine.snapshot('u').treasury.mode).toBe('paper');
  });

  test('the wallet is recorded once and never replaced', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    const wallet = { chain: 'base' as const, address: ADDRESS, custody: 'Test custody', createdAt: new Date(T0).toISOString() };
    await engine.setWallet('u', wallet);
    await engine.setWallet('u', wallet);
    expect(engine.snapshot('u').wallet).toEqual(wallet);
    await expect(engine.setWallet('u', { ...wallet, address: `0x${'cd'.repeat(20)}` })).rejects.toMatchObject({ code: 'conflict' });
    await expect(engine.setWallet('v', { ...wallet, address: 'not-an-address' })).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('withdrawals', () => {
  test('are refused on paper, above the cash outside strategies, to a bad address, and on another chain', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    const req = { amountCents: 1_000, address: ADDRESS, chain: 'base' as const };
    await expect(engine.requestWithdrawal('u', req)).rejects.toMatchObject({ code: 'invalid' });
    await engine.trackDeposit('u', report('np_1', 'credited', 10_000));
    await expect(engine.requestWithdrawal('u', { ...req, amountCents: 10_001 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.requestWithdrawal('u', { ...req, amountCents: 0 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.requestWithdrawal('u', { ...req, address: '0x123' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.requestWithdrawal('u', { ...req, chain: 'base-sepolia' })).rejects.toMatchObject({ code: 'invalid' });
    expect(engine.snapshot('u').withdrawals ?? []).toHaveLength(0);
  });

  test('a pending withdrawal holds its amount, allows no second one, and is written once when sent', async () => {
    const { engine } = makeLive();
    await fund(engine, 10_000);
    const w = await engine.requestWithdrawal('u', { amountCents: 7_000, address: ADDRESS, chain: 'base' });
    expect(w.status).toBe('pending');
    let s = engine.snapshot('u');
    expect(s.treasury).toMatchObject({ totalCents: 10_000, heldCents: 7_000, availableCents: 1_800, protectedCents: 1_200 });
    expectReconciled(s);
    await expect(engine.requestWithdrawal('u', { amountCents: 100, address: ADDRESS, chain: 'base' })).rejects.toMatchObject({ code: 'invalid' });

    await engine.settleWithdrawal('u', w.id, { status: 'sending' });
    expect(engine.snapshot('u').treasury.heldCents).toBe(7_000);
    await engine.settleWithdrawal('u', w.id, { status: 'sent', tx: TX });
    await engine.settleWithdrawal('u', w.id, { status: 'sent', tx: TX });
    s = engine.snapshot('u');
    const out = s.ledger.filter((e) => e.kind === 'withdrawal' && e.mode === 'live');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ amountCents: -7_000, verified: true, tx: TX });
    expect(s.withdrawals?.[0]).toMatchObject({ status: 'sent', tx: TX });
    expect(s.treasury).toMatchObject({ totalCents: 3_000, contributedCents: 3_000, netPnlCents: 0 });
    expect(s.treasury.heldCents).toBeUndefined();
    expectReconciled(s);
    await expect(engine.settleWithdrawal('u', w.id, { status: 'failed', error: 'late' })).rejects.toMatchObject({ code: 'conflict' });
  });

  test('a failed withdrawal releases its hold and writes nothing', async () => {
    const { engine } = makeLive();
    await fund(engine, 10_000);
    const w = await engine.requestWithdrawal('u', { amountCents: 4_000, address: ADDRESS, chain: 'base' });
    const failed = await engine.settleWithdrawal('u', w.id, { status: 'failed', error: 'address rejected by custody' });
    expect(failed).toMatchObject({ status: 'failed', error: 'address rejected by custody' });
    const s = engine.snapshot('u');
    expect(s.treasury).toMatchObject({ totalCents: 10_000, availableCents: 6_000 });
    expect(s.treasury.heldCents).toBeUndefined();
    expect(s.ledger.some((e) => e.kind === 'withdrawal' && e.mode === 'live')).toBe(false);
    await expect(engine.settleWithdrawal('u', 'wd_nope', { status: 'sending' })).rejects.toMatchObject({ code: 'not_found' });
    expect((await engine.requestWithdrawal('u', { amountCents: 4_000, address: ADDRESS, chain: 'base' })).status).toBe('pending');
  });

  test('cannot take cash a strategy holds or an entry still filling has spoken for', async () => {
    const { engine, gateway } = makeLive();
    await fund(engine, 100_000);
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
    gateway.hold();
    const d = await propose(engine, 'u', id, 15_000, 1_000);
    expect(d.status).toBe('executing');
    const outside = engine.snapshot('u').treasury.totalCents - 15_000;
    await expect(engine.requestWithdrawal('u', { amountCents: outside + 1, address: ADDRESS, chain: 'base' })).rejects.toMatchObject({ code: 'invalid' });
    gateway.release();
    await engine.idle('u');
    await expect(engine.requestWithdrawal('u', { amountCents: outside + 1, address: ADDRESS, chain: 'base' })).rejects.toMatchObject({ code: 'invalid' });
    expect((await engine.requestWithdrawal('u', { amountCents: outside, address: ADDRESS, chain: 'base' })).status).toBe('pending');
    expectReconciled(engine.snapshot('u'));
  });
});

describe('paying a plan from the balance', () => {
  test('writes one verified fee and activates the plan', async () => {
    const { engine } = makeLive();
    await fund(engine, 10_000, 'np_1', 'free');
    const renewsAt = new Date(T0 + 30 * 86_400_000).toISOString();
    await engine.payPlanFromBalance('u', 'pro', renewsAt);
    await engine.payPlanFromBalance('u', 'pro', renewsAt);
    const s = engine.snapshot('u');
    const paid = s.ledger.filter((e) => e.kind === 'fee');
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ amountCents: -2_900, verified: true, mode: 'live' });
    expect(s.subscription).toMatchObject({ planId: 'pro', status: 'active', renewsAt });
    expect(s.profile.planId).toBe('pro');
    expect(s.treasury.totalCents).toBe(7_100);
    expectReconciled(s);
  });

  test('is refused when the cash outside strategies does not cover it, on paper, and for the free plan', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    const renewsAt = new Date(T0 + 30 * 86_400_000).toISOString();
    await expect(engine.payPlanFromBalance('u', 'pro', renewsAt)).rejects.toMatchObject({ code: 'invalid' });
    await engine.trackDeposit('u', report('np_small', 'credited', 2_000));
    await expect(engine.payPlanFromBalance('u', 'pro', renewsAt)).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.payPlanFromBalance('u', 'free', renewsAt)).rejects.toMatchObject({ code: 'invalid' });
    await expect(engine.payPlanFromBalance('u', 'pro', new Date(T0 - 1).toISOString())).rejects.toMatchObject({ code: 'invalid' });
    const s = engine.snapshot('u');
    expect(s.ledger.some((e) => e.kind === 'fee')).toBe(false);
    expect(s.subscription.planId).toBe('free');
  });
});

describe('live execution through venues', () => {
  test('an approved allocation executes through its venue and is written from the fill, with its transaction', async () => {
    const { engine, gateway } = makeLive({ feeBps: 30 });
    await fund(engine);
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
    const d = await propose(engine, 'u', id, 10_000, 1_000);
    expect(d.status).toBe('awaiting_approval');
    gateway.hold();
    expect((await engine.approve('u', d.id)).status).toBe('executing');
    let s = engine.snapshot('u');
    expect(s.treasury.heldCents).toBe(10_000);
    expect(s.ledger.some((e) => e.kind === 'allocation' && e.mode === 'live')).toBe(false);
    expectReconciled(s);
    gateway.release();
    await engine.idle('u');
    s = engine.snapshot('u');
    expect(statusOf(engine, d.id)).toBe('executed');
    const entry = s.ledger.find((e) => e.kind === 'allocation' && e.decisionId === d.id);
    expect(entry).toMatchObject({ amountCents: 9_970, verified: true, mode: 'live' });
    expect(entry?.tx?.chain).toBe('base-sepolia');
    expect(entry?.tx?.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(entry?.tx?.url).toBe(`https://sepolia.basescan.org/tx/${entry?.tx?.hash ?? ''}`);
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'active', allocatedCents: 9_970 });
    expect(s.decisions.find((x) => x.id === d.id)?.checks.find((c) => c.name === 'Fill')?.passed).toBe(true);
    expect(gateway.valueOf('u', id)).toBe(9_970);
    expectReconciled(s);
  });

  test("a venue's refusal blocks the decision with its reason and releases the hold", async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    const id = await withStrategy(engine, 'u', { venue: 'swap-btc' });
    const d = await propose(engine, 'u', id, 10_000, 1_000);
    gateway.failNext('enter', 'the pool is paused');
    await engine.approve('u', d.id);
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(statusOf(engine, d.id)).toBe('blocked');
    expect(s.decisions.find((x) => x.id === d.id)?.checks.filter((c) => c.name === 'Venue').at(-1)).toMatchObject({ passed: false, detail: expect.stringMatching(/pool is paused/) });
    expect(s.strategies.find((x) => x.id === id)?.status).toBe('simulating');
    expect(s.ledger.some((e) => e.kind === 'allocation' && e.mode === 'live')).toBe(false);
    expect(s.treasury).toMatchObject({ deployedCents: 0 });
    expect(s.treasury.availableCents + s.treasury.protectedCents).toBe(s.treasury.totalCents);
    expect(s.treasury.heldCents).toBeUndefined();
    expectReconciled(s);
  });

  test('a live strategy without a venue never executes, and none can be registered', async () => {
    const { engine } = makeLive();
    await engine.workspace('u');
    const id = await withStrategy(engine, 'u');
    await fund(engine);
    expect(engine.snapshot('u').strategies.find((x) => x.id === id)?.venue).toBeUndefined();
    await engine.updatePolicy('u', { autopilot: true });
    const d = await propose(engine, 'u', id, 1_000, 500);
    expect(d.status).toBe('blocked');
    const s = engine.snapshot('u');
    expect(s.decisions.find((x) => x.id === d.id)?.checks.find((c) => c.name === 'Venue')).toMatchObject({ passed: false, detail: expect.stringMatching(/names none/) });
    expect(s.treasury.deployedCents).toBe(0);
    let refused = false;
    await engine.runTurn(
      'u',
      'event',
      'register',
      new FnRuntime(async (ctx) => {
        const r = await ctx.call('register_opportunity', { name: 'Off-venue idea', category: 'services', hypothesis: 'It pays.', expectedReturnCents: 100, maxLossCents: 50, probabilityOfSuccess: 0.6 });
        refused = r.isError === true;
      }),
    );
    expect(refused).toBe(true);
  });

  test('without a gateway, real money cannot move even through a venue', async () => {
    const { engine } = make();
    await engine.workspace('u');
    await engine.setPlan('u', 'pro', 'active');
    await engine.trackDeposit('u', report('np_1', 'credited', 100_000));
    const id = await withStrategy(engine, 'u', { venue: 'usdc-yield' });
    const d = await propose(engine, 'u', id, 1_000, 100);
    const done = await engine.approve('u', d.id);
    expect(done.status).toBe('blocked');
    expect(done.checks.find((c) => !c.passed)?.detail).toMatch(/no venue runs/);
    expect(engine.snapshot('u').treasury.deployedCents).toBe(0);
  });

  test('concurrent decisions cannot spend what an executing one holds', async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true });
    const eth = await withStrategy(engine, 'u', { name: 'Ether test', venue: 'swap-eth' });
    const btc = await withStrategy(engine, 'u', { name: 'Bitcoin test', venue: 'swap-btc' });
    const cash = await withStrategy(engine, 'u', { name: 'Savings test', venue: 'usdc-yield' });
    gateway.hold();
    expect((await propose(engine, 'u', eth, 19_000, 1_000)).status).toBe('executing');
    expect((await propose(engine, 'u', btc, 19_000, 1_000)).status).toBe('executing');
    const mid = engine.snapshot('u').treasury;
    expect(mid.heldCents).toBe(38_000);
    expect(mid.availableCents).toBeLessThan(22_000);
    expect(mid.protectedCents).toBe(Math.round(mid.totalCents * 0.4));
    const extra = await propose(engine, 'u', eth, 1_500, 500);
    expect(extra.status).toBe('blocked');
    expect(engine.snapshot('u').decisions.find((x) => x.id === extra.id)?.checks.find((c) => c.name === 'Concentration')?.passed).toBe(false);
    expect((await propose(engine, 'u', cash, 19_000, 100)).status).toBe('executing');
    const left = engine.snapshot('u').treasury.availableCents;
    expect(left).toBeLessThan(3_000);
    const over = await propose(engine, 'u', cash, left + 100, 100);
    expect(engine.snapshot('u').decisions.find((x) => x.id === over.id)?.checks.find((c) => c.name === 'Available capital')?.passed).toBe(false);
    gateway.release();
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.treasury.deployedCents).toBe(57_000);
    expect(s.treasury.availableCents).toBeLessThanOrEqual(left);
    expect(s.treasury.heldCents).toBeUndefined();
    expectReconciled(s);
  });

  test("marks write the change in each position's value as verified income or loss, and deployed follows the value", async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
    await enter(engine, id, 10_000);
    const base = engine.snapshot('u').treasury;
    gateway.setValue('u', id, 10_750);
    await engine.tick('u');
    let s = engine.snapshot('u');
    expect(s.ledger.find((e) => e.kind === 'income' && e.strategyId === id)).toMatchObject({ amountCents: 750, verified: true, mode: 'live' });
    expect(s.strategies.find((x) => x.id === id)?.allocatedCents).toBe(10_750);
    expect(s.treasury).toMatchObject({ totalCents: base.totalCents + 750, deployedCents: 10_750, netPnlCents: base.netPnlCents + 750, availableCents: base.availableCents - 300 });
    expectReconciled(s);
    await engine.tick('u');
    expect(engine.snapshot('u').ledger.filter((e) => e.kind === 'income')).toHaveLength(1);
    gateway.setValue('u', id, 10_200);
    await engine.tick('u');
    s = engine.snapshot('u');
    expect(s.ledger.find((e) => e.kind === 'loss' && e.strategyId === id)).toMatchObject({ amountCents: -550, verified: true });
    expect(s.treasury).toMatchObject({ totalCents: base.totalCents + 200, deployedCents: 10_200, netPnlCents: base.netPnlCents + 200 });
    expectReconciled(s);
  });

  test('the stop loss sells live positions through their venues, written from the fills', async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.01 });
    const id = await withStrategy(engine, 'u', { venue: 'swap-eth' });
    await enter(engine, id, 10_000);
    const base = engine.snapshot('u').treasury;
    gateway.setValue('u', id, 8_500);
    await engine.tick('u');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.policy.autopilot).toBe(false);
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'paused', allocatedCents: 0 });
    const sale = s.ledger.find((e) => e.kind === 'release' && e.strategyId === id);
    expect(sale).toMatchObject({ amountCents: 8_500, verified: true, mode: 'live' });
    expect(sale?.tx?.hash).toMatch(/^0x/);
    expect(gateway.valueOf('u', id)).toBe(0);
    expect(s.treasury).toMatchObject({ totalCents: base.totalCents - 1_500, deployedCents: 0, netPnlCents: base.netPnlCents - 1_500 });
    expect(s.messages.at(-1)?.text).toMatch(/back to USDC/);
    expectReconciled(s);
  });

  test('a sale the venue refuses stays open and is retried on the next tick', async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.01 });
    const id = await withStrategy(engine, 'u', { venue: 'swap-btc' });
    await enter(engine, id, 10_000);
    gateway.setValue('u', id, 8_500);
    gateway.failNext('exit', 'router timeout');
    await engine.tick('u');
    await engine.idle('u');
    let s = engine.snapshot('u');
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'paused', allocatedCents: 8_500 });
    expect(s.treasury.deployedCents).toBe(8_500);
    expectReconciled(s);
    await engine.tick('u');
    await engine.idle('u');
    s = engine.snapshot('u');
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'paused', allocatedCents: 0 });
    expect(s.treasury.deployedCents).toBe(0);
    expect(s.ledger.find((e) => e.kind === 'release' && e.strategyId === id)?.amountCents).toBe(8_500);
    expectReconciled(s);
  });

  test('a stop loss reached while an entry is filling sells it as soon as it fills', async () => {
    const { engine, gateway } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.01 });
    const eth = await withStrategy(engine, 'u', { name: 'Ether test', venue: 'swap-eth' });
    const btc = await withStrategy(engine, 'u', { name: 'Bitcoin test', venue: 'swap-btc' });
    await enter(engine, eth, 10_000);
    gateway.setValue('u', eth, 8_500);
    gateway.hold();
    expect((await propose(engine, 'u', btc, 5_000, 500)).status).toBe('executing');
    gateway.release();
    await engine.tick('u');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.policy.autopilot).toBe(false);
    for (const x of s.strategies.filter((y) => y.venue)) expect(x).toMatchObject({ status: 'paused', allocatedCents: 0 });
    expect(gateway.valueOf('u', btc)).toBe(0);
    expect(s.treasury.deployedCents).toBe(0);
    expectReconciled(s);
  });

  test('retiring a live strategy sells it through its venue before the decision is executed', async () => {
    const { engine } = makeLive();
    await fund(engine);
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'usdc-yield' });
    await enter(engine, id, 10_000, 100);
    await engine.runTurn(
      'u',
      'event',
      'retire',
      new FnRuntime(async (ctx) => {
        await ctx.call('request_approval', { kind: 'retire', title: 'Retire savings test', rationale: 'Testing retirement.', strategyId: id });
      }),
    );
    const d = engine.snapshot('u').decisions.find((x) => x.kind === 'retire');
    expect(d?.status).toBe('awaiting_approval');
    expect((await engine.approve('u', d?.id ?? '')).status).toBe('executing');
    await engine.idle('u');
    const s = engine.snapshot('u');
    expect(s.decisions.find((x) => x.id === d?.id)?.status).toBe('executed');
    expect(s.strategies.find((x) => x.id === id)).toMatchObject({ status: 'retired', allocatedCents: 0 });
    expect(s.ledger.find((e) => e.kind === 'release' && e.strategyId === id)?.tx).toBeDefined();
    expectReconciled(s);
  });
});

describe('fees', () => {
  test('a plan paid from the balance lowers the total but never the result, the drawdown, or the stop loss', async () => {
    const { engine } = makeLive();
    await fund(engine, 10_000, 'np_1', 'free');
    await engine.updatePolicy('u', { autopilot: true, stopLossFraction: 0.01, dailyLossLimitCents: 100 });
    const before = engine.snapshot('u').treasury;
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 30 * 86_400_000).toISOString());
    await engine.tick('u');
    const s = engine.snapshot('u');
    expect(s.treasury).toMatchObject({
      totalCents: before.totalCents - 2_900,
      netPnlCents: before.netPnlCents,
      todayPnlCents: before.todayPnlCents,
      drawdownCents: before.drawdownCents,
      feesPaidCents: 2_900,
    });
    expect(s.policy.autopilot).toBe(true);
    expectReconciled(s);
  });
});

describe('the plan gate', () => {
  test('a live treasury on a paper-only plan takes deposits but moves nothing, YOLO mode or not', async () => {
    const { engine } = makeLive();
    await fund(engine, 100_000, 'np_1', 'free');
    expect(engine.snapshot('u').treasury).toMatchObject({ mode: 'live', totalCents: 100_000 });
    expect(engine.snapshot('u').messages.at(-1)?.text).toMatch(/Starter runs paper money only; choose Pro or Max/);
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'usdc-yield' });
    const d = await propose(engine, 'u', id, 1_000, 100);
    expect(d.status).toBe('blocked');
    expect(engine.snapshot('u').decisions.find((x) => x.id === d.id)?.checks.find((c) => c.name === 'Plan')?.passed).toBe(false);
    await engine.trackDeposit('u', report('np_2', 'credited', 5_000));
    expect(engine.snapshot('u').treasury.totalCents).toBe(105_000 - 3 * 2);
  });

  test('paying for a live plan from the balance opens real money', async () => {
    const { engine } = makeLive();
    await fund(engine, 100_000, 'np_1', 'free');
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 30 * 86_400_000).toISOString());
    await engine.updatePolicy('u', { autopilot: true });
    const id = await withStrategy(engine, 'u', { venue: 'usdc-yield' });
    const decision = await enter(engine, id, 1_000, 100);
    expect(statusOf(engine, decision)).toBe('executed');
  });

  test('the scripted agent says once, plainly, that the plan runs paper money only, and proposes nothing', async () => {
    let t = T0;
    const engine = new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0 }), clock: () => new Date((t += 1000)), incomeFlashMs: 0, gateway: new SimulatedGateway() });
    await engine.workspace('u');
    await engine.trackDeposit('u', report('np_1', 'credited', 100_000));
    await engine.wake('u', 'schedule', 'wake');
    await engine.wake('u', 'schedule', 'wake');
    const s = engine.snapshot('u');
    const said = s.messages.filter((m) => m.role === 'agent' && m.text.includes('Starter runs paper money only'));
    expect(said).toHaveLength(1);
    expect(s.decisions.some((d) => d.kind === 'allocate')).toBe(false);
    expect(s.messages.at(-1)?.text).toMatch(/stays in cash/);
  });
});

describe('plan expiry', () => {
  test('a month paid from the balance ends at renewsAt with no charge, back to the free plan', async () => {
    const { engine, advance } = makeLive();
    await fund(engine, 10_000, 'np_1', 'free');
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 30 * 86_400_000).toISOString());
    advance(29 * 86_400_000);
    await engine.tick('u');
    expect(engine.snapshot('u').subscription.planId).toBe('pro');
    advance(2 * 86_400_000);
    await engine.tick('u');
    const s = engine.snapshot('u');
    expect(s.subscription).toMatchObject({ planId: 'free', status: 'canceled' });
    expect(s.subscription.renewsAt).toBeUndefined();
    expect(s.ledger.filter((e) => e.kind === 'fee')).toHaveLength(1);
    expect(s.messages.at(-1)?.text).toMatch(/Pro month ended/);
    await engine.tick('u');
    expect(engine.snapshot('u').messages.filter((m) => /month ended/.test(m.text))).toHaveLength(1);
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 61 * 86_400_000).toISOString());
    expect(engine.snapshot('u').subscription).toMatchObject({ planId: 'pro', status: 'active' });
  });

  test('a renewed month keeps the plan, and a month paid elsewhere is never ended here', async () => {
    const { engine, advance } = makeLive();
    await fund(engine, 10_000, 'np_1', 'free');
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 30 * 86_400_000).toISOString());
    await engine.payPlanFromBalance('u', 'pro', new Date(T0 + 60 * 86_400_000).toISOString());
    advance(31 * 86_400_000);
    await engine.tick('u');
    expect(engine.snapshot('u').subscription.planId).toBe('pro');
    await engine.setPlan('u', 'max', 'active', new Date(T0).toISOString());
    await engine.tick('u');
    expect(engine.snapshot('u').subscription.planId).toBe('max');
  });
});

describe('restart reconciliation', () => {
  /** Two engines over one store: the one that stopped, and the one that took over. */
  function restart(): { store: MemoryStore; first: Engine; held: SimulatedGateway; second(): Engine; chain: SimulatedGateway } {
    const store = new MemoryStore();
    const clock = (): Date => new Date(T0);
    const held = new SimulatedGateway({ clock });
    const chain = new SimulatedGateway({ clock, seed: 2 });
    const first = new Engine({ store, runtime: new ScriptedRuntime({ speed: 0 }), clock, incomeFlashMs: 0, gateway: held });
    return { store, first, held, chain, second: () => new Engine({ store, runtime: new ScriptedRuntime({ speed: 0 }), clock, incomeFlashMs: 0, gateway: chain }) };
  }

  test('an entry the engine stopped waiting for is listed, held, unmarked, and settled from what the venue reports', async () => {
    const { first, held, second, chain } = restart();
    await fund(first);
    const id = await withStrategy(first, 'u', { venue: 'swap-eth' });
    const d = await propose(first, 'u', id, 10_000, 1_000);
    held.hold();
    await first.approve('u', d.id);
    await expect(first.executingDecisions('u')).resolves.toEqual([]);
    await expect(first.settleEntry('u', d.id, { error: 'x' })).rejects.toMatchObject({ code: 'conflict' });

    const engine = second();
    const stranded = await engine.executingDecisions('u');
    expect(stranded.map((x) => x.id)).toEqual([d.id]);
    expect(engine.snapshot('u').treasury.heldCents).toBe(10_000);
    const fill = await chain.enter({ userId: 'u', strategyId: id, venue: 'swap-eth', amountCents: 10_000, decisionId: d.id });
    chain.setValue('u', id, 10_400);
    await engine.tick('u');
    expect(engine.snapshot('u').ledger.some((e) => e.kind === 'income')).toBe(false);

    await expect(engine.settleEntry('u', d.id, { fill: { ...fill, amountCents: 10.5 } })).rejects.toMatchObject({ code: 'invalid' });
    const done = await engine.settleEntry('u', d.id, { fill });
    expect(done.status).toBe('executed');
    const s = engine.snapshot('u');
    expect(s.ledger.find((e) => e.kind === 'allocation' && e.decisionId === d.id)).toMatchObject({ amountCents: 10_000, tx: fill.tx, mode: 'live' });
    expect(s.treasury.heldCents).toBeUndefined();
    await expect(engine.settleEntry('u', d.id, { fill })).rejects.toMatchObject({ code: 'conflict' });
    await engine.tick('u');
    expect(engine.snapshot('u').ledger.find((e) => e.kind === 'income')?.amountCents).toBe(400);
    expectReconciled(engine.snapshot('u'));
  });

  test('an entry the venue never made is settled blocked, releasing its hold', async () => {
    const { first, held, second } = restart();
    await fund(first);
    const id = await withStrategy(first, 'u', { venue: 'swap-btc' });
    const d = await propose(first, 'u', id, 10_000, 1_000);
    held.hold();
    await first.approve('u', d.id);
    const engine = second();
    const done = await engine.settleEntry('u', d.id, { error: 'no transaction found for this decision' });
    expect(done.status).toBe('blocked');
    expect(done.checks.at(-1)?.detail).toMatch(/no transaction found/);
    const s = engine.snapshot('u');
    expect(s.treasury.heldCents).toBeUndefined();
    expect(s.strategies.find((x) => x.id === id)?.status).toBe('simulating');
    expectReconciled(s);
  });

  test('a sale the engine stopped waiting for is listed and settled once from its fill', async () => {
    const { first, held, second, chain } = restart();
    await fund(first);
    await first.updatePolicy('u', { autopilot: true, stopLossFraction: 0.5 });
    const id = await withStrategy(first, 'u', { venue: 'swap-eth' });
    await enter(first, id, 10_000);
    held.setValue('u', id, 8_500);
    await first.tick('u');
    held.hold();
    await first.updatePolicy('u', { stopLossFraction: 0.01 });
    const paused = first.snapshot('u').strategies.find((x) => x.id === id);
    expect(paused?.status).toBe('paused');
    expect(paused?.allocatedCents).toBe(8_500);
    await expect(first.pendingExits('u')).resolves.toEqual([]);

    const engine = second();
    expect((await engine.pendingExits('u')).map((x) => x.id)).toEqual([id]);
    const fill = { amountCents: 8_450, tx: { chain: 'base-sepolia' as const, hash: '0x01', url: 'https://sepolia.basescan.org/tx/0x01' }, at: new Date(T0).toISOString() };
    const st = await engine.settleExit('u', id, { fill });
    expect(st.allocatedCents).toBe(0);
    const s = engine.snapshot('u');
    expect(s.ledger.find((e) => e.kind === 'release' && e.strategyId === id)).toMatchObject({ amountCents: 8_450, tx: fill.tx });
    expect(s.ledger.find((e) => e.kind === 'loss' && e.description.includes('on the sale'))?.amountCents).toBe(-50);
    await expect(engine.settleExit('u', id, { fill })).rejects.toMatchObject({ code: 'conflict' });
    expect(chain.valueOf('u', id)).toBe(0);
    expectReconciled(s);
  });
});
