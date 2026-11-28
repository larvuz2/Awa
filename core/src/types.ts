/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The records AWA keeps for a user, shared by the control plane, the site, and the in-browser demo.
 *
 * Every amount of money is an integer number of US cents (`*Cents`), never a float of dollars:
 * the ledger has to add up to the cent, and integer cents are exact up to 2^53. A signed amount is
 * positive when it adds to the user's treasury and negative when it takes from it.
 *
 * Times are ISO-8601 strings in UTC, so a record crosses the wire and Postgres unchanged.
 * @module
 */

/** Integer US cents. */
export type Cents = number;

/** An ISO-8601 timestamp in UTC. */
export type Iso = string;

/** Whether the treasury holds simulated capital or real money. */
export type TreasuryMode = 'paper' | 'live';

/**
 * What the agent is doing right now, which is also which motion of the mark the interface plays.
 *
 * `idle` is the static isotype; the others map to the motion identity: `thinking` to Neural Morph,
 * `researching` to Pixel Ascension, `executing` to Intelligence Pulse, `deep_reasoning` to Living
 * Shader, `spawning` to Chromatic Flow, and `income` to the kinetic Growth Arrow.
 */
export type AgentState =
  | 'idle'
  | 'thinking'
  | 'researching'
  | 'executing'
  | 'deep_reasoning'
  | 'spawning'
  | 'income';

/** The user's account as the interface shows it. */
export interface Profile {
  id: string;
  email: string;
  name: string;
  /** The plan the user pays for, an id of {@link Plan}. */
  planId: PlanId;
  createdAt: Iso;
}

/** The balances of the user's treasury, derived from the ledger. */
export interface Treasury {
  mode: TreasuryMode;
  /** What the user put in: deposits less withdrawals (or the paper grant). */
  contributedCents: Cents;
  /** Cash not committed to any strategy. */
  availableCents: Cents;
  /** Cash committed to active strategies. */
  deployedCents: Cents;
  /** Cash the risk policy keeps out of reach of any strategy. */
  protectedCents: Cents;
  /** Everything: available + deployed + protected. */
  totalCents: Cents;
  /** Realized income less realized losses and expenses, all time. */
  netPnlCents: Cents;
  /** The same, since midnight UTC. */
  todayPnlCents: Cents;
  /** Inference and compute spent by the agent this billing period. */
  computeSpentCents: Cents;
  /** The highest {@link netPnlCents} has reached: the high-water mark the stop loss measures from. */
  peakPnlCents: Cents;
  /** How far the result has fallen from that peak; deposits and withdrawals never count. */
  drawdownCents: Cents;
}

/** What kind of movement a ledger entry records. */
export type LedgerKind =
  | 'deposit'
  | 'withdrawal'
  | 'income'
  | 'loss'
  | 'expense'
  | 'compute'
  | 'allocation'
  | 'release';

/**
 * One immutable line of the money log.
 *
 * `allocation` and `release` move cash between available and deployed and do not change the total;
 * every other kind changes the total by `amountCents`.
 */
export interface LedgerEntry {
  id: string;
  at: Iso;
  kind: LedgerKind;
  /** Signed: positive adds to the treasury (or to deployed, for an allocation). */
  amountCents: Cents;
  description: string;
  strategyId?: string;
  decisionId?: string;
  runId?: string;
  /** True once the amount is confirmed by a connector or the paper engine, not by the agent's word. */
  verified: boolean;
  /**
   * The treasury mode the entry was written in; absent means paper. A live treasury's balances
   * fold only its live entries, so paper results never count as real money.
   */
  mode?: TreasuryMode;
}

/** A broad family of strategy; open-ended, the agent may name new ones. */
export type StrategyCategory =
  | 'markets'
  | 'prediction'
  | 'digital_products'
  | 'services'
  | 'yield'
  | 'commerce'
  | 'research'
  | (string & {});

/** Where a strategy is in its life. */
export type StrategyStatus =
  | 'discovered'
  | 'researching'
  | 'simulating'
  | 'awaiting_approval'
  | 'active'
  | 'paused'
  | 'retired';

/** An economic activity the agent found, tests, and runs. */
export interface Strategy {
  id: string;
  name: string;
  category: StrategyCategory;
  status: StrategyStatus;
  hypothesis: string;
  /** Capital committed to it now. */
  allocatedCents: Cents;
  expectedReturnCents: Cents;
  maxLossCents: Cents;
  /** 0..1. */
  probabilityOfSuccess: number;
  realizedRevenueCents: Cents;
  realizedExpensesCents: Cents;
  /** Settlements the paper market or a connector has confirmed, the evidence behind its numbers. */
  trials?: number;
  /**
   * The capital `expectedReturnCents` and `maxLossCents` are stated for: its first allocation.
   * Results scale with `allocatedCents / baseCents`, so adding to a strategy adds to its stakes.
   */
  baseCents?: Cents;
  createdAt: Iso;
  updatedAt: Iso;
}

/** What a decision would do. */
export type DecisionKind = 'allocate' | 'execute' | 'research' | 'retire' | 'integrate' | 'rebalance';

/** Where a decision is between the agent's proposal and its result. */
export type DecisionStatus =
  | 'proposed'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'blocked';

/** One check the risk engine ran on a decision. */
export interface RiskCheck {
  name: string;
  passed: boolean;
  detail: string;
}

