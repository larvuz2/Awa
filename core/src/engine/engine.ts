/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The engine: AWA's economic operating system, with no I/O of its own.
 *
 * It holds each user's {@link WorkspaceSnapshot} in memory, loaded from the {@link Store} on first
 * sight, and changes it only by emitting events: each event gets the user's next `seq`, is folded
 * into the snapshot with {@link applyEvent}, handed to the store in `seq` order (one promise chain
 * per user, so a slow write never reorders the log), and fanned out to subscribers. The snapshot a
 * caller reads and the stream a client follows are therefore the same history.
 *
 * Turns run one at a time per user, in the order they were asked for. A turn creates the agent's
 * message, runs the {@link AgentRuntime} with a {@link TurnContext}, and whatever the runtime does
 * (resolve, throw, or get aborted by a pause) the engine then closes every open tool row and
 * subagent, marks the message done, writes the turn's compute as a `compute` ledger entry, and
 * returns the agent to idle. `ctx.call` emits `tool.started` and `tool.finished` around every tool
 * call, so every runtime gets tool rows for free; `ctx.emit` lets a runtime publish only what a
 * mind may publish (text, tool rows of its own tools, subagents, its state, errors), never a
 * ledger entry, decision, strategy, or treasury: those come only from tools and the engine.
 *
 * Every method that changes money, a decision, the plan, the policy, or a connector resolves only
 * once its events are persisted ({@link Engine.flush}), so a webhook that answers Stripe after
 * `deposit` resolves has written the deposit. A runtime stopped mid-turn is still charged for what
 * it spent when it throws a {@link TurnAbortedError}.
 *
 * Pausing aborts the running turn's signal and holds new message turns until the user resumes;
 * scheduled and event wake-ups while paused are dropped rather than piled up. The paper market
 * ({@link tickMarket}) keeps settling what is already deployed, as a real market would.
 *
 * A live treasury's money is USDC in the user's own on-chain account, and it moves only through
 * venues, which the engine reaches through its {@link VenueGateway} (`gateway`). Venue calls are
 * asynchronous: the engine keeps each one on the user's books until it settles, so {@link Engine.idle}
 * resolves only once every fill is written, and a strategy has at most one call in flight. A live
 * {@link Engine.tick} reads the venues' marks instead of the paper market and writes the change in
 * each position's value. Deposits and withdrawals are the user's, recorded through
 * {@link Engine.trackDeposit}, {@link Engine.requestWithdrawal}, and {@link Engine.settleWithdrawal}
 * from what the control plane's providers report; no tool reaches them. A pending withdrawal holds
 * its amount out of what any move can use until custody reports it sent or failed.
 *
 * A venue call lives in memory, so a restart loses its answer: its decision stays `executing`,
 * holding its amount, and its strategy is neither marked nor sold again. On startup the control
 * plane lists those ({@link Engine.executingDecisions}, and the sales {@link Engine.pendingExits}),
 * asks the venue what actually happened, and settles each ({@link Engine.settleEntry},
 * {@link Engine.settleExit}) before the first tick, so nothing is counted or sold twice.
 * @module
 */
import type { AwaEvent, AwaEventBody } from '../events.ts';
import { applyEvent } from '../events.ts';
import { CATALOG, defaultConnectors, planById } from '../catalog.ts';
import { DEFAULT_POLICY, paperOnlyDetail } from '../risk.ts';
import { deriveTreasury, formatUsd } from '../treasury.ts';
import type {
  AgentState,
  Cents,
  ChainId,
  ChainTx,
  Connector,
  Decision,
  Deposit,
  DepositStatus,
  Iso,
  Message,
  PlanId,
  Profile,
  RiskPolicy,
  Strategy,
  Subscription,
  Wallet,
  Withdrawal,
  WorkspaceSnapshot,
} from '../types.ts';
import type {
  AgentRuntime,
  EngineApi,
  EngineTools,
  Store,
  ToolResult,
  Turn,
  TurnContext,
  TurnReason,
  VenueAccess,
  VenueGateway,
} from './contract.ts';
import { tickMarket, type MarketOptions, type TickResult } from './market.ts';
import {
  EngineError,
  applyMarks,
  decisionById,
  enforceDailyLoss,
  executeDecision,
  goLive,
  enforceStopLoss,
  parseUserPolicyPatch,
  putStrategy,
  refreshTreasury,
  pendingExitsOf,
  planOf,
  retryExits,
  settleExecutingDecision,
  settleStrandedExit,
  treasuryNow,
  type VenueOutcome,
  writeLedger,
  type OpsEnv,
} from './ops.ts';
import { createRng, hashSeed, type Rng } from './rng.ts';
import { findTool } from './tools.ts';

/** How an {@link Engine} is built. */
export interface EngineOptions {
  store: Store;
  runtime: AgentRuntime;
  /** The engine's time; the demo passes a clock that runs faster than the wall's. */
  clock?: () => Date;
  /** Prefixed to every id the engine makes, so two engines writing one store never collide. */
  idPrefix?: string;
  /** Seeds each user's paper market (mixed with the user id). Default 1. */
  seed?: number;
  /** A turn running longer than this, in wall milliseconds, is aborted. Default ten minutes. */
  turnTimeoutMs?: number;
  /** How long the `income` state shows after income lands, in wall milliseconds. Default 2200. */
  incomeFlashMs?: number;
  /** Wake the agent with reason `approval` after the user approves a decision. Default false. */
  wakeOnApproval?: boolean;
  /** Skip scheduled and event turns once this month's compute reaches the plan's budget. Default true. */
  enforceComputeBudget?: boolean;
  /** The paper market's pace for {@link Engine.tick}. */
  market?: MarketOptions;
  /** Told about failures that have no caller to throw to (a store write, a listener, a venue). */
  onError?: (error: unknown, context: string) => void;
  /**
   * The venues a live treasury moves its capital through. Without one, a live strategy never
   * executes (its decision is blocked), whatever the risk engine says; paper workspaces never use it.
   */
  gateway?: VenueGateway;
}

/** What the engine keeps per loaded user. */
interface UserState {
  userId: string;
  snap: WorkspaceSnapshot;
  seq: number;
  listeners: Set<(e: AwaEvent) => void>;
  /** The store writes, chained in `seq` order. */
  persisting: Promise<void>;
  /** The first store write that failed since the last {@link Engine.flush}. */
  persistFailure?: unknown;
  /** The turns, chained one at a time. */
  turns: Promise<void>;
  running?: { runId: string; messageId: string; controller: AbortController };
  /** Resolves when the user resumes a paused agent. */
  resumed?: { promise: Promise<void>; resolve: () => void };
  market: Rng;
  flashTimer?: ReturnType<typeof setTimeout>;
  /** The state to return to when the income flash ends. */
  beforeFlash: AgentState;
  /** The month (`YYYY-MM`) the user was last told the compute budget ran out. */
  budgetNotice?: string;
  /** Venue calls in flight, which {@link Engine.idle} waits for. */
  venueWork: Set<Promise<void>>;
  /** Strategies with a venue call in flight. */
  venueBusy: Set<string>;
  /** Strategies to sell once their call in flight settles. */
  venueClosing: Map<string, { status: Strategy['status']; description: string }>;
}

