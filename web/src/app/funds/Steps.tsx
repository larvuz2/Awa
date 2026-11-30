/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The live progress of money on the move, as a short vertical list of steps: done ones checked,
 * the current one spinning with a line of what is happening, later ones quiet.
 *
 * Add funds and Withdraw both draw one, from the status a `deposit.updated` or
 * `withdrawal.updated` event last reported, so the list advances as the stream does and never
 * runs ahead of what the chain or the provider said.
 * @module
 */
import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Spinner } from '../ui.tsx';

/** One step. */
export interface Step {
  label: string;
  /** What the step means, shown while it is the current one. */
  detail?: ReactNode;
}

/** Props of {@link Steps}. */
export interface StepsProps {
  steps: Step[];
  /** The index of the step in progress; `steps.length` once every step is done. */
  current: number;
  /** The current step failed or lapsed: it is marked so, and nothing spins. */
  failed?: boolean;
}

/**
 * Renders the steps.
 *
 * @returns An ordered list, announced as it changes.
 */
export function Steps({ steps, current, failed = false }: StepsProps) {
  return (
    <ol className="space-y-0" aria-live="polite">
      {steps.map((step, i) => {
        const done = i < current;
        const now = i === current;
        const last = i === steps.length - 1;
        return (
          <li key={step.label} className="relative flex gap-3 pb-3.5 last:pb-0" aria-current={now ? 'step' : undefined}>
            {!last ? <span className={`absolute top-6 bottom-0 left-[11px] w-px ${done ? 'bg-gain/50' : 'bg-line'}`} aria-hidden /> : null}
            <span
              className={`relative grid size-6 shrink-0 place-items-center rounded-full ring-1 ring-inset transition ${
                done ? 'bg-gain/15 text-gain ring-gain/40' : now && failed ? 'bg-loss/15 text-loss ring-loss/40' : now ? 'bg-amber/12 text-amber ring-amber/40' : 'bg-surface-2 text-mist/30 ring-line'
              }`}
            >
              {done ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : now && failed ? <X className="size-3.5" strokeWidth={3} aria-hidden /> : now ? <Spinner className="size-3.5" /> : <span className="size-1.5 rounded-full bg-current" aria-hidden />}
            </span>
            <div className="min-w-0 pt-0.5">
              <p className={`text-[13px] font-medium ${done ? 'text-mist/80' : now ? 'text-mist' : 'text-mist/35'}`}>
                {step.label}
                <span className="sr-only">{done ? ', done' : now ? (failed ? ', stopped' : ', in progress') : ''}</span>
              </p>
              {now && step.detail ? <p className="awa-fade-in mt-0.5 text-[12px] leading-snug text-mist/50">{step.detail}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
