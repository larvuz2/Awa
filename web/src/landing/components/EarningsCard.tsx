/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The hero's live earnings card: an agent's paper-money net worth, its week, and its money log with
 * new lines arriving, so the first thing a visitor sees is what the product shows its users.
 *
 * The card plays a short script of money-log lines, one every few seconds, while it is on screen.
 * A verified line moves the net worth and the chart; a claimed one does not (it is shown and not
 * counted, as the app does), and the same payout arrives later as verified. The agent's state mark
 * follows the story: income confirmed on a verified gain, executing on a cost, then back to
 * research. The script plays once and the card stays on its last state. It is an illustration in
 * paper mode, and it says so; under reduced motion it shows its opening state and nothing ticks.
 * @module
 */
import { formatUsd, type AgentState } from '@awa/core';
import { ArrowLeftRight, Cpu, PiggyBank, TrendingDown, TrendingUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AgentMotion, STATE_LABEL } from '../../motion/index.ts';
import { useInView, useReducedMotion, useTweened } from '../hooks.ts';
import { MoneyRow, type MoneyEntry } from './MoneyRow.tsx';
import { Sparkline } from './Sparkline.tsx';

/** What the agent started with: the free plan's paper grant. */
const START_CENTS = 100_000;

/** The money log as the card opens, newest first. */
const OPENING: MoneyEntry[] = [
  { label: 'Savings interest', source: 'Digital-dollar savings', cents: 142, status: 'verified', icon: PiggyBank },
  { label: 'Research run · Market Scout', source: 'Agent compute', cents: -42, status: 'verified', icon: Cpu },
  { label: 'ETH swap closed', source: 'Ether · Base', cents: 1_240, status: 'verified', icon: ArrowLeftRight },
  { label: 'BTC swap closed', source: 'Bitcoin · Base', cents: -312, status: 'verified', icon: TrendingDown },
];

/** The lines that arrive while the visitor watches, in order. */
const SCRIPT: MoneyEntry[] = [
  { label: 'Savings interest', source: 'Digital-dollar savings', cents: 96, status: 'verified', icon: PiggyBank },
  { label: 'ETH position up', source: 'Ether · not sold yet', cents: 640, status: 'claimed', icon: TrendingUp },
  { label: 'ETH swap closed', source: 'Ether · Base', cents: 640, status: 'verified', icon: ArrowLeftRight },
  { label: 'Pricing check · Analyst', source: 'Agent compute', cents: -18, status: 'verified', icon: Cpu },
  { label: 'BTC swap closed', source: 'Bitcoin · Base', cents: 880, status: 'verified', icon: ArrowLeftRight },
  { label: 'Vault interest', source: 'Digital-dollar savings', cents: 118, status: 'verified', icon: PiggyBank },
];

/** The net worth the week started from, then the days since, in cents. */
const OPENING_SERIES = [100_000, 99_940, 100_120, 100_060, 100_380, 100_610, 100_470, 100_820, 101_060, 100_930, 101_240, 101_410, 101_330, 101_520, 101_620];

const OPENING_NET = OPENING_SERIES[OPENING_SERIES.length - 1];

/** How the newest rows are timed, top to bottom. */
const WHEN = ['just now', '4m', '18m', '41m'];

/** The states the agent idles through between lines. */
const BETWEEN: AgentState[] = ['researching', 'thinking', 'researching', 'deep_reasoning'];

const STEP_MS = 3400;

/**
 * Renders the earnings card and plays its script while on screen.
 *
 * @returns A dark card labeled as a paper-mode example.
 */
export function EarningsCard({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useInView(ref);
  const reduced = useReducedMotion();
  const [played, setPlayed] = useState(0);
  const [state, setState] = useState<AgentState>('researching');

  const arrived = SCRIPT.slice(0, played);
  const rows = [...arrived].reverse().concat(OPENING).slice(0, 4);
  const verified = arrived.filter((e) => e.status === 'verified');
  const net = OPENING_NET + verified.reduce((sum, e) => sum + e.cents, 0);
  const series = OPENING_SERIES.concat(verified.map((_, i) => OPENING_NET + verified.slice(0, i + 1).reduce((s, e) => s + e.cents, 0))).slice(-18);
  const shownNet = useTweened(net);
  const gain = net - START_CENTS;

  useEffect(() => {
    if (reduced || !onScreen || played >= SCRIPT.length) return;
    const timer = window.setTimeout(() => {
      const next = SCRIPT[played];
      setPlayed(played + 1);
      setState(next.status === 'verified' && next.cents > 0 ? 'income' : 'executing');
    }, played === 0 ? 1600 : STEP_MS);
    return () => window.clearTimeout(timer);
  }, [played, onScreen, reduced]);

  useEffect(() => {
    if (state !== 'income' && state !== 'executing') return;
    const timer = window.setTimeout(() => setState(BETWEEN[played % BETWEEN.length]), 1800);
    return () => window.clearTimeout(timer);
  }, [state, played]);

  return (
    <div
      ref={ref}
      role="group"
      aria-label="Example: an AWA agent's earnings in paper mode"
      className={`relative overflow-hidden rounded-[22px] bg-midnight/95 p-5 text-white shadow-[0_40px_80px_-30px_rgb(11_11_18/0.7),0_0_0_1px_rgb(255_255_255/0.08)_inset] backdrop-blur-xl sm:p-6 ${className}`}
    >
      <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-16 size-56 rounded-full bg-violet/25 blur-3xl" />
      <div className="relative flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-[0.68rem] font-medium tracking-[0.18em] text-white/50 uppercase">
          Net worth
          <span className="rounded-full bg-white/8 px-2 py-0.5 text-[0.6rem] tracking-[0.12em] text-dawn ring-1 ring-white/10">Paper mode</span>
        </p>
        <span className="flex items-center gap-2 rounded-full bg-white/6 py-1 pr-2.5 pl-1.5 ring-1 ring-white/10">
          <AgentMotion state={state} className="h-3.5 w-8 text-white" />
          <span className="text-[0.66rem] font-medium whitespace-nowrap text-dawn/90">{STATE_LABEL[state]}</span>
        </span>
      </div>
      <p className="tabular relative mt-3 text-[2.4rem] leading-none font-semibold tracking-[-0.04em] sm:text-[2.75rem]">{formatUsd(Math.round(shownNet))}</p>
      <p className="relative mt-2 flex items-center gap-1.5 text-[0.8rem] font-medium text-gain">
        <TrendingUp className="size-3.5" aria-hidden="true" />
        <span className="tabular">
          {formatUsd(gain, { sign: true })} · +{((gain / START_CENTS) * 100).toFixed(1)}%
        </span>
        <span className="text-white/45">this week</span>
      </p>

      <Sparkline values={series} className="relative mt-4 h-auto w-full" label={`Net worth over the week, now ${formatUsd(net)}`} />

      <div className="relative mt-4 flex items-center justify-between border-t border-white/8 pt-3">
        <p className="text-[0.7rem] font-medium tracking-[0.18em] text-white/50 uppercase">Money log</p>
        <p className="flex items-center gap-1.5 text-[0.68rem] text-white/45">
          <span className="lp-live-dot size-1.5 rounded-full bg-gain" aria-hidden="true" />
          Live
        </p>
      </div>
      <ul className="relative -mb-1 divide-y divide-white/6">
        {rows.map((entry, i) => (
          <MoneyRow key={`${entry.label}-${played - i}`} entry={entry} when={WHEN[i]} fresh={i === 0 && played > 0} compact />
        ))}
      </ul>
    </div>
  );
}