/** Events a runtime may publish through {@link TurnContext.emit}. */
const RUNTIME_EVENTS: ReadonlySet<AwaEventBody['type']> = new Set([
  'agent.state',
  'message.delta',
  'tool.started',
  'tool.finished',
  'subagent.updated',
  'error',
]);

/** The longest message a user may send, in characters. */
const MAX_MESSAGE = 8000;

/** The chains a wallet or withdrawal may name. */
const CHAINS: ReadonlySet<ChainId> = new Set<ChainId>(['base', 'base-sepolia']);

/** Where a deposit may be; the order is how far it has come. */
const DEPOSIT_STATUSES: readonly DepositStatus[] = ['awaiting_payment', 'confirming', 'converting', 'credited', 'expired', 'failed'];

/** An address on Base (or any EVM chain): 0x and forty hex digits. */
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** A short form of an address for a ledger line: `0x1234…abcd`. */
function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/**
 * Checks a transaction a provider reported.
 *
 * @throws {EngineError} `invalid` when it is not a transaction on a chain AWA settles on.
 */
function checkTx(tx: ChainTx): void {
  if (!CHAINS.has(tx.chain) || typeof tx.hash !== 'string' || !tx.hash || typeof tx.url !== 'string' || !tx.url.startsWith('https://')) {
    throw new EngineError('invalid', 'A transaction names its chain, its hash, and an https explorer page');
  }
}

/** An error a runtime sees when its turn's signal is aborted. */
function abortError(): Error {
  const err = new Error('The turn was aborted');
  err.name = 'AbortError';
  return err;
}

/** The compute a thrown error says its turn spent ({@link TurnAbortedError}), else zero. */
function costOf(err: unknown): number {
  if (typeof err !== 'object' || err === null || !('costCents' in err)) return 0;
  const c = err.costCents;
  return typeof c === 'number' ? c : 0;
}

/** One line of text, at most `n` characters. */
function oneLine(text: string, n: number): string {
  const flat = text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
}

/**
 * Makes a snapshot loaded from the store safe to continue from: a process that stopped mid-turn
 * leaves a message being written, tool rows running, and subagents working, none of which will
 * ever finish now.
 */
function settleInterrupted(s: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    ...s,
    agentState: 'idle',
    messages: s.messages.map((m) =>
      m.done && m.tools.every((t) => t.status !== 'running')
        ? m
        : { ...m, done: true, tools: m.tools.map((t) => (t.status === 'running' ? { ...t, status: 'error' as const, result: 'interrupted' } : t)) },
    ),
    subagents: s.subagents.map((a) =>
      a.status === 'working' || a.status === 'spawning' ? { ...a, status: 'failed' as const, activity: 'Interrupted' } : a,
    ),
  };
}

/** The engine. */
export class Engine implements EngineApi, EngineTools {
  readonly store: Store;
  readonly runtime: AgentRuntime;
  private readonly clock: () => Date;
  private readonly idPrefix: string;
  private readonly seed: number;
  private readonly turnTimeoutMs: number;
  private readonly incomeFlashMs: number;
  private readonly wakeOnApproval: boolean;
  private readonly enforceComputeBudget: boolean;
  private readonly market: MarketOptions;
  private readonly onError: (error: unknown, context: string) => void;
  private readonly gateway: VenueGateway | undefined;
  private readonly users = new Map<string, UserState>();
  private readonly loading = new Map<string, Promise<UserState>>();
  private counter = 0;
  private timeOverride: Date | undefined;

  constructor(opts: EngineOptions) {
    this.store = opts.store;
    this.runtime = opts.runtime;
    this.clock = opts.clock ?? (() => new Date());
    this.idPrefix = opts.idPrefix ?? '';
    this.seed = opts.seed ?? 1;
    this.turnTimeoutMs = opts.turnTimeoutMs ?? 600_000;
    this.incomeFlashMs = opts.incomeFlashMs ?? 2200;
    this.wakeOnApproval = opts.wakeOnApproval ?? false;
    this.enforceComputeBudget = opts.enforceComputeBudget ?? true;
    this.market = opts.market ?? {};
    this.onError = opts.onError ?? (() => {});
    this.gateway = opts.gateway;
  }

  /** The engine's current time. */
  now(): Date {
    return this.timeOverride ? new Date(this.timeOverride.getTime()) : this.clock();
  }

  /**
   * Pins the engine's time, or releases it with `undefined`.
   *
   * For {@link seedHistory}, which replays a past week; while pinned, the income flash and the
   * wake-up after an approval are skipped, because nobody is watching the past.
   */
  setTime(at: Date | undefined): void {
    this.timeOverride = at ? new Date(at.getTime()) : undefined;
  }

  /** A new id: the engine's prefix, a kind, the time, and a counter, unique within the engine. */
  id(prefix: string): string {
    this.counter = (this.counter + 1) % 1_679_616;
    const rand = Math.floor(Math.random() * 1_296).toString(36).padStart(2, '0');
    return `${this.idPrefix}${prefix}_${this.now().getTime().toString(36)}${this.counter.toString(36).padStart(4, '0')}${rand}`;
  }

  // EngineTools

  /**
   * The loaded snapshot of a user.
   *
   * @throws {EngineError} `not_found` for a user not loaded yet: call {@link workspace} first.
   */
  snapshot(userId: string): WorkspaceSnapshot {
    return this.state(userId).snap;
  }

  /**
   * Publishes one event for a loaded user: assigns its `seq`, folds it into the snapshot, queues
   * the store write, and tells every subscriber.
   */
  emit(userId: string, body: AwaEventBody): void {
    const st = this.state(userId);
    st.seq += 1;
    const event: AwaEvent = { ...body, seq: st.seq, at: this.now().toISOString() };
    const next: WorkspaceSnapshot = { ...applyEvent(st.snap, body), seq: st.seq };
    st.snap = next;
    st.persisting = st.persisting
      .then(() => this.store.persist(userId, event, next))
      .catch((err: unknown) => {
        st.persistFailure ??= err;
        this.onError(err, `persist ${event.type} #${event.seq}`);
      });
    for (const listener of st.listeners) {
      try {
        listener(event);
      } catch (err) {
        this.onError(err, 'listener');
      }
    }
  }

