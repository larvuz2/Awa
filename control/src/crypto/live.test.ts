/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Real money end to end through the real engine: a deposit the watcher credits takes the workspace
 * live; the user pays Pro from the balance; the agent proposes capital for the savings vault; the user approves it over HTTP; the
 * gateway deposits it on the (fake) chain and the ledger is written from that fill and its
 * transaction; a tick marks the position from the chain; and the startup recovery settles calls
 * a restart cut off without sending anything twice.
 * @module
 */
import { afterEach, describe, expect, test } from 'vitest';
import { getAddress } from 'viem';
import { z } from 'zod';
import { Engine, MemoryStore, ROUTES, ScriptedRuntime, type AgentRuntime, type Decision, type EngineApi, type Fill, type LedgerEntry, type Strategy, type Turn, type TurnContext, type VenueGateway } from '@awa/core';
import type { ControlPlane } from '../app.ts';
import { testPlane } from '../testkit.ts';
import { centsToUsdc } from './chain.ts';
import { UnconfirmedError } from './custody.ts';
import { OnchainGateway } from './gateway.ts';
import { UserLocks } from './locks.ts';
import { MAX_REDRIVE_MS, recoverVenueCalls } from './recovery.ts';
import { FakeChain, FakeCustody, memoryJournal } from './testkit.ts';

let plane: ControlPlane | undefined;

afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

/** A runtime that registers a savings strategy on the vault and proposes $20 for it. */
class SavingsRuntime implements AgentRuntime {
  readonly name = 'savings';

  async run(_turn: Turn, ctx: TurnContext): Promise<{ costCents: number }> {
    const registered = await ctx.call('register_opportunity', {
      name: 'USDC savings',
      category: 'yield',
      venue: 'usdc-yield',
      hypothesis: 'The vault pays its lending rate.',
      expectedReturnCents: 10,
      maxLossCents: 100,
      probabilityOfSuccess: 0.95,
    });
    const strategyId = z.object({ strategy: z.object({ id: z.string() }) }).parse(registered.data).strategy.id;
    await ctx.call('propose_allocation', { strategyId, amountCents: 2_000, maxLossCents: 100, rationale: 'Idle cash earns the vault rate.' });
    return { costCents: 0 };
  }
}

describe('a live move through the savings vault', () => {
  test('is approved by the user, filled on-chain, written from the fill with its transaction, and marked from the chain', async () => {
    const fake = new FakeChain('base');
    const custody = new FakeCustody(fake);
    const p = await testPlane({ env: { AWA_CHAIN: 'base', AWA_USDC_VAULT: fake.vault }, custody, reader: fake, runtime: new SavingsRuntime() });
    plane = p;
    const wallet = z.object({ wallet: z.object({ address: z.string() }) }).parse(JSON.parse((await p.app.inject({ method: 'GET', url: ROUTES.wallet })).body));
    const address = getAddress(wallet.wallet.address);
    fake.receive(fake.usdc, address, centsToUsdc(20_000));
    await p.watcher?.pass();
    expect(p.engine.snapshot('local').treasury).toMatchObject({ mode: 'live', totalCents: 20_000 });
    expect((await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'pro' } })).statusCode).toBe(200);

    await p.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'Put idle cash to work.' } });
    await p.engine.idle('local');
    const decision = p.engine.snapshot('local').decisions.find((d) => d.kind === 'allocate');
    expect(decision?.status).toBe('awaiting_approval');
    expect(custody.sent).toHaveLength(0);

    const approved = await p.app.inject({ method: 'POST', url: ROUTES.approve(decision?.id ?? '') });
    expect(approved.statusCode).toBe(200);
    await p.engine.idle('local');
    const s = p.engine.snapshot('local');
    expect(s.decisions.find((d) => d.id === decision?.id)?.status).toBe('executed');
    const entry = s.ledger.find((e) => e.kind === 'allocation' && e.mode === 'live');
    expect(entry).toMatchObject({ amountCents: 2_000, verified: true, tx: { chain: 'base', url: expect.stringContaining('basescan.org/tx/') } });
    expect(fake.sharesOf(address)).toBe(centsToUsdc(2_000));
    expect(fake.balance(fake.usdc, address)).toBe(centsToUsdc(18_000));

    fake.sharePrice = { num: 1_010n, den: 1_000n };
    await p.engine.tick('local');
    const after = p.engine.snapshot('local');
    expect(after.ledger.some((e) => e.kind === 'income' && e.mode === 'live' && e.amountCents === 20 && e.verified)).toBe(true);
    expect(after.treasury.totalCents).toBe(17_120);
  });
});

/** An engine stand-in with cut-off calls, recording how each is settled; its workspace is a real live one. */
async function cutOff(decisions: Decision[], strategies: Strategy[], exits: Strategy[] = []) {
  const real = await new Engine({ store: new MemoryStore(), runtime: new ScriptedRuntime({ speed: 0 }) }).workspace('u1');
  const snapshot = { ...real, treasury: { ...real.treasury, mode: 'live' as const }, strategies };
  const settled: { id: string; outcome: { fill: Fill } | { error: string } }[] = [];
  const engine: Pick<EngineApi, 'workspace' | 'executingDecisions' | 'settleEntry' | 'pendingExits' | 'settleExit'> = {
    workspace: async () => snapshot,
    executingDecisions: async () => decisions,
    settleEntry: async (_u, id, outcome) => {
      settled.push({ id, outcome });
      return decisionOf(NOW.toISOString());
    },
    pendingExits: async () => exits,
    settleExit: async (_u, id, outcome) => {
      settled.push({ id, outcome });
      return strategyOf();
    },
  };
  return { engine, settled };
}