/** A choice the agent made or wants to make, with why and what the risk engine said. */
export interface Decision {
  id: string;
  at: Iso;
  kind: DecisionKind;
  title: string;
  rationale: string;
  status: DecisionStatus;
  strategyId?: string;
  /** Capital the decision moves, if any. */
  amountCents?: Cents;
  expectedReturnCents?: Cents;
  maxLossCents?: Cents;
  /** 0..1. */
  confidence: number;
  checks: RiskCheck[];
  /** Whether the user has to approve before it executes. */
  requiresApproval: boolean;
  /** True when it executed without the user only because YOLO mode was on. */
  autopilot?: boolean;
  resolvedAt?: Iso;
  /** For a scheduled task (a `research` decision): when the agent asked to be woken. */
  scheduledFor?: Iso;
  /** A change to the user's limits that applies only once the user approves this decision. */
  policyPatch?: Partial<RiskPolicy>;
}

/** A family of connector, which is how the panel groups them. */
export type ConnectorCategory = 'payments' | 'markets' | 'commerce' | 'work' | 'data' | 'wallet';

/** An outside service the agent can act through. */
export interface Connector {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  status: 'connected' | 'available' | 'soon';
  /** What the agent may do through it, in the user's words ("read balances", "place orders up to $50"). */
  scopes: string[];
  connectedAt?: Iso;
}

/** What a library item is. */
export type LibraryKind = 'screenshot' | 'report' | 'chart' | 'document';

/** A piece of evidence the agent kept: a screenshot of a page it acted on, a report, a chart. */
export interface LibraryItem {
  id: string;
  at: Iso;
  kind: LibraryKind;
  title: string;
  caption: string;
  /** An image or document address: https, or a `data:` URI for generated art. */
  url: string;
  tags: string[];
  runId?: string;
  decisionId?: string;
}

/** The specialist a subagent is. */
export type SubagentRole = 'researcher' | 'analyst' | 'executor' | 'risk' | 'builder';

/** A specialist the principal agent spawned for one task. */
export interface Subagent {
  id: string;
  name: string;
  role: SubagentRole;
  task: string;
  status: 'spawning' | 'working' | 'done' | 'failed';
  /** The latest line of what it is doing. */
  activity: string;
  startedAt: Iso;
  endedAt?: Iso;
  costCents: Cents;
  /** Its conclusion, once done. */
  result?: string;
}

/** A tool call the agent made, as the conversation shows it. */
export interface ToolCall {
  id: string;
  name: string;
  /** One line describing the input. */
  summary: string;
  status: 'running' | 'ok' | 'error';
  /** One line describing the result. */
  result?: string;
}

/** A turn of the conversation. */
export interface Message {
  id: string;
  at: Iso;
  role: 'user' | 'agent';
  text: string;
  /** Tool calls the agent made while writing this message, in order. */
  tools: ToolCall[];
  /** Subagents spawned during this message, by id. */
  subagentIds: string[];
  /** Decisions proposed during this message, by id. */
  decisionIds: string[];
  /** False while the agent is still writing it. */
  done: boolean;
}

/** One point of the net-worth curve. */
export interface EquityPoint {
  at: Iso;
  totalCents: Cents;
}

/** Everything the interface draws, in one read. */
export interface WorkspaceSnapshot {
  profile: Profile;
  agentState: AgentState;
  /** Whether the user paused the agent. */
  paused: boolean;
  treasury: Treasury;
  equity: EquityPoint[];
  ledger: LedgerEntry[];
  decisions: Decision[];
  strategies: Strategy[];
  connectors: Connector[];
  library: LibraryItem[];
  subagents: Subagent[];
  messages: Message[];
  policy: RiskPolicy;
  subscription: Subscription;
  /** The `seq` of the last event applied, which a client passes back to resume the stream. */
  seq?: number;
}

/** The user's limits, enforced by the risk engine whatever the agent proposes. */
export interface RiskPolicy {
  /** Fraction of the treasury kept out of every strategy, 0..1. */
  protectedFraction: number;
  /** Largest share of the treasury any one strategy may hold, 0..1. */
  maxStrategyFraction: number;
  /** Largest single move of capital that runs without the user's approval. */
  autoApproveLimitCents: Cents;
  /** Most the agent may lose in one day before every strategy pauses. */
  dailyLossLimitCents: Cents;
  /** Most the agent may spend on its own compute in a month. */
  monthlyComputeBudgetCents: Cents;
  /** Categories the user does not want the agent in. */
  blockedCategories: string[];
  /**
   * YOLO mode: moves that pass every risk check execute without the user's approval, real money
   * included, and the agent reports each one. Only the user can turn it on; it is off by default.
   */
  autopilot: boolean;
  /**
   * The stop loss of YOLO mode, 0..1: when the result falls this share of the treasury's peak below
   * its high-water mark, every strategy is sold back to cash and YOLO mode turns itself off.
   */
  stopLossFraction: number;
}

/** A plan's id. */
export type PlanId = 'free' | 'pro' | 'max';

/** A plan of the service, as `catalog.json` defines it. */
export interface Plan {
  id: PlanId;
  name: string;
  priceMonthlyCents: Cents;
  tagline: string;
  features: string[];
  /** Agent compute included each month. */
  computeBudgetCents: Cents;
  /** Whether the plan may run real money, not only paper capital. */
  live: boolean;
  /** Share of realized net profit the service keeps, 0..1. */
  performanceFee: number;
  highlighted?: boolean;
}

/** The user's subscription. */
export interface Subscription {
  planId: PlanId;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  renewsAt?: Iso;
  computeUsedCents: Cents;
  computeBudgetCents: Cents;
}

/** A paid invoice or deposit, as the billing page lists it. */
export interface Invoice {
  id: string;
  at: Iso;
  description: string;
  amountCents: Cents;
  status: 'paid' | 'open' | 'void' | 'refunded';
  /** A receipt or hosted invoice address. */
  url?: string;
}

/** What the billing page reads. */
export interface BillingSnapshot {
  subscription: Subscription;
  plans: Plan[];
  invoices: Invoice[];
  /** Whether checkout is configured on this deployment (Stripe keys present). */
  checkoutEnabled: boolean;
}
