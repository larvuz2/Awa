/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The risk engine: deterministic checks every decision passes before anything executes.
 *
 * Claude proposes; this module disposes. Nothing here asks a model, so the same proposal against
 * the same treasury and policy always gets the same verdict, and the verdict is recorded on the
 * decision ({@link Decision.checks}) for the user to read. A proposal that fails any check is
 * `blocked`; one that passes but moves more than the auto-approve limit, or any real money, is
 * `awaiting_approval`; the rest may execute.
 *
 * YOLO mode ({@link RiskPolicy.autopilot}) waives the approval and nothing else: every check still
 * runs and still blocks, and one more joins them, the stop loss. While the result sits at or past
 * the stop loss no move runs at all, so YOLO mode cannot dig the hole deeper while the engine sells
 * back to cash ({@link stopLossHit}).
 *
 * Real money moves only through a venue the platform runs: a move of a live treasury whose strategy
 * names no venue, or a venue the catalog does not list as live, fails the `Venue` check, so it is
 * blocked before it can reach the user, let alone the chain. A strategy that names a venue on paper
 * is held to the same catalog, so the demo never runs a venue that real money could not. A venue
 * serves a category, and the policy's blocked categories block it like any strategy's own.
 *
 * Real money also needs a plan that allows it: on a live treasury whose plan is paper only, every
 * move of capital fails the `Plan` check. Deposits stay open on any plan, so a user can fund the
 * agent first and then pay for a live plan from the balance; until then the money waits in cash.
 *
 * Every figure comes from the treasury as derived, held cash included ({@link Treasury.heldCents}):
 * an entry still waiting on the chain and a withdrawal custody has not sent are already out of
 * `availableCents`, so a second move cannot spend the same dollar.
 * @module
 */
import { CATALOG, venueById } from './catalog.ts';
import { formatUsd } from './treasury.ts';
import type { Cents, Decision, DecisionKind, Plan, RiskCheck, RiskPolicy, Strategy, Treasury } from './types.ts';

/** A policy a new account starts with: conservative, paper money, approvals above $50. */
export const DEFAULT_POLICY: RiskPolicy = {
  protectedFraction: 0.4,
  maxStrategyFraction: 0.2,
  autoApproveLimitCents: 5_000,
  dailyLossLimitCents: 5_000,
  monthlyComputeBudgetCents: 3_000,
  blockedCategories: [],
  autopilot: false,
  stopLossFraction: 0.15,
};

/**
 * How far below its high-water mark the result may fall before the stop loss trips.
 *
 * A share of the treasury at its peak (what was put in plus the best result), so a deposit raises
 * the room and a withdrawal never reads as a loss.
 *
 * @returns The drawdown in cents that trips it; zero when the fraction is zero.
 */
export function stopLossCents(t: Pick<Treasury, 'contributedCents' | 'peakPnlCents'>, policy: Pick<RiskPolicy, 'stopLossFraction'>): Cents {
  return Math.round(Math.max(0, t.contributedCents + t.peakPnlCents) * policy.stopLossFraction);
}

/**
 * Whether YOLO mode's stop loss has tripped.
 *
 * @returns True when YOLO mode is on, the stop loss is set, and the drawdown has reached it.
 */
export function stopLossHit(t: Pick<Treasury, 'contributedCents' | 'peakPnlCents' | 'drawdownCents'>, policy: Pick<RiskPolicy, 'autopilot' | 'stopLossFraction'>): boolean {
  const limit = stopLossCents(t, policy);
  return policy.autopilot && limit > 0 && t.drawdownCents >= limit;
}

/** What the agent proposes, before the engine looks at it. */
export interface Proposal {
  kind: DecisionKind;
  title: string;
  rationale: string;
  /**
   * The strategy it moves capital into. `allocatedCents` includes what is already on its way in
   * (entries `executing` at a venue), so the concentration limit counts them.
   */
  strategy?: Pick<Strategy, 'id' | 'category' | 'allocatedCents' | 'venue'>;
  amountCents?: Cents;
  expectedReturnCents?: Cents;
  maxLossCents?: Cents;
  confidence: number;
  /** Compute the decision itself will cost, for research. */
  computeCostCents?: Cents;
}

/** The engine's verdict. */
export interface Verdict {
  checks: RiskCheck[];
  status: Extract<Decision['status'], 'blocked' | 'awaiting_approval' | 'approved'>;
  requiresApproval: boolean;
  /** True when the decision would have waited for the user and YOLO mode waived that. */
  autopilot: boolean;
}

/**
 * The `Plan` check's words for a plan that runs paper money only.
 *
 * @returns For example "Starter runs paper money only; choose Pro or Max to let your agent work
 *   with real money".
 */
export function paperOnlyDetail(plan: Pick<Plan, 'name'>): string {
  const live = CATALOG.plans.filter((x) => x.live).map((x) => x.name);
  const choose = live.length > 1 ? `${live.slice(0, -1).join(', ')} or ${live[live.length - 1]}` : (live[0] ?? 'a live plan');
  return `${plan.name} runs paper money only; choose ${choose} to let your agent work with real money`;
}

