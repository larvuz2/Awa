/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The paper market: what happens to the capital of active strategies while no real connector runs
 * them.
 *
 * Each tick, every active strategy with capital settles with probability {@link SETTLE_CHANCE}.
 * A settlement is a win with the strategy's own `probabilityOfSuccess`, worth `1/CYCLE` of its
 * `expectedReturnCents`, or a loss worth `1/CYCLE` of its `maxLossCents`, each scaled by noise
 * around one. Over a cycle of {@link CYCLE} settlements a strategy therefore earns close to its
 * stated edge, `p·return − (1−p)·loss`, in many small verified entries rather than one jump:
 * mostly small wins, some losses, the honest shape of the agent's numbers. The engine is the only
 * writer, so these entries are `verified`; nothing the agent says reaches the ledger.
 *
 * Settlements scale with the capital a strategy holds against the base stake its figures are
 * stated for (`allocatedCents / baseCents`), so compounding into a strategy raises its stakes and
 * a partial release lowers them. A strategy whose realized losses reach its worst case, scaled the
 * same way, is retired by its stop-loss on the settlement that crosses it. At the end of each cycle the market reconciles the rest: one that
 * has run its course may retire with its capital released, and a profitable one sometimes takes
 * profit by releasing part of its stake.
 * After the settlements, YOLO mode's account-wide stop loss is checked ({@link enforceStopLoss}).
 * When the day's losses reach the policy's daily limit, every active strategy pauses with its
 * capital released, which is what the risk policy promises the user.
 * @module
 */
import type { LedgerEntry, Strategy } from '../types.ts';
import { emit, enforceStopLoss, putStrategy, refreshTreasury, releaseStrategy, snap, writeLedger, type OpsEnv } from './ops.ts';
import type { Rng } from './rng.ts';
import { formatUsd } from '../treasury.ts';

/** The chance an active strategy settles on a tick. */
export const SETTLE_CHANCE = 0.1;

/** Settlements in a strategy's cycle. */
export const CYCLE = 24;

/**
 * The market's pace. A replay of past days ({@link seedHistory}) settles in fewer, larger steps
 * than a live demo ticking every few seconds, so the same edge yields a readable money log.
 */
export interface MarketOptions {
  /** The chance an active strategy settles on a tick; {@link SETTLE_CHANCE} by default. */
  settleChance?: number;
  /** Settlements per cycle; {@link CYCLE} by default. */
  cycle?: number;
}

/** What one tick did, for the caller and the tests. */
export interface TickResult {
  entries: LedgerEntry[];
  incomeCents: number;
  lossCents: number;
  released: string[];
  retired: string[];
  paused: string[];
  /** Whether YOLO mode's stop loss tripped on this tick. */
  stopLoss?: boolean;
}

/** Words for a settlement, by category: what the paper market says happened. */
const LINES: Record<string, { win: string[]; loss: string[] }> = {
  digital_products: {
    win: ['{n} sales of {name}', '{n} new orders for {name}', 'Bundle sale on {name}'],
    loss: ['Ad spend on {name} with no conversions', 'Refund issued on {name}', 'Marketplace fees on {name}'],
  },
  services: {
    win: ['Client paid for a delivered task ({name})', 'Milestone accepted on {name}', 'Tip and payout on {name}'],
    loss: ['Proposal credits spent on {name}', 'Revision without payout on {name}'],
  },
  prediction: {
    win: ['{name}: price moved toward the model', '{name}: position marked up', '{name}: partial close at a profit'],
    loss: ['{name}: price moved against the position', '{name}: marked down on news'],
  },
  markets: {
    win: ['{name}: closed a winning leg', '{name}: spread captured'],
    loss: ['{name}: stopped out of a leg', '{name}: slippage on entry'],
  },
  yield: { win: ['Accrued yield on {name}', 'Interest credited on {name}'], loss: ['Fee on {name}'] },
  commerce: {
    win: ['Resold an item via {name}', '{n} orders shipped for {name}'],
    loss: ['Return and shipping on {name}', 'Listing fees on {name}'],
  },
  software: {
    win: ['New subscriber on {name}', '{n} paid calls billed on {name}', 'Monthly renewal on {name}'],
    loss: ['Hosting and API costs for {name}', 'Churned trial on {name}'],
  },
  research: { win: ['Report sold from {name}'], loss: ['Data costs for {name}'] },
};

/** The kind a losing settlement is written as: spending in businesses, a loss in markets. */
function lossKind(category: string): 'loss' | 'expense' {
  return category === 'markets' || category === 'prediction' || category === 'yield' ? 'loss' : 'expense';
}

