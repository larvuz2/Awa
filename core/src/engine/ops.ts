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
 * @module
 */
import { z } from 'zod';
import type { AwaEventBody } from '../events.ts';
import { evaluate, stopLossCents, stopLossHit, type Proposal } from '../risk.ts';
import { deriveTreasury, formatUsd } from '../treasury.ts';
import type {
  Cents,
  Decision,
  DecisionKind,
  LedgerEntry,
  RiskPolicy,
  Strategy,
  Treasury,
  WorkspaceSnapshot,
} from '../types.ts';
import type { EngineTools } from './contract.ts';

/** What an engine operation needs: the engine's two primitives, ids, and time. */
export interface OpsEnv {
  tools: EngineTools;
  userId: string;
  id(prefix: string): string;
  now(): Date;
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
 * Re-derives the treasury from the ledger and publishes it.
 *
 * @param point Also append a point to the equity curve.
 * @returns The treasury.
 */
export function refreshTreasury(env: OpsEnv, point = false): Treasury {
  const s = snap(env);
  const now = env.now();
  const treasury = deriveTreasury(s.ledger, s.policy, s.treasury.mode, now);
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
> & { status?: Strategy['status'] };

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
  return {
    kind: d.kind,
    title: d.title,
    rationale: d.rationale,
    strategy: st ? { id: st.id, category: st.category, allocatedCents: st.allocatedCents } : undefined,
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
  const verdict = evaluate(proposalOf(env, base, input.computeCostCents), s.treasury, s.policy);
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

/**
 * Carries out a decision: the only place a decision becomes ledger entries.
 *
 * The risk engine runs again first, against the treasury as it is now. A move that no longer
 * passes is `blocked` with the new checks instead of executed; the user's approval waives the
 * approval requirement, never a failed check. An allocation writes an `allocation` entry and makes
 * the strategy active; a retirement releases what the strategy holds; a policy change applies the
 * patch; research and integration decisions only resolve.
 *
 * @param opts `approvedByUser` when the user approved it (a decision awaiting approval needs it).
 * @returns The decision, `executed` or `blocked`.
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
  const amount = decision.amountCents ?? 0;

  if (MOVES.has(decision.kind) && amount > 0) {
    if (!decision.strategyId) return finish({ status: 'blocked', checks: [...decision.checks, { name: 'Strategy', passed: false, detail: 'names no strategy' }] });
    const st = strategyById(env, decision.strategyId);
    if (st.status === 'retired') {
      return finish({ status: 'blocked', checks: [...decision.checks, { name: 'Strategy', passed: false, detail: `${st.name} is retired` }] });
    }
    const verdict = evaluate(proposalOf(env, decision), s.treasury, s.policy);
    if (verdict.status === 'blocked') {
      if (st.status === 'awaiting_approval') putStrategy(env, { ...st, status: 'simulating' });
      return finish({ status: 'blocked', checks: verdict.checks });
    }
    if (verdict.status === 'awaiting_approval' && !opts.approvedByUser) {
      return finish({ status: 'awaiting_approval', resolvedAt: undefined, checks: verdict.checks, requiresApproval: true });
    }
    writeLedger(env, {
      kind: 'allocation',
      amountCents: amount,
      description: `Allocated ${formatUsd(amount)} to ${st.name}`,
      strategyId: st.id,
      decisionId: decision.id,
      verified: true,
    });
    putStrategy(env, { ...st, status: 'active', allocatedCents: st.allocatedCents + amount, baseCents: st.baseCents ?? amount });
    return finish({ status: 'executed', checks: verdict.checks, autopilot: !opts.approvedByUser && verdict.autopilot ? true : undefined });
  }

  if (decision.kind === 'retire' && decision.strategyId) {
    const st = strategyById(env, decision.strategyId);
    releaseStrategy(env, st, 'retired', `Released ${st.name} on retirement`, decision.id);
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
 * Takes a strategy's capital back to available cash and sets its status.
 *
 * @param status Where the strategy goes: retired, paused, or still active after a partial release.
 * @param amountCents How much to release; all it holds by default.
 * @returns The strategy afterwards.
 */
export function releaseStrategy(
  env: OpsEnv,
  st: Strategy,
  status: Strategy['status'],
  description: string,
  decisionId?: string,
  amountCents: Cents = st.allocatedCents,
): Strategy {
  const amount = Math.max(0, Math.min(st.allocatedCents, Math.round(amountCents)));
  if (amount > 0) {
    writeLedger(env, { kind: 'release', amountCents: amount, description, strategyId: st.id, decisionId, verified: true });
  }
  return putStrategy(env, { ...st, status, allocatedCents: st.allocatedCents - amount });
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

/**
 * Enforces YOLO mode's stop loss: when the result has fallen to the stop, sells every strategy back
 * to cash, turns YOLO mode off, and records why.
 *
 * Every holding is released (its strategy paused, not retired, so the user can resume it), a
 * pending allocation stays pending for the user, and the policy goes back to approvals. One
 * executed decision and one agent message report it, since YOLO mode promises the user a report of
 * everything it does. Nothing happens while YOLO mode is off, or before the stop is reached.
 *
 * @returns Whether the stop loss tripped now.
 */
export function enforceStopLoss(env: OpsEnv): boolean {
  const s = snap(env);
  const t = deriveTreasury(s.ledger, s.policy, s.treasury.mode, env.now());
  if (!stopLossHit(t, s.policy)) return false;
  const limit = stopLossCents(t, s.policy);
  const sold: string[] = [];
  for (const st of s.strategies) {
    if (st.allocatedCents > 0 || st.status === 'active') {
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
  const text =
    `**Stop loss hit — YOLO mode is off.** Your result fell ${formatUsd(t.drawdownCents)} from its peak, past the ${pct} stop you set. ` +
    (sold.length > 0 ? `I sold ${sold.join(', ')} back to cash. ` : '') +
    `You now hold ${formatUsd(after.totalCents)}, all in cash. Nothing moves without your approval until you turn YOLO mode back on in Connectors → Your limits.`;
  emit(env, {
    type: 'message.created',
    message: { id: env.id('msg'), at, role: 'agent', text, tools: [], subagentIds: [], decisionIds: [], done: true },
  });
  return true;
}
