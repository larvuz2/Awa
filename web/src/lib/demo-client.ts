/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The demo: the real engine running in this tab, with a memory store, the scripted runtime, paper
 * money, and a simulated chain, so the site shows the actual ledger, risk engine, approval flow,
 * and the way money comes in and goes out, with no backend.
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
 * Money plays the control plane's crypto rails with nothing real behind them. The wallet is a
 * fixed address on Base Sepolia, Base's test network, made up from a seed and kept by "Demo". A
 * deposit walks the statuses a real one does, waiting for payment, confirming, converting, and
 * credited, over about eight seconds, each step reported to the engine through `trackDeposit`, so
 * the first one takes the workspace live exactly as real money would. A withdrawal is requested
 * from the engine, which holds it to the cash outside strategies, then reported sending and sent
 * with a made-up transaction. Invoices quote fixed demo prices. Once live, strategies move through the
 * engine's `SimulatedGateway`, answered a few seconds late ({@link PacedGateway}) so a decision is
 * seen executing on-chain before it fills. A plan is paid from the balance
 * through `payPlanFromBalance`; card checkout is off, as it is on a deployment without Stripe.
 * One client exists per tab ({@link demoClient}), so React's development double-mount never starts
 * a second engine.
 * @module
 */
import {
  CATALOG,
  createRng,
  Engine,
  hashSeed,
  explorerTxUrl,
  MemoryStore,
  planById,
  ScriptedRuntime,
  seedHistory,
  SimulatedGateway,
  type AwaEvent,
  type BillingSnapshot,
  type ChainTx,
  type CreateDepositBody,
  type CreateWithdrawalBody,
  type Decision,
  type Deposit,
  type DepositAsset,
  type Fill,
  type Invoice,
  type Mark,
  type PlanId,
  type RiskPolicy,
  type Subscription,
  type VenueGateway,
  type Wallet,
  type WalletResponse,
  type Withdrawal,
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

/** The demo's chain: Base's test network, so nothing on the page could be mistaken for real money. */
const CHAIN = 'base-sepolia' as const;

/** Milliseconds after a deposit is created at which it reaches each later status. */
const DEPOSIT_STEPS: { status: Deposit['status']; at: number }[] = [
  { status: 'confirming', at: 2600 },
  { status: 'converting', at: 5200 },
  { status: 'credited', at: 8000 },
];

/**
 * What a demo invoice quotes each coin at, in cents per whole coin, and how many decimals the
 * quote keeps. Fixed, since the demo has no market to ask.
 */
const QUOTES: Record<string, { centsPerCoin: bigint; decimals: number }> = {
  BTC: { centsPerCoin: 9_500_000n, decimals: 8 },
  ETH: { centsPerCoin: 350_000n, decimals: 6 },
  SOL: { centsPerCoin: 18_000n, decimals: 4 },
  USDT: { centsPerCoin: 100n, decimals: 2 },
  USDC: { centsPerCoin: 100n, decimals: 2 },
};

/** How long an unpaid demo invoice stays open. */
const INVOICE_TTL_MS = 30 * 60_000;

/** A whole number of milliseconds between two bounds. */
function between(min: number, max: number): number {
  return Math.round(min + Math.random() * (max - min));
}

/**
 * Quotes a dollar amount in a coin, as a decimal string.
 *
 * Integer arithmetic on `bigint`, so the quote is exact to its last decimal and never passes
 * through a float.
 *
 * @param cents Dollars to pay, in cents.
 * @param asset The coin.
 * @returns For example `0.00105263` for $100 of BTC.
 */
function quote(cents: number, asset: DepositAsset): string {
  const q = QUOTES[asset] ?? QUOTES.USDC;
  const scale = 10n ** BigInt(q.decimals);
  const units = (BigInt(cents) * scale + q.centsPerCoin - 1n) / q.centsPerCoin;
  const whole = units / scale;
  const frac = (units % scale).toString().padStart(q.decimals, '0');
  return `${whole}.${frac}`;
}

/** A demo invoice's pay address, in the shape of the coin's own chain. */
function payAddress(asset: DepositAsset, seed: string): string {
  const rng = createRng(hashSeed(`${asset}:${seed}`));
  const draw = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[rng.int(0, alphabet.length - 1)]).join('');
  if (asset === 'BTC') return `bc1q${draw('023456789acdefghjklmnpqrstuvwxyz', 38)}`;
  if (asset === 'SOL') return draw('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 44);
  return `0x${draw('0123456789abcdef', 40)}`;
}

/** A made-up transaction on the demo's chain. */
function fakeTx(seed: string): ChainTx {
  const rng = createRng(hashSeed(seed));
  const hash = `0x${Array.from({ length: 64 }, () => '0123456789abcdef'[rng.int(0, 15)]).join('')}`;
  return { chain: CHAIN, hash, url: explorerTxUrl(CHAIN, hash) };
}

/**
 * The demo's venues: the engine's {@link SimulatedGateway}, with every entry and exit answered a
 * few seconds late, the way a transaction waits for its block, so a live decision is seen
 * `executing` before it is `executed`. Marks answer at once.
 */
class PacedGateway implements VenueGateway {
  private readonly inner = new SimulatedGateway({ seed: hashSeed('awa-demo-venues'), chain: CHAIN });

  /** Resolves after a block's worth of waiting. */
  private settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, between(2500, 4500)));
  }

  async enter(req: Parameters<VenueGateway['enter']>[0]): Promise<Fill> {
    await this.settle();
    return this.inner.enter(req);
  }

  async exit(req: Parameters<VenueGateway['exit']>[0]): Promise<Fill> {
    await this.settle();
    return this.inner.exit(req);
  }

  marks(userId: string): Promise<Mark[]> {
    return this.inner.marks(userId);
  }
}