function line(rng: Rng, st: Strategy, win: boolean): string {
  const set = LINES[st.category] ?? { win: ['{name}: settled a gain'], loss: ['{name}: settled a loss'] };
  return rng.pick(win ? set.win : set.loss).replace('{name}', st.name).replace('{n}', String(rng.int(1, 4)));
}

/**
 * The amount of one settlement, scaled by how much of its base stake the strategy holds now.
 *
 * @returns Signed cents, never zero: at least one cent either way.
 */
export function settlementCents(rng: Rng, st: Strategy, cycle: number = CYCLE): number {
  const win = rng.chance(st.probabilityOfSuccess);
  const noise = 0.35 + rng.next() * 1.3;
  const size = st.baseCents ? st.allocatedCents / st.baseCents : 1;
  const base = ((win ? st.expectedReturnCents : st.maxLossCents) * size) / cycle;
  const cents = Math.max(1, Math.round(base * noise));
  return win ? cents : -cents;
}

/**
 * Advances the paper market one step for a user.
 *
 * @param rng The user's market stream.
 * @param opts The pace.
 * @returns What settled and what moved.
 */
export function tickMarket(env: OpsEnv, rng: Rng, opts: MarketOptions = {}): TickResult {
  const chance = opts.settleChance ?? SETTLE_CHANCE;
  const cycle = Math.max(1, Math.round(opts.cycle ?? CYCLE));
  const result: TickResult = { entries: [], incomeCents: 0, lossCents: 0, released: [], retired: [], paused: [] };
  const active = snap(env).strategies.filter((s) => s.status === 'active' && s.allocatedCents > 0);
  for (const st0 of active) {
    if (!rng.chance(chance)) continue;
    const amount = settlementCents(rng, st0, cycle);
    const win = amount > 0;
    const entry = writeLedger(
      env,
      {
        kind: win ? 'income' : lossKind(st0.category),
        amountCents: amount,
        description: line(rng, st0, win),
        strategyId: st0.id,
        verified: true,
      },
      { quiet: true },
    );
    result.entries.push(entry);
    if (win) result.incomeCents += amount;
    else result.lossCents -= amount;
    const trials = (st0.trials ?? 0) + 1;
    let st = putStrategy(env, {
      ...st0,
      trials,
      realizedRevenueCents: st0.realizedRevenueCents + (win ? amount : 0),
      realizedExpensesCents: st0.realizedExpensesCents + (win ? 0 : -amount),
    });
    const net = st.realizedRevenueCents - st.realizedExpensesCents;
    if (-net >= Math.round(st.maxLossCents * (st.baseCents ? Math.max(1, st.allocatedCents / st.baseCents) : 1))) {
      releaseStrategy(env, st, 'retired', `Stop-loss: released ${st.name} after ${formatUsd(net)}`);
      result.retired.push(st.id);
      continue;
    }
    if (trials % cycle !== 0) continue;
    if (trials >= cycle * 3 && rng.chance(0.3)) {
      releaseStrategy(env, st, 'retired', `Cycle complete: released ${st.name}`);
      result.retired.push(st.id);
    } else if (net > 0 && rng.chance(0.35)) {
      const share = Math.round(st.allocatedCents * rng.range(0.25, 0.5));
      st = releaseStrategy(env, st, 'active', `Took profit: released part of ${st.name}`, undefined, share);
      result.released.push(st.id);
    }
  }

  const s = snap(env);
  if (result.entries.length > 0) {
    const t = refreshTreasury(env, true);
    if (t.todayPnlCents <= -s.policy.dailyLossLimitCents) {
      for (const st of snap(env).strategies.filter((x) => x.status === 'active')) {
        releaseStrategy(env, st, 'paused', `Daily loss limit: paused ${st.name}`);
        result.paused.push(st.id);
      }
      if (result.paused.length > 0) {
        const at = env.now().toISOString();
        emit(env, {
          type: 'decision.updated',
          decision: {
            id: env.id('dec'),
            at,
            kind: 'rebalance',
            title: `Daily loss limit reached: paused ${result.paused.length} strateg${result.paused.length === 1 ? 'y' : 'ies'}`,
            rationale: `Today's realized result is ${formatUsd(t.todayPnlCents)}, at or past your ${formatUsd(s.policy.dailyLossLimitCents)} daily limit. Capital went back to available cash.`,
            status: 'executed',
            confidence: 1,
            checks: [{ name: 'Daily loss limit', passed: false, detail: `${formatUsd(t.todayPnlCents)} today` }],
            requiresApproval: false,
            resolvedAt: at,
          },
        });
        refreshTreasury(env);
      }
    }
    result.stopLoss = enforceStopLoss(env);
  } else {
    const last = s.equity[s.equity.length - 1];
    if (!last || env.now().getTime() - Date.parse(last.at) >= 3_600_000) refreshTreasury(env, true);
  }
  return result;
}