  /**
   * How the operations reach this user's venues: the engine's gateway, with the user's books of
   * calls in flight.
   *
   * @returns `undefined` where no gateway is configured or the user is not loaded.
   */
  venueAccess(userId: string): VenueAccess | undefined {
    const gateway = this.gateway;
    const st = this.users.get(userId);
    if (!gateway || !st) return undefined;
    return {
      gateway,
      busy: st.venueBusy,
      closing: st.venueClosing,
      track: (work) => {
        const kept = work.then(
          () => this.flushQuietly(userId),
          (err: unknown) => this.onError(err, 'venue'),
        );
        st.venueWork.add(kept);
        void kept.finally(() => st.venueWork.delete(kept));
      },
      onError: (error, context) => this.onError(error, context),
    };
  }

  // EngineApi

  async workspace(userId: string, profile?: Partial<Profile>): Promise<WorkspaceSnapshot> {
    return (await this.load(userId, profile)).snap;
  }

  async subscribe(userId: string, listener: (e: AwaEvent) => void, sinceSeq?: number): Promise<() => void> {
    const st = await this.load(userId);
    if (sinceSeq === undefined) {
      st.listeners.add(listener);
      return () => st.listeners.delete(listener);
    }
    // Buffer live events while the backlog is read, then deliver both without a gap or a repeat.
    const buffered: AwaEvent[] = [];
    let live = false;
    let last = sinceSeq;
    const deliver = (e: AwaEvent): void => {
      if (e.seq <= last) return;
      last = e.seq;
      listener(e);
    };
    const wrapper = (e: AwaEvent): void => {
      if (live) deliver(e);
      else buffered.push(e);
    };
    st.listeners.add(wrapper);
    await st.persisting;
    const backlog = await this.store.eventsSince(userId, sinceSeq);
    for (const e of backlog) deliver(e);
    for (const e of buffered) deliver(e);
    live = true;
    return () => st.listeners.delete(wrapper);
  }

  async sendMessage(userId: string, text: string): Promise<{ messageId: string }> {
    const st = await this.load(userId);
    const clean = text.trim();
    if (!clean) throw new EngineError('invalid', 'The message is empty');
    if (clean.length > MAX_MESSAGE) throw new EngineError('invalid', `Messages are at most ${MAX_MESSAGE} characters`);
    const message: Message = {
      id: this.id('msg'),
      at: this.now().toISOString(),
      role: 'user',
      text: clean,
      tools: [],
      subagentIds: [],
      decisionIds: [],
      done: true,
    };
    this.emit(userId, { type: 'message.created', message });
    void this.enqueue(st, 'message', clean, this.runtime);
    return { messageId: message.id };
  }

  async wake(userId: string, reason: Exclude<TurnReason, 'message'>, prompt: string): Promise<void> {
    const st = await this.load(userId);
    if (st.snap.paused) return;
    if (reason === 'schedule') this.completeDueTasks(st);
    await this.enqueue(st, reason, prompt, this.runtime);
  }

  /**
   * Advances the workspace's markets. On paper, the paper market settles ({@link tickNow}). On a
   * live treasury with a gateway, the venues' marks are read and each position's change in value is
   * written as verified income or loss, then the daily loss limit and YOLO mode's stop loss are
   * checked, and positions that should be cash but whose sale failed are offered to the venue again.
   * A gateway that fails to answer is reported to `onError` and changes nothing. First, a plan paid
   * from the balance whose month has run out ends ({@link expirePlan}).
   */
  async tick(userId: string): Promise<void> {
    const st = await this.load(userId);
    if (this.expirePlan(st)) await this.flush(userId);
    if (st.snap.treasury.mode === 'paper' || !this.gateway) {
      this.tickNow(st);
      return;
    }
    const env = this.env(userId);
    let marks: Awaited<ReturnType<VenueGateway['marks']>> = [];
    try {
      marks = await this.gateway.marks(userId);
    } catch (err) {
      this.onError(err, 'venue marks');
    }
    const result = applyMarks(env, marks);
    if (result.entries > 0) {
      if (result.incomeCents > result.lossCents) this.flashIncome(st);
      enforceDailyLoss(env);
      enforceStopLoss(env);
    } else {
      const last = st.snap.equity.at(-1);
      if (!last || this.now().getTime() - Date.parse(last.at) >= 3_600_000) refreshTreasury(env, true);
    }
    retryExits(env);
    await this.flush(userId);
  }

  async setPaused(userId: string, paused: boolean): Promise<boolean> {
    const st = await this.load(userId);
    if (st.snap.paused === paused) return paused;
    if (paused) {
      let resolve = (): void => {};
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      st.resumed = { promise, resolve };
      st.running?.controller.abort();
      this.emit(userId, { type: 'agent.state', state: 'idle', paused: true });
    } else {
      this.emit(userId, { type: 'agent.state', state: st.running ? 'thinking' : 'idle', paused: false });
      const resumed = st.resumed;
      st.resumed = undefined;
      resumed?.resolve();
    }
    await this.flush(userId);
    return paused;
  }

  async approve(userId: string, decisionId: string): Promise<Decision> {
    const st = await this.load(userId);
    const env = this.env(userId);
    const d = decisionById(env, decisionId);
    if (d.status !== 'awaiting_approval' && d.status !== 'proposed') {
      throw new EngineError('conflict', `This decision is ${d.status}, not awaiting approval`);
    }
    const result = executeDecision(env, d, { approvedByUser: true });
    if (this.wakeOnApproval && !this.timeOverride && result.status === 'executed') {
      const amount = result.amountCents ? ` (${formatUsd(result.amountCents)})` : '';
      void this.enqueue(st, 'approval', `The user approved “${result.title}”${amount}; it is executed. Decision ${result.id}.`, this.runtime);
    }
    await this.flush(userId);
    return result;
  }

  async reject(userId: string, decisionId: string): Promise<Decision> {
    await this.load(userId);
    const env = this.env(userId);
    const d = decisionById(env, decisionId);
    if (d.status !== 'awaiting_approval' && d.status !== 'proposed') {
      throw new EngineError('conflict', `This decision is ${d.status}, not awaiting approval`);
    }
    const next: Decision = { ...d, status: 'rejected', resolvedAt: this.now().toISOString() };
    this.emit(userId, { type: 'decision.updated', decision: next });
    const strategy = d.strategyId ? this.snapshot(userId).strategies.find((s) => s.id === d.strategyId) : undefined;
    if (strategy && strategy.status === 'awaiting_approval') putStrategy(env, { ...strategy, status: 'simulating' });
    await this.flush(userId);
    return next;
  }

