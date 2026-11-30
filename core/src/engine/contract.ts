/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The engine's seams: where it keeps records ({@link Store}), what thinks for it
 * ({@link AgentRuntime}), and the tools a runtime calls ({@link ToolDef}).
 *
 * The engine is AWA's economic operating system without any I/O of its own. The control plane runs
 * it with a Postgres store and the Claude Agent SDK as its runtime; the site's demo runs the very
 * same engine in the browser with a memory store and the scripted runtime, so a visitor sees the
 * real ledger, risk engine, and approval flow, only with a scripted mind and paper money.
 *
 * A runtime never touches money. It calls tools; a tool that would move capital goes through the
 * risk engine and the decision flow, and only the engine writes the ledger.
 * @module
 */
import type { z } from 'zod';
import type { AwaEvent, AwaEventBody } from '../events.ts';
import type { Cents, ChainTx, Decision, Deposit, Iso, PlanId, Profile, Strategy, VenueId, Wallet, Withdrawal, WorkspaceSnapshot } from '../types.ts';

/** Where the engine keeps each user's records. */
export interface Store {
  /**
   * Reads a user's workspace.
   *
   * @returns The snapshot, or `null` for a user the store has never seen.
   */
  load(userId: string): Promise<WorkspaceSnapshot | null>;
  /** Writes a new user's first snapshot. */
  create(snapshot: WorkspaceSnapshot): Promise<void>;
  /**
   * Records one event and the snapshot it led to.
   *
   * Called in `seq` order per user. A Postgres store upserts the records the event names (a ledger
   * entry is inserted, never updated); a memory store keeps the snapshot.
   */
  persist(userId: string, event: AwaEvent, next: WorkspaceSnapshot): Promise<void>;
  /** The user's events after `seq`, for a client resuming its stream; empty where not kept. */
  eventsSince(userId: string, seq: number): Promise<AwaEvent[]>;
  /**
   * Writes whatever the store buffers, for {@link EngineApi.flush}. Optional: a store whose
   * `persist` resolves only once written needs none.
   */
  flush?(userId: string): Promise<void>;
}

/** Why a turn runs. */
export type TurnReason = 'message' | 'schedule' | 'event' | 'approval';

/** One turn of the agent. */
export interface Turn {
  userId: string;
  runId: string;
  /** The agent message this turn writes into. */
  messageId: string;
  reason: TurnReason;
  /** What the agent is asked: the user's words, or the engine's description of a wake-up. */
  prompt: string;
}

/** What a turn may see and do. */
export interface TurnContext {
  /** The agent message this turn writes into, which decisions and library items link back to. */
  readonly messageId?: string;
  /** The run this turn is. */
  readonly runId?: string;
  /** The workspace as of now; read again after a tool call to see its effect. */
  snapshot(): WorkspaceSnapshot;
  /** Publishes an event: text as it is written, tool calls, subagents, the agent's state. */
  emit(event: AwaEventBody): void;
  /**
   * Calls one of {@link TOOLS} by name, as the agent. Throws on unknown names or invalid input.
   *
   * The engine emits `tool.started` and `tool.finished` for the call into the turn's message, so a
   * runtime never emits them for an AWA tool itself. `toolCallId` reuses an id the runtime already
   * has (the Agent SDK's `tool_use` id); `silent` skips the two events for a runtime that draws the
   * row its own way.
   */
  call(name: string, input: unknown, opts?: { toolCallId?: string; silent?: boolean }): Promise<ToolResult>;
  /** Aborted when the user pauses the agent or the turn exceeds its budget. */
  signal: AbortSignal;
  /** A new id for a subagent, tool call, or library item. */
  id(prefix: string): string;
  /** The current time (the demo's clock runs faster than the wall's). */
  now(): Date;
}

/** What thinks: the Claude Agent SDK on the server, a script in the demo. */
export interface AgentRuntime {
  /** A name for logs and the health check: `claude-agent-sdk`, `scripted`. */
  readonly name: string;
  /**
   * Runs a turn to its end, writing into `turn.messageId` through `ctx.emit` and acting through
   * `ctx.call`. The engine marks the message done, settles compute cost, and returns the agent to
   * idle afterwards, whether this resolves or throws. A runtime stopped by `ctx.signal` throws a
   * {@link TurnAbortedError} with what it spent, which the engine charges like a finished turn.
   *
   * @returns The compute the turn cost, in cents, as the runtime measured it.
   */
  run(turn: Turn, ctx: TurnContext): Promise<{ costCents: number }>;
}

/**
 * What a runtime throws when its turn's signal aborts, carrying the compute it spent before it
 * stopped, so a paused or timed-out turn is still charged for what it used.
 *
 * The engine charges `costCents` from any thrown error that carries one; this class is the way to
 * carry it.
 */
export class TurnAbortedError extends Error {
  readonly costCents: number;

  constructor(costCents: number, message = 'The turn was aborted') {
    super(message);
    this.name = 'AbortError';
    this.costCents = costCents;
  }
}

