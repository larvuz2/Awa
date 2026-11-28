/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The demo: the real engine running in this tab, with a memory store, the scripted runtime, and
 * paper money, so the site shows the actual ledger, risk engine, and approval flow with no backend.
 *
 * The client seeds a lived-in week (`seedHistory`) and then keeps the agent alive on timers the
 * way the control plane's scheduler would: the paper market ticks every six to ten seconds,
 * settling what is deployed, and while the agent is idle, not paused, and the tab is visible, it
 * wakes on its own every minute or so. Right after the first subscriber arrives it runs one short
 * autonomous cycle, so the first thing a visitor sees is the agent at work.
 *
 * The demo's compute budget is not enforced, so a visitor who stays a while still sees the agent
 * wake on its own; the compute it spends is still written to the ledger and the usage meter.
 *
 * Billing has no payment provider here: a plan change or a deposit is applied to the engine at
 * once (`setPlan`, `deposit`) and recorded as a demo invoice, and the result says no money moved.
 * One client exists per tab ({@link demoClient}), so React's development double-mount never starts
 * a second engine.
 * @module
 */
import {
  CATALOG,
  Engine,
  formatUsd,
  MemoryStore,
  planById,
  ScriptedRuntime,
  seedHistory,
  type AwaEvent,
  type BillingSnapshot,
  type Connector,
  type Decision,
  type Invoice,
  type PlanId,
  type RiskPolicy,
  type WorkspaceSnapshot,
} from '@awa/core';
import type { AwaClient, ConnectionStatus, PaymentResult } from './client.ts';

/** The demo's one user. */
const USER = 'demo';

/** What the agent is asked when it wakes on its own, in turn. */
const WAKE_PROMPTS = [
  'Scheduled check-in: review the active strategies, settle what is due, and report what changed.',
  'Scheduled scan: look for new opportunities that fit the risk policy and test the best one on paper.',
  'Scheduled review: compare each strategy with its expected return and rebalance where it falls short.',
];

/** The first cycle, kept short so it lands within a visitor's first seconds. */
const FIRST_PROMPT = 'Morning check-in: review the treasury and the active strategies, then look for one new opportunity.';

/** A whole number of milliseconds between two bounds. */
function between(min: number, max: number): number {
  return Math.round(min + Math.random() * (max - min));
}

/** The engine in the browser, driven like a scheduled agent. */
class DemoClient implements AwaClient {
  readonly mode = 'demo' as const;
  private readonly engine: Engine;
  private readonly ready: Promise<void>;
  private readonly invoices: Invoice[] = [];
  private driving = false;
  private wakes = 0;

  constructor() {
    this.engine = new Engine({
      store: new MemoryStore(),
      runtime: new ScriptedRuntime({ speed: 1 }),
      wakeOnApproval: true,
      enforceComputeBudget: false,
      onError: (error, context) => console.warn(`demo engine: ${context}`, error),
    });
    this.ready = this.boot();
  }

  /** Creates the demo account and its past week. */
  private async boot(): Promise<void> {
    await this.engine.workspace(USER, { name: 'Alex', email: 'demo@awa.app' });
    await seedHistory(this.engine, USER, 7);
    await this.engine.idle(USER);
  }

  /** Starts the market and the wake-ups, once. */
  private drive(): void {
    if (this.driving) return;
    this.driving = true;
    const tick = () => {
      void this.engine.tick(USER).finally(() => setTimeout(tick, between(6000, 10_000)));
    };
    setTimeout(tick, between(4000, 6000));
    setTimeout(() => void this.wake(FIRST_PROMPT), 1400);
    const schedule = () => {
      setTimeout(() => {
        void this.wake(WAKE_PROMPTS[this.wakes % WAKE_PROMPTS.length]).finally(schedule);
      }, between(60_000, 90_000));
    };
    schedule();
  }

  /** Wakes the agent, unless it is busy, paused, or nobody is looking. */
  private async wake(prompt: string): Promise<void> {
    if (document.visibilityState === 'hidden' || this.engine.busy(USER)) return;
    if (this.engine.snapshot(USER).paused) return;
    this.wakes += 1;
    await this.engine.wake(USER, 'schedule', prompt);
  }

  async workspace(): Promise<WorkspaceSnapshot> {
    await this.ready;
    return this.engine.snapshot(USER);
  }

  subscribe(
    onEvent: (event: AwaEvent) => void,
    sinceSeq?: number,
    onStatus?: (status: ConnectionStatus, resync?: boolean) => void,
  ): () => void {
    let stop: (() => void) | null = null;
    let stopped = false;
    void this.ready
      .then(() => this.engine.subscribe(USER, onEvent, sinceSeq))
      .then((unsubscribe) => {
        if (stopped) {
          unsubscribe();
          return;
        }
        stop = unsubscribe;
        onStatus?.('open');
        this.drive();
      });
    return () => {
      stopped = true;
      stop?.();
    };
  }

  async sendMessage(text: string): Promise<{ messageId: string }> {
    await this.ready;
    return this.engine.sendMessage(USER, text);
  }

  setPaused(paused: boolean): Promise<boolean> {
    return this.engine.setPaused(USER, paused);
  }

  approve(decisionId: string): Promise<Decision> {
    return this.engine.approve(USER, decisionId);
  }

  reject(decisionId: string): Promise<Decision> {
    return this.engine.reject(USER, decisionId);
  }

  setConnector(connectorId: string, connected: boolean): Promise<Connector> {
    return this.engine.setConnector(USER, connectorId, connected);
  }

  updatePolicy(patch: Partial<RiskPolicy>): Promise<RiskPolicy> {
    return this.engine.updatePolicy(USER, patch);
  }

  async billing(): Promise<BillingSnapshot> {
    await this.ready;
    return {
      subscription: this.engine.snapshot(USER).subscription,
      plans: CATALOG.plans,
      invoices: [...this.invoices],
      checkoutEnabled: true,
    };
  }

  /** Records a demo invoice, newest first. */
  private invoice(description: string, amountCents: number): void {
    const now = this.engine.now();
    this.invoices.unshift({ id: `inv_demo_${now.getTime().toString(36)}`, at: now.toISOString(), description, amountCents, status: 'paid' });
  }

  async checkout(planId: PlanId): Promise<PaymentResult> {
    const plan = planById(planId);
    const renews = new Date(this.engine.now().getTime() + 30 * 86_400_000).toISOString();
    await this.engine.setPlan(USER, plan.id, 'active', plan.priceMonthlyCents > 0 ? renews : undefined);
    if (plan.priceMonthlyCents > 0) this.invoice(`${plan.name} plan, monthly (demo)`, plan.priceMonthlyCents);
    return { applied: true, message: `You're on ${plan.name}. Demo — no charge.` };
  }

  async deposit(amountCents: number): Promise<PaymentResult> {
    const ref = `demo_${this.engine.now().getTime().toString(36)}`;
    await this.engine.deposit(USER, amountCents, ref);
    this.invoice(`Added ${formatUsd(amountCents)} to your agent (demo)`, amountCents);
    return { applied: true, message: `${formatUsd(amountCents)} of paper money added. Demo — no charge.` };
  }

  portal(): Promise<PaymentResult> {
    return Promise.resolve({ applied: true, message: 'The demo has no billing portal. With a backend connected, this opens Stripe.' });
  }
}

let instance: DemoClient | null = null;

/**
 * The tab's demo client, created on first use.
 *
 * @returns The one demo client.
 */
export function demoClient(): AwaClient {
  instance ??= new DemoClient();
  return instance;
}
