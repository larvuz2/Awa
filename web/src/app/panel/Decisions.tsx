/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Decisions tab: what waits for the user first, with Approve and Decline, then every decision
 * the agent made or proposed, newest first, each folding out to its risk checks and rationale.
 *
 * It reads `decisions` from the snapshot (newest first, as `applyEvent` keeps them). A history
 * filter narrows to what executed, what the user declined, and what the risk engine blocked.
 * @module
 */
import type { Decision } from '@awa/core';
import { Scale } from 'lucide-react';
import { useState } from 'react';
import { DecisionCard } from '../conversation/DecisionCard.tsx';
import { useApp } from '../state.tsx';
import { EmptyState, SectionTitle, useNow } from '../ui.tsx';

type HistoryFilter = 'all' | 'executed' | 'declined' | 'blocked';

const FILTERS: { id: HistoryFilter; label: string; test: (d: Decision) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'executed', label: 'Executed', test: (d) => d.status === 'executed' || d.status === 'approved' || d.status === 'executing' },
  { id: 'declined', label: 'Declined', test: (d) => d.status === 'rejected' },
  { id: 'blocked', label: 'Blocked', test: (d) => d.status === 'blocked' },
];

/**
 * Renders the Decisions tab.
 *
 * @returns The approvals, then the history.
 */
export function Decisions() {
  const { snapshot } = useApp();
  const now = useNow(30_000);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [limit, setLimit] = useState(15);
  const waiting = snapshot.decisions.filter((d) => d.status === 'awaiting_approval');
  const test = FILTERS.find((f) => f.id === filter)?.test ?? (() => true);
  const history = snapshot.decisions.filter((d) => d.status !== 'awaiting_approval' && test(d));

  return (
    <div className="space-y-6">
      <section aria-label="Needs your approval">
        <SectionTitle right={waiting.length ? <span className="text-[11px] text-amber">{waiting.length} waiting</span> : null}>Needs your approval</SectionTitle>
        <div className="mt-3 space-y-3">
          {waiting.length ? (
            waiting.map((d) => <DecisionCard key={d.id} decision={d} now={now} />)
          ) : (
            <p className="rounded-xl border border-line bg-surface-1 px-3.5 py-3 text-[13px] text-mist/50">
              Nothing waits for you. Moves up to your auto-approve limit run on their own; anything larger lands here.
            </p>
          )}
        </div>
      </section>

      <section aria-label="History">
        <SectionTitle>History</SectionTitle>
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter the history">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              aria-pressed={filter === f.id}
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${filter === f.id ? 'bg-mist text-midnight' : 'bg-surface-2 text-mist/55 hover:text-mist'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="mt-3 space-y-2.5">
          {history.length ? (
            history.slice(0, limit).map((d) => <DecisionCard key={d.id} decision={d} collapsible now={now} />)
          ) : (
            <EmptyState icon={<Scale className="size-4" />} title="No decisions here">
              Every choice your agent makes shows up with what the risk engine said about it.
            </EmptyState>
          )}
          {history.length > limit ? (
            <button type="button" onClick={() => setLimit((n) => n + 15)} className="w-full rounded-xl border border-line py-2 text-[12px] text-mist/50 hover:text-mist">
              Show more ({history.length - limit} left)
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
