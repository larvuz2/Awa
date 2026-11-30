/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The one path money moves along: ledger entries, decisions, and the strategy and policy changes
 * they carry, shared by the engine's own methods and the agent's tools.
 *
 * Every function here acts through an {@link OpsEnv}, which is the engine's {@link EngineTools}
 * (read the snapshot, emit an event) plus an id source and a clock. Because a tool that proposes an
 * allocation and the user's approval of it both end in {@link executeDecision}, there is exactly
 * one place that turns a decision into a ledger entry, and it re-runs the risk engine at that
 * moment: a decision approved an hour after it was proposed is checked against the treasury as it
 * is now, not as it was. Every ledger entry is followed by a `treasury.updated` derived with
 * {@link deriveTreasury}, so the balances on screen are always the fold of the money log.
 *
 * A live treasury's capital moves through venues ({@link VenueGateway}), and a venue answers later
 * or not at all. So a live move is two steps. {@link executeDecision} runs the risk engine, marks the
 * decision `executing` (its amount is held from then on, out of what any other move or withdrawal
 * can use), and asks the venue; only the fill writes the `allocation`, for the amount the chain
 * actually moved and with its transaction, and makes the decision `executed`. A venue's refusal
 * makes it `blocked`, with the venue's reason as a failed check, and releases the hold. Selling
 * works the same way through {@link releaseStrategy}: the strategy takes its new status at once, and
 * the `release` is written from the exit's fill. A strategy has at most one venue call in flight;
 * one that must close while its entry is still filling (a stop loss, the daily loss limit) is sold
 * as soon as the entry fills. Paper strategies never reach a venue, and a live strategy without a
 * venue never executes, which the risk engine's `Venue` check enforces.
 *
 * A live position's `allocatedCents` is its value as last marked ({@link applyMarks}), not its
 * cost: a mark writes the change as verified income or loss and moves `deployed` with it (a signed
 * `allocation` entry, no cash moving), so the treasury never counts a gain still inside a position
 * as cash the agent could spend or the user could withdraw.
 * @module
 */
import { z } from 'zod';
import type { AwaEventBody } from '../events.ts';
import { evaluate, stopLossCents, stopLossHit, type Proposal } from '../risk.ts';
import { planById, venueById } from '../catalog.ts';
import { deriveTreasury, formatUsd, holdsOf } from '../treasury.ts';
import type {
  Cents,
  ChainTx,
  Decision,
  DecisionKind,
  LedgerEntry,
  Plan,
  RiskCheck,
  RiskPolicy,
  Strategy,
  Treasury,
  VenueId,
  WorkspaceSnapshot,
} from '../types.ts';
import type { EngineTools, Fill, Mark, VenueAccess } from './contract.ts';

/** What an engine operation needs: the engine's two primitives, ids, time, and the venues. */
export interface OpsEnv {
  tools: EngineTools;
  userId: string;
  id(prefix: string): string;
  now(): Date;
  /** How a live treasury reaches its venues; absent where no gateway is configured. */
  venue?: VenueAccess;
}

/** Why an engine call was refused, with a code the control plane maps to an HTTP status. */
export class EngineError extends Error {
  /** `not_found` → 404, `conflict` → 409, `invalid` → 400. */
  readonly code: 'not_found' | 'conflict' | 'invalid';

  constructor(code: EngineError['code'], message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }

  /** The HTTP status this error maps to. */
  get status(): number {
    return this.code === 'not_found' ? 404 : this.code === 'conflict' ? 409 : 400;
  }
}

const fraction = z.number().min(0).max(1);
const cents = z.number().int().min(0);

/**
 * A change to the risk policy that an agent may ask the user for (`request_approval`), and that a
 * decision may carry.
 *
 * Strict, so a misspelled limit is refused rather than silently ignored, and so a request naming
 * YOLO mode or its stop loss is refused outright: those are {@link userPolicyPatchSchema}'s alone.
 */
export const policyPatchSchema = z
  .object({
    protectedFraction: fraction,
    maxStrategyFraction: fraction,
    autoApproveLimitCents: cents,
    dailyLossLimitCents: cents,
    monthlyComputeBudgetCents: cents,
    blockedCategories: z.array(z.string().min(1).max(64)).max(32),
  })
  .partial()
  .strict();

/**
 * A change to the risk policy as the user makes it (`PUT /v1/policy`): every limit an agent may ask
 * for, plus YOLO mode and its stop loss, which only the user's own action can change. The stop loss
 * may not be switched off (at least 1%), since it is the one limit YOLO mode answers to.
 */
export const userPolicyPatchSchema = policyPatchSchema.extend({
  autopilot: z.boolean().optional(),
  stopLossFraction: z.number().min(0.01).max(0.9).optional(),
});

/**
 * Validates the user's own policy change.
 *
 * @param patch Anything.
 * @returns The change, with only known limits.
 * @throws {EngineError} `invalid` when a limit is out of range or unknown.
 */