  async setConnector(userId: string, connectorId: string, connected: boolean): Promise<Connector> {
    await this.load(userId);
    const c = this.snapshot(userId).connectors.find((x) => x.id === connectorId);
    if (!c) throw new EngineError('not_found', `No connector ${connectorId}`);
    if (c.status === 'soon') throw new EngineError('conflict', `${c.name} is not available yet`);
    const next: Connector = connected
      ? { ...c, status: 'connected', connectedAt: c.connectedAt ?? this.now().toISOString() }
      : { ...c, status: 'available', connectedAt: undefined };
    this.emit(userId, { type: 'connector.updated', connector: next });
    await this.flush(userId);
    return next;
  }

  async updatePolicy(userId: string, patch: Partial<RiskPolicy>): Promise<RiskPolicy> {
    await this.load(userId);
    const clean = parseUserPolicyPatch(patch);
    const policy = { ...this.snapshot(userId).policy, ...clean };
    this.emit(userId, { type: 'policy.updated', policy });
    refreshTreasury(this.env(userId));
    enforceStopLoss(this.env(userId));
    await this.flush(userId);
    return policy;
  }

  async deposit(userId: string, amountCents: number, ref: string, opts: { live?: boolean } = {}): Promise<void> {
    await this.load(userId);
    this.credit(userId, amountCents, ref, { live: opts.live === true });
    await this.flush(userId);
  }

  /**
   * Writes a confirmed deposit once per `ref`, taking a paper workspace live on its first real one.
   *
   * @returns Whether it was written now (false when the `ref` was already credited).
   * @throws {EngineError} `invalid` for an amount that is not a positive number of cents.
   */
  private credit(userId: string, amountCents: number, ref: string, opts: { live: boolean; tx?: ChainTx; description?: string }): boolean {
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new EngineError('invalid', 'A deposit is a positive number of cents');
    if (!ref) throw new EngineError('invalid', 'A deposit names its provider reference');
    const id = `dep_${ref}`;
    if (this.snapshot(userId).ledger.some((e) => e.id === id)) return false;
    const env = this.env(userId);
    const yoloWasOn = this.snapshot(userId).policy.autopilot;
    const wentLive = opts.live && goLive(env);
    writeLedger(
      env,
      { id, kind: 'deposit', amountCents, description: opts.description ?? `Deposit of ${formatUsd(amountCents)}`, verified: true, ...(opts.tx ? { tx: opts.tx } : {}) },
      { point: true },
    );
    if (wentLive) {
      const s = this.snapshot(userId);
      this.emit(userId, {
        type: 'message.created',
        message: {
          id: this.id('msg'),
          at: this.now().toISOString(),
          role: 'agent',
          text:
            `You're live. Your ${formatUsd(amountCents)} deposit is in the treasury as digital dollars (${CATALOG.settlement.asset} on Base), and from here every number is real money.\n\n` +
            `I closed the paper strategies and retired the paper balance; their full history stays in the money log. ` +
            `With real money I work only through the venues AWA runs (savings, Ether, Bitcoin), and every move I propose waits for your approval. ` +
            (yoloWasOn ? `I turned YOLO mode off for the switch to real money; turn it back on in Settings if you want me to run without asking. ` : '') +
            `${Math.round(s.policy.protectedFraction * 100)}% of the treasury stays protected.` +
            (planOf(s).live ? '' : `\n\n${paperOnlyDetail(planOf(s))}. Until then your money waits in cash, untouched; you can pay for a plan from the balance.`),
          tools: [],
          subagentIds: [],
          decisionIds: [],
          done: true,
        },
      });
    }
    return true;
  }

  async setPlan(userId: string, planId: PlanId, status: Subscription['status'], renewsAt?: string): Promise<void> {
    await this.load(userId);
    const plan = planById(planId);
    const s = this.snapshot(userId);
    this.emit(userId, {
      type: 'subscription.updated',
      subscription: {
        ...s.subscription,
        planId: plan.id,
        status,
        renewsAt,
        computeBudgetCents: plan.computeBudgetCents,
      },
    });
    await this.flush(userId);
  }

  async setWallet(userId: string, wallet: Wallet): Promise<void> {
    await this.load(userId);
    if (!CHAINS.has(wallet.chain) || !EVM_ADDRESS.test(wallet.address)) {
      throw new EngineError('invalid', 'A wallet is an address of 0x and forty hex digits on Base');
    }
    const current = this.snapshot(userId).wallet;
    if (current && (current.address.toLowerCase() !== wallet.address.toLowerCase() || current.chain !== wallet.chain)) {
      throw new EngineError('conflict', 'This workspace already has an on-chain account; it is never replaced');
    }
    if (!current || current.custody !== wallet.custody) this.emit(userId, { type: 'wallet.updated', wallet: current ? { ...current, custody: wallet.custody } : wallet });
    await this.flush(userId);
  }

  /**
   * {@link EngineApi.trackDeposit}. A deposit is matched to the one already recorded by its `ref`
   * (keeping that record's id); once `credited`, later reports of it change nothing, and a report
   * that would move it back to an earlier status is ignored. The credit's ledger entry is
   * `dep_<ref>`, so a deposit can be credited once however it arrives.
   *
   * @throws {EngineError} `invalid` for a report without a `ref` or with an unknown status, or a
   *   `credited` one whose `creditedCents` is not a positive number of cents.
   */
  async trackDeposit(userId: string, deposit: Deposit): Promise<Deposit> {
    await this.load(userId);
    if (typeof deposit.ref !== 'string' || !deposit.ref) throw new EngineError('invalid', 'A deposit names its provider reference');
    const rank = DEPOSIT_STATUSES.indexOf(deposit.status);
    if (rank === -1) throw new EngineError('invalid', `Unknown deposit status ${String(deposit.status)}`);
    if (deposit.tx) checkTx(deposit.tx);
    const existing = (this.snapshot(userId).deposits ?? []).find((d) => d.ref === deposit.ref);
    if (existing?.status === 'credited') {
      await this.flush(userId);
      return existing;
    }
    if (existing && DEPOSIT_STATUSES.indexOf(existing.status) > rank && deposit.status !== 'credited') {
      await this.flush(userId);
      return existing;
    }
    const next: Deposit = { ...existing, ...deposit, id: existing?.id ?? (deposit.id || this.id('dep')), at: existing?.at ?? deposit.at };
    if (next.status === 'credited') {
      const cents = next.creditedCents;
      if (cents === undefined || !Number.isSafeInteger(cents) || cents <= 0) throw new EngineError('invalid', 'A credited deposit says how many cents settled');
      this.emit(userId, { type: 'deposit.updated', deposit: next });
      const paid = next.asset === CATALOG.settlement.asset ? '' : ` (${String(next.asset)}, settled as ${CATALOG.settlement.asset})`;
      this.credit(userId, cents, next.ref, { live: true, tx: next.tx, description: `Deposit of ${formatUsd(cents)}${paid}` });
    } else if (JSON.stringify(existing) !== JSON.stringify(next)) {
      this.emit(userId, { type: 'deposit.updated', deposit: next });
    }
    await this.flush(userId);
    return next;
  }