/** A tool's result as the agent reads it. */
export interface ToolResult {
  /** Text for the model. */
  text: string;
  /** One line for the conversation's tool row. */
  summary: string;
  /** Structured data for the runtime's own use (the scripted runtime reads ids from it). */
  data?: unknown;
  isError?: boolean;
}

/**
 * One tool of the agent: a name, what it is for, its input as a Zod object, and what it does.
 *
 * The Agent SDK runtime serves each as an in-process MCP tool (`tool(name, description,
 * input.shape, …)`); the scripted runtime calls `run` through {@link TurnContext.call}.
 */
export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  input: z.ZodObject<S>;
  /** Whether it only reads, which lets a runtime call several at once and skip approval. */
  readOnly: boolean;
  /** The one-line summary of an input the conversation's tool row shows; JSON when absent. */
  describe?(input: z.infer<z.ZodObject<S>>): string;
  run(engine: EngineTools, userId: string, input: z.infer<z.ZodObject<S>>, ctx: TurnContext): Promise<ToolResult>;
}

/**
 * What a tool may do to the engine. Implemented by the engine; tools are the only callers.
 * Every method validates and records through the event stream.
 */
export interface EngineTools {
  snapshot(userId: string): WorkspaceSnapshot;
  emit(userId: string, event: AwaEventBody): void;
  /**
   * The venues a live treasury acts through for this user, when the engine has a
   * {@link VenueGateway}; `undefined` (or absent) where none is configured, which leaves a live
   * strategy unable to execute.
   */
  venueAccess?(userId: string): VenueAccess | undefined;
}

/**
 * What the operations need to move a live treasury's capital through its venues: the gateway, a
 * way to keep each call in flight on the user's books (so {@link EngineApi.idle} waits for it), and
 * the strategies that have one in flight, which no second entry, exit, or mark may touch until it
 * settles.
 */
export interface VenueAccess {
  gateway: VenueGateway;
  /** Keeps a venue call the engine waits for in {@link EngineApi.idle}; it must not reject. */
  track(work: Promise<void>): void;
  /** Ids of strategies with an entry or exit in flight. */
  readonly busy: Set<string>;
  /**
   * Strategies to sell back to cash as soon as their call in flight settles (a stop loss or the
   * daily loss limit reached them mid-entry), with the status and the ledger line to close with.
   */
  readonly closing: Map<string, { status: Strategy['status']; description: string }>;
  /** Told about a venue failure that has no decision to record it on. */
  onError(error: unknown, context: string): void;
}

/** The engine's public face: what the control plane's routes and the demo client call. */
export interface EngineApi {
  /** The workspace, created on first sight of a user. */
  workspace(userId: string, profile?: Partial<Profile>): Promise<WorkspaceSnapshot>;
  /** Follows a user's events; replays those after `sinceSeq` first. Returns an unsubscribe. */
  subscribe(userId: string, listener: (e: AwaEvent) => void, sinceSeq?: number): Promise<() => void>;
  /** Sends the user's message and starts a turn (queued behind a running one). */
  sendMessage(userId: string, text: string): Promise<{ messageId: string }>;
  /** Starts a scheduled or event-driven turn with no user message. */
  wake(userId: string, reason: Exclude<TurnReason, 'message'>, prompt: string): Promise<void>;
  /** Advances the paper market: settles active strategies, writes income and losses. */
  tick(userId: string): Promise<void>;
  setPaused(userId: string, paused: boolean): Promise<boolean>;
  approve(userId: string, decisionId: string): Promise<WorkspaceSnapshot['decisions'][number]>;
  reject(userId: string, decisionId: string): Promise<WorkspaceSnapshot['decisions'][number]>;
  setConnector(userId: string, connectorId: string, connected: boolean): Promise<WorkspaceSnapshot['connectors'][number]>;
  updatePolicy(userId: string, patch: Partial<WorkspaceSnapshot['policy']>): Promise<WorkspaceSnapshot['policy']>;
  /**
   * Records money the user put in, confirmed by the payment provider (`ref` is its id; a second
   * call with the same `ref` changes nothing).
   *
   * `live` marks real money. The first live deposit into a paper workspace takes it live: the paper
   * strategies are released and retired, pending paper allocations are rejected, the remaining paper
   * balance is retired with a `withdrawal` entry, the treasury's mode becomes `live` (which starts
   * a fresh equity curve), and then the deposit is credited, so the live total is exactly the
   * deposit. The paper history stays in the ledger.
   */
  deposit(userId: string, amountCents: number, ref: string, opts?: { live?: boolean }): Promise<void>;
  /** Records the user's plan after a subscription changes. */
  setPlan(userId: string, planId: PlanId, status: WorkspaceSnapshot['subscription']['status'], renewsAt?: string): Promise<void>;
  /**
   * Resolves once every event of the user so far is persisted, including the store's own buffer
   * where it has one; rejects with the store's error if a write failed since the last flush.
   * Every method above that changes money, a decision, the plan, the policy, or a connector
   * flushes before it resolves.
   */
  flush(userId: string): Promise<void>;
  /** Resolves once the user's queued turns are done and persisted. */
  idle(userId: string): Promise<void>;
  /** Whether a turn is running for the user now. */
  busy(userId: string): boolean;
  /** When the agent asked to be woken next, the earliest pending scheduled task, if any. */
  nextWakeAt(userId: string): string | undefined;