/** The engine in the browser, driven like a scheduled agent. */
class DemoClient implements AwaClient {
  readonly mode = 'demo' as const;
  private readonly engine: Engine;
  private readonly ready: Promise<void>;
  private readonly invoices: Invoice[] = [];
  private driving = false;
  private wakes = 0;
  private deposits = 0;

  constructor() {
    this.engine = new Engine({
      store: new MemoryStore(),
      runtime: new ScriptedRuntime({ speed: 1 }),
      gateway: new PacedGateway(),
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

  updatePolicy(patch: Partial<RiskPolicy>): Promise<RiskPolicy> {
    return this.engine.updatePolicy(USER, patch);
  }

  async billing(): Promise<BillingSnapshot> {
    await this.ready;
    return {
      subscription: this.engine.snapshot(USER).subscription,
      plans: CATALOG.plans,
      invoices: [...this.invoices],
      checkoutEnabled: false,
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

  portal(): Promise<PaymentResult> {
    return Promise.resolve({ applied: true, message: 'The demo has no billing portal. With a backend connected, this opens Stripe.' });
  }

  async wallet(): Promise<WalletResponse> {
    await this.ready;
    let wallet = this.engine.snapshot(USER).wallet;
    if (!wallet) {
      const rng = createRng(hashSeed('awa-demo-wallet'));
      const next: Wallet = {
        chain: CHAIN,
        address: `0x${Array.from({ length: 40 }, () => '0123456789abcdef'[rng.int(0, 15)]).join('')}`,
        custody: 'Demo',
        createdAt: this.engine.now().toISOString(),
      };
      await this.engine.setWallet(USER, next);
      wallet = next;
    }
    return { wallet, assets: CATALOG.depositAssets.map((a) => a.id), depositsEnabled: true };
  }

  async createDeposit(body: CreateDepositBody): Promise<Deposit> {
    const { wallet } = await this.wallet();
    const now = this.engine.now();
    this.deposits += 1;
    const ref = `demo_dep_${now.getTime().toString(36)}_${this.deposits}`;
    const requestedCents = body.amountCents ?? 10_000;
    const invoice = body.method === 'invoice';
    const first: Deposit = {
      id: ref,
      at: now.toISOString(),
      asset: body.asset,
      method: body.method,
      status: 'awaiting_payment',
      requestedCents,
      payAddress: invoice ? payAddress(body.asset, ref) : wallet.address,
      payAmount: quote(requestedCents, body.asset),
      expiresAt: invoice ? new Date(now.getTime() + INVOICE_TTL_MS).toISOString() : undefined,
      ref,
    };
    const created = await this.engine.trackDeposit(USER, first);
    for (const step of DEPOSIT_STEPS) {
      setTimeout(() => {
        const credited = step.status === 'credited';
        const settled: Deposit = {
          ...first,
          status: step.status,
          creditedCents: credited ? this.settledCents(first) : undefined,
          tx: credited ? fakeTx(ref) : undefined,
        };
        void this.engine.trackDeposit(USER, settled).catch(() => undefined);
      }, step.at);
    }
    return created;
  }

  /**
   * What a demo deposit settles as: the dollars asked for, less a half-percent conversion spread
   * for any coin that is not already USDC, rounded once at the end.
   */
  private settledCents(d: Deposit): number {
    const asked = d.requestedCents ?? 0;
    return d.asset === 'USDC' ? asked : Math.round((asked * 995) / 1000);
  }

  async createWithdrawal(body: CreateWithdrawalBody): Promise<Withdrawal> {
    await this.ready;
    const pending = await this.engine.requestWithdrawal(USER, body);
    setTimeout(() => void this.engine.settleWithdrawal(USER, pending.id, { status: 'sending' }).catch(() => undefined), 1500);
    setTimeout(() => void this.engine.settleWithdrawal(USER, pending.id, { status: 'sent', tx: fakeTx(pending.id) }).catch(() => undefined), 4500);
    return pending;
  }

  async payFromBalance(planId: PlanId): Promise<Subscription> {
    await this.ready;
    const renews = new Date(this.engine.now().getTime() + 30 * 86_400_000).toISOString();
    await this.engine.payPlanFromBalance(USER, planId, renews);
    return this.engine.snapshot(USER).subscription;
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
