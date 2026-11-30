/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A faithful, hand-built picture of the app: the conversation with the agent on the left (its
 * messages, the tools it ran, the specialist it spawned, and a decision waiting on the risk checks
 * and the owner), and the live panel on the right (earnings and the money log, the specialists, and
 * the screenshot vault).
 *
 * It is built from the same tokens as the app rather than shown as an image, so it stays sharp at
 * every width and costs no download. Two things respond to the visitor: the panel's tabs, and the
 * decision's Approve and Decline, which play what the app does next (the swap executes on-chain,
 * its proof lands in the vault) so a visitor feels the approval step instead of reading about it.
 * The figures are an example in paper mode, and they are consistent with each other: what the risk
 * checks quote is what the panel shows, and they are worded the way the risk engine words them.
 * @module
 */
import { DEFAULT_POLICY, formatUsd, type AgentState } from '@awa/core';
import {
  ArrowLeftRight,
  BadgeCheck,
  Check,
  Cpu,
  ImageIcon,
  PiggyBank,
  SendHorizontal,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AgentMotion, AwaMark, STATE_LABEL, type MarkMotion } from '../../motion/index.ts';
import { useReducedMotion } from '../hooks.ts';
import { MoneyRow, type MoneyEntry } from './MoneyRow.tsx';
import { Sparkline } from './Sparkline.tsx';

/** The treasury the example shows, in cents; available + deployed + protected = net worth. */
const TREASURY = { net: 104_782, available: 57_240, deployed: 7_542, protected: 40_000, start: 100_000 };

/** The decision's figures, in cents, under the policy a new account starts with. */
const DECISION = {
  amount: 6_400,
  maxLoss: 640,
  expected: 380,
  compute: 42,
  autoApprove: DEFAULT_POLICY.autoApproveLimitCents,
  dailyLoss: DEFAULT_POLICY.dailyLossLimitCents,
};

/** The risk checks the engine ran on the decision, as it words them. */
const CHECKS: { name: string; detail: string }[] = [
  { name: 'Available capital', detail: `${formatUsd(DECISION.amount)} of ${formatUsd(TREASURY.available)} available` },
  { name: 'Concentration', detail: `${formatUsd(DECISION.amount)} in one strategy, limit ${formatUsd(Math.round(TREASURY.net * DEFAULT_POLICY.maxStrategyFraction))} (${Math.round(DEFAULT_POLICY.maxStrategyFraction * 100)}%)` },
  { name: 'Protected reserve', detail: `${formatUsd(TREASURY.protected)} stays untouched` },
  { name: 'Daily loss limit', detail: `worst case ${formatUsd(DECISION.maxLoss)}, ${formatUsd(DECISION.dailyLoss)} left today` },
  { name: 'Return on intelligence', detail: `expects ${formatUsd(DECISION.expected)} for ${formatUsd(DECISION.compute)} of compute` },
];

/** The money log in the panel, newest first. */
const LOG: (MoneyEntry & { when: string })[] = [
  { label: 'Savings interest', source: 'Digital-dollar savings · Base', cents: 142, status: 'verified', icon: PiggyBank, when: '9m' },
  { label: 'ETH position up', source: 'Ether · not sold yet', cents: 860, status: 'claimed', icon: TrendingUp, when: '22m' },
  { label: 'ETH swap closed', source: 'Ether · Base', cents: 1_240, status: 'verified', icon: ArrowLeftRight, when: '1h' },
  { label: 'Research · Market Scout', source: 'Agent compute', cents: -11, status: 'verified', icon: Cpu, when: '1h' },
  { label: 'BTC swap closed', source: 'Bitcoin · Base', cents: -312, status: 'verified', icon: TrendingDown, when: '3h' },
  { label: 'Vault interest', source: 'Digital-dollar savings · Base', cents: 96, status: 'verified', icon: PiggyBank, when: '5h' },
];

/** Thirty days of net worth, in cents, ending at the treasury's net worth. */
const MONTH = [
  100_000, 99_880, 100_040, 100_210, 100_150, 100_420, 100_380, 100_760, 100_690, 101_020, 101_350, 101_210, 101_640, 101_900, 101_780, 102_260, 102_540,
  102_390, 102_880, 103_140, 103_020, 103_420, 103_690, 103_560, 103_980, 104_230, 104_120, 104_460, 104_650, 104_782,
];

