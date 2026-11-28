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
 * @module
 */
import type { AwaEvent, AwaEventBody } from '../events.ts';
import { applyEvent } from '../events.ts';
import { CATALOG, defaultConnectors, planById } from '../catalog.ts';
import { DEFAULT_POLICY } from '../risk.ts';
import { deriveTreasury, formatUsd } from '../treasury.ts';
import type {
  AgentState,
  Connector,
  Decision,
  Message,
  PlanId,
  Profile,
  RiskPolicy,
  Subscription,
  WorkspaceSnapshot,
} from '../types.ts';
import type { AgentRuntime, EngineApi, EngineTools, Store, ToolResult, Turn, TurnContext, TurnReason } from './contract.ts';
import { tickMarket, type MarketOptions, type TickResult } from './market.ts';
import {
  EngineError,
  decisionById,
  executeDecision,
  goLive,
  enforceStopLoss,
  parseUserPolicyPatch,
  putStrategy,
  refreshTreasury,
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
  /** Told about failures that have no caller to throw to (a store write, a listener). */
  onError?: (error: unknown, context: string) => void;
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

  async tick(userId: string): Promise<void> {
    this.tickNow(await this.load(userId));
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
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new EngineError('invalid', 'A deposit is a positive number of cents');
    const id = `dep_${ref}`;
    if (this.snapshot(userId).ledger.some((e) => e.id === id)) return this.flush(userId);
    const env = this.env(userId);
    const yoloWasOn = this.snapshot(userId).policy.autopilot;
    const wentLive = opts.live === true && goLive(env);
    writeLedger(env, { id, kind: 'deposit', amountCents, description: `Deposit of ${formatUsd(amountCents)}`, verified: true }, { point: true });
    if (wentLive) {
      const s = this.snapshot(userId);
      this.emit(userId, {
        type: 'message.created',
        message: {
          id: this.id('msg'),
          at: this.now().toISOString(),
          role: 'agent',
          text:
            `You're live. Your ${formatUsd(amountCents)} deposit is in the treasury, and from here every number is real money.\n\n` +
            `I closed the paper strategies and retired the paper balance; their full history stays in the money log. ` +
            `With real money, every move I propose waits for your approval. ` +
            (yoloWasOn ? `I turned YOLO mode off for the switch to real money; turn it back on in Settings if you want me to run without asking. ` : '') +
            `${Math.round(s.policy.protectedFraction * 100)}% of the treasury stays protected.`,
          tools: [],
          subagentIds: [],
          decisionIds: [],
          done: true,
        },
      });
    }
    await this.flush(userId);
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

  /** Resolves once the user's queued turns and store writes are all done. */
  async idle(userId: string): Promise<void> {
    const st = await this.load(userId);
    let turns: Promise<void>;
    do {
      turns = st.turns;
      await turns;
    } while (turns !== st.turns);
    await this.flush(userId);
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
    return { tools: this, userId, id: (p) => this.id(p), now: () => this.now() };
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