  /** Records the agent's on-chain account once custody opened it. */
  setWallet(userId: string, wallet: Wallet): Promise<void>;
  /**
   * Records a deposit's progress (an invoice issued, a payment seen, a conversion running). When it
   * reaches `credited`, the engine credits `creditedCents` to the treasury as a live, verified
   * deposit (through {@link EngineApi.deposit}, so the first one takes a paper workspace live), once
   * per `ref` however often the provider reports it.
   */
  trackDeposit(userId: string, deposit: Deposit): Promise<Deposit>;
  /**
   * Starts a withdrawal the user asked for. Refused (`invalid`) for anything but a positive amount no
   * larger than the cash the treasury holds outside strategies (available plus protected), on a
   * workspace that is not live, or while another withdrawal is pending; the agent can never call
   * it. Returns the `pending` withdrawal for custody to send.
   */
  requestWithdrawal(userId: string, req: { amountCents: Cents; address: string; chain: Withdrawal['chain'] }): Promise<Withdrawal>;
  /**
   * Records what custody did with a withdrawal. `sent` writes the verified `withdrawal` ledger
   * entry with its transaction; `failed` releases the hold and records why.
   */
  settleWithdrawal(userId: string, withdrawalId: string, outcome: { status: 'sending' } | { status: 'sent'; tx: ChainTx } | { status: 'failed'; error: string }): Promise<Withdrawal>;
  /**
   * Pays a plan's month from the live treasury: one verified `fee` entry of the plan's price,
   * then the plan is active until `renewsAt`. Refused (`invalid`) when the cash outside strategies
   * does not cover it. A fee lowers the total but is not a trading result: it never moves the
   * profit and loss, the high-water mark, the daily loss limit, or the stop loss.
   */
  payPlanFromBalance(userId: string, planId: PlanId, renewsAt: Iso): Promise<void>;

  /**
   * Decisions left `executing` with no venue call in flight in this engine: after a restart, the
   * entries and retirements whose venue answer was lost. The control plane calls this on startup
   * (before the first tick), asks the venue what actually happened to each (by its decision id:
   * the transaction, the amount that moved), and settles each with {@link settleEntry}. Until then
   * each keeps its amount held and its strategy is neither marked nor sold again.
   */
  executingDecisions(userId: string): Promise<Decision[]>;
  /**
   * Settles a decision {@link executingDecisions} returned, from what the venue reports: `fill`
   * writes the ledger exactly as the venue's own answer would have (an allocation's entry, a
   * retirement's sale) and marks it `executed`; `error` marks it `blocked` with the venue's reason
   * and releases the hold. Refused (`conflict`) for a decision not executing or whose call is still
   * in flight here, (`invalid`) for a fill that is not a whole number of cents.
   */
  settleEntry(userId: string, decisionId: string, outcome: { fill: Fill } | { error: string }): Promise<Decision>;
  /**
   * Live positions that should be cash but still hold capital: a sale a stop or a limit asked for
   * that failed, or that a restart lost. The next tick asks the venue to sell each again; after a
   * restart, the control plane first checks with the venue whether the sale already happened and
   * settles it with {@link settleExit}, so a position is never sold twice.
   */
  pendingExits(userId: string): Promise<Strategy[]>;
  /**
   * Settles a sale {@link pendingExits} returned: `fill` writes the last change in value and the
   * `release` of what came back; `error` leaves the position open, reported, for the next tick.
   * Refused (`conflict`) for a strategy with no such sale, (`invalid`) for a bad fill.
   */
  settleExit(userId: string, strategyId: string, outcome: { fill: Fill } | { error: string }): Promise<Strategy>;
}

/** A fill: what a venue actually did, confirmed on-chain. */
export interface Fill {
  /** The dollars that moved: into the position on entry, back to cash on exit. */
  amountCents: Cents;
  tx?: ChainTx;
  at: Iso;
}

/** A position's value now, read from the chain. */
export interface Mark {
  strategyId: string;
  valueCents: Cents;
  at: Iso;
}

/**
 * Where a live treasury's capital actually goes: the control plane's venues (a USDC vault, a swap
 * into ETH or BTC), each acting on the user's own on-chain account. The engine calls it only for a
 * live workspace whose strategy names a venue; paper strategies stay on the paper market.
 *
 * Entering and exiting are asynchronous and may fail: the engine marks the decision `executing`,
 * writes the ledger only from the fill (so the money log records what the chain did, not what was
 * asked), and marks it `blocked` with the error when the venue refuses. `marks` values every open
 * position; the engine turns the change in value since the last mark into verified income or loss.
 * The gateway never sees a model: it is called by the engine after the risk engine and, where
 * needed, the user said yes.
 */
export interface VenueGateway {
  enter(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents; decisionId: string }): Promise<Fill>;
  /** `amountCents` of `null` exits the whole position. */
  exit(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents | null; reason: string }): Promise<Fill>;
  marks(userId: string): Promise<Mark[]>;
}