  /**
   * {@link EngineApi.requestWithdrawal}. The cash outside strategies is the treasury's total less
   * what is deployed and what is already held (an entry waiting on its venue's fill). The address
   * must be on the chain the agent's account is on.
   */
  async requestWithdrawal(userId: string, req: { amountCents: Cents; address: string; chain: Withdrawal['chain'] }): Promise<Withdrawal> {
    await this.load(userId);
    const s = this.snapshot(userId);
    if (!Number.isSafeInteger(req.amountCents) || req.amountCents <= 0) throw new EngineError('invalid', 'A withdrawal is a positive number of cents');
    if (s.treasury.mode !== 'live') throw new EngineError('invalid', 'Paper money cannot be withdrawn: the treasury holds no real money yet');
    const chain = s.wallet?.chain ?? CATALOG.settlement.chain;
    if (req.chain !== chain) throw new EngineError('invalid', `Withdrawals are sent as USDC on ${chain}`);
    if (typeof req.address !== 'string' || !EVM_ADDRESS.test(req.address)) throw new EngineError('invalid', 'The address is 0x and forty hex digits');
    if ((s.withdrawals ?? []).some((w) => w.status === 'pending' || w.status === 'sending')) {
      throw new EngineError('invalid', 'Another withdrawal is still on its way; wait until it is sent');
    }
    const t = treasuryNow(this.env(userId));
    const outside = t.totalCents - t.deployedCents - (t.heldCents ?? 0);
    if (req.amountCents > outside) {
      throw new EngineError('invalid', `Only ${formatUsd(Math.max(0, outside))} is outside strategies; release capital first to withdraw more`);
    }
    const withdrawal: Withdrawal = {
      id: this.id('wd'),
      at: this.now().toISOString(),
      amountCents: req.amountCents,
      address: req.address,
      chain: req.chain,
      status: 'pending',
    };
    this.emit(userId, { type: 'withdrawal.updated', withdrawal });
    refreshTreasury(this.env(userId));
    await this.flush(userId);
    return withdrawal;
  }

  /**
   * {@link EngineApi.settleWithdrawal}. Repeating the outcome a withdrawal already has changes
   * nothing, so custody may report it twice; any other change to a sent or failed withdrawal is a
   * `conflict`. The ledger entry of a sent withdrawal is `wd_<id>`, written once.
   *
   * @throws {EngineError} `not_found` for an unknown withdrawal, `conflict` for a settled one,
   *   `invalid` for a transaction that is not one.
   */
  async settleWithdrawal(
    userId: string,
    withdrawalId: string,
    outcome: { status: 'sending' } | { status: 'sent'; tx: ChainTx } | { status: 'failed'; error: string },
  ): Promise<Withdrawal> {
    await this.load(userId);
    const w = (this.snapshot(userId).withdrawals ?? []).find((x) => x.id === withdrawalId);
    if (!w) throw new EngineError('not_found', `No withdrawal ${withdrawalId}`);
    if (w.status === outcome.status) {
      await this.flush(userId);
      return w;
    }
    if (w.status === 'sent' || w.status === 'failed') throw new EngineError('conflict', `This withdrawal is already ${w.status}`);
    const env = this.env(userId);
    let next: Withdrawal;
    if (outcome.status === 'sending') {
      if (w.status !== 'pending') throw new EngineError('conflict', `This withdrawal is ${w.status}`);
      next = { ...w, status: 'sending' };
      this.emit(userId, { type: 'withdrawal.updated', withdrawal: next });
    } else if (outcome.status === 'sent') {
      checkTx(outcome.tx);
      next = { ...w, status: 'sent', tx: outcome.tx };
      const id = `wd_${w.id}`;
      if (!this.snapshot(userId).ledger.some((e) => e.id === id)) {
        writeLedger(
          env,
          { id, kind: 'withdrawal', amountCents: -w.amountCents, description: `Withdrawal of ${formatUsd(w.amountCents)} to ${shortAddress(w.address)}`, verified: true, tx: outcome.tx },
          { quiet: true },
        );
      }
      this.emit(userId, { type: 'withdrawal.updated', withdrawal: next });
      refreshTreasury(env, true);
    } else {
      next = { ...w, status: 'failed', error: oneLine(outcome.error || 'custody gave no reason', 200) };
      this.emit(userId, { type: 'withdrawal.updated', withdrawal: next });
      refreshTreasury(env);
    }
    await this.flush(userId);
    return next;
  }

  /**
   * {@link EngineApi.payPlanFromBalance}. The entry's id is `plan_<plan>_<renewsAt>`, so paying the
   * same month twice charges once; a plan already active through `renewsAt` or later is a
   * `conflict`.
   *
   * @throws {EngineError} `invalid` for an unknown or free plan, a paper workspace, a `renewsAt`
   *   that is not a future time, or cash outside strategies that does not cover the price.
   */
  async payPlanFromBalance(userId: string, planId: PlanId, renewsAt: Iso): Promise<void> {
    await this.load(userId);
    const plan = planById(planId);
    if (plan.id !== planId || plan.priceMonthlyCents <= 0) throw new EngineError('invalid', `${String(planId)} is not a paid plan`);
    const until = Date.parse(renewsAt);
    if (!Number.isFinite(until) || until <= this.now().getTime()) throw new EngineError('invalid', 'A paid month renews at a future time');
    const s = this.snapshot(userId);
    if (s.treasury.mode !== 'live') throw new EngineError('invalid', 'Only a live treasury can pay for a plan');
    const id = `plan_${plan.id}_${new Date(until).toISOString()}`;
    if (s.ledger.some((e) => e.id === id)) return this.flush(userId);
    const paidUntil = s.subscription.renewsAt ? Date.parse(s.subscription.renewsAt) : Number.NaN;
    if (s.subscription.planId === plan.id && s.subscription.status === 'active' && paidUntil >= until) {
      throw new EngineError('conflict', `${plan.name} is already paid through ${s.subscription.renewsAt ?? ''}`);
    }
    const env = this.env(userId);
    const t = treasuryNow(env);
    const outside = t.totalCents - t.deployedCents - (t.heldCents ?? 0);
    if (plan.priceMonthlyCents > outside) {
      throw new EngineError('invalid', `${plan.name} costs ${formatUsd(plan.priceMonthlyCents)}, and only ${formatUsd(Math.max(0, outside))} is outside strategies`);
    }
    writeLedger(env, { id, kind: 'fee', amountCents: -plan.priceMonthlyCents, description: `${plan.name} plan, one month, paid from the balance`, verified: true }, { point: true });
    const sub = this.snapshot(userId).subscription;
    this.emit(userId, {
      type: 'subscription.updated',
      subscription: { ...sub, planId: plan.id, status: 'active', renewsAt: new Date(until).toISOString(), computeBudgetCents: plan.computeBudgetCents },
    });
    await this.flush(userId);
  }

