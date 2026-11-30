/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Earnings tab, the first thing a user sees: what the treasury is worth, what the agent made
 * today and all time, the curve, where the money sits, how each strategy is doing, and the money
 * log, every entry win or lose.
 *
 * It reads the treasury, the equity curve, the ledger, and the strategies from the snapshot, and
 * follows `ledger.entry` events: when verified income lands, the kinetic growth arrow plays beside
 * the total and the number glows, once, so a gain is felt without the panel turning into a slot
 * machine. Every figure is a fold of the ledger (`deriveTreasury`), and each entry says whether it
 * is verified or still pending, so what the agent claims is never shown as confirmed; an entry the
 * chain confirmed links to its transaction. Add funds and Withdraw sit under the total, and while
 * the money is paper a line says how the first deposit takes the agent live.
 * @module
 */
import type { LedgerEntry, LedgerKind, Strategy } from '@awa/core';
import {
  ArrowDownToLine,
  ArrowRightLeft,
  ArrowUpFromLine,
  BadgeCheck,
  Clock,
  Cpu,
  ExternalLink,
  Receipt,
  TrendingDown,
  TrendingUp,
  Undo2,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { KineticMark } from '../../motion/index.ts';
import { humanize, isFee, isTransfer, percent, returnOn, STRATEGY_STATUS, timeAgo } from '../../lib/format.ts';
import { useApp } from '../state.tsx';
import { Button, Card, Chip, EmptyState, Money, SectionTitle, useNow } from '../ui.tsx';
import { EquityChart } from './EquityChart.tsx';

/** The icon and color of each kind of ledger entry. */
const KIND: Record<LedgerKind, { icon: LucideIcon; color: string; label: string }> = {
  deposit: { icon: ArrowDownToLine, color: 'text-dawn bg-dawn/10', label: 'Deposit' },
  withdrawal: { icon: ArrowUpFromLine, color: 'text-mist/70 bg-white/5', label: 'Withdrawal' },
  income: { icon: TrendingUp, color: 'text-gain bg-gain/12', label: 'Income' },
  loss: { icon: TrendingDown, color: 'text-loss bg-loss/12', label: 'Loss' },
  expense: { icon: Receipt, color: 'text-amber bg-amber/10', label: 'Expense' },
  compute: { icon: Cpu, color: 'text-[#b88aff] bg-violet/12', label: 'Compute' },
  fee: { icon: Receipt, color: 'text-mist/70 bg-white/5', label: 'Plan fee' },
  allocation: { icon: ArrowRightLeft, color: 'text-mist/60 bg-white/5', label: 'Allocated' },
  release: { icon: Undo2, color: 'text-mist/60 bg-white/5', label: 'Released' },
};

/** A filter of the money log. */
type LogFilter = 'all' | 'wins' | 'losses' | 'fees';

const FILTERS: { id: LogFilter; label: string; test: (e: LedgerEntry) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'wins', label: 'Wins', test: (e) => e.kind === 'income' },
  { id: 'losses', label: 'Losses', test: (e) => e.kind === 'loss' },
  { id: 'fees', label: 'Fees', test: isFee },
];

/** A window of the curve. */
type Range = '1d' | '7d' | 'all';

const RANGES: { id: Range; label: string; ms: number }[] = [
  { id: '1d', label: '24h', ms: 86_400_000 },
  { id: '7d', label: '7d', ms: 7 * 86_400_000 },
  { id: 'all', label: 'All', ms: Infinity },
];

/**
 * Renders one line of the money log.
 *
 * @returns A row: the kind's icon, what happened, when, the signed amount, and whether it is verified.
 */
