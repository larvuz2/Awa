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
 * A strategy that names a venue is simulated the way the venue behaves. A yield venue (digital-dollar
 * savings) accrues interest on every tick at an annual rate between 4% and 6% fixed per strategy,
 * by the time the engine's clock says has passed, so the demo's clock paces it like the real one;
 * it never loses and never cycles out. A swap venue (Ether, Bitcoin) settles like any market
 * strategy: wins and losses in both directions, bounded by its stop.
 * After the settlements, YOLO mode's account-wide stop loss is checked ({@link enforceStopLoss}).
 * When the day's losses reach the policy's daily limit, every active strategy pauses with its
 * capital released, which is what the risk policy promises the user ({@link enforceDailyLoss}).
 *
 * A live treasury has no paper strategies: its positions sit in real venues and change value by
 * their marks ({@link applyMarks}), so this market settles nothing there.
 * @module
 */
import { venueById } from '../catalog.ts';
import type { Cents, LedgerEntry, Strategy } from '../types.ts';
import { enforceDailyLoss, enforceStopLoss, putStrategy, refreshTreasury, releaseStrategy, snap, writeLedger, type OpsEnv } from './ops.ts';
import { hashSeed, type Rng } from './rng.ts';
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

/**
 * Writes the interest a paper yield strategy earned since it last accrued, if a whole cent.
 *
 * @returns The income entry, or `undefined` when less than a cent has accrued.
 */
function accrueYield(env: OpsEnv, st: Strategy): LedgerEntry | undefined {
  const now = env.now().getTime();
  const since = Math.min(now, Date.parse(st.accruedThrough ?? st.updatedAt));
  const { cents, through } = accrual(st, since, now);
  if (cents < 1) {
    if (!st.accruedThrough) putStrategy(env, { ...st, accruedThrough: new Date(since).toISOString() });
    return undefined;
  }
  const venue = st.venue ? venueById(st.venue)?.name : undefined;
  const entry = writeLedger(
    env,
    { kind: 'income', amountCents: cents, description: `Interest accrued on ${st.name}${venue ? ` in ${venue}` : ''}`, strategyId: st.id, verified: true },
    { quiet: true },
  );
  putStrategy(env, {
    ...st,
    trials: (st.trials ?? 0) + 1,
    realizedRevenueCents: st.realizedRevenueCents + cents,
    accruedThrough: new Date(through).toISOString(),
  });
  return entry;
}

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

const YEAR_MS = 365 * 86_400_000;

/** The annual rate a paper yield strategy earns: fixed per strategy, between 4% and 6%. */
export function paperYieldApy(st: Pick<Strategy, 'id'>): number {
  return 0.04 + 0.02 * (hashSeed(`apy:${st.id}`) / 4_294_967_296);
}

/**
 * The interest a paper yield strategy has earned since it last accrued, in whole cents, and the
 * time it has accrued through once those cents are written (the fraction of a cent left over
 * stays unaccrued).
 *
 * @param since When it last accrued: its `accruedThrough`, or when it became active.
 */
export function accrual(st: Pick<Strategy, 'id' | 'allocatedCents'>, since: number, now: number): { cents: Cents; through: number } {
  const perMs = (st.allocatedCents * paperYieldApy(st)) / YEAR_MS;
  if (perMs <= 0 || now <= since) return { cents: 0, through: since };
  const cents = Math.floor(perMs * (now - since));
  return { cents, through: cents > 0 ? Math.min(now, since + Math.ceil(cents / perMs)) : since };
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
  const paper = snap(env).treasury.mode === 'paper';
  const active = paper ? snap(env).strategies.filter((s) => s.status === 'active' && s.allocatedCents > 0) : [];
  for (const st0 of active) {
    if (st0.venue && venueById(st0.venue)?.kind === 'yield') {
      const entry = accrueYield(env, st0);
      if (entry) {
        result.entries.push(entry);
        result.incomeCents += entry.amountCents;
      }
      continue;
    }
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
      st = releaseStrategy(env, st, 'active', `Took profit: released part of ${st.name}`, { amountCents: share });
      result.released.push(st.id);
    }
  }

  const s = snap(env);
  if (result.entries.length > 0) {
    refreshTreasury(env, true);
    result.paused.push(...enforceDailyLoss(env));
    result.stopLoss = enforceStopLoss(env);
  } else {
    const last = s.equity[s.equity.length - 1];
    if (!last || env.now().getTime() - Date.parse(last.at) >= 3_600_000) refreshTreasury(env, true);
  }
  return result;
}