  async executingDecisions(userId: string): Promise<Decision[]> {
    const st = await this.load(userId);
    return st.snap.decisions.filter((d) => d.status === 'executing' && !(d.strategyId && st.venueBusy.has(d.strategyId)));
  }

  async settleEntry(userId: string, decisionId: string, outcome: VenueOutcome): Promise<Decision> {
    await this.load(userId);
    if ('fill' in outcome && outcome.fill.tx) checkTx(outcome.fill.tx);
    const d = settleExecutingDecision(this.env(userId), decisionId, outcome);
    await this.flush(userId);
    return d;
  }

  async pendingExits(userId: string): Promise<Strategy[]> {
    await this.load(userId);
    return pendingExitsOf(this.env(userId));
  }

  async settleExit(userId: string, strategyId: string, outcome: VenueOutcome): Promise<Strategy> {
    await this.load(userId);
    if ('fill' in outcome && outcome.fill.tx) checkTx(outcome.fill.tx);
    const st = settleStrandedExit(this.env(userId), strategyId, outcome);
    await this.flush(userId);
    return st;
  }

  async flush(userId: string): Promise<void> {
    const st = this.users.get(userId);
    if (!st) return;
    let chain: Promise<void>;
    do {
      chain = st.persisting;
      await chain;
    } while (chain !== st.persisting);
    await this.store.flush?.(userId);
    const failure = st.persistFailure;
    if (failure !== undefined) {
      st.persistFailure = undefined;
      throw failure;
    }
  }

  // Beyond the contract: what the control plane's scheduler, the demo, and the tests use.

  /**
   * Advances the paper market for a loaded user, synchronously.
   *
   * @param pace Overrides the engine's market pace for this tick.
   * @returns What settled.
   */
  tickNow(st: UserState | string, pace: MarketOptions = this.market): TickResult {
    const user = typeof st === 'string' ? this.state(st) : st;
    const result = tickMarket(this.env(user.userId), user.market, pace);
    if (result.incomeCents > 0) this.flashIncome(user);
    return result;
  }

  /**
   * Runs a turn with a runtime of the caller's choosing, queued behind the user's other turns.
   *
   * {@link seedHistory} uses it to replay past turns with an instant scripted runtime whatever
   * runtime the engine itself thinks with.
   *
   * @returns The agent message the turn wrote.
   */
  async runTurn(userId: string, reason: TurnReason, prompt: string, runtime: AgentRuntime = this.runtime): Promise<string> {
    const st = await this.load(userId);
    if (reason === 'schedule') this.completeDueTasks(st);
    return this.enqueue(st, reason, prompt, runtime);
  }

  /**
   * Recreates a workspace that no event has touched yet, as of the engine's current time.
   *
   * {@link seedHistory} uses it when the demo opened the workspace before seeding it: a fresh
   * workspace has `seq` 0, so nobody has streamed it, and rebuilding it with the clock pinned to
   * the start of the replay dates the paper grant and the welcome there instead of after the
   * history that follows. The profile's name and email are kept.
   *
   * @returns The new snapshot.
   * @throws {EngineError} `conflict` once any event has been applied.
   */
  async restart(userId: string): Promise<WorkspaceSnapshot> {
    const st = await this.load(userId);
    if (st.seq !== 0) throw new EngineError('conflict', 'Only an untouched workspace can be restarted');
    const { name, email } = st.snap.profile;
    const snap = this.fresh(userId, { name, email });
    await this.store.create(snap);
    st.snap = snap;
    return snap;
  }

  /** Resolves once the user's queued turns, venue calls, and store writes are all done. */
  async idle(userId: string): Promise<void> {
    const st = await this.load(userId);
    let turns: Promise<void>;
    do {
      turns = st.turns;
      await turns;
      while (st.venueWork.size > 0) await Promise.all([...st.venueWork]);
    } while (turns !== st.turns || st.venueWork.size > 0);
    await this.flush(userId);
  }

  /**
   * Ends a plan paid from the balance once its month is over and no newer month was paid: the
   * subscription goes back to the free plan, `canceled`, and the agent says so. Nothing is charged
   * on its own; the user renews by paying again, and stops paying by not renewing. A subscription
   * whose month came from anywhere else (a card through Stripe) is the billing provider's to end.
   * Positions stay where they are; the `Plan` check stops new moves until a live plan is paid.
   *
   * @returns Whether the plan ended now.
   */
  private expirePlan(st: UserState): boolean {
    const sub = st.snap.subscription;
    if (sub.planId === 'free' || !sub.renewsAt || sub.status === 'canceled') return false;
    const until = Date.parse(sub.renewsAt);
    if (!Number.isFinite(until) || until > this.now().getTime()) return false;
    const paidId = `plan_${sub.planId}_${new Date(until).toISOString()}`;
    if (!st.snap.ledger.some((e) => e.id === paidId)) return false;
    const ended = planById(sub.planId);
    const free = planById('free');
    this.emit(st.userId, {
      type: 'subscription.updated',
      subscription: { ...sub, planId: free.id, status: 'canceled', renewsAt: undefined, computeBudgetCents: free.computeBudgetCents },
    });
    this.emit(st.userId, {
      type: 'message.created',
      message: {
        id: this.id('msg'),
        at: this.now().toISOString(),
        role: 'agent',
        text:
          `Your ${ended.name} month ended, and nothing renews on its own, so you're on ${free.name} now. ` +
          `What's already in venues stays put, but I won't move real money again until you pay for another month from the balance.`,
        tools: [],
        subagentIds: [],
        decisionIds: [],
        done: true,
      },
    });
    return true;
  }

  /** {@link flush} for work no caller awaits: a failure goes to `onError` instead of a rejection. */
  private async flushQuietly(userId: string): Promise<void> {
    try {
      await this.flush(userId);
    } catch (err) {
      this.onError(err, 'flush');
    }
  }

  /** Whether a turn is running for the user now. */
  busy(userId: string): boolean {
    return this.users.get(userId)?.running !== undefined;
  }

  /**
   * When the agent asked to be woken next: the earliest scheduled task not yet run.
   *
   * @returns An ISO time, or `undefined` when nothing is scheduled.
   */
  nextWakeAt(userId: string): string | undefined {
    const due = this.users
      .get(userId)
      ?.snap.decisions.filter((d) => d.kind === 'research' && d.status === 'approved' && d.scheduledFor)
      .map((d) => d.scheduledFor ?? '')
      .sort();
    return due?.[0];
  }

