/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A decision as a card: what the agent wants to do, with how much, what it expects, what it could
 * lose, how sure it is, and what the risk engine said, check by check.
 *
 * A decision waiting for the user carries Approve and Decline, which call the client and show the
 * outcome as a toast; the engine re-runs the risk checks when it executes, so approving a stale
 * decision can still be blocked, and the card then shows that. A live decision waiting on its
 * venue's fill reads "Executing on-chain" with a spinner until the chain answers. Elsewhere the checks and the
 * rationale fold away behind a summary line, so the history stays scannable.
 * @module
 */
import { formatUsd, type Decision, type DecisionKind } from '@awa/core';
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  CirclePause,
  Microscope,
  Plug,
  Scale,
  ShieldCheck,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { DECISION_STATUS, percent, timeAgo } from '../../lib/format.ts';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Chip, Money, Spinner } from '../ui.tsx';

/** The icon and word of each kind of decision. */
const KIND: Record<DecisionKind, { icon: LucideIcon; label: string }> = {
  allocate: { icon: ArrowRightLeft, label: 'Allocate' },
  execute: { icon: Zap, label: 'Execute' },
  research: { icon: Microscope, label: 'Research' },
  retire: { icon: CirclePause, label: 'Retire' },
  integrate: { icon: Plug, label: 'Integrate' },
  rebalance: { icon: Scale, label: 'Rebalance' },
};

/**
 * Renders the risk engine's checks.
 *
 * @returns A list, one row per check with its verdict.
 */