const NOW = new Date('2026-11-30T12:00:00.000Z');

function decisionOf(at: string): Decision {
  return { id: 'dec_1', at, kind: 'allocate', title: 'Savings', rationale: '', status: 'executing', strategyId: 'str_1', amountCents: 2_000, confidence: 0.9, checks: [], requiresApproval: true };
}

function strategyOf(): Strategy {
  return {
    id: 'str_1',
    name: 'Savings',
    category: 'yield',
    status: 'active',
    hypothesis: '',
    allocatedCents: 2_000,
    expectedReturnCents: 0,
    maxLossCents: 0,
    probabilityOfSuccess: 0.9,
    realizedRevenueCents: 0,
    realizedExpensesCents: 0,
    venue: 'usdc-yield',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

async function venues() {
  const fake = new FakeChain('base');
  const custody = new FakeCustody(fake);
  const strategies: Strategy[] = [];
  const ledger: LedgerEntry[] = [];
  const gateway = new OnchainGateway({ custody, reader: fake, chain: 'base', vault: fake.vault, locks: new UserLocks(), journal: memoryJournal(), workspace: async () => ({ strategies, ledger }) });
  const account = await custody.account('u1');
  fake.setBalance(fake.usdc, account, centsToUsdc(10_000));
  return { fake, custody, gateway, account, strategies, ledger };
}

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

describe('recovery after a restart', () => {
  test('an entry the chain already filled is settled from that operation, and nothing is sent twice', async () => {
    const { fake, gateway, account } = await venues();
    const d = decisionOf(NOW.toISOString());
    const first = await gateway.enter({ userId: 'u1', strategyId: 'str_1', venue: 'usdc-yield', amountCents: 2_000, decisionId: d.id });
    const { engine, settled } = await cutOff([d], [strategyOf()]);
    await recoverVenueCalls(engine, gateway, ['u1'], quiet, NOW);
    expect(settled).toEqual([{ id: 'dec_1', outcome: { fill: expect.objectContaining({ amountCents: 2_000, tx: first.tx }) } }]);
    expect(fake.sharesOf(account)).toBe(centsToUsdc(2_000));
    expect(fake.txCount).toBe(1);
  });

  test('an entry custody never received is sent now, under its decision', async () => {
    const { fake, gateway, account } = await venues();
    const { engine, settled } = await cutOff([decisionOf(NOW.toISOString())], [strategyOf()]);
    await recoverVenueCalls(engine, gateway, ['u1'], quiet, NOW);
    expect(settled[0]?.outcome).toMatchObject({ fill: { amountCents: 2_000 } });
    expect(fake.sharesOf(account)).toBe(centsToUsdc(2_000));
  });

  test('an entry too old to send again is blocked, which releases its hold, and nothing is sent', async () => {
    const { custody, gateway } = await venues();
    const { engine, settled } = await cutOff([decisionOf(new Date(NOW.getTime() - MAX_REDRIVE_MS - 1).toISOString())], [strategyOf()]);
    await recoverVenueCalls(engine, gateway, ['u1'], quiet, NOW);
    expect(settled).toEqual([{ id: 'dec_1', outcome: { error: expect.stringContaining('restart') } }]);
    expect(custody.sent).toHaveLength(0);
  });

  test('an entry still unconfirmed is left executing, and a refused one is blocked with the reason', async () => {
    const unconfirmed: VenueGateway = {
      enter: async () => {
        throw new UnconfirmedError();
      },
      exit: async () => {
        throw new Error('no');
      },
      marks: async () => [],
    };
    const a = await cutOff([decisionOf(NOW.toISOString())], [strategyOf()]);
    expect(await recoverVenueCalls(a.engine, unconfirmed, ['u1'], quiet, NOW)).toMatchObject({ entries: 0, left: 1 });
    expect(a.settled).toHaveLength(0);

    const { custody, gateway } = await venues();
    custody.next = 'fail';
    const b = await cutOff([decisionOf(NOW.toISOString())], [strategyOf()]);
    await recoverVenueCalls(b.engine, gateway, ['u1'], quiet, NOW);
    expect(b.settled[0]?.outcome).toEqual({ error: expect.stringContaining('reverted') });
  });

  test('a sale cut off by a restart is settled from the sale already sent, not sold again', async () => {
    const { fake, gateway, account, strategies } = await venues();
    await gateway.enter({ userId: 'u1', strategyId: 'str_1', venue: 'usdc-yield', amountCents: 2_000, decisionId: 'dec_0' });
    strategies.push(strategyOf());
    const sold = await gateway.exit({ userId: 'u1', strategyId: 'str_1', venue: 'usdc-yield', amountCents: null, reason: 'stop loss' });
    const { engine, settled } = await cutOff([], strategies, strategies);
    await recoverVenueCalls(engine, gateway, ['u1'], quiet, NOW);
    expect(settled).toEqual([{ id: 'str_1', outcome: { fill: expect.objectContaining({ amountCents: 2_000, tx: sold.tx }) } }]);
    expect(fake.balance(fake.usdc, account)).toBe(centsToUsdc(10_000));
    expect(fake.txCount).toBe(2);
  });
});
