/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A specialist the principal agent spawned, as a card: the role, the task, what it is doing now,
 * and, once done, its conclusion and what it cost.
 *
 * While it spawns, the kinetic swarm plays its `multiply` shape (one agent becoming several); while
 * it works, the activity line shimmers; a finished card settles into its result. The same card
 * appears inline in the conversation and, with `compact`, in the Agents tab.
 * @module
 */
import type { Subagent, SubagentRole } from '@awa/core';
import { ChartLine, Hammer, LoaderCircle, ShieldCheck, Telescope, Zap, type LucideIcon } from 'lucide-react';
import { KineticMark } from '../../motion/index.ts';
import { duration, humanize, SUBAGENT_STATUS } from '../../lib/format.ts';
import { Chip, Money } from '../ui.tsx';

/** The icon and accent of each specialist. */
export const ROLE: Record<SubagentRole, { icon: LucideIcon; accent: string; label: string }> = {
  researcher: { icon: Telescope, accent: 'text-[#b88aff] bg-violet/15 ring-violet/30', label: 'Researcher' },
  analyst: { icon: ChartLine, accent: 'text-amber bg-amber/12 ring-amber/30', label: 'Analyst' },
  executor: { icon: Zap, accent: 'text-sunset bg-sunset/12 ring-sunset/30', label: 'Executor' },
  risk: { icon: ShieldCheck, accent: 'text-gain bg-gain/10 ring-gain/25', label: 'Risk officer' },
  builder: { icon: Hammer, accent: 'text-dawn bg-dawn/10 ring-dawn/25', label: 'Builder' },
};

/** Props of {@link SubagentCard}. */
export interface SubagentCardProps {
  subagent: Subagent;
  /** Tighter, for the panel's lists. */
  compact?: boolean;
  now?: number;
}

/**
 * Renders a subagent.
 *
 * @returns A card.
 */
export function SubagentCard({ subagent: a, compact = false, now = Date.now() }: SubagentCardProps) {
  const role = ROLE[a.role] ?? { icon: Telescope, accent: 'text-mist bg-white/5 ring-white/10', label: humanize(a.role) };
  const Icon = role.icon;
  const status = SUBAGENT_STATUS[a.status];
  const live = a.status === 'spawning' || a.status === 'working';
  const elapsed = duration(a.startedAt, a.endedAt ?? new Date(now).toISOString());
  return (
    <div className={`awa-arrive relative overflow-hidden rounded-2xl border bg-surface-1 ${live ? 'border-violet/35' : 'border-line'} ${compact ? 'p-3' : 'p-3.5'}`}>
      {live ? <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet/70 to-transparent" aria-hidden /> : null}
      <div className="flex items-start gap-3">
        <div className={`relative grid size-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${role.accent}`}>
          {a.status === 'spawning' ? <KineticMark shape="multiply" period={2600} className="w-7 text-[#c59bff]" /> : <Icon className="size-4" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium text-mist">{a.name}</p>
            <span className="hidden text-[11px] text-mist/35 sm:inline">{role.label}</span>
            <span className="ml-auto">
              <Chip tone={status.tone}>
                {live ? <LoaderCircle className="awa-spin size-3" aria-hidden /> : null}
                {status.label}
              </Chip>
            </span>
          </div>
          <p className={`mt-0.5 text-[13px] leading-snug text-mist/60 ${compact ? 'line-clamp-2' : ''}`}>{a.task}</p>
          {live && a.activity ? (
            <p className="mt-2 flex items-center gap-2 font-mono text-[12px] text-mist/70">
              <span className="size-1.5 shrink-0 rounded-full bg-amber" aria-hidden />
              <span className="awa-shimmer-text min-w-0 truncate">{a.activity}</span>
            </p>
          ) : null}
          {!live && a.result ? (
            <p className={`mt-2 rounded-xl bg-surface-2 px-3 py-2 text-[13px] leading-relaxed text-mist/75 ${compact ? 'line-clamp-3' : ''}`}>{a.result}</p>
          ) : null}
          <div className="mt-2 flex items-center gap-3 text-[11px] text-mist/35 tabular">
            <span>{elapsed}</span>
            <span aria-hidden>·</span>
            <span>
              <Money cents={a.costCents} tone="none" /> compute
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