  /** The users loaded in memory, for a scheduler that wakes each in turn. */
  loadedUsers(): string[] {
    return [...this.users.keys()];
  }

  // Internals

  private state(userId: string): UserState {
    const st = this.users.get(userId);
    if (!st) throw new EngineError('not_found', `Workspace ${userId} is not loaded`);
    return st;
  }

  /** The operations environment of a user. */
  private env(userId: string): OpsEnv {
    return { tools: this, userId, id: (p) => this.id(p), now: () => this.now(), venue: this.venueAccess(userId) };
  }

  /** Loads a user once, however many callers ask at the same time. */
  private load(userId: string, profile?: Partial<Profile>): Promise<UserState> {
    const ready = this.users.get(userId);
    if (ready) return Promise.resolve(ready);
    let pending = this.loading.get(userId);
    if (!pending) {
      pending = this.open(userId, profile).finally(() => this.loading.delete(userId));
      this.loading.set(userId, pending);
    }
    return pending;
  }

  private async open(userId: string, profile?: Partial<Profile>): Promise<UserState> {
    const stored = await this.store.load(userId);
    let snap: WorkspaceSnapshot;
    if (stored) {
      // A workspace stored before a policy field existed reads that field's safe default (YOLO off).
      snap = settleInterrupted({ ...stored, policy: { ...DEFAULT_POLICY, ...stored.policy } });
    } else {
      snap = this.fresh(userId, profile);
      await this.store.create(snap);
    }
    const st: UserState = {
      userId,
      snap,
      seq: snap.seq ?? 0,
      listeners: new Set(),
      persisting: Promise.resolve(),
      turns: Promise.resolve(),
      market: createRng(hashSeed(`${this.seed}:${userId}:${snap.seq ?? 0}`)),
      beforeFlash: 'idle',
      venueWork: new Set(),
      venueBusy: new Set(),
      venueClosing: new Map(),
    };
    if (snap.paused) {
      let resolve = (): void => {};
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      st.resumed = { promise, resolve };
    }
    this.users.set(userId, st);
    return st;
  }

  /** A new account's workspace: the paper grant, the default policy, the free plan, a welcome. */
  private fresh(userId: string, profile: Partial<Profile> = {}): WorkspaceSnapshot {
    const now = this.now();
    const at = now.toISOString();
    const plan = planById('free');
    const grant = CATALOG.paperCapitalCents;
    const ledger = [
      {
        id: this.id('led'),
        at,
        kind: 'deposit' as const,
        amountCents: grant,
        description: `Paper capital grant (${formatUsd(grant)} simulated)`,
        verified: true,
      },
    ];
    const policy: RiskPolicy = { ...DEFAULT_POLICY, blockedCategories: [...DEFAULT_POLICY.blockedCategories] };
    const treasury = deriveTreasury(ledger, policy, 'paper', now);
    const name = profile.name?.trim() || 'there';
    const connectors = defaultConnectors().map((c) =>
      c.id === 'web' || c.id === 'market-data' ? { ...c, status: 'connected' as const, connectedAt: at } : c,
    );
    return {
      profile: {
        id: userId,
        email: profile.email ?? '',
        name: profile.name ?? '',
        planId: 'free',
        createdAt: profile.createdAt ?? at,
      },
      agentState: 'idle',
      paused: false,
      treasury,
      equity: [{ at, totalCents: treasury.totalCents }],
      ledger,
      decisions: [],
      strategies: [],
      connectors,
      library: [],
      subagents: [],
      messages: [
        {
          id: this.id('msg'),
          at,
          role: 'agent',
          text:
            `Hi ${name}, I'm your AWA agent. You start with ${formatUsd(grant)} of paper capital: simulated money, ` +
            `so we can prove the strategy before any real dollar moves.\n\n` +
            `Here's how I work: I research opportunities, size each one against your risk policy, and execute small moves ` +
            `on my own. Anything above ${formatUsd(policy.autoApproveLimitCents)} waits for your approval, ` +
            `${Math.round(policy.protectedFraction * 100)}% of the treasury stays protected, and only verified results count as earnings.\n\n` +
            `When you're ready for real money, fund me with USDC, ETH, BTC, or another coin we accept: it settles as digital dollars in my own account, and you can withdraw it to your own address whenever you want it back.\n\n` +
            `Ask me "what are you working on?" or "find opportunities" to start a research cycle.`,
          tools: [],
          subagentIds: [],
          decisionIds: [],
          done: true,
        },
      ],
      policy,
      subscription: {
        planId: 'free',
        status: 'active',
        computeUsedCents: 0,
        computeBudgetCents: plan.computeBudgetCents,
      },
      seq: 0,
    };
  }

  /** Marks scheduled tasks whose time has come as run. */
  private completeDueTasks(st: UserState): void {
    const now = this.now().getTime();
    for (const d of st.snap.decisions) {
      if (d.kind === 'research' && d.status === 'approved' && d.scheduledFor && Date.parse(d.scheduledFor) <= now) {
        this.emit(st.userId, { type: 'decision.updated', decision: { ...d, status: 'executed', resolvedAt: this.now().toISOString() } });
      }
    }
  }

  /** Plays the income state briefly, then returns to what the agent was doing. */
  private flashIncome(st: UserState): void {
    if (this.timeOverride) return;
    if (st.snap.agentState !== 'income') st.beforeFlash = st.snap.agentState;
    this.emit(st.userId, { type: 'agent.state', state: 'income', paused: st.snap.paused });
    if (st.flashTimer !== undefined) clearTimeout(st.flashTimer);
    const back = (): void => {
      st.flashTimer = undefined;
      if (st.snap.agentState !== 'income') return;
      this.emit(st.userId, { type: 'agent.state', state: st.running ? st.beforeFlash : 'idle', paused: st.snap.paused });
    };
    if (this.incomeFlashMs <= 0) back();
    else st.flashTimer = setTimeout(back, this.incomeFlashMs);
  }

  /** Queues a turn behind the user's others. */
  private enqueue(st: UserState, reason: TurnReason, prompt: string, runtime: AgentRuntime): Promise<string> {
    let messageId = '';
    const job = async (): Promise<void> => {
      messageId = await this.execute(st, reason, prompt, runtime);
    };
    const run = st.turns.then(job);
    st.turns = run.catch((err: unknown) => this.onError(err, 'turn'));
    return run.then(() => messageId);
  }

  /** Whether this month's compute has reached the plan's budget. */
  private overBudget(st: UserState): boolean {
    return st.snap.treasury.computeSpentCents >= st.snap.subscription.computeBudgetCents;
  }