/** Where the decision stands, as the visitor plays it. */
type Approval = 'waiting' | 'executing' | 'done' | 'declined';

/**
 * Renders the app window.
 *
 * @returns A labeled figure holding the conversation and the live panel.
 */
export function AppMock() {
  const reduced = useReducedMotion();
  const [approval, setApproval] = useState<Approval>('waiting');

  useEffect(() => {
    if (approval !== 'executing') return;
    if (reduced) {
      setApproval('done');
      return;
    }
    const timer = window.setTimeout(() => setApproval('done'), 2600);
    return () => window.clearTimeout(timer);
  }, [approval, reduced]);

  const state: AgentState = approval === 'executing' ? 'executing' : approval === 'done' ? 'income' : approval === 'declined' ? 'thinking' : 'deep_reasoning';

  return (
    <figure
      aria-label="An example of the AWA app: the conversation with your agent and its live earnings panel"
      className="relative overflow-hidden rounded-[22px] bg-surface-0 text-left shadow-[0_60px_120px_-40px_rgb(122_0_255/0.45),0_30px_60px_-30px_rgb(0_0_0/0.8)] ring-1 ring-white/10"
    >
      <WindowBar state={state} />
      <div className="grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Conversation approval={approval} onDecide={setApproval} state={state} />
        <Panel approved={approval === 'done'} />
      </div>
    </figure>
  );
}

/**
 * The window's title bar: the traffic lights, the session, and the agent's state.
 *
 * @returns The top strip of the window.
 */
function WindowBar({ state }: { state: AgentState }) {
  return (
    <div className="flex h-12 items-center gap-3 border-b border-line bg-surface-1/80 px-4">
      <span className="flex gap-1.5" aria-hidden="true">
        <span className="size-3 rounded-full bg-white/12" />
        <span className="size-3 rounded-full bg-white/12" />
        <span className="size-3 rounded-full bg-white/12" />
      </span>
      <span className="ml-2 flex min-w-0 items-center gap-2 text-[0.8rem] text-white/60">
        <AwaMark className="w-5 shrink-0 text-white" />
        <span className="truncate font-medium text-white/85">Principal agent</span>
        <span className="hidden text-white/35 sm:inline">· savings and Ether</span>
      </span>
      <span className="ml-auto flex items-center gap-2">
        <span className="hidden items-center gap-2 rounded-full bg-white/5 py-1 pr-2.5 pl-2 text-[0.7rem] text-white/70 ring-1 ring-white/8 sm:flex">
          <AgentMotion state={state} className="h-3.5 w-8 text-white" />
          {STATE_LABEL[state]}
        </span>
        <span className="rounded-full bg-dawn/10 px-2.5 py-1 text-[0.66rem] font-semibold tracking-[0.12em] text-dawn uppercase ring-1 ring-dawn/20">Paper</span>
      </span>
    </div>
  );
}

/**
 * The conversation: the owner's goal, the agent's plan, its tool runs, the specialist, and the
 * decision with its risk checks.
 *
 * @param approval Where the decision stands.
 * @param onDecide Called with the owner's choice.
 * @returns The left column of the window.
 */