export function RiskChecks({ checks }: { checks: Decision['checks'] }) {
  return (
    <ul className="space-y-1.5">
      {checks.map((c) => (
        <li key={c.name} className="flex items-start gap-2 text-[12.5px] leading-snug">
          <span className={`mt-px grid size-4 shrink-0 place-items-center rounded-full ${c.passed ? 'bg-gain/15 text-gain' : 'bg-loss/15 text-loss'}`}>
            {c.passed ? <Check className="size-2.5" strokeWidth={3} aria-label="Passed" /> : <X className="size-2.5" strokeWidth={3} aria-label="Failed" />}
          </span>
          <span className="min-w-0">
            <span className="font-medium text-mist/85">{c.name}</span>
            {c.detail ? <span className="text-mist/45"> · {c.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Renders a confidence as a labeled bar.
 *
 * @returns A meter.
 */
export function Confidence({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between text-[11px] text-mist/45">
        <span>Confidence</span>
        <span className="tabular text-mist/80">{percent(clamped)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped * 100)} aria-label="Confidence">
        <div className="awa-gradient h-full rounded-full" style={{ width: `${clamped * 100}%` }} />
      </div>
    </div>
  );
}

/** One figure of a decision. */
function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-mist/40">{label}</p>
      <p className="mt-0.5 truncate text-sm font-medium text-mist">{children}</p>
    </div>
  );
}

/** Props of {@link DecisionCard}. */
export interface DecisionCardProps {
  decision: Decision;
  /** Folds the checks and rationale behind a toggle. */
  collapsible?: boolean;
  now?: number;
}

/**
 * Renders a decision, with its approval buttons when it waits for the user.
 *
 * @returns A card.
 */
export function DecisionCard({ decision: d, collapsible = false, now = Date.now() }: DecisionCardProps) {
  const { ws, snapshot } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [open, setOpen] = useState(!collapsible);
  const kind = KIND[d.kind] ?? KIND.execute;
  const KindIcon = kind.icon;
  const status = DECISION_STATUS[d.status];
  const waiting = d.status === 'awaiting_approval';
  const passed = d.checks.filter((c) => c.passed).length;
  const strategy = d.strategyId ? snapshot.strategies.find((s) => s.id === d.strategyId) : undefined;

  const act = async (which: 'approve' | 'reject') => {
    setBusy(which);
    try {
      if (which === 'approve') await ws.approve(d.id);
      else await ws.reject(d.id);
      toast({
        tone: which === 'approve' ? 'success' : 'info',
        title: which === 'approve' ? 'Approved' : 'Declined',
        body: which === 'approve' ? `${d.title}. The risk engine checks it once more as it executes.` : `${d.title}. Your agent will look for something else.`,
      });
    } catch (err) {
      toast({ tone: 'error', title: which === 'approve' ? 'Could not approve' : 'Could not decline', body: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`awa-arrive overflow-hidden rounded-2xl border bg-surface-1 ${waiting ? 'border-amber/40 shadow-[0_0_0_1px_rgb(255_138_0/0.08),0_12px_40px_-18px_rgb(255_138_0/0.45)]' : 'border-line'}`}>
      <div className="p-3.5">
        <div className="flex items-start gap-3">
          <div className={`grid size-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${waiting ? 'bg-amber/12 text-amber ring-amber/30' : 'bg-surface-3 text-mist/70 ring-line'}`}>
            <KindIcon className="size-4" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[11px] font-medium tracking-wide text-mist/40 uppercase">{kind.label}</span>
              {strategy ? <span className="truncate text-[11px] text-mist/35">· {strategy.name}</span> : null}
              <span className="ml-auto flex items-center gap-1.5">
                {d.autopilot ? (
                  <Chip tone="amber" className="gap-0.5">
                    <Zap className="size-3" aria-hidden />
                    YOLO
                  </Chip>
                ) : null}
                <Chip tone={status.tone}>
                  {d.status === 'executing' ? <Spinner className="size-3" /> : null}
                  {status.label}
                </Chip>
              </span>
            </div>
            <p className="mt-1 text-[15px] leading-snug font-medium text-mist">{d.title}</p>
            <p className="mt-0.5 text-[11px] text-mist/35">{timeAgo(d.at, now)}</p>
          </div>
        </div>

        {d.amountCents !== undefined || d.expectedReturnCents !== undefined || d.maxLossCents !== undefined ? (
          <div className="mt-3 grid grid-cols-3 gap-3 rounded-xl bg-surface-2 px-3 py-2.5">
            <Figure label="Amount">{d.amountCents !== undefined ? <Money cents={d.amountCents} tone="none" /> : '—'}</Figure>
            <Figure label="Expected">{d.expectedReturnCents !== undefined ? <Money cents={d.expectedReturnCents} sign /> : '—'}</Figure>
            <Figure label="Max loss">
              {d.maxLossCents !== undefined ? <span className="tabular text-loss/90">{d.maxLossCents > 0 ? `−${formatUsd(d.maxLossCents)}` : formatUsd(0)}</span> : '—'}
            </Figure>
          </div>
        ) : null}

        <div className="mt-3">
          <Confidence value={d.confidence} />
        </div>

        {collapsible ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="mt-3 flex w-full items-center gap-2 text-left text-[12px] text-mist/50 hover:text-mist/80"
          >
            <ShieldCheck className={`size-3.5 ${passed === d.checks.length ? 'text-gain' : 'text-loss'}`} aria-hidden />
            <span>
              {passed} of {d.checks.length} risk checks passed
            </span>
            <ChevronDown className={`ml-auto size-3.5 transition ${open ? 'rotate-180' : ''}`} aria-hidden />
          </button>
        ) : null}

        {open ? (
          <div className={`space-y-3 ${collapsible ? 'awa-fade-in mt-2.5' : 'mt-3'}`}>
            {d.checks.length ? (
              <div>
                {!collapsible ? <p className="mb-1.5 text-[11px] text-mist/40">Risk engine · {passed} of {d.checks.length} passed</p> : null}
                <RiskChecks checks={d.checks} />
              </div>
            ) : null}
            {d.rationale ? <p className="border-l-2 border-line pl-3 text-[13px] leading-relaxed text-mist/60">{d.rationale}</p> : null}
          </div>
        ) : null}
      </div>

      {waiting ? (
        <div className="flex items-center gap-2 border-t border-amber/20 bg-amber/[0.04] px-3.5 py-2.5">
          <p className="mr-auto text-[12px] text-amber/90">Waiting for your approval</p>
          <Button size="sm" variant="ghost" onClick={() => void act('reject')} disabled={busy !== null}>
            {busy === 'reject' ? 'Declining…' : 'Decline'}
          </Button>
          <Button size="sm" variant="primary" onClick={() => void act('approve')} disabled={busy !== null}>
            <Check className="size-3.5" aria-hidden />
            {busy === 'approve' ? 'Approving…' : 'Approve'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
