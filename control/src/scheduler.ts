/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent's clock: what keeps it working when nobody is typing.
 *
 * Once a minute ({@link Scheduler.runOnce}) every known user gets two jobs, each only when due:
 *
 * - **tick**: the paper market advances (`engine.tick`), every `AWA_TICK_MINUTES`, paused or not,
 *   since a market keeps moving whether or not the agent is watching;
 * - **wake**: a scheduled turn (`engine.wake('schedule', …)`) at the plan's cadence (Starter daily,
 *   Pro hourly, Max every fifteen minutes), or sooner when a task the agent scheduled for itself
 *   (`schedule_task`) has come due. A wake is skipped while the agent is paused, while a turn is
 *   already running, and once the month's compute budget is spent.
 *
 * "Due" is decided by the store ({@link ControlStore.claimTask}), which marks a job as run in the
 * same step that checks it, so several instances of the control plane, or the in-process timer and
 * Cloud Scheduler together, never run one job twice. That makes both ways of driving it safe:
 *
 * - the in-process timer, for a Cloud Run service kept warm with `--min-instances 1` (and a
 *   process that is always on, like `npm run dev`);
 * - `POST /v1/internal/cron` with the `AWA_CRON_SECRET`, which Google Cloud Scheduler can call
 *   every minute so the service can also scale to zero (`AWA_SCHEDULER=false` turns the timer off).
 *
 * With real money on, each pass also runs the chain watcher once (direct deposits to every
 * wallet) and reconciles each user's open money movements: deposit invoices are polled, so a
 * provider notification that never arrived still settles, and a withdrawal left sending is
 * finished from its journaled operation. A tick of a live treasury reads its venues' marks from the chain.
 *
 * A wake does not wait for its turn: turns run for minutes, and one user's must not hold up the
 * next user's minute.
 * @module
 */
import { formatUsd, type Engine, type PlanId, type WorkspaceSnapshot } from '@awa/core';
import { messageOf } from './errors.ts';
import { computeLeftCents } from './runtime/claude.ts';
import type { ControlStore } from './stores/types.ts';

/** How often a plan's agent wakes on its own. */
export const WAKE_INTERVAL_MS: Record<PlanId, number> = {
  free: 24 * 60 * 60_000,
  pro: 60 * 60_000,
  max: 15 * 60_000,
};

/** How long after a wake for a due task another may start, so a task is not woken for twice. */
const DUE_TASK_GUARD_MS = 5 * 60_000;

/** Users worked on at once in one pass. */
const CONCURRENCY = 8;

/** The engine methods the scheduler uses. */
export type SchedulerEngine = Pick<Engine, 'workspace' | 'tick' | 'wake' | 'busy' | 'nextWakeAt'>;

/** What one pass did. */
export interface PassResult {
  users: number;
  ticked: number;
  woke: number;
  skipped: number;
  /** Direct deposits and ETH conversions the chain watcher credited. */
  deposits: number;
}

/** How a {@link Scheduler} is built. */
export interface SchedulerOptions {
  engine: SchedulerEngine;
  store: ControlStore;
  tickMinutes: number;
  log: { info(msg: string): void; warn(msg: string): void; error(msg: string): void };
  /** The chain watcher, run once a pass; absent without custody. */
  watcher?: { pass(): Promise<{ credited: number; converted: number } | null> };
  /**
   * Each user's open money movements, brought up to date per user: invoices polled so a missed
   * notification still settles, and withdrawals a timeout left sending finished from the chain.
   */
  reconcile?: { reconcile(userId: string): Promise<number> };
}

/** Ticks and wakes every user's agent. */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<PassResult> | undefined;

  constructor(private readonly opts: SchedulerOptions) {}

  /** Starts the minute timer. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.runOnce().catch((error: unknown) => this.opts.log.error(`scheduler: pass failed: ${messageOf(error)}`));
    }, 60_000);
    this.timer.unref();
  }

  /** Stops the timer; a pass in progress finishes. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Runs one pass over every user. A pass asked for while one runs joins it rather than starting
   * a second.
   *
   * @param now The time of the pass.
   */
  runOnce(now: Date = new Date()): Promise<PassResult> {
    this.running ??= this.pass(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async pass(now: Date): Promise<PassResult> {
    const users = await this.opts.store.listUsers();
    const result: PassResult = { users: users.length, ticked: 0, woke: 0, skipped: 0, deposits: 0 };
    if (this.opts.watcher) {
      try {
        const watched = await this.opts.watcher.pass();
        result.deposits = watched ? watched.credited + watched.converted : 0;
      } catch (error) {
        this.opts.log.warn(`scheduler: the deposit watcher could not read the chain this pass: ${messageOf(error)}`);
      }
    }
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < users.length) {
        const userId = users[next++];
        if (userId === undefined) break;
        try {
          await this.forUser(userId, now, result);
        } catch (error) {
          this.opts.log.warn(`scheduler: a workspace was skipped this pass: ${messageOf(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, users.length) }, worker));
    return result;
  }

  private async forUser(userId: string, now: Date, result: PassResult): Promise<void> {
    const { engine, store } = this.opts;
    if (await store.claimTask(userId, 'tick', this.opts.tickMinutes * 60_000, now)) {
      await engine.tick(userId);
      result.ticked += 1;
    }

    if (this.opts.reconcile) await this.opts.reconcile.reconcile(userId);

    const snapshot = await engine.workspace(userId);
    if (snapshot.paused || engine.busy(userId) || computeLeftCents(snapshot) <= 0) {
      result.skipped += 1;
      return;
    }
    const dueAt = engine.nextWakeAt(userId);
    const taskDue = dueAt !== undefined && Date.parse(dueAt) <= now.getTime();
    const interval = taskDue ? DUE_TASK_GUARD_MS : WAKE_INTERVAL_MS[snapshot.subscription.planId];
    if (!(await store.claimTask(userId, 'wake', interval, now))) return;
    result.woke += 1;
    engine.wake(userId, 'schedule', wakePrompt(snapshot, taskDue, now)).catch((error: unknown) => {
      this.opts.log.warn(`scheduler: a scheduled turn failed: ${messageOf(error)}`);
    });
  }
}

/**
 * What a scheduled turn asks of the agent.
 *
 * @param s The workspace.
 * @param taskDue Whether a task the agent scheduled has come due.
 * @param now The time of the wake.
 */
export function wakePrompt(s: WorkspaceSnapshot, taskDue: boolean, now: Date): string {
  const due = s.decisions
    .filter((d) => d.kind === 'research' && d.status === 'approved' && d.scheduledFor && Date.parse(d.scheduledFor) <= now.getTime())
    .map((d) => `- ${d.title} (${d.id}), due ${d.scheduledFor}`);
  const cadence = { free: 'daily', pro: 'hourly', max: 'every 15 minutes' }[s.subscription.planId];
  const lines = [
    taskDue ? 'You scheduled these follow-ups and they are due now:' : `Your ${cadence} check-in.`,
    ...due,
    '',
    'Review the treasury, the active strategies, and anything waiting for approval. Settle what is due, retire what is not working,',
    `and look for one new opportunity only if it is worth the compute (${formatUsd(computeLeftCents(s))} left this month).`,
    'Then report in a few lines what you checked, what you did, and what you will do next.',
  ];
  return lines.join('\n');
}
