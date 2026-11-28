# Economics

AWA's money logic is deterministic TypeScript in `@awa/core`, with no model in the loop and no I/O. The same functions
run in the control plane, in the browser demo, and in the tests, so they cannot disagree. This page describes what
they compute; the docblocks of [`treasury.ts`](../core/src/treasury.ts), [`risk.ts`](../core/src/risk.ts), and
[`allocator.ts`](../core/src/allocator.ts) are the reference.

## Money is integer cents

Every amount is a `Cents`: an integer number of US cents, in a field named `*Cents`. The ledger has to add up to the
cent, and integer arithmetic is exact (up to 2^53 cents, about 90 trillion dollars), where floats of dollars are not.
Amounts are converted only at the edges: `formatUsd` for display (`$1,284.20`, `+$12.00`, `−$3.10`) and `parseUsd`
for what a person types, which refuses anything that is not a non-negative amount with at most two decimals.

A signed amount is positive when it adds to the user's treasury and negative when it takes from it.

## The money log

The ledger is a list of immutable `LedgerEntry` records. An entry is inserted and never updated or deleted; a
correction is a new entry. Each has a kind:

| Kind | Effect | Sign |
| --- | --- | --- |
| `deposit` | Money the user put in (or the paper grant) | + |
| `withdrawal` | Money the user took out | − |
| `income` | Realized revenue of a strategy | + |
| `loss` | Realized loss of a strategy | − |
| `expense` | A cost of running a strategy (fees, tools) | − |
| `compute` | What the agent's own inference cost | − |
| `allocation` | Cash committed to a strategy | moves available to deployed |
| `release` | Cash returned from a strategy | moves deployed to available |

`allocation` and `release` move cash inside the treasury and leave its total alone; every other kind changes the total.

An entry is `verified` once a connector or the paper engine confirmed its amount. What the agent says it earned is a
claim and stays unverified until a source of record confirms it; the interface shows the difference.

## The treasury is a fold over the ledger

Balances are never stored on their own. `deriveTreasury(ledger, policy, mode, now)` adds up the ledger every time,
so a balance and the money log cannot disagree:

```
contributed = Σ deposit + Σ withdrawal
pnl         = Σ income + Σ loss + Σ expense + Σ compute
total       = contributed + pnl
deployed    = Σ allocation − Σ release
protected   = max(0, min(total − deployed, round(total × protectedFraction)))
available   = total − deployed − protected
today       = pnl of entries since midnight UTC
compute     = −(Σ compute since the first of the month, UTC)
```

The protected reserve is not an account: it is the share of the total the user's policy keeps out of reach of every
strategy, taken from cash that is not deployed. The fold is order-independent, so entries may arrive in any order.

The net-worth curve (`EquityPoint`) is a sample of `total` over time, appended with each `treasury.updated` event.

## The risk engine

Claude proposes; the risk engine disposes. A tool that would move capital turns the agent's intent into a `Proposal`
(kind, amount, expected return, maximum loss, confidence, compute cost), and `evaluate(proposal, treasury, policy)`
runs every check that applies. No check asks a model, so the same proposal against the same treasury and policy always
gets the same verdict, and every check is recorded on the decision for the user to read.

For a proposal that moves capital (`allocate`, `execute`, `rebalance`):

| Check | Passes when |
| --- | --- |
| Available capital | `amount ≤ available` |
| Concentration | `strategy's allocation + amount ≤ round(total × maxStrategyFraction)` |
| Protected reserve | `total − deployed − amount ≥ protected` |
| Daily loss limit | `today's loss so far + maxLoss ≤ dailyLossLimit` (`maxLoss` defaults to `amount`) |

For any proposal:

| Check | Applies when | Passes when |
| --- | --- | --- |
| Allowed category | the strategy's category is in `blockedCategories` | never |
| Compute budget | the proposal names a compute cost | `cost ≤ monthlyComputeBudget − compute spent this month` |
| Return on intelligence | it names a compute cost and an expected return | `expected return ≥ compute cost` |
| Confidence | always | `0 ≤ confidence ≤ 1` |

The verdict:

- any check fails → `blocked`;
- it moves capital and either moves more than `autoApproveLimitCents` or moves any real money (`live` mode) →
  `awaiting_approval`, and nothing happens until the user approves;
- otherwise → `approved`.

So in live mode every move of money waits for the user. In paper mode, moves up to the auto-approve limit run on their
own. The engine also puts a decision to the user when the agent asks for that, and always when the decision would
change the policy.

### YOLO mode and its stop loss

`RiskPolicy.autopilot` (YOLO mode, off by default) waives the approval and nothing else: a move that passes every
check executes at once, real money included, and the decision is marked `autopilot: true` so the interface and the
agent's report say YOLO mode let it run. A failed check still blocks it, and an explicit request for the user or a
policy change still waits.

