/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * One line of the money log as the app shows it: what happened, where, the signed amount (gains in
 * green, losses in sunset), and whether the amount is verified by a connector or only claimed.
 *
 * Verified and claimed look different on purpose: the product's rule is that a claim is never
 * counted as money until a connector or the paper engine confirms it, and the page shows that rule
 * rather than describing it.
 * @module
 */
import { formatUsd } from '@awa/core';
import { BadgeCheck, Clock3, type LucideIcon } from 'lucide-react';

/** A money-log line the page shows. */
export interface MoneyEntry {
  label: string;
  /** Where it happened: a connector, a market, or the agent itself. */
  source: string;
  /** Signed integer cents. */
  cents: number;
  status: 'verified' | 'claimed';
  icon: LucideIcon;
}

/** Props of {@link MoneyRow}. */
export interface MoneyRowProps {
  entry: MoneyEntry;
  /** When it happened, already worded ("just now", "12m"). */
  when?: string;
  /** Plays the arrival animation, for a row that just came in. */
  fresh?: boolean;
  /** Tighter spacing, for the hero card. */
  compact?: boolean;
}

/**
 * Renders a money-log line on a dark surface.
 *
 * @returns A list item.
 */
export function MoneyRow({ entry, when, fresh = false, compact = false }: MoneyRowProps) {
  const Icon = entry.icon;
  const gain = entry.cents >= 0;
  const claimed = entry.status === 'claimed';
  return (
    <li className={`flex items-center gap-3 ${compact ? 'py-2' : 'py-2.5'} ${fresh ? 'awa-arrive' : ''}`}>
      <span
        aria-hidden="true"
        className={`grid size-8 shrink-0 place-items-center rounded-[10px] ring-1 ${gain ? 'bg-gain/10 text-gain ring-gain/20' : 'bg-loss/10 text-loss ring-loss/20'}`}
      >
        <Icon className="size-4" strokeWidth={2.2} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.82rem] font-medium text-white/90">{entry.label}</span>
        <span className="block truncate text-[0.7rem] text-white/45">
          {entry.source}
          {when ? ` · ${when}` : ''}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span className={`tabular rounded px-1 text-[0.85rem] font-semibold ${claimed ? 'text-white/55' : gain ? 'text-gain' : 'text-loss'} ${fresh && gain && !claimed ? 'lp-flash' : ''}`}>
          {formatUsd(entry.cents, { sign: true })}
        </span>
        {claimed ? (
          <span className="inline-flex items-center gap-1 text-[0.62rem] font-medium tracking-wide text-amber uppercase">
            <Clock3 className="size-3" aria-hidden="true" />
            Claimed
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[0.62rem] font-medium tracking-wide text-gain/90 uppercase">
            <BadgeCheck className="size-3" aria-hidden="true" />
            Verified
          </span>
        )}
      </span>
    </li>
  );
}