/**
 * Runs every check on a proposal.
 *
 * @param p The proposal.
 * @param t The treasury now.
 * @param policy The user's policy.
 * @param plan The plan the user is on now; a live treasury on a plan that is not `live` blocks
 *   every move. Omitted, no plan check runs (for callers that check no plan, such as a paper demo).
 * @returns The checks and the status they lead to.
 */
export function evaluate(p: Proposal, t: Treasury, policy: RiskPolicy, plan?: Pick<Plan, 'name' | 'live'>): Verdict {
  const checks: RiskCheck[] = [];
  const amount = p.amountCents ?? 0;
  const moves = p.kind === 'allocate' || p.kind === 'execute' || p.kind === 'rebalance';

  if (moves) {
    checks.push({
      name: 'Available capital',
      passed: amount <= t.availableCents,
      detail: `${formatUsd(amount)} of ${formatUsd(t.availableCents)} available`,
    });
    const cap = Math.round(t.totalCents * policy.maxStrategyFraction);
    const after = (p.strategy?.allocatedCents ?? 0) + amount;
    checks.push({
      name: 'Concentration',
      passed: after <= cap,
      detail: `${formatUsd(after)} in one strategy, limit ${formatUsd(cap)} (${Math.round(policy.maxStrategyFraction * 100)}%)`,
    });
    checks.push({
      name: 'Protected reserve',
      passed: t.totalCents - (t.heldCents ?? 0) - t.deployedCents - amount >= t.protectedCents,
      detail: `${formatUsd(t.protectedCents)} stays untouched`,
    });
    const maxLoss = p.maxLossCents ?? amount;
    checks.push({
      name: 'Daily loss limit',
      passed: -Math.min(0, t.todayPnlCents) + maxLoss <= policy.dailyLossLimitCents,
      detail: `worst case ${formatUsd(maxLoss)}, ${formatUsd(policy.dailyLossLimitCents + Math.min(0, t.todayPnlCents))} left today`,
    });
  }
  if (moves && t.mode === 'live' && plan) {
    checks.push({ name: 'Plan', passed: plan.live, detail: plan.live ? `${plan.name} runs real money` : paperOnlyDetail(plan) });
  }
  const venueId = p.strategy?.venue;
  const venue = venueId ? venueById(venueId) : undefined;
  if (moves && (t.mode === 'live' || venueId !== undefined)) {
    checks.push({
      name: 'Venue',
      passed: venue?.status === 'live',
      detail: !venueId
        ? 'real money moves only through a venue, and this strategy names none'
        : !venue
          ? `${venueId} is not a venue AWA runs`
          : venue.status !== 'live'
            ? `${venue.name} is not live yet`
            : `through ${venue.name}`,
    });
  }
  if (p.strategy && policy.blockedCategories.includes(p.strategy.category)) {
    checks.push({ name: 'Allowed category', passed: false, detail: `${p.strategy.category} is blocked by your policy` });
  } else if (venue && policy.blockedCategories.includes(String(venue.category))) {
    checks.push({ name: 'Allowed category', passed: false, detail: `${venue.name} serves ${venue.category}, which your policy blocks` });
  }
  if (p.computeCostCents !== undefined) {
    const left = policy.monthlyComputeBudgetCents - t.computeSpentCents;
    checks.push({
      name: 'Compute budget',
      passed: p.computeCostCents <= left,
      detail: `${formatUsd(p.computeCostCents)} of ${formatUsd(left)} left this month`,
    });
    if (p.expectedReturnCents !== undefined) {
      checks.push({
        name: 'Return on intelligence',
        passed: p.expectedReturnCents >= p.computeCostCents,
        detail: `expects ${formatUsd(p.expectedReturnCents)} for ${formatUsd(p.computeCostCents)} of compute`,
      });
    }
  }
  if (moves && policy.autopilot) {
    const limit = stopLossCents(t, policy);
    checks.push({
      name: 'Stop loss',
      passed: !stopLossHit(t, policy),
      detail: `${formatUsd(t.drawdownCents)} below the peak, stop at ${formatUsd(limit)} (${Math.round(policy.stopLossFraction * 100)}%)`,
    });
  }
  checks.push({
    name: 'Confidence',
    passed: p.confidence >= 0 && p.confidence <= 1,
    detail: `${Math.round(p.confidence * 100)}%`,
  });

  if (checks.some((c) => !c.passed)) return { checks, status: 'blocked', requiresApproval: false, autopilot: false };
  const wouldAsk = moves && (amount > policy.autoApproveLimitCents || (t.mode === 'live' && amount > 0));
  const requiresApproval = wouldAsk && !policy.autopilot;
  return { checks, status: requiresApproval ? 'awaiting_approval' : 'approved', requiresApproval, autopilot: wouldAsk && policy.autopilot };
}
