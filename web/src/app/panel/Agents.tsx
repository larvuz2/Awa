/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Agents tab: the principal agent and what it is doing, what it is working on (the strategies
 * not yet retired), and the specialists it spawned, the working ones on top.
 *
 * It reads `agentState`, `paused`, `strategies`, and `subagents` from the snapshot; the principal's
 * card plays the motion of its state, so the tab is the clearest view of the agent being alive.
 * @module
 */
import type { Strategy } from '@awa/core';
import { Bot, Pause, Play, Target } from 'lucide-react';
import { AgentMotion, STATE_LABEL } from '../../motion/index.ts';
import { humanize, percent, STRATEGY_STATUS } from '../../lib/format.ts';
import { SubagentCard } from '../conversation/SubagentCard.tsx';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Card, Chip, EmptyState, Money, SectionTitle, useNow } from '../ui.tsx';

/** Strategy statuses that count as being worked on. */
const WORKING: ReadonlySet<Strategy['status']> = new Set(['discovered', 'researching', 'simulating', 'awaiting_approval', 'active']);

/**
 * Renders the Agents tab.
 *
 * @returns The principal agent, the work in progress, and the specialists.
 */
export function Agents() {
  const { snapshot, ws } = useApp();
  const toast = useToast();
  const now = useNow(5_000);
  const busy = snapshot.agentState !== 'idle';
  const live = snapshot.subagents.filter((a) => a.status === 'spawning' || a.status === 'working');
  const finished = snapshot.subagents.filter((a) => a.status === 'done' || a.status === 'failed').reverse();
  const work = snapshot.strategies.filter((s) => WORKING.has(s.status));
  const today = new Date(now).toISOString().slice(0, 10);
  const decisionsToday = snapshot.decisions.filter((d) => d.at.slice(0, 10) === today).length;
  const spent = snapshot.subagents.reduce((n, a) => n + a.costCents, 0);

  const toggle = async () => {
    try {
      await ws.setPaused(!snapshot.paused);
    } catch (err) {
      toast({ tone: 'error', title: 'Could not change the agent', body: messageOf(err) });
    }
  };

  return (
    <div className="space-y-6">
      <Card className="relative overflow-hidden p-4">
        <div className="pointer-events-none absolute -top-16 -right-10 size-48 rounded-full bg-violet/20 blur-3xl" aria-hidden />
        <div className="relative flex items-center gap-4">
          <div className="grid size-16 shrink-0 place-items-center rounded-2xl bg-surface-2 ring-1 ring-inset ring-line">
            <AgentMotion state={snapshot.agentState} paused={snapshot.paused} className="w-11 text-mist" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium tracking-wide text-mist/40 uppercase">Principal agent</p>
            <p className="mt-0.5 text-base font-semibold text-mist">Your AWA agent</p>
            <p className={`mt-0.5 text-[13px] ${busy && !snapshot.paused ? 'awa-shimmer-text text-mist/80' : 'text-mist/50'}`}>
              {snapshot.paused ? 'Paused by you' : STATE_LABEL[snapshot.agentState]}
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void toggle()} aria-label={snapshot.paused ? 'Resume the agent' : 'Pause the agent'}>
            {snapshot.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            {snapshot.paused ? 'Resume' : 'Pause'}
          </Button>
        </div>
        <div className="relative mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-surface-2 py-2">
            <p className="text-base font-semibold text-mist tabular">{work.length}</p>
            <p className="text-[10px] text-mist/40">In progress</p>
          </div>
          <div className="rounded-xl bg-surface-2 py-2">
            <p className="text-base font-semibold text-mist tabular">{decisionsToday}</p>
            <p className="text-[10px] text-mist/40">Decisions today</p>
          </div>
          <div className="rounded-xl bg-surface-2 py-2">
            <p className="text-base font-semibold text-mist tabular">
              <Money cents={spent} tone="none" />
            </p>
            <p className="text-[10px] text-mist/40">Specialist compute</p>
          </div>
        </div>
      </Card>

      <section aria-label="What I'm working on">
        <SectionTitle>What I'm working on</SectionTitle>
        <div className="mt-3 space-y-2">
          {work.length ? (
            work.map((s) => {
              const st = STRATEGY_STATUS[s.status];
              return (
                <div key={s.id} className="awa-arrive rounded-xl border border-line bg-surface-1 p-3">
                  <div className="flex items-center gap-2">
                    <Target className="size-3.5 shrink-0 text-amber/80" aria-hidden />
                    <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-mist">{s.name}</p>
                    <Chip tone={st.tone}>{st.label}</Chip>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-mist/55">{s.hypothesis}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-mist/40">
                    <span>{humanize(String(s.category))}</span>
                    <span>
                      <Money cents={s.allocatedCents} tone="none" /> deployed
                    </span>
                    <span>
                      expects <Money cents={s.expectedReturnCents} sign />
                    </span>
                    <span>{percent(s.probabilityOfSuccess)} odds</span>
                  </div>
                </div>
              );
            })
          ) : (
            <EmptyState icon={<Target className="size-4" />} title="Nothing in progress">
              Ask your agent to find opportunities and it starts a research cycle.
            </EmptyState>
          )}
        </div>
      </section>

      <section aria-label="Specialists">
        <SectionTitle right={live.length ? <span className="text-[11px] text-amber">{live.length} working</span> : null}>Specialists</SectionTitle>
        <div className="mt-3 space-y-2.5">
          {live.map((a) => (
            <SubagentCard key={a.id} subagent={a} compact now={now} />
          ))}
          {finished.slice(0, 12).map((a) => (
            <SubagentCard key={a.id} subagent={a} compact now={now} />
          ))}
          {!live.length && !finished.length ? (
            <EmptyState icon={<Bot className="size-4" />} title="No specialists yet">
              Your agent spawns researchers, analysts, and a risk officer when a task needs them.
            </EmptyState>
          ) : null}
        </div>
      </section>
    </div>
  );
}