  /**
   * Runs one turn to its end and settles it.
   *
   * @returns The agent message's id, or an empty string for a wake-up that was skipped.
   */
  private async execute(st: UserState, reason: TurnReason, prompt: string, runtime: AgentRuntime): Promise<string> {
    const userId = st.userId;
    if (st.snap.paused) {
      if (reason !== 'message') return '';
      await st.resumed?.promise;
    }
    if (reason !== 'message' && this.enforceComputeBudget && this.overBudget(st)) {
      const month = this.now().toISOString().slice(0, 7);
      if (st.budgetNotice !== month) {
        st.budgetNotice = month;
        this.emit(userId, { type: 'error', message: `This month's compute budget is used up, so scheduled wake-ups are paused until it renews.` });
      }
      return '';
    }
    const runId = this.id('run');
    const messageId = this.id('msg');
    const turn: Turn = { userId, runId, messageId, reason, prompt };
    this.emit(userId, {
      type: 'message.created',
      message: { id: messageId, at: this.now().toISOString(), role: 'agent', text: '', tools: [], subagentIds: [], decisionIds: [], done: false },
    });
    this.emit(userId, { type: 'run.started', runId, reason });
    this.emit(userId, { type: 'agent.state', state: 'thinking', paused: st.snap.paused });

    const controller = new AbortController();
    st.running = { runId, messageId, controller };
    const timer = setTimeout(() => controller.abort(), this.turnTimeoutMs);
    const subagents = new Set<string>();
    let closed = false;

    const ctx: TurnContext = {
      messageId,
      runId,
      snapshot: () => st.snap,
      emit: (body) => {
        if (closed || !RUNTIME_EVENTS.has(body.type)) return;
        if (body.type === 'agent.state') {
          if (controller.signal.aborted || body.state === 'income') return;
          this.emit(userId, { type: 'agent.state', state: body.state, paused: st.snap.paused });
          return;
        }
        if (body.type === 'subagent.updated') {
          subagents.add(body.subagent.id);
          this.emit(userId, { ...body, messageId: body.messageId ?? messageId });
          return;
        }
        this.emit(userId, body);
      },
      call: (name, input, opts) => this.callTool(st, ctx, messageId, name, input, opts, () => closed),
      signal: controller.signal,
      id: (p) => this.id(p),
      now: () => this.now(),
    };

    let costCents = 0;
    try {
      const out = await runtime.run(turn, ctx);
      costCents = out.costCents;
    } catch (err) {
      costCents = costOf(err);
      if (controller.signal.aborted) {
        const why = st.snap.paused ? 'Paused. I stopped here and will pick up when you resume me.' : 'I stopped: this turn ran past its time budget.';
        this.emit(userId, { type: 'message.delta', messageId, text: `${this.messageText(st, messageId) ? '\n\n' : ''}_${why}_` });
      } else {
        const text = err instanceof Error ? err.message : String(err);
        this.emit(userId, { type: 'error', message: text });
        this.emit(userId, { type: 'message.delta', messageId, text: `\n\nSomething went wrong on my side (${oneLine(text, 120)}). Nothing moved.` });
      }
    } finally {
      closed = true;
      clearTimeout(timer);
      st.running = undefined;
    }
    this.settle(st, messageId, subagents);
    const cost = Number.isFinite(costCents) ? Math.max(0, Math.round(costCents)) : 0;
    if (cost > 0) {
      writeLedger(this.env(userId), {
        kind: 'compute',
        amountCents: -cost,
        description: `Agent compute (${reason} turn)`,
        runId,
        verified: true,
      });
      const s = st.snap;
      this.emit(userId, { type: 'subscription.updated', subscription: { ...s.subscription, computeUsedCents: s.treasury.computeSpentCents } });
    }
    this.emit(userId, { type: 'run.finished', runId, costCents: cost, summary: oneLine(this.messageText(st, messageId), 160) });
    this.emit(userId, { type: 'agent.state', state: 'idle', paused: st.snap.paused });
    return messageId;
  }

  private messageText(st: UserState, messageId: string): string {
    return st.snap.messages.find((m) => m.id === messageId)?.text ?? '';
  }

  /** Closes what a turn left open: running tool rows, unfinished subagents, the message. */
  private settle(st: UserState, messageId: string, subagents: Set<string>): void {
    const userId = st.userId;
    const at = this.now().toISOString();
    const message = st.snap.messages.find((m) => m.id === messageId);
    for (const tool of message?.tools ?? []) {
      if (tool.status === 'running') this.emit(userId, { type: 'tool.finished', messageId, tool: { ...tool, status: 'error', result: 'stopped' } });
    }
    for (const a of st.snap.subagents) {
      if (subagents.has(a.id) && (a.status === 'spawning' || a.status === 'working')) {
        this.emit(userId, { type: 'subagent.updated', messageId, subagent: { ...a, status: 'failed', activity: 'Stopped', endedAt: at } });
      }
    }
    this.emit(userId, { type: 'message.done', messageId });
  }

  /** {@link TurnContext.call}: validates, emits the tool row, runs the tool, closes the row. */
  private async callTool(
    st: UserState,
    ctx: TurnContext,
    messageId: string,
    name: string,
    input: unknown,
    opts: { toolCallId?: string; silent?: boolean } | undefined,
    isClosed: () => boolean,
  ): Promise<ToolResult> {
    if (isClosed()) throw new EngineError('conflict', 'This turn is over');
    if (ctx.signal.aborted) throw abortError();
    const def = findTool(name);
    if (!def) throw new EngineError('not_found', `Unknown tool ${name}`);
    const parsed = def.input.safeParse(input ?? {});
    const id = opts?.toolCallId ?? this.id('tool');
    const summary = parsed.success && def.describe ? def.describe(parsed.data) : oneLine(JSON.stringify(input ?? {}), 90);
    const show = !opts?.silent;
    if (show) this.emit(st.userId, { type: 'tool.started', messageId, tool: { id, name, summary, status: 'running' } });
    if (!parsed.success) {
      const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      if (show) this.emit(st.userId, { type: 'tool.finished', messageId, tool: { id, name, summary, status: 'error', result: oneLine(why, 120) } });
      throw new EngineError('invalid', `Invalid input for ${name}: ${why}`);
    }
    let result: ToolResult;
    try {
      result = await def.run(this, st.userId, parsed.data, ctx);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      result = { text, summary: oneLine(text, 120), isError: true };
    }
    if (show && !isClosed()) {
      this.emit(st.userId, {
        type: 'tool.finished',
        messageId,
        tool: { id, name, summary, status: result.isError ? 'error' : 'ok', result: result.summary },
      });
    }
    return result;
  }
}