YOLO mode adds one check of its own, the stop loss. The treasury carries a high-water mark of the result,
`peakPnlCents`, the best the running net result ever reached in time order (entries of the same instant taken
together), and `drawdownCents = peakPnlCents − netPnlCents`. Both follow the result, not the total, so a deposit or a
withdrawal never reads as a gain or a loss. The stop is

```
stopLossCents = round((contributedCents + peakPnlCents) × stopLossFraction)
```

While `drawdownCents ≥ stopLossCents`, every move is blocked. After each settlement of the paper market (and after a
policy change), `enforceStopLoss` ([`engine/ops.ts`](../core/src/engine/ops.ts)) checks the same condition; when it
holds, every strategy holding capital is released and paused, YOLO mode turns off, and one executed decision and one
agent message report it. From then on, moves wait for the user again.

Only the user turns YOLO mode on or changes its stop loss, through `PUT /v1/policy` (`userPolicyPatchSchema`). The
agent's `request_approval` validates its `policyPatch` against `policyPatchSchema`, which has neither field, so an
agent asking for YOLO mode is refused before any decision exists. The stop loss ranges from 1% to 90% and cannot be
switched off. Going live (the first real deposit) turns YOLO mode off, so a yes given over paper money is asked
again over real money.

A decision is checked twice: when it is proposed, and again when it executes
([`engine/ops.ts`](../core/src/engine/ops.ts), `executeDecision`), against the treasury as it is at that moment. A
decision approved an hour after it was proposed is held to the balances of now, and one that no longer passes is
`blocked` instead of executed. The user's approval waives the approval requirement, never a failed check.

A new account's policy (`DEFAULT_POLICY`) is conservative:

| Setting | Default |
| --- | --- |
| `protectedFraction` | 40% of the treasury kept out of every strategy |
| `maxStrategyFraction` | 20% at most in any one strategy |
| `autoApproveLimitCents` | $50 |
| `dailyLossLimitCents` | $50 |
| `monthlyComputeBudgetCents` | $30 |
| `blockedCategories` | none |
| `autopilot` | off: YOLO mode is the user's to turn on |
| `stopLossFraction` | 15% below the peak, when YOLO mode is on |

The user changes these in the app (`PUT /v1/policy`). The agent can only propose a change, as a decision that always
waits for the user's approval.

## The allocator

`allocate(strategies, deployable, total, policy, trials)` computes how much each strategy should hold. Deployable
capital is the total less the protected reserve. Each strategy gets a score:

```
stake   = max(1, allocated || maxLoss || 1)
edge    = (p × expectedReturn − (1 − p) × maxLoss) / stake
shrunk  = edge × n / (n + 5)
explore = 0.05 / √(1 + n)           (only when edge > 0)
score   = max(0, shrunk + explore)
```

- **Edge** is the risk-adjusted expected return per dollar at stake, from the strategy's own probability of success
  `p`, expected return, and maximum loss.
- **Bayesian shrinkage** pulls the edge toward zero by how little evidence there is. `n` is the number of completed
  trials, and the prior is worth five trials: a strategy with no trials has no claimed edge at all, one with five has
  half its edge, one with fifty has 91%.
- **The exploration bonus** gives a new idea with a positive edge a small, bounded stake (5% of deployable capital at
  `n = 0`, falling as `1/√(1 + n)`), so the agent gathers evidence without betting on its own optimism.
- Retired and paused strategies, those in a blocked category, and those whose score is not positive get zero. The
  allocator may leave a category empty, and leaves cash idle when nothing has an edge.

A score reads as a share of deployable capital. When the scores add up to more than one, they are scaled down in
proportion so that together they use all of it:

```
target = min(cap, floor(deployable × score / max(1, Σ scores)))
cap    = floor(total × maxStrategyFraction)
```

The concentration cap bounds every target. The allocator returns each target and the delta to reach it (positive to
allocate, negative to release); the deltas become proposals, and each one still passes the risk engine.

## Return on intelligence

The agent's own compute is a cost like any other: each turn's inference is written to the ledger as a `compute`
entry, counts against the plan's included compute (`computeBudgetCents` in `catalog.json`) and the user's
`monthlyComputeBudgetCents`, and lowers net profit. A proposal that names its compute cost is blocked when it expects
to return less than it costs to think about, and when it would exceed what is left of the month's budget. The
measure the agent is held to is what it earns per dollar of intelligence it spends.

## Plans

Plans are defined once, in [`catalog.json`](../catalog.json): a monthly price, the compute included, whether the plan
may run live money, and the performance fee (the share of realized net profit the service keeps). The free plan is
paper only, with `paperCapitalCents` of simulated capital.