export function parseUserPolicyPatch(patch: unknown): Partial<RiskPolicy> {
  const parsed = userPolicyPatchSchema.safeParse(patch);
  if (!parsed.success) throw new EngineError('invalid', `Invalid policy: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  return parsed.data;
}

/**
 * Validates a policy change an agent asked for.
 *
 * @param patch Anything.
 * @returns The change, with only known limits.
 * @throws {EngineError} `invalid` when a limit is out of range or unknown.
 */
export function parsePolicyPatch(patch: unknown): Partial<RiskPolicy> {
  const parsed = policyPatchSchema.safeParse(patch);
  if (!parsed.success) throw new EngineError('invalid', `Invalid policy: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  return parsed.data;
}

/**
 * The plan the user is on now, for the risk engine's `Plan` check: a subscription that lapsed
 * (`canceled`, or none) counts as the free plan.
 */
export function planOf(s: WorkspaceSnapshot): Plan {
  const lapsed = s.subscription.status === 'canceled' || s.subscription.status === 'none';
  return planById(lapsed ? 'free' : s.subscription.planId);
}

/** The kinds of decision that move capital into a strategy. */
const MOVES: ReadonlySet<DecisionKind> = new Set(['allocate', 'execute', 'rebalance']);

/** The current snapshot. */
export function snap(env: OpsEnv): WorkspaceSnapshot {
  return env.tools.snapshot(env.userId);
}

/** Emits one event for the user. */
export function emit(env: OpsEnv, event: AwaEventBody): void {
  env.tools.emit(env.userId, event);
}

/**
 * The treasury as the records say it is now: the fold of the ledger, less what is held for
 * movements in flight. What the risk engine evaluates against, whatever the last published
 * treasury says.
 */
export function treasuryNow(env: OpsEnv): Treasury {
  const s = snap(env);
  return deriveTreasury(s.ledger, s.policy, s.treasury.mode, env.now(), holdsOf(s));
}

/**
 * Re-derives the treasury from the ledger and publishes it.
 *
 * @param point Also append a point to the equity curve.
 * @returns The treasury.
 */
export function refreshTreasury(env: OpsEnv, point = false): Treasury {
  const now = env.now();
  const treasury = treasuryNow(env);
  emit(env, {
    type: 'treasury.updated',
    treasury,
    point: point ? { at: now.toISOString(), totalCents: treasury.totalCents } : undefined,
  });
  return treasury;
}

/**
 * Appends one immutable entry to the money log and republishes the treasury.
 *
 * An entry written while the treasury is live is tagged `mode: 'live'`, which is what the live
 * fold counts.
 *
 * @param entry The entry without its time; the id is assigned unless given (a deposit's id comes
 *   from the payment provider's reference, which makes a retried webhook a no-op).
 * @param opts `point` to add an equity point; `quiet` to skip the treasury update (a caller that
 *   writes several entries refreshes once at the end).
 * @returns The entry as written.
 * @throws {EngineError} `invalid` for a non-integer amount: the ledger is integer cents.
 */
export function writeLedger(
  env: OpsEnv,
  entry: Omit<LedgerEntry, 'id' | 'at'> & { id?: string },
  opts: { point?: boolean; quiet?: boolean } = {},
): LedgerEntry {
  if (!Number.isSafeInteger(entry.amountCents)) throw new EngineError('invalid', 'Ledger amounts are integer cents');
  const live = snap(env).treasury.mode === 'live';
  const full: LedgerEntry = { ...entry, id: entry.id ?? env.id('led'), at: env.now().toISOString(), ...(live ? { mode: 'live' as const } : {}) };
  emit(env, { type: 'ledger.entry', entry: full });
  if (!opts.quiet) refreshTreasury(env, opts.point);
  return full;
}

/** Finds a strategy, or throws `not_found`. */
export function strategyById(env: OpsEnv, id: string): Strategy {
  const s = snap(env).strategies.find((x) => x.id === id);
  if (!s) throw new EngineError('not_found', `No strategy ${id}`);
  return s;
}

/** Finds a decision, or throws `not_found`. */
export function decisionById(env: OpsEnv, id: string): Decision {
  const d = snap(env).decisions.find((x) => x.id === id);
  if (!d) throw new EngineError('not_found', `No decision ${id}`);
  return d;
}

/**
 * Publishes a new version of a strategy, stamping `updatedAt`.
 *
 * @returns The new version.
 */
export function putStrategy(env: OpsEnv, strategy: Strategy): Strategy {
  const next = { ...strategy, updatedAt: env.now().toISOString() };
  emit(env, { type: 'strategy.updated', strategy: next });
  return next;
}

/** What a new strategy needs; the rest starts at zero. */
export type NewStrategy = Pick<
  Strategy,
  'name' | 'category' | 'hypothesis' | 'expectedReturnCents' | 'maxLossCents' | 'probabilityOfSuccess'
> & { status?: Strategy['status']; venue?: VenueId };

/**
 * Registers a strategy the agent found, or returns the live one of the same name.
 *
 * A name is matched case-insensitively against strategies that are not retired, so an agent that
 * rediscovers the same opportunity updates nothing and gets the existing record back.
 *
 * @returns The strategy, and whether it is new.
 */
export function registerStrategy(env: OpsEnv, input: NewStrategy): { strategy: Strategy; created: boolean } {
  const existing = snap(env).strategies.find(
    (x) => x.status !== 'retired' && x.name.toLowerCase() === input.name.toLowerCase(),
  );
  if (existing) return { strategy: existing, created: false };
  const at = env.now().toISOString();
  const strategy: Strategy = {
    id: env.id('str'),
    name: input.name,
    category: input.category,
    status: input.status ?? 'discovered',
    hypothesis: input.hypothesis,
    allocatedCents: 0,
    expectedReturnCents: Math.round(input.expectedReturnCents),
    maxLossCents: Math.round(input.maxLossCents),
    probabilityOfSuccess: Math.min(1, Math.max(0, input.probabilityOfSuccess)),
    realizedRevenueCents: 0,
    realizedExpensesCents: 0,
    ...(input.venue ? { venue: input.venue } : {}),
    trials: 0,
    createdAt: at,
    updatedAt: at,
  };
  emit(env, { type: 'strategy.updated', strategy });
  return { strategy, created: true };
}

/** Settled trials per strategy id, the evidence the allocator weighs. */
export function trialsOf(s: WorkspaceSnapshot): Record<string, number> {
  const out: Record<string, number> = {};
  for (const st of s.strategies) out[st.id] = st.trials ?? 0;
  return out;
}

/** What {@link proposeDecision} records. */
export interface ProposeInput {
  kind: DecisionKind;
  title: string;
  rationale: string;
  strategyId?: string;
  amountCents?: Cents;
  expectedReturnCents?: Cents;
  maxLossCents?: Cents;
  confidence: number;
  computeCostCents?: Cents;
  /** Put it to the user even where the risk engine would let it run. */
  requireApproval?: boolean;
  /** Record it without executing it now (a scheduled task). */
  defer?: boolean;
  scheduledFor?: string;
  policyPatch?: Partial<RiskPolicy>;
  /** The agent message it was proposed in. */
  messageId?: string;
}

/**
 * Builds the risk engine's proposal for a decision against the current snapshot.
 *
 * @returns The proposal, or `undefined` strategy fields where the decision names none.
 */
function proposalOf(env: OpsEnv, d: Pick<Decision, 'kind' | 'title' | 'rationale' | 'strategyId' | 'amountCents' | 'expectedReturnCents' | 'maxLossCents' | 'confidence'>, computeCostCents?: Cents): Proposal {
  const st = d.strategyId ? strategyById(env, d.strategyId) : undefined;
  const entering = st ? enteringCents(snap(env), st.id) : 0;
  return {
    kind: d.kind,
    title: d.title,
    rationale: d.rationale,
    strategy: st ? { id: st.id, category: st.category, allocatedCents: st.allocatedCents + entering, venue: st.venue } : undefined,
    amountCents: d.amountCents,
    expectedReturnCents: d.expectedReturnCents,
    maxLossCents: d.maxLossCents,
    confidence: d.confidence,
    computeCostCents,
  };
}

/**
 * Records a decision with the risk engine's verdict, and executes it when nothing stands in the way.
 *
 * A failed check makes it `blocked`; a move above the auto-approve limit, any live money, a policy
 * change, or an explicit `requireApproval` makes it `awaiting_approval`; the rest are `approved`
 * and, unless deferred, executed at once through {@link executeDecision}, the same path as a user's
 * approval.
 *
 * @returns The decision as it stands afterwards.
 * @throws {EngineError} `not_found` for an unknown strategy, `invalid` for a non-integer amount.
 */
export function proposeDecision(env: OpsEnv, input: ProposeInput): Decision {
  for (const v of [input.amountCents, input.expectedReturnCents, input.maxLossCents]) {
    if (v !== undefined && !Number.isSafeInteger(v)) throw new EngineError('invalid', 'Amounts are integer cents');
  }
  if (input.amountCents !== undefined && input.amountCents < 0) throw new EngineError('invalid', 'Amounts are not negative');
  const s = snap(env);
  const treasury = treasuryNow(env);
  const base = {
    kind: input.kind,
    title: input.title,
    rationale: input.rationale,
    strategyId: input.strategyId,
    amountCents: input.amountCents,
    expectedReturnCents: input.expectedReturnCents,
    maxLossCents: input.maxLossCents,
    confidence: Math.min(1, Math.max(0, input.confidence)),
  };
  const verdict = evaluate(proposalOf(env, base, input.computeCostCents), treasury, s.policy, planOf(s));
  const needsUser = verdict.status === 'approved' && (input.requireApproval === true || input.policyPatch !== undefined);
  const status = needsUser ? 'awaiting_approval' : verdict.status;
  const decision: Decision = {
    id: env.id('dec'),
    at: env.now().toISOString(),
    ...base,
    status,
    checks: verdict.checks,
    requiresApproval: needsUser || verdict.requiresApproval,
    autopilot: !needsUser && verdict.autopilot ? true : undefined,
    scheduledFor: input.scheduledFor,
    policyPatch: input.policyPatch,
  };
  emit(env, { type: 'decision.updated', messageId: input.messageId, decision });
  if (status === 'awaiting_approval' && input.strategyId) {
    const st = strategyById(env, input.strategyId);
    if (st.status !== 'active') putStrategy(env, { ...st, status: 'awaiting_approval' });
  }
  if (status === 'approved' && !input.defer) return executeDecision(env, decision, { messageId: input.messageId });
  return decision;
}

/** Cents of entries into a strategy that are still waiting on their venue's fill. */
export function enteringCents(s: WorkspaceSnapshot, strategyId: string): Cents {
  let cents = 0;
  for (const d of s.decisions) if (d.status === 'executing' && d.strategyId === strategyId && MOVES.has(d.kind)) cents += d.amountCents ?? 0;
  return cents;
}

/** One line of an error, at most `n` characters, for a check's detail. */
function reason(error: unknown, n = 160): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim() || 'no reason given';
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

/** The failed `Venue` check a decision is blocked with. */
function venueRefused(detail: string): RiskCheck {
  return { name: 'Venue', passed: false, detail };
}

/** The `Fill` check an executed live decision carries: what the chain did. */
function fillCheck(fill: Fill, venueName: string): RiskCheck {
  return { name: 'Fill', passed: true, detail: `${formatUsd(fill.amountCents)} filled through ${venueName}${fill.tx ? ` (${fill.tx.chain} ${fill.tx.hash.slice(0, 10)}…)` : ''}` };
}

/** A venue's display name, or its id for one the catalog no longer lists. */
function venueName(id: VenueId | undefined): string {
  return (id && venueById(id)?.name) || id || 'the venue';
}

/** Whether a fill's amount is money: a safe integer of cents, at least `min`. */
function validFill(fill: Fill, min: number): boolean {
  return Number.isSafeInteger(fill.amountCents) && fill.amountCents >= min;
}

/**
 * Publishes the outcome of a decision that was `executing`, unless something else resolved it
 * meanwhile.
 */
function settleExecuting(env: OpsEnv, decisionId: string, patch: Partial<Decision>): Decision | undefined {
  const d = snap(env).decisions.find((x) => x.id === decisionId);
  if (!d || d.status !== 'executing') return undefined;
  const next: Decision = { ...d, resolvedAt: env.now().toISOString(), ...patch };
  emit(env, { type: 'decision.updated', decision: next });
  return next;
}

/**
 * Carries out a decision: the only place a decision becomes ledger entries.
 *
 * The risk engine runs again first, against the treasury as it is now (held cash included). A move
 * that no longer passes is `blocked` with the new checks instead of executed; the user's approval
 * waives the approval requirement, never a failed check. On paper, an allocation writes an
 * `allocation` entry and makes the strategy active at once. On a live treasury it goes to the
 * strategy's venue: the decision is returned `executing`, and the fill later writes the entry and
 * makes it `executed` (or the venue's refusal makes it `blocked`). A retirement releases what the
 * strategy holds, through its venue when live; a policy change applies the patch; research and
 * integration decisions only resolve.
 *
 * @param opts `approvedByUser` when the user approved it (a decision awaiting approval needs it).
 * @returns The decision, `executed`, `executing`, or `blocked`.
 * @throws {EngineError} `conflict` when the decision is already resolved or still needs the user.
 */
export function executeDecision(
  env: OpsEnv,
  decision: Decision,
  opts: { approvedByUser?: boolean; messageId?: string } = {},
): Decision {
  if (decision.status === 'awaiting_approval' && !opts.approvedByUser) {
    throw new EngineError('conflict', 'This decision needs the user’s approval');
  }
  if (decision.status !== 'approved' && decision.status !== 'awaiting_approval' && decision.status !== 'proposed') {
    throw new EngineError('conflict', `This decision is already ${decision.status}`);
  }
  const at = env.now().toISOString();
  const finish = (patch: Partial<Decision>): Decision => {
    const next: Decision = { ...decision, resolvedAt: at, ...patch };
    emit(env, { type: 'decision.updated', messageId: opts.messageId, decision: next });
    return next;
  };
  const s = snap(env);
  const live = s.treasury.mode === 'live';
  const amount = decision.amountCents ?? 0;

  if (MOVES.has(decision.kind) && amount > 0) {
    if (!decision.strategyId) return finish({ status: 'blocked', checks: [...decision.checks, { name: 'Strategy', passed: false, detail: 'names no strategy' }] });
    const st = strategyById(env, decision.strategyId);
    if (st.status === 'retired') {
      return finish({ status: 'blocked', checks: [...decision.checks, { name: 'Strategy', passed: false, detail: `${st.name} is retired` }] });
    }
    const verdict = evaluate(proposalOf(env, decision), treasuryNow(env), s.policy, planOf(s));
    if (verdict.status === 'blocked') {
      if (st.status === 'awaiting_approval') putStrategy(env, { ...st, status: 'simulating' });
      return finish({ status: 'blocked', checks: verdict.checks });
    }
    if (verdict.status === 'awaiting_approval' && !opts.approvedByUser) {
      return finish({ status: 'awaiting_approval', resolvedAt: undefined, checks: verdict.checks, requiresApproval: true });
    }
    const autopilot = !opts.approvedByUser && verdict.autopilot ? true : undefined;
    if (live) return enterVenue(env, decision, st, verdict.checks, autopilot, opts.messageId);
    writeLedger(env, {
      kind: 'allocation',
      amountCents: amount,
      description: `Allocated ${formatUsd(amount)} to ${st.name}`,
      strategyId: st.id,
      decisionId: decision.id,
      verified: true,
    });
    const { accruedThrough, ...rest } = st;
    const resumed = st.status === 'active' ? { accruedThrough } : {};
    putStrategy(env, { ...rest, ...resumed, status: 'active', allocatedCents: st.allocatedCents + amount, baseCents: st.baseCents ?? amount });
    return finish({ status: 'executed', checks: verdict.checks, autopilot });
  }

  if (decision.kind === 'retire' && decision.strategyId) {
    const st = strategyById(env, decision.strategyId);
    if (live && st.venue && st.allocatedCents > 0) {
      const access = env.venue;
      if (!access) return finish({ status: 'blocked', checks: [...decision.checks, venueRefused('no venue runs on this deployment, so the position cannot be sold')] });
      if (access.busy.has(st.id)) return finish({ status: 'blocked', checks: [...decision.checks, venueRefused(`${st.name} has a venue call in flight; retire it once that settles`)] });
      const executing = finish({ status: 'executing', resolvedAt: undefined });
      const prior = st.status;
      const name = venueName(st.venue);
      releaseStrategy(env, st, 'retired', `Released ${st.name} on retirement`, {
        decisionId: decision.id,
        onExit: {
          filled: (fill) => {
            settleExecuting(env, decision.id, { status: 'executed', checks: [...executing.checks, fillCheck(fill, name)] });
          },
          failed: (error) => {
            settleExecuting(env, decision.id, { status: 'blocked', checks: [...executing.checks, venueRefused(`${name} refused: ${reason(error)}`)] });
            const now = snap(env).strategies.find((x) => x.id === st.id);
            if (now && now.status === 'retired') putStrategy(env, { ...now, status: prior });
          },
        },
      });
      return executing;
    }
    releaseStrategy(env, st, 'retired', `Released ${st.name} on retirement`, { decisionId: decision.id });
    return finish({ status: 'executed' });
  }

  if (decision.policyPatch) {
    const patch = parsePolicyPatch(decision.policyPatch);
    emit(env, { type: 'policy.updated', policy: { ...s.policy, ...patch } });
    refreshTreasury(env);
  }
  return finish({ status: 'executed' });
}

/**
 * Sends a live allocation the risk engine passed to the strategy's venue.
 *
 * Publishes the decision `executing` (which holds its amount), then calls the gateway on a later
 * microtask, so whatever the venue does settles after this returns. Blocked at once where no
 * gateway runs or the strategy already has a venue call in flight.
 *
 * @returns The decision, `executing` or `blocked`.
 */
function enterVenue(env: OpsEnv, decision: Decision, st: Strategy, checks: RiskCheck[], autopilot: true | undefined, messageId?: string): Decision {
  const access = env.venue;
  const venue = st.venue ? venueById(st.venue) : undefined;
  const block = (detail: string): Decision => {
    if (st.status === 'awaiting_approval') putStrategy(env, { ...st, status: 'simulating' });
    const next: Decision = { ...decision, status: 'blocked', resolvedAt: env.now().toISOString(), checks: [...checks, venueRefused(detail)] };
    emit(env, { type: 'decision.updated', messageId, decision: next });
    return next;
  };
  if (!venue || venue.status !== 'live') return block('real money moves only through a live venue, and this strategy has none');
  if (!access) return block('no venue runs on this deployment, so real money cannot move');
  if (access.busy.has(st.id)) return block(`${st.name} has a venue call in flight; propose again once it settles`);
  const executing: Decision = { ...decision, status: 'executing', resolvedAt: undefined, checks, autopilot };
  emit(env, { type: 'decision.updated', messageId, decision: executing });
  refreshTreasury(env);
  access.busy.add(st.id);
  const amountCents = decision.amountCents ?? 0;
  const work = Promise.resolve()
    .then(() => access.gateway.enter({ userId: env.userId, strategyId: st.id, venue: venue.id, amountCents, decisionId: decision.id }))
    .then(
      (fill) => {
        access.busy.delete(st.id);
        entryFilled(env, decision.id, st.id, fill);
      },
      (error: unknown) => {
        access.busy.delete(st.id);
        entryFailed(env, decision.id, st.id, error);
      },
    );
  access.track(work.catch((error: unknown) => access.onError(error, 'venue entry')));
  return executing;
}

/**
 * Writes a filled entry: the `allocation` for the amount the chain moved, with its transaction; the
 * strategy active with that capital; the decision `executed`. A strategy a stop loss reached while
 * the entry was filling is sold back to cash at once.
 */
function entryFilled(env: OpsEnv, decisionId: string, strategyId: string, fill: Fill): void {
  if (!validFill(fill, 1)) {
    entryFailed(env, decisionId, strategyId, new Error(`it reported a fill of ${String(fill.amountCents)} cents`));
    return;
  }
  const st = strategyById(env, strategyId);
  const name = venueName(st.venue);
  writeLedger(
    env,
    {
      kind: 'allocation',
      amountCents: fill.amountCents,
      description: `Allocated ${formatUsd(fill.amountCents)} to ${st.name} through ${name}`,
      strategyId,
      decisionId,
      verified: true,
      ...(fill.tx ? { tx: fill.tx } : {}),
    },
    { quiet: true },
  );
  const closing = env.venue?.closing.get(strategyId);
  const next = putStrategy(env, {
    ...st,
    status: closing ? closing.status : 'active',
    allocatedCents: st.allocatedCents + fill.amountCents,
    baseCents: st.baseCents ?? fill.amountCents,
  });
  const d = snap(env).decisions.find((x) => x.id === decisionId);
  settleExecuting(env, decisionId, { status: 'executed', checks: [...(d?.checks ?? []), fillCheck(fill, name)] });
  refreshTreasury(env, true);
  closeIfAsked(env, next);
}

/** Records a venue's refusal of an entry: the decision `blocked` with why, the hold released. */
function entryFailed(env: OpsEnv, decisionId: string, strategyId: string, error: unknown): void {
  const st = strategyById(env, strategyId);
  const d = snap(env).decisions.find((x) => x.id === decisionId);
  settleExecuting(env, decisionId, { status: 'blocked', checks: [...(d?.checks ?? []), venueRefused(`${venueName(st.venue)} refused: ${reason(error)}`)] });
  if (st.status !== 'active' && st.status !== 'paused' && st.status !== 'retired') putStrategy(env, { ...st, status: 'simulating' });
  const closing = env.venue?.closing.get(strategyId);
  if (closing) {
    env.venue?.closing.delete(strategyId);
    const now = strategyById(env, strategyId);
    if (now.allocatedCents > 0) releaseStrategy(env, now, closing.status, closing.description);
  }
  refreshTreasury(env);
}

/** Sells a strategy a stop loss reached mid-call, now that its call has settled. */
function closeIfAsked(env: OpsEnv, st: Strategy): void {
  const closing = env.venue?.closing.get(st.id);
  if (!closing) return;
  env.venue?.closing.delete(st.id);
  if (st.allocatedCents > 0) releaseStrategy(env, st, closing.status, closing.description);
  else if (st.status !== closing.status) putStrategy(env, { ...st, status: closing.status });
}

/**
 * Writes the change in a live position's value: verified income or loss, and a signed `allocation`
 * of the same amount that keeps `deployed` equal to what the positions are worth (no cash moves:
 * the gain or loss is inside the position). The strategy's `allocatedCents` becomes the new value.
 *
 * @param deltaCents Non-zero: positive for a gain.
 * @returns The strategy afterwards.
 */
export function revalue(env: OpsEnv, st: Strategy, deltaCents: Cents, description: string, tx?: ChainTx): Strategy {
  const value = st.allocatedCents + deltaCents;
  writeLedger(
    env,
    { kind: deltaCents > 0 ? 'income' : 'loss', amountCents: deltaCents, description, strategyId: st.id, verified: true, ...(tx ? { tx } : {}) },
    { quiet: true },
  );
  writeLedger(
    env,
    { kind: 'allocation', amountCents: deltaCents, description: `Revalued ${st.name} to ${formatUsd(value)} (no cash moved)`, strategyId: st.id, verified: true },
    { quiet: true },
  );
  return putStrategy(env, {
    ...st,
    allocatedCents: value,
    trials: (st.trials ?? 0) + 1,
    realizedRevenueCents: st.realizedRevenueCents + Math.max(0, deltaCents),
    realizedExpensesCents: st.realizedExpensesCents + Math.max(0, -deltaCents),
  });
}

/** What the caller of {@link releaseStrategy} hears once a live exit settles. */
export interface ExitHooks {
  filled(fill: Fill): void;
  failed(error: unknown): void;
}

/** How {@link releaseStrategy} releases. */
export interface ReleaseOptions {
  /** The decision the release carries out. */
  decisionId?: string;
  /** How much to release; all the strategy holds by default. */
  amountCents?: Cents;
  /** Told the outcome of a live exit; a paper release (or no capital to sell) calls neither. */
  onExit?: ExitHooks;
}

/**
 * Takes a strategy's capital back to available cash and sets its status.
 *
 * On paper the `release` is written at once. A live strategy's capital sits in its venue, so the
 * strategy takes its status at once and the venue is asked to sell; the exit's fill writes the
 * `release` for what actually came back (after writing the difference from its last mark as income
 * or loss), and a failure leaves the position open, reported as an error, for the next tick to
 * retry ({@link retryExits}). A strategy with a venue call already in flight is sold once that call
 * settles.
 *
 * @param status Where the strategy goes: retired, paused, or still active after a partial release.
 * @returns The strategy as it stands now.
 */
export function releaseStrategy(env: OpsEnv, st: Strategy, status: Strategy['status'], description: string, opts: ReleaseOptions = {}): Strategy {
  const amount = Math.max(0, Math.min(st.allocatedCents, Math.round(opts.amountCents ?? st.allocatedCents)));
  const live = snap(env).treasury.mode === 'live';
  if (live && st.venue && (amount > 0 || env.venue?.busy.has(st.id) || enteringCents(snap(env), st.id) > 0)) return exitVenue(env, st, status, description, amount, opts);
  if (amount > 0) {
    writeLedger(env, { kind: 'release', amountCents: amount, description, strategyId: st.id, decisionId: opts.decisionId, verified: true });
  }
  return putStrategy(env, { ...st, status, allocatedCents: st.allocatedCents - amount });
}

/** {@link releaseStrategy} for a live position: asks the venue to sell. */
function exitVenue(env: OpsEnv, st: Strategy, status: Strategy['status'], description: string, amount: Cents, opts: ReleaseOptions): Strategy {
  const access = env.venue;
  const full = amount >= st.allocatedCents;
  const next = putStrategy(env, { ...st, status });
  if (!access) {
    const error = new Error('no venue runs on this deployment');
    emit(env, { type: 'error', message: `Could not sell ${st.name}: ${error.message}. The position stays open.` });
    opts.onExit?.failed(error);
    return next;
  }
  if (access.busy.has(st.id) || enteringCents(snap(env), st.id) > 0) {
    if (full) access.closing.set(st.id, { status, description });
    return next;
  }
  access.busy.add(st.id);
  const venue = st.venue ?? '';
  const work = Promise.resolve()
    .then(() => access.gateway.exit({ userId: env.userId, strategyId: st.id, venue, amountCents: full ? null : amount, reason: description }))
    .then(
      (fill) => {
        access.busy.delete(st.id);
        if (!validFill(fill, 0)) throw new Error(`${venueName(venue)} reported an exit of ${String(fill.amountCents)} cents`);
        exitFilled(env, st.id, fill, full, description, opts.decisionId);
        opts.onExit?.filled(fill);
      },
      (error: unknown) => {
        access.busy.delete(st.id);
        emit(env, { type: 'error', message: `${venueName(venue)} could not sell ${st.name} (${reason(error, 120)}). The position stays open; the next check retries.` });
        opts.onExit?.failed(error);
        const now = snap(env).strategies.find((x) => x.id === st.id);
        if (now) closeIfAsked(env, now);
      },
    );
  access.track(work.catch((error: unknown) => access.onError(error, 'venue exit')));
  return next;
}

/** Writes a filled exit: the last change in value, then the `release` of what came back. */
function exitFilled(env: OpsEnv, strategyId: string, fill: Fill, full: boolean, description: string, decisionId?: string): void {
  let st = strategyById(env, strategyId);
  const residual = full ? fill.amountCents - st.allocatedCents : Math.max(0, fill.amountCents - st.allocatedCents);
  if (residual !== 0) {
    const what = residual > 0 ? `gained ${formatUsd(residual)}` : `lost ${formatUsd(-residual)}`;
    st = revalue(env, st, residual, `${st.name} ${what} on the sale`, fill.tx);
  }
  if (fill.amountCents > 0) {
    writeLedger(
      env,
      { kind: 'release', amountCents: fill.amountCents, description, strategyId, decisionId, verified: true, ...(fill.tx ? { tx: fill.tx } : {}) },
      { quiet: true },
    );
  }
  st = putStrategy(env, { ...st, allocatedCents: Math.max(0, st.allocatedCents - fill.amountCents) });
  refreshTreasury(env, true);
  closeIfAsked(env, st);
}

/**
 * Applies the venues' marks to a live treasury: each open position whose value changed since its
 * last mark is revalued ({@link revalue}). A position with a venue call in flight is skipped, since
 * its value is about to move by the call itself, and so is a mark that is not a whole number of
 * cents or names no open position.
 *
 * @returns The income and losses written.
 */
export function applyMarks(env: OpsEnv, marks: readonly Mark[]): { incomeCents: Cents; lossCents: Cents; entries: number } {
  const out = { incomeCents: 0, lossCents: 0, entries: 0 };
  if (snap(env).treasury.mode !== 'live') return out;
  for (const m of marks) {
    const st = snap(env).strategies.find((x) => x.id === m.strategyId);
    if (!st || !st.venue || st.allocatedCents <= 0 || env.venue?.busy.has(st.id) || unsettled(snap(env), st.id)) continue;
    if (!Number.isSafeInteger(m.valueCents) || m.valueCents < 0) {
      env.venue?.onError(new Error(`mark of ${String(m.valueCents)} cents for ${st.id}`), 'venue marks');
      continue;
    }
    const delta = m.valueCents - st.allocatedCents;
    if (delta === 0) continue;
    const what = delta > 0 ? `gained ${formatUsd(delta)}` : `lost ${formatUsd(-delta)}`;
    revalue(env, st, delta, `${st.name} ${what} (worth ${formatUsd(m.valueCents)} on-chain)`);
    out.entries += 1;
    if (delta > 0) out.incomeCents += delta;
    else out.lossCents -= delta;
  }
  if (out.entries > 0) refreshTreasury(env, true);
  return out;
}

/**
 * Asks the venues again to sell positions that should be cash but are not: a strategy paused or
 * retired whose exit failed.
 *
 * @returns The strategies asked for.
 */
export function retryExits(env: OpsEnv): string[] {
  const asked: string[] = [];
  if (snap(env).treasury.mode !== 'live' || !env.venue) return asked;
  for (const st of snap(env).strategies) {
    if (!st.venue || st.allocatedCents <= 0 || env.venue.busy.has(st.id) || unsettled(snap(env), st.id)) continue;
    if (st.status !== 'paused' && st.status !== 'retired') continue;
    releaseStrategy(env, st, st.status, `Sold ${st.name} back to cash`);
    asked.push(st.id);
  }
  return asked;
}

/**
 * Whether a strategy has a decision still `executing`: its venue call is in flight, or was when
 * the engine last stopped. Its position is not marked or sold again until the decision settles,
 * since the call's result would otherwise be counted twice.
 */
export function unsettled(s: WorkspaceSnapshot, strategyId: string): boolean {
  return s.decisions.some((d) => d.status === 'executing' && d.strategyId === strategyId);
}

/** What the venue did with a call the engine lost track of: the fill, or why it failed. */
export type VenueOutcome = { fill: Fill } | { error: string };

/**
 * Settles a decision left `executing` by an engine that stopped before its venue answered: an
 * allocation from its entry's outcome, a retirement from its sale's, exactly as the venue's own
 * answer would have.
 *
 * @returns The decision afterwards.
 * @throws {EngineError} `not_found` for an unknown decision, `conflict` for one not executing or
 *   whose venue call is still in flight in this engine, `invalid` for a fill that is not a whole
 *   number of cents (positive for an entry).
 */
export function settleExecutingDecision(env: OpsEnv, decisionId: string, outcome: VenueOutcome): Decision {
  const d = decisionById(env, decisionId);
  if (d.status !== 'executing') throw new EngineError('conflict', `This decision is ${d.status}, not executing`);
  if (!d.strategyId) throw new EngineError('invalid', 'This decision names no strategy');
  const st = strategyById(env, d.strategyId);
  if (env.venue?.busy.has(st.id)) throw new EngineError('conflict', `${st.name} has a venue call in flight here; it settles on its own`);
  const entry = MOVES.has(d.kind);
  if ('fill' in outcome && !validFill(outcome.fill, entry ? 1 : 0)) throw new EngineError('invalid', 'A fill is a whole number of cents');
  if (entry) {
    if ('fill' in outcome) entryFilled(env, d.id, st.id, outcome.fill);
    else entryFailed(env, d.id, st.id, new Error(outcome.error));
  } else if ('fill' in outcome) {
    exitFilled(env, st.id, outcome.fill, true, `Released ${st.name} on retirement`, d.id);
    settleExecuting(env, d.id, { status: 'executed', checks: [...d.checks, fillCheck(outcome.fill, venueName(st.venue))] });
  } else {
    settleExecuting(env, d.id, { status: 'blocked', checks: [...d.checks, venueRefused(`${venueName(st.venue)} refused: ${reason(outcome.error)}`)] });
    const now = strategyById(env, st.id);
    if (now.status === 'retired') putStrategy(env, { ...now, status: 'active' });
  }
  return decisionById(env, d.id);
}

/**
 * Live positions that should be cash but still hold capital, with no venue call in flight here
 * and no decision executing: a sale a stop or a limit asked for that failed, or that the engine
 * stopped waiting for. The next tick offers each to its venue again ({@link retryExits}).
 */
export function pendingExitsOf(env: OpsEnv): Strategy[] {
  const s = snap(env);
  if (s.treasury.mode !== 'live') return [];
  return s.strategies.filter(
    (st) => st.venue && st.allocatedCents > 0 && (st.status === 'paused' || st.status === 'retired') && !env.venue?.busy.has(st.id) && !unsettled(s, st.id),
  );
}

/**
 * Settles a sale the engine lost track of: with the fill, the last change in value and the
 * `release` of what came back are written as the venue's own answer would have; with an error,
 * the position stays open (reported) for the next tick to offer again.
 *
 * @returns The strategy afterwards.
 * @throws {EngineError} `conflict` for a strategy with no stranded sale (see {@link pendingExitsOf}),
 *   `invalid` for a fill that is not a whole number of cents.
 */
export function settleStrandedExit(env: OpsEnv, strategyId: string, outcome: VenueOutcome): Strategy {
  const st = strategyById(env, strategyId);
  if (!pendingExitsOf(env).some((x) => x.id === st.id)) throw new EngineError('conflict', `${st.name} has no sale waiting to be settled`);
  if ('fill' in outcome) {
    if (!validFill(outcome.fill, 0)) throw new EngineError('invalid', 'A fill is a whole number of cents');
    exitFilled(env, st.id, outcome.fill, true, `Sold ${st.name} back to cash`);
  } else {
    emit(env, { type: 'error', message: `${venueName(st.venue)} could not sell ${st.name} (${reason(outcome.error, 120)}). The position stays open; the next check retries.` });
  }
  return strategyById(env, st.id);
}

/**
 * Takes a paper workspace live, ahead of its first real deposit.
 *
 * Paper capital must never mix with real money, and the paper record must survive: so every
 * strategy holding paper capital is released and retired, a pending paper allocation is rejected
 * (its approval would otherwise move real money on paper evidence) and its strategy goes back to
 * simulation, and what is left of the paper balance is retired with one `withdrawal` entry, which
 * leaves the paper fold at zero. Then a `treasury.updated` in `live` mode flips the treasury, which
 * also starts a fresh equity curve. Research, decisions, and the library are kept as they are.
 * YOLO mode turns off: a yes given over paper money is not a yes to move real money unasked, so the
 * user turns it back on knowing the money is real.
 *
 * @returns Whether the workspace went live now (false when it already was).
 */
export function goLive(env: OpsEnv): boolean {
  const s0 = snap(env);
  if (s0.treasury.mode === 'live') return false;
  const at = env.now().toISOString();
  for (const d of s0.decisions) {
    if (d.status !== 'awaiting_approval' || !d.amountCents) continue;
    emit(env, {
      type: 'decision.updated',
      decision: { ...d, status: 'rejected', resolvedAt: at, rationale: `${d.rationale} Withdrawn: the treasury went live, and paper sizing does not carry over.` },
    });
    const st = d.strategyId ? snap(env).strategies.find((x) => x.id === d.strategyId) : undefined;
    if (st && st.status === 'awaiting_approval') putStrategy(env, { ...st, status: 'simulating' });
  }
  for (const st of snap(env).strategies) {
    if (st.status === 'active' || st.status === 'paused' || st.allocatedCents > 0) {
      releaseStrategy(env, st, 'retired', `Released ${st.name}: paper strategy closed on going live`);
    }
  }
  const paper = snap(env);
  if (paper.treasury.totalCents !== 0) {
    writeLedger(
      env,
      {
        kind: 'withdrawal',
        amountCents: -paper.treasury.totalCents,
        description: `Paper capital retired — going live (${formatUsd(paper.treasury.totalCents)} simulated)`,
        verified: true,
      },
      { quiet: true },
    );
  }
  const s = snap(env);
  emit(env, { type: 'treasury.updated', treasury: deriveTreasury(s.ledger, s.policy, 'live', env.now()) });
  if (s.policy.autopilot) emit(env, { type: 'policy.updated', policy: { ...snap(env).policy, autopilot: false } });
  return true;
}

/** Whether a strategy holds capital, or is getting some, that a stop or a limit has to sell. */
function holding(env: OpsEnv, st: Strategy): boolean {
  if (st.status === 'retired') return false;
  return st.allocatedCents > 0 || st.status === 'active' || env.venue?.busy.has(st.id) === true || enteringCents(snap(env), st.id) > 0;
}

/**
 * Enforces YOLO mode's stop loss: when the result has fallen to the stop, sells every strategy back
 * to cash, turns YOLO mode off, and records why.
 *
 * Every holding is released (its strategy paused, not retired, so the user can resume it), a
 * pending allocation stays pending for the user, and the policy goes back to approvals. On a live
 * treasury each sale goes through its venue and is written when it fills; a position still being
 * entered is sold as soon as its entry fills. One executed decision and one agent message report
 * it, since YOLO mode promises the user a report of everything it does. Nothing happens while YOLO
 * mode is off, or before the stop is reached.
 *
 * @returns Whether the stop loss tripped now.
 */
export function enforceStopLoss(env: OpsEnv): boolean {
  const s = snap(env);
  const t = treasuryNow(env);
  if (!stopLossHit(t, s.policy)) return false;
  const limit = stopLossCents(t, s.policy);
  const live = s.treasury.mode === 'live';
  const sold: string[] = [];
  for (const st of s.strategies) {
    if (holding(env, st)) {
      releaseStrategy(env, st, 'paused', `Stop loss: sold ${st.name} back to cash`);
      sold.push(st.name);
    }
  }
  emit(env, { type: 'policy.updated', policy: { ...snap(env).policy, autopilot: false } });
  const after = refreshTreasury(env, true);
  const at = env.now().toISOString();
  const pct = `${Math.round(s.policy.stopLossFraction * 100)}%`;
  emit(env, {
    type: 'decision.updated',
    decision: {
      id: env.id('dec'),
      at,
      kind: 'rebalance',
      title: `Stop loss hit: sold ${sold.length} strateg${sold.length === 1 ? 'y' : 'ies'}, YOLO mode off`,
      rationale: `The result fell ${formatUsd(t.drawdownCents)} below its peak, past your ${pct} stop (${formatUsd(limit)}). Every position went back to cash and YOLO mode turned itself off; from here, moves wait for your approval again.`,
      status: 'executed',
      confidence: 1,
      checks: [{ name: 'Stop loss', passed: false, detail: `${formatUsd(t.drawdownCents)} below the peak, stop at ${formatUsd(limit)}` }],
      requiresApproval: false,
      autopilot: true,
      resolvedAt: at,
    },
  });
  const where = live
    ? (sold.length > 0 ? `I'm selling ${sold.join(', ')} back to USDC; each sale shows in the money log once it settles on-chain. ` : '')
    : (sold.length > 0 ? `I sold ${sold.join(', ')} back to cash. ` : '') + `You now hold ${formatUsd(after.totalCents)}, all in cash. `;
  const text =
    `**Stop loss hit — YOLO mode is off.** Your result fell ${formatUsd(t.drawdownCents)} from its peak, past the ${pct} stop you set. ` +
    where +
    `Nothing moves without your approval until you turn YOLO mode back on in Connectors → Your limits.`;
  emit(env, {
    type: 'message.created',
    message: { id: env.id('msg'), at, role: 'agent', text, tools: [], subagentIds: [], decisionIds: [], done: true },
  });
  return true;
}

/**
 * Enforces the daily loss limit: once today's realized result is at or past the policy's limit,
 * every active strategy pauses with its capital released (through its venue when live), and one
 * executed decision records it.
 *
 * @returns The strategies paused.
 */
export function enforceDailyLoss(env: OpsEnv): string[] {
  const s = snap(env);
  const t = treasuryNow(env);
  const paused: string[] = [];
  if (t.todayPnlCents > -s.policy.dailyLossLimitCents) return paused;
  for (const st of s.strategies) {
    const entering = env.venue?.busy.has(st.id) === true || enteringCents(s, st.id) > 0;
    if (st.status !== 'active' && !(entering && st.status !== 'paused' && st.status !== 'retired')) continue;
    releaseStrategy(env, st, 'paused', `Daily loss limit: paused ${st.name}`);
    paused.push(st.id);
  }
  if (paused.length === 0) return paused;
  const at = env.now().toISOString();
  emit(env, {
    type: 'decision.updated',
    decision: {
      id: env.id('dec'),
      at,
      kind: 'rebalance',
      title: `Daily loss limit reached: paused ${paused.length} strateg${paused.length === 1 ? 'y' : 'ies'}`,
      rationale: `Today's realized result is ${formatUsd(t.todayPnlCents)}, at or past your ${formatUsd(s.policy.dailyLossLimitCents)} daily limit. Capital went back to available cash.`,
      status: 'executed',
      confidence: 1,
      checks: [{ name: 'Daily loss limit', passed: false, detail: `${formatUsd(t.todayPnlCents)} today` }],
      requiresApproval: false,
      resolvedAt: at,
    },
  });
  refreshTreasury(env);
  return paused;
}