export function LedgerRow({ entry: e, strategy, now }: { entry: LedgerEntry; strategy?: Strategy; now: number }) {
  const kind = KIND[e.kind];
  const Icon = kind.icon;
  const transfer = isTransfer(e);
  return (
    <li className="awa-arrive flex items-center gap-3 px-1 py-2.5">
      <span className={`grid size-8 shrink-0 place-items-center rounded-full ${kind.color}`}>
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-mist/90">{e.description}</p>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-mist/40">
          <span className="shrink-0">{timeAgo(e.at, now)}</span>
          {strategy ? (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{strategy.name}</span>
            </>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {transfer ? (
          <Money cents={Math.abs(e.amountCents)} tone="none" className="text-[13px] font-medium text-mist/55" />
        ) : (
          <Money cents={e.amountCents} sign className="text-[13px] font-semibold" />
        )}
        {e.verified ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-gain/80">
            <BadgeCheck className="size-3" aria-hidden />
            Verified
            {e.tx ? (
              <a href={e.tx.url} target="_blank" rel="noreferrer noopener" className="-my-1 ml-0.5 rounded p-0.5 text-mist/45 hover:bg-white/5 hover:text-mist" title="View the transaction" aria-label="View the transaction on the block explorer">
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : null}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] text-amber/80">
            <Clock className="size-3" aria-hidden />
            Pending
          </span>
        )}
      </div>
    </li>
  );
}

/**
 * Renders a small figure tile.
 *
 * @returns A tile with a swatch, a label, and an amount.
 */
function Tile({ label, cents, swatch, hint }: { label: string; cents: number; swatch: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2 px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-[11px] text-mist/45">
        <span className={`size-2 shrink-0 rounded-sm ${swatch}`} aria-hidden />
        <span className="truncate">{label}</span>
      </p>
      <p className="mt-1 truncate text-[15px] font-medium text-mist tabular" title={hint}>
        <Money cents={cents} tone="none" />
      </p>
    </div>
  );
}

/**
 * Renders the Earnings tab.
 *
 * @returns The hero, the curve, the breakdown, the strategies, and the money log.
 */
export function Earnings() {
  const { snapshot, ws, openFunds } = useApp();
  const now = useNow(30_000);
  const t = snapshot.treasury;
  const [range, setRange] = useState<Range>('7d');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [limit, setLimit] = useState(25);
  const [income, setIncome] = useState<{ id: string; cents: number } | null>(null);

  useEffect(
    () =>
      ws.onEvent((e) => {
        if (e.type === 'ledger.entry' && e.entry.kind === 'income' && e.entry.amountCents > 0 && e.entry.verified) {
          setIncome({ id: e.entry.id, cents: e.entry.amountCents });
        }
      }),
    [ws],
  );

  useEffect(() => {
    if (!income) return;
    const timer = setTimeout(() => setIncome(null), 3600);
    return () => clearTimeout(timer);
  }, [income]);

  const points = useMemo(() => {
    const ms = RANGES.find((r) => r.id === range)?.ms ?? Infinity;
    const sorted = [...snapshot.equity].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (!Number.isFinite(ms)) return sorted;
    const start = now - ms;
    const inside = sorted.filter((p) => Date.parse(p.at) >= start);
    const before = [...sorted].reverse().find((p) => Date.parse(p.at) < start);
    return before ? [{ at: new Date(start).toISOString(), totalCents: before.totalCents }, ...inside] : inside;
  }, [snapshot.equity, range, now]);

  const strategies = useMemo(() => {
    const order: Record<string, number> = { active: 0, awaiting_approval: 1, simulating: 2, researching: 3, discovered: 4, paused: 5, retired: 6 };
    return [...snapshot.strategies].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.realizedRevenueCents - b.realizedExpensesCents - (a.realizedRevenueCents - a.realizedExpensesCents));
  }, [snapshot.strategies]);
  const maxNet = Math.max(1, ...strategies.map((s) => Math.abs(s.realizedRevenueCents - s.realizedExpensesCents)));
  const byId = useMemo(() => new Map(snapshot.strategies.map((s) => [s.id, s])), [snapshot.strategies]);

  const test = FILTERS.find((f) => f.id === filter)?.test ?? (() => true);
  const entries = snapshot.ledger.filter(test);
  const counted = t.mode === 'live' ? snapshot.ledger.filter((e) => e.mode === 'live') : snapshot.ledger;
  const verified = counted.filter((e) => e.verified).length;
  const ret = returnOn(t.netPnlCents, t.contributedCents);
  const parts = [
    { label: 'Available', cents: t.availableCents, swatch: 'bg-[#ffcf72]' },
    { label: 'Deployed', cents: t.deployedCents, swatch: 'bg-sunset' },
    { label: 'Protected', cents: t.protectedCents, swatch: 'bg-violet' },
  ];
  const whole = Math.max(1, parts.reduce((n, p) => n + Math.max(0, p.cents), 0));

  return (
    <div className="space-y-6">
      <section aria-labelledby="awa-networth">
        <div className="flex items-center gap-2">
          <h2 id="awa-networth" className="text-[12px] font-medium text-mist/50">
            Net worth
          </h2>
          <Chip tone={t.mode === 'paper' ? 'violet' : 'gain'}>{t.mode === 'paper' ? 'Paper money' : 'Live'}</Chip>
        </div>
        <div className="relative mt-1 flex items-end gap-3">
          <p key={income ? `total-${income.id}` : 'total'} className={`text-[44px] leading-[1.05] font-semibold tracking-tight text-mist ${income ? 'awa-flash-gain' : ''}`}>
            <Money cents={t.totalCents} tone="none" proportional />
          </p>
          {income ? (
            <div key={income.id} className="awa-fade-out mb-1.5 flex items-center gap-1.5 text-gain" aria-live="polite">
              <KineticMark shape="arrow" mode="once" period={2600} className="w-12" title="Income confirmed" />
              <Money cents={income.cents} sign className="text-sm font-semibold" />
            </div>
          ) : null}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-surface-2 px-3 py-2.5">
            <p className="text-[11px] text-mist/45">Agent earned, all time</p>
            <p className="mt-1 flex items-baseline gap-2">
              <Money cents={t.netPnlCents} sign className="text-lg font-semibold" />
              <span className={`text-[11px] tabular ${ret >= 0 ? 'text-gain/70' : 'text-loss/70'}`}>
                {ret >= 0 ? '+' : ''}
                {percent(ret, 1)}
              </span>
            </p>
          </div>
          <div className="rounded-xl bg-surface-2 px-3 py-2.5">
            <p className="text-[11px] text-mist/45">Today</p>
            <p className="mt-1">
              <Money cents={t.todayPnlCents} sign className="text-lg font-semibold" />
            </p>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="primary" onClick={() => openFunds('deposit')}>
            <ArrowDownToLine className="size-4" aria-hidden />
            Add funds
          </Button>
          <Button variant="secondary" onClick={() => openFunds('withdraw')}>
            <ArrowUpFromLine className="size-4" aria-hidden />
            Withdraw
          </Button>
        </div>
        {t.mode === 'paper' ? (
          <p className="mt-2.5 rounded-xl border border-violet/25 bg-violet/[0.06] px-3 py-2.5 text-[12px] leading-relaxed text-mist/60">
            Your agent is practicing with paper money. Add Bitcoin, Ether, or digital dollars and it goes live: the money lands in its own account on Base, and you can withdraw any time.
          </p>
        ) : null}
        <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-mist/40">
          <BadgeCheck className="size-3.5 text-gain/80" aria-hidden />
          {verified} of {counted.length} {t.mode === 'paper' ? 'entries verified by the paper engine' : 'real-money entries verified on-chain'}. Claims never count as earnings.
        </p>
      </section>

      <section aria-label="Net worth over time">
        <SectionTitle
          right={
            <div className="flex rounded-lg bg-surface-2 p-0.5" role="group" aria-label="Range">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setRange(r.id)}
                  aria-pressed={range === r.id}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${range === r.id ? 'bg-surface-3 text-mist shadow-sm' : 'text-mist/45 hover:text-mist/80'}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          }
        >
          Growth
        </SectionTitle>
        <div className="mt-3">
          <EquityChart points={points} />
        </div>
      </section>

      <section aria-label="Where the money is">
        <SectionTitle>Where it sits</SectionTitle>
        <div className="mt-3 flex h-2 gap-[2px] overflow-hidden rounded-full" aria-hidden>
          {parts.map((p) =>
            p.cents > 0 ? <div key={p.label} className={`${p.swatch} h-full first:rounded-l-full last:rounded-r-full`} style={{ width: `${(p.cents / whole) * 100}%` }} /> : null,
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {parts.map((p) => (
            <Tile key={p.label} {...p} />
          ))}
          <Tile label="Compute this month" cents={t.computeSpentCents} swatch="bg-mist/30" />
        </div>
      </section>

      <section aria-label="By strategy">
        <SectionTitle right={<span className="text-[11px] text-mist/35">{strategies.length} total</span>}>By strategy</SectionTitle>
        {strategies.length ? (
          <ul className="mt-2 divide-y divide-line/70">
            {strategies.slice(0, 8).map((s) => {
              const net = s.realizedRevenueCents - s.realizedExpensesCents;
              const st = STRATEGY_STATUS[s.status];
              return (
                <li key={s.id} className="awa-arrive py-2.5">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-mist/90">{s.name}</p>
                    <Money cents={net} sign className="text-[13px] font-semibold" />
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <Chip tone={st.tone}>{st.label}</Chip>
                    <span className="truncate text-[11px] text-mist/40">
                      {humanize(String(s.category))} · <Money cents={s.allocatedCents} tone="none" /> deployed
                    </span>
                    <div className="ml-auto h-1 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                      <div className={`h-full rounded-full ${net >= 0 ? 'bg-gain/80' : 'bg-loss/80'}`} style={{ width: `${(Math.abs(net) / maxNet) * 100}%` }} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="mt-3">
            <EmptyState icon={<TrendingUp className="size-4" />} title="No strategies yet">
              Your agent proposes its first strategy after a research cycle.
            </EmptyState>
          </div>
        )}
      </section>

      <section aria-label="Money log">
        <SectionTitle>Money log</SectionTitle>
        <div className="mt-3 flex gap-1.5" role="group" aria-label="Filter the money log">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setFilter(f.id);
                setLimit(25);
              }}
              aria-pressed={filter === f.id}
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${filter === f.id ? 'bg-mist text-midnight' : 'bg-surface-2 text-mist/55 hover:text-mist'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {entries.length ? (
          <Card className="mt-3 px-2.5">
            <ul className="divide-y divide-line/70">
              {entries.slice(0, limit).map((e) => (
                <LedgerRow key={e.id} entry={e} strategy={e.strategyId ? byId.get(e.strategyId) : undefined} now={now} />
              ))}
            </ul>
            {entries.length > limit ? (
              <button type="button" onClick={() => setLimit((n) => n + 25)} className="w-full border-t border-line py-2.5 text-[12px] text-mist/50 hover:text-mist">
                Show more ({entries.length - limit} left)
              </button>
            ) : null}
          </Card>
        ) : (
          <div className="mt-3">
            <EmptyState icon={<Wallet className="size-4" />} title="Nothing here yet">
              {filter === 'losses' ? 'No losses so far. The risk engine caps what any one strategy can lose.' : 'Entries appear as your agent moves money.'}
            </EmptyState>
            {filter === 'all' ? (
              <div className="mt-3 flex justify-center">
                <Button variant="primary" size="sm" onClick={() => openFunds('deposit')}>
                  <ArrowDownToLine className="size-3.5" aria-hidden />
                  Add funds
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
