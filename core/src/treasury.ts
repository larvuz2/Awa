/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The treasury as a fold over the ledger.
 *
 * Balances are never stored on their own: they are what the immutable ledger adds up to, so a
 * balance and the money log can never disagree. `allocation` moves cash from available to
 * deployed and `release` moves it back, both leaving the total alone; income, losses, expenses,
 * compute, deposits, and withdrawals change the total. The protected reserve is a share of the
 * total the risk policy sets aside from available cash, not an account of its own.
 *
 * The high-water mark (`peakPnlCents`) is the best the running result ever reached, in time order,
 * with entries of the same instant taken together so their order in the list cannot invent a peak
 * or a dip; the drawdown is how far the result now sits below it. Both follow the result, not the
 * total, so putting money in or taking it out never reads as a gain or a loss. A `fee` (a plan paid
 * from the balance) lowers the total and nothing else: it is a cost of the service, not a trading
 * result, so it cannot trip the daily loss limit or the stop loss.
 *
 * A live treasury folds only the entries written in live mode (`mode: 'live'`): the paper history
 * stays in the ledger, immutable, but paper results are never counted as real money. A paper
 * treasury folds every entry, which are all paper.
 *
 * Real money also has movements in flight, which the ledger cannot hold yet because the chain has
 * not confirmed them: a withdrawal custody has not sent, an entry into a venue that has not filled.
 * Their amounts are held ({@link holdsOf}): derived, like everything here, from the records (the
 * withdrawals and the `executing` decisions), and taken out of what the treasury calls available.
 * A withdrawal is counted as if it had already left, so the protected reserve is a share of what
 * stays; an entry as if it were already deployed, so the reserve is unchanged by it. The total
 * stays the ledger's, since the money is still in the account until the chain says otherwise. Two
 * moves therefore cannot spend the same dollar while one of them waits on the chain, and a
 * withdrawal cannot take cash a pending allocation is about to use.
 * @module
 */
import type { Cents, Decision, LedgerEntry, RiskPolicy, Treasury, TreasuryMode, Withdrawal } from './types.ts';

/** The kinds that count toward profit and loss. */
const PNL_KINDS = new Set(['income', 'loss', 'expense', 'compute']);

/** The decision kinds whose `executing` amount is cash on its way into a venue. */
const ENTRY_KINDS: ReadonlySet<Decision['kind']> = new Set(['allocate', 'execute', 'rebalance']);

/** Cash spoken for by movements the chain has not confirmed yet. */
export interface Holds {
  /** Withdrawals `pending` or `sending`: money about to leave the treasury. */
  outgoingCents: Cents;
  /** Entries `executing` at a venue: money about to be deployed. */
  enteringCents: Cents;
}

/** No movement in flight. */
export const NO_HOLDS: Holds = { outgoingCents: 0, enteringCents: 0 };

/**
 * The cash spoken for by movements in flight: every `pending` or `sending` withdrawal, and every
 * decision moving capital into a strategy that is `executing` (sent to its venue, not filled yet).
 *
 * @param s The workspace's withdrawals and decisions.
 * @returns The holds, each zero or more.
 */
export function holdsOf(s: { withdrawals?: readonly Withdrawal[]; decisions: readonly Decision[] }): Holds {
  let outgoing = 0;
  let entering = 0;
  for (const w of s.withdrawals ?? []) if (w.status === 'pending' || w.status === 'sending') outgoing += w.amountCents;
  for (const d of s.decisions) if (d.status === 'executing' && ENTRY_KINDS.has(d.kind)) entering += d.amountCents ?? 0;
  return { outgoingCents: outgoing, enteringCents: entering };
}

/**
 * Derives the treasury from the ledger.
 *
 * @param ledger Every entry, in any order.
 * @param policy The policy whose protected share is set aside.
 * @param mode Paper or live; a live treasury counts only live entries.
 * @param now The current time, which decides what "today" is.
 * @param holds Cash spoken for by movements in flight ({@link holdsOf}): out of available cash,
 *   outgoing money as if it had left (the protected share follows), entering money as if it were
 *   deployed; never out of the total.
 * @returns The balances.
 */
export function deriveTreasury(
  ledger: readonly LedgerEntry[],
  policy: Pick<RiskPolicy, 'protectedFraction'>,
  mode: TreasuryMode,
  now: Date = new Date(),
  holds: Holds = NO_HOLDS,
): Treasury {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const month = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  let contributed = 0;
  let deployed = 0;
  let pnl = 0;
  let today = 0;
  let compute = 0;
  let fees = 0;
  const pnlAt = new Map<number, Cents>();
  for (const e of ledger) {
    if (mode === 'live' && e.mode !== 'live') continue;
    switch (e.kind) {
      case 'deposit':
      case 'withdrawal':
        contributed += e.amountCents;
        break;
      case 'allocation':
        deployed += e.amountCents;
        break;
      case 'release':
        deployed -= e.amountCents;
        break;
      case 'fee':
        fees += e.amountCents;
        break;
      default:
        break;
    }
    if (PNL_KINDS.has(e.kind)) {
      pnl += e.amountCents;
      const t = Date.parse(e.at);
      pnlAt.set(t, (pnlAt.get(t) ?? 0) + e.amountCents);
      if (t >= midnight) today += e.amountCents;
      if (e.kind === 'compute' && t >= month) compute -= e.amountCents;
    }
  }
  let running = 0;
  let peak = 0;
  for (const t of [...pnlAt.keys()].sort((a, b) => a - b)) {
    running += pnlAt.get(t) ?? 0;
    peak = Math.max(peak, running);
  }
  const total = contributed + pnl + fees;
  const outgoing = Math.max(0, holds.outgoingCents);
  const entering = Math.max(0, holds.enteringCents);
  const hold = outgoing + entering;
  const after = total - outgoing;
  const protectedCents = Math.max(0, Math.min(after - deployed - entering, Math.round(after * policy.protectedFraction)));
  return {
    mode,
    contributedCents: contributed,
    deployedCents: deployed,
    protectedCents,
    availableCents: after - deployed - entering - protectedCents,
    totalCents: total,
    ...(hold > 0 ? { heldCents: hold } : {}),
    netPnlCents: pnl,
    ...(fees !== 0 ? { feesPaidCents: -fees } : {}),
    todayPnlCents: today,
    computeSpentCents: compute,
    peakPnlCents: peak,
    drawdownCents: peak - pnl,
  };
}

/**
 * Formats cents as dollars for display.
 *
 * @param cents The amount.
 * @param opts `sign` to always show + or −, `compact` for $1.2k above ten thousand dollars.
 * @returns For example `$1,284.20`, `+$12.00`, `−$3.10`.
 */
export function formatUsd(cents: Cents, opts: { sign?: boolean; compact?: boolean } = {}): string {
  const abs = Math.abs(cents) / 100;
  const body =
    opts.compact && abs >= 10_000
      ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(abs)
      : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(abs);
  if (cents < 0) return `−${body}`;
  return opts.sign && cents > 0 ? `+${body}` : body;
}

/**
 * Converts a dollar amount typed by a person to cents, refusing anything that is not money.
 *
 * @param text For example `"25"`, `"25.5"`, `"$1,000.00"`.
 * @returns The cents, or `null` when the text is not a non-negative amount with at most two decimals.
 */
export function parseUsd(text: string): Cents | null {
  const clean = text.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}
