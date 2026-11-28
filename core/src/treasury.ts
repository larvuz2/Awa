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
 * total, so putting money in or taking it out never reads as a gain or a loss.
 *
 * A live treasury folds only the entries written in live mode (`mode: 'live'`): the paper history
 * stays in the ledger, immutable, but paper results are never counted as real money. A paper
 * treasury folds every entry, which are all paper.
 * @module
 */
import type { Cents, LedgerEntry, RiskPolicy, Treasury, TreasuryMode } from './types.ts';

/** The kinds that count toward profit and loss. */
const PNL_KINDS = new Set(['income', 'loss', 'expense', 'compute']);

/**
 * Derives the treasury from the ledger.
 *
 * @param ledger Every entry, in any order.
 * @param policy The policy whose protected share is set aside.
 * @param mode Paper or live; a live treasury counts only live entries.
 * @param now The current time, which decides what "today" is.
 * @returns The balances.
 */
export function deriveTreasury(
  ledger: readonly LedgerEntry[],
  policy: Pick<RiskPolicy, 'protectedFraction'>,
  mode: TreasuryMode,
  now: Date = new Date(),
): Treasury {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const month = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  let contributed = 0;
  let deployed = 0;
  let pnl = 0;
  let today = 0;
  let compute = 0;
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
  const total = contributed + pnl;
  const protectedCents = Math.max(0, Math.min(total - deployed, Math.round(total * policy.protectedFraction)));
  return {
    mode,
    contributedCents: contributed,
    deployedCents: deployed,
    protectedCents,
    availableCents: total - deployed - protectedCents,
    totalCents: total,
    netPnlCents: pnl,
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