function Conversation({ approval, onDecide, state }: { approval: Approval; onDecide: (a: Approval) => void; state: AgentState }) {
  return (
    <div className="flex min-w-0 flex-col border-line lg:border-r">
      <ol className="flex flex-col gap-4 p-4 text-[0.86rem] leading-relaxed text-white/80 sm:p-6">
        <li className="rounded-xl bg-white/[0.04] px-4 py-3 ring-1 ring-white/8">
          <span className="mr-2 font-mono text-amber" aria-hidden="true">
            &gt;
          </span>
          <span className="sr-only">You: </span>
          Grow my {formatUsd(TREASURY.start).replace('.00', '')}. Keep {formatUsd(TREASURY.protected).replace('.00', '')} safe, and ask me before anything over{' '}
          {formatUsd(DECISION.autoApprove).replace('.00', '')}.
        </li>

        <li className="flex gap-3">
          <AgentAvatar motion="neural" />
          <p className="min-w-0">
            <span className="sr-only">Agent: </span>
            Got it. Digital-dollar savings pay steady interest and can be withdrawn any time, so most of it starts there. I’ll look for an edge in Ether with the rest.
          </p>
        </li>

        <li className="space-y-2.5 pl-10">
          <ToolRow done name="Research" arg="USDC savings vaults on Base" result="4 audited vaults · 4.6% to 5.1% a year · withdraw any time" />
          <ToolRow done name="Spawn" arg="Market Scout" result="researcher · reading Ether’s trend and funding rates" />
        </li>

        <li className="pl-10">
          <SubagentCard />
        </li>

        <li className="pl-10">
          <ToolRow done name="Analyze" arg="ETH swap on Base" result={`p=0.55 · expects ${formatUsd(DECISION.expected)} in 30 days · stop at −${formatUsd(DECISION.maxLoss)}`} />
        </li>

        <li className="pl-0 sm:pl-10">
          <DecisionCard approval={approval} onDecide={onDecide} />
        </li>

        {(approval === 'executing' || approval === 'done') && (
          <li className="awa-arrive space-y-2.5 pl-10">
            <ToolRow
              done={approval === 'done'}
              name="Swap"
              arg="USDC → ETH on Base"
              result={approval === 'done' ? `Filled ${formatUsd(DECISION.amount)} · tx 0x8f3a…91c2 · proof saved to vault` : 'Executing on-chain…'}
            />
          </li>
        )}
        {approval === 'declined' && (
          <li className="awa-arrive flex gap-3">
            <AgentAvatar motion="neural" />
            <p className="min-w-0">Understood — nothing moved. The money stays in savings, and I logged why.</p>
          </li>
        )}
      </ol>

      <div className="mt-auto border-t border-line p-3 sm:p-4" aria-hidden="true">
        <div className="flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5 ring-1 ring-line">
          <AgentMotion state={state} className="h-3.5 w-8 shrink-0 text-white/80" />
          <span className="flex-1 truncate text-[0.82rem] text-white/35">Message your agent…</span>
          <span className="grid size-7 place-items-center rounded-lg bg-white/8 text-white/50">
            <SendHorizontal className="size-3.5" />
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The agent's avatar beside its messages: the mark in a dark tile.
 *
 * @returns A decorative tile.
 */
function AgentAvatar({ motion }: { motion: MarkMotion }) {
  return (
    <span aria-hidden="true" className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-surface-2 ring-1 ring-line">
      <AwaMark motion={motion} className="w-5 text-white" />
    </span>
  );
}

/**
 * One tool run, worded the way a coding agent's transcript shows it: a status dot, the tool and its
 * argument, and its result on the line below.
 *
 * @returns Two lines in monospace.
 */
function ToolRow({ name, arg, result, done }: { name: string; arg: string; result: string; done: boolean }) {
  return (
    <div className="font-mono text-[0.76rem] leading-relaxed">
      <p className="flex items-start gap-2">
        <span aria-hidden="true" className={`mt-[0.45em] size-2 shrink-0 rounded-full ${done ? 'bg-gain' : 'lp-live-dot bg-amber'}`} />
        <span className="min-w-0">
          <span className="font-semibold text-white/90">{name}</span>
          <span className="text-white/45">({arg})</span>
          <span className="sr-only">{done ? ', done' : ', running'}</span>
        </span>
      </p>
      <p className="flex gap-2 pl-1 text-white/45">
        <span aria-hidden="true" className="text-white/25">
          ⎿
        </span>
        <span className={`min-w-0 ${done ? '' : 'awa-shimmer-text'}`}>{result}</span>
      </p>
    </div>
  );
}

/**
 * The specialist the agent spawned, finished, with what it found and what it cost.
 *
 * @returns A card.
 */
function SubagentCard() {
  return (
    <div className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-9 place-items-center rounded-xl bg-surface-3 ring-1 ring-line">
          <AwaMark motion="chromatic" className="w-6 text-white" />
        </span>
        <div className="min-w-0">
          <p className="text-[0.86rem] font-semibold text-white">Market Scout</p>
          <p className="text-[0.72rem] text-white/45">Researcher · spawned by your agent</p>
        </div>
        <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-gain/10 px-2 py-0.5 text-[0.7rem] font-semibold text-gain ring-1 ring-gain/20">
          <Check className="size-3" strokeWidth={3} aria-hidden="true" />
          Done
        </span>
      </div>
      <p className="mt-3 text-[0.82rem] leading-relaxed text-white/70">
        Ether held its support three times this week and funding turned neutral. A small position with a tight stop has the edge; Bitcoin does not, yet.
      </p>
      <p className="mt-3 font-mono text-[0.7rem] text-white/40">2m 14s · 18 sources · {formatUsd(11)} compute</p>
    </div>
  );
}

/**
 * The decision: what the agent proposes, why, the risk engine's checks, and the owner's choice.
 *
 * @returns A highlighted card whose footer follows the approval's state.
 */
function DecisionCard({ approval, onDecide }: { approval: Approval; onDecide: (a: Approval) => void }) {
  const titleId = useId();
  const waiting = approval === 'waiting';
  return (
    <section
      aria-labelledby={titleId}
      className="lp-gradient-ring rounded-2xl bg-[linear-gradient(180deg,rgb(255_138_0/0.08),rgb(122_0_255/0.05))] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[0.66rem] font-semibold tracking-[0.18em] text-amber uppercase">
          {waiting ? 'Decision · needs your approval' : approval === 'declined' ? 'Decision · declined' : 'Decision · approved by you'}
        </p>
        <span className="ml-auto inline-flex items-center gap-1 text-[0.7rem] font-medium text-white/50">
          <ShieldCheck className="size-3.5 text-gain" aria-hidden="true" />
          {CHECKS.length} of {CHECKS.length} checks passed
        </span>
      </div>
      <div className="mt-2 flex items-start justify-between gap-4">
        <h4 id={titleId} className="text-[1rem] leading-snug font-semibold tracking-[-0.01em] text-white">
          Buy {formatUsd(DECISION.amount)} of Ether on Base
        </h4>
        <p className="tabular shrink-0 text-[1.05rem] font-semibold text-white">{formatUsd(DECISION.amount)}</p>
      </div>
      <p className="mt-2 text-[0.82rem] leading-relaxed text-white/65">
        A small position while the trend holds, swapped from digital dollars on Base. A stop sells it back to USDC 10% below the entry, so the most it can lose is{' '}
        {formatUsd(DECISION.maxLoss)}.
      </p>
      <ul className="mt-3.5 grid gap-x-4 gap-y-2 sm:grid-cols-2">
        {CHECKS.map((c) => (
          <li key={c.name} className="flex items-start gap-2 text-[0.76rem]">
            <span aria-hidden="true" className="mt-px grid size-4 shrink-0 place-items-center rounded-full bg-gain/15 text-gain">
              <Check className="size-2.5" strokeWidth={3.5} />
            </span>
            <span className="min-w-0">
              <span className="font-medium text-white/85">{c.name}</span>
              <span className="sr-only">: passed, </span>
              <span className="block text-white/45">{c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/8 pt-4">
        {waiting ? (
          <>
            <button
              type="button"
              onClick={() => onDecide('executing')}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-[0.82rem] font-semibold text-midnight transition-colors hover:bg-dawn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              <Check className="size-4" strokeWidth={2.6} aria-hidden="true" />
              Approve {formatUsd(DECISION.amount)}
            </button>
            <button
              type="button"
              onClick={() => onDecide('declined')}
              className="inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[0.82rem] font-semibold text-white/80 ring-1 ring-white/15 transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              <X className="size-4" aria-hidden="true" />
              Decline
            </button>
            <p className="w-full text-[0.72rem] text-white/45 sm:ml-auto sm:w-auto">Over your {formatUsd(DECISION.autoApprove).replace('.00', '')} auto-approve limit, so it waits for you.</p>
          </>
        ) : (
          <p role="status" className="flex items-center gap-2 text-[0.8rem] text-white/70">
            {approval === 'declined' ? (
              <>
                <X className="size-4 text-loss" aria-hidden="true" />
                Declined by you. Nothing was spent.
              </>
            ) : (
              <>
                <BadgeCheck className="size-4 text-gain" aria-hidden="true" />
                Approved by you · {approval === 'done' ? 'executed and verified' : 'executing now'}
              </>
            )}
            <button
              type="button"
              onClick={() => onDecide('waiting')}
              className="ml-2 rounded text-[0.72rem] text-white/40 underline underline-offset-2 hover:text-white/70 focus-visible:outline-2 focus-visible:outline-amber"
            >
              Replay
            </button>
          </p>
        )}
      </div>
    </section>
  );
}

/** A tab of the panel. */
type Tab = 'earnings' | 'agents' | 'vault';

const TABS: { id: Tab; label: string }[] = [
  { id: 'earnings', label: 'Earnings' },
  { id: 'agents', label: 'Specialists' },
  { id: 'vault', label: 'Vault' },
];

/**
 * The live panel: earnings and the money log, the specialists, and the screenshot vault, as tabs.
 *
 * @param approved Whether the visitor approved the decision, which adds its evidence to the vault.
 * @returns The right column of the window.
 */
function Panel({ approved }: { approved: boolean }) {
  const [tab, setTab] = useState<Tab>('earnings');
  const base = useId();
  const onKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = TABS[(i + step + TABS.length) % TABS.length];
    setTab(next.id);
    document.getElementById(`${base}-${next.id}-tab`)?.focus();
  };
  return (
    <div className="min-w-0 border-t border-line bg-surface-1/60 lg:border-t-0">
      <div role="tablist" aria-label="Live panel" className="flex gap-1 border-b border-line px-3 pt-3 sm:px-4" onKeyDown={onKey}>
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`${base}-${t.id}-tab`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls={`${base}-${t.id}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            className={`-mb-px rounded-t-lg border-b-2 px-3 pb-2.5 text-[0.8rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-amber ${tab === t.id ? 'border-amber text-white' : 'border-transparent text-white/45 hover:text-white/75'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id={`${base}-${tab}-panel`} role="tabpanel" aria-labelledby={`${base}-${tab}-tab`} className="p-4 sm:p-5">
        {tab === 'earnings' && <EarningsTab />}
        {tab === 'agents' && <AgentsTab />}
        {tab === 'vault' && <VaultTab approved={approved} />}
      </div>
    </div>
  );
}

/**
 * The earnings tab: net worth, its month, where the money sits, and the money log.
 *
 * @returns The tab's content.
 */
function EarningsTab() {
  const gain = TREASURY.net - TREASURY.start;
  const claimed = LOG.filter((e) => e.status === 'claimed').reduce((s, e) => s + e.cents, 0);
  return (
    <div>
      <p className="text-[0.68rem] font-medium tracking-[0.18em] text-white/45 uppercase">Net worth</p>
      <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <p className="tabular text-[2.1rem] leading-none font-semibold tracking-[-0.04em] text-white">{formatUsd(TREASURY.net)}</p>
        <p className="flex items-center gap-1 pb-0.5 text-[0.78rem] font-medium text-gain">
          <TrendingUp className="size-3.5" aria-hidden="true" />
          <span className="tabular">
            {formatUsd(gain, { sign: true })} · +{((gain / TREASURY.start) * 100).toFixed(1)}%
          </span>
          <span className="text-white/40">in 30 days</span>
        </p>
      </div>
      <Sparkline values={MONTH} className="mt-3 h-auto w-full" label={`Net worth over 30 days, from ${formatUsd(TREASURY.start)} to ${formatUsd(TREASURY.net)}`} />
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {(
          [
            ['Available', TREASURY.available, 'text-white'],
            ['Deployed', TREASURY.deployed, 'text-white'],
            ['Protected', TREASURY.protected, 'text-dawn'],
          ] as const
        ).map(([label, cents, color]) => (
          <div key={label} className="rounded-xl bg-surface-2 px-3 py-2.5 ring-1 ring-line">
            <dt className="text-[0.66rem] text-white/45">{label}</dt>
            <dd className={`tabular mt-0.5 text-[0.86rem] font-semibold ${color}`}>{formatUsd(cents)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex items-center justify-between">
        <p className="text-[0.68rem] font-medium tracking-[0.18em] text-white/45 uppercase">Money log</p>
        <p className="text-[0.68rem] text-white/40">Wins and losses</p>
      </div>
      <ul className="divide-y divide-white/6">
        {LOG.map((e) => (
          <MoneyRow key={e.label} entry={e} when={e.when} />
        ))}
      </ul>
      <p className="mt-2 rounded-lg bg-amber/8 px-3 py-2 text-[0.72rem] leading-snug text-dawn/80 ring-1 ring-amber/15">
        {formatUsd(claimed)} claimed is not counted in your net worth until the payout is verified.
      </p>
    </div>
  );
}

/** A specialist in the agents tab. */
interface Specialist {
  name: string;
  role: string;
  task: string;
  state: AgentState;
  status: string;
}

const SPECIALISTS: Specialist[] = [
  { name: 'Market Scout', role: 'Researcher', task: 'Read Ether’s trend and funding', state: 'idle', status: 'Done' },
  { name: 'Yield Analyst', role: 'Analyst', task: 'Compared 4 USDC vaults on Base', state: 'idle', status: 'Done' },
  { name: 'Executor', role: 'Executor', task: 'Sizing the swap within your limits', state: 'researching', status: 'Working' },
  { name: 'Risk Reviewer', role: 'Risk', task: 'Watching the position’s stop', state: 'thinking', status: 'Watching' },
];

/**
 * The specialists tab: who the agent spawned, what each did, and what each is doing now.
 *
 * @returns The tab's content.
 */
function AgentsTab() {
  return (
    <ul className="space-y-2.5">
      {SPECIALISTS.map((s) => (
        <li key={s.name} className="flex items-center gap-3 rounded-xl bg-surface-2 p-3 ring-1 ring-line">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-3 ring-1 ring-line">
            <AgentMotion state={s.state} className="w-7 text-white" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[0.84rem] font-semibold text-white">
              {s.name} <span className="font-normal text-white/40">· {s.role}</span>
            </span>
            <span className="block truncate text-[0.74rem] text-white/50">{s.task}</span>
          </span>
          <span className={`shrink-0 text-[0.7rem] font-semibold ${s.status === 'Done' ? 'text-gain' : 'text-amber'}`}>{s.status}</span>
        </li>
      ))}
    </ul>
  );
}

/** A piece of evidence in the vault. */
interface Evidence {
  title: string;
  detail: string;
  when: string;
  accent: string;
}

const EVIDENCE: Evidence[] = [
  { title: 'Savings interest', detail: '+$1.42 · on-chain', when: '9m', accent: 'from-gain/40' },
  { title: 'ETH swap closed', detail: '+$12.40 · transaction', when: '1h', accent: 'from-violet/50' },
  { title: 'BTC swap closed', detail: '−$3.12 · transaction', when: '3h', accent: 'from-sunset/40' },
  { title: 'Vault deposit', detail: '$400.00 · transaction', when: '5h', accent: 'from-amber/40' },
];

/**
 * The vault tab: the screenshots and receipts behind each verified amount.
 *
 * @param approved Adds the listing the visitor approved at the top.
 * @returns The tab's content.
 */
function VaultTab({ approved }: { approved: boolean }) {
  const items = approved ? [{ title: 'ETH swap filled', detail: `${formatUsd(DECISION.amount)} · Base`, when: 'now', accent: 'from-dawn/50' }, ...EVIDENCE.slice(0, 3)] : EVIDENCE;
  return (
    <div>
      <ul className="grid grid-cols-2 gap-2.5">
        {items.map((e, i) => (
          <li key={e.title} className={`overflow-hidden rounded-xl bg-surface-2 ring-1 ring-line ${approved && i === 0 ? 'awa-arrive' : ''}`}>
            <Shot accent={e.accent} />
            <div className="p-2.5">
              <p className="flex items-center gap-1 text-[0.76rem] font-semibold text-white">
                <ImageIcon className="size-3 text-white/40" aria-hidden="true" />
                {e.title}
              </p>
              <p className="mt-0.5 truncate text-[0.68rem] text-white/45">
                {e.detail} · {e.when}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex items-center gap-1.5 text-[0.72rem] text-white/45">
        <BadgeCheck className="size-3.5 text-gain" aria-hidden="true" />
        Every verified amount links to its evidence.
      </p>
    </div>
  );
}

/**
 * A screenshot thumbnail, drawn as the outline of a page with a tinted header.
 *
 * @returns A decorative block.
 */
function Shot({ accent }: { accent: string }): ReactNode {
  return (
    <div aria-hidden="true" className={`relative aspect-[16/10] bg-gradient-to-br ${accent} to-surface-3 p-2.5`}>
      <div className="h-full rounded-md bg-surface-0/80 p-2">
        <div className="h-1.5 w-1/2 rounded-full bg-white/25" />
        <div className="mt-1.5 h-1.5 w-1/3 rounded-full bg-white/12" />
        <div className="mt-2.5 flex gap-1.5">
          <div className="h-5 flex-1 rounded bg-white/8" />
          <div className="h-5 w-1/4 rounded bg-gain/30" />
        </div>
      </div>
    </div>
  );
}
