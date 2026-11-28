/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The allocator: how much deployable capital each strategy may hold.
 *
 * A strategy's weight is its risk-adjusted edge, `p·return − (1−p)·loss` per dollar, shrunk toward
 * zero by how little evidence it has (`n / (n + PRIOR)`, a Bayesian prior worth `PRIOR` trials),
 * plus an exploration bonus for strategies with few trials so a new idea gets a small, bounded
 * stake. Weights below zero get nothing: the allocator may leave a category empty, and may leave
 * cash idle when nothing has an edge. Every weight is capped by the policy's concentration limit.
 * @module
 */
import type { Cents, RiskPolicy, Strategy } from './types.ts';

/** Trials of evidence the prior is worth. */
const PRIOR = 5;

/** The share of deployable capital the exploration bonus may reach, per strategy. */
const EXPLORE = 0.05;

/** One strategy's target. */
export interface Target {
  strategyId: string;
  targetCents: Cents;
  /** Signed: what to allocate (+) or release (−) to reach the target. */
  deltaCents: Cents;
  score: number;
}

/**
 * Computes target allocations.
 *
 * @param strategies Candidates; retired and paused ones get zero.
 * @param deployableCents Total minus the protected reserve.
 * @param totalCents The treasury's total, for the concentration cap.
 * @param policy The user's policy.
 * @param trials Completed trials per strategy id, the evidence behind its numbers.
 * @returns One target per strategy, in the input order.
 */
export function allocate(
  strategies: readonly Strategy[],
  deployableCents: Cents,
  totalCents: Cents,
  policy: RiskPolicy,
  trials: Readonly<Record<string, number>> = {},
): Target[] {
  const cap = Math.floor(totalCents * policy.maxStrategyFraction);
  const scores = strategies.map((s) => {
    if (s.status === 'retired' || s.status === 'paused' || policy.blockedCategories.includes(s.category)) return 0;
    const stake = Math.max(1, s.allocatedCents || s.maxLossCents || 1);
    const edge = (s.probabilityOfSuccess * s.expectedReturnCents - (1 - s.probabilityOfSuccess) * s.maxLossCents) / stake;
    const n = trials[s.id] ?? 0;
    const shrunk = edge * (n / (n + PRIOR));
    const explore = EXPLORE / Math.sqrt(1 + n);
    return Math.max(0, shrunk + (edge > 0 ? explore : 0));
  });
  const sum = scores.reduce((a, b) => a + b, 0);
  return strategies.map((s, i) => {
    const raw = sum > 0 ? Math.floor((deployableCents * scores[i]) / Math.max(1, sum)) : 0;
    const targetCents = Math.min(cap, raw);
    return { strategyId: s.id, targetCents, deltaCents: targetCents - s.allocatedCents, score: scores[i] };
  });
}
