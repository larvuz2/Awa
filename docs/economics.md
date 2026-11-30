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
| `fee` | A plan paid to AWA from the balance; lowers the total, never the result | − |
| `allocation` | Cash committed to a strategy (or, signed, a live position revalued) | moves available to deployed |
| `release` | Cash returned from a strategy | moves deployed to available |

`allocation` and `release` move cash inside the treasury and leave its total alone; every other kind changes the total.

An entry is `verified` once a connector, a venue's on-chain fill, or the paper engine confirmed its amount. What the
agent says it earned is a claim and stays unverified until a source of record confirms it; the interface shows the
difference. An entry a transaction confirmed carries it (`tx`: the chain, the hash, and an explorer page).

An entry written while the treasury is live is tagged `mode: 'live'`, and a live treasury folds only those: the paper
history stays in the ledger but never counts as real money.

## The treasury is a fold over the ledger

Balances are never stored on their own. `deriveTreasury(ledger, policy, mode, now)` adds up the ledger every time,
so a balance and the money log cannot disagree:

```
contributed = Σ deposit + Σ withdrawal
pnl         = Σ income + Σ loss + Σ expense + Σ compute
feesPaid    = −Σ fee
total       = contributed + pnl − feesPaid
deployed    = Σ allocation − Σ release
outgoing    = Σ withdrawals pending or sending          (held: about to leave)
entering    = Σ allocations executing at a venue        (held: about to be deployed)
protected   = max(0, min(total − outgoing − deployed − entering, round((total − outgoing) × protectedFraction)))
available   = total − outgoing − deployed − entering − protected
held        = outgoing + entering
today       = pnl of entries since midnight UTC
compute     = −(Σ compute since the first of the month, UTC)
```

The protected reserve is not an account: it is the share of the total the user's policy keeps out of reach of every
strategy, taken from cash that is not deployed. The fold is order-independent, so entries may arrive in any order.

### Held cash

Real money has movements in flight that the ledger cannot record yet, because the chain has not confirmed them: a
withdrawal custody has not sent, and an allocation a venue has not filled. Their amounts are held (`holdsOf`, passed
to `deriveTreasury`, reported as `Treasury.heldCents`): derived from the records like everything else (the
`withdrawals` and the `executing` decisions), never stored. Held cash comes out of `available`, never out of `total`,
since the money is still in the account. A withdrawal counts as if it had already left, so the protected reserve is a
share of what stays; an entry counts as if it were already deployed, so it leaves the reserve alone. While anything is
held, `available + deployed + protected + held = total`.

This is what keeps two moves from spending the same dollar: every check reads `available` as derived now, so a second
allocation proposed while the first is still filling sees the first one's amount as gone, and the concentration check
counts a strategy's entries in flight as part of what it holds. A withdrawal cannot take cash an entry is about to use,
and an allocation cannot use cash a withdrawal is about to send.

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
| Protected reserve | `total − held − deployed − amount ≥ protected` |
| Daily loss limit | `today's loss so far + maxLoss ≤ dailyLossLimit` (`maxLoss` defaults to `amount`) |
| Venue | applies in live mode, and on paper when the strategy names a venue: the strategy names a venue the catalog lists as `live` |
| Plan | applies in live mode: the user's plan is one whose `live` is true (a lapsed subscription counts as the free plan). Otherwise: "Starter runs paper money only; choose Pro or Max to let your agent work with real money" |

The strategy's allocation in the concentration check includes its entries still `executing` at a venue.

For any proposal:

| Check | Applies when | Passes when |
| --- | --- | --- |
| Allowed category | the strategy's category, or its venue's, is in `blockedCategories` | never |
| Compute budget | the proposal names a compute cost | `cost ≤ monthlyComputeBudget − compute spent this month` |
| Return on intelligence | it names a compute cost and an expected return | `expected return ≥ compute cost` |
| Confidence | always | `0 ≤ confidence ≤ 1` |

The verdict:

- any check fails → `blocked`;
- it moves capital and either moves more than `autoApproveLimitCents` or moves any real money (`live` mode) →
  `awaiting_approval`, and nothing happens until the user approves;
- otherwise → `approved`.

So in live mode every move of money waits for the user, and a move into a strategy without a live venue never gets that
far: the `Venue` check blocks it, YOLO mode or not, and so does the `Plan` check on a plan that runs paper money only. In paper mode, moves up to the auto-approve limit run on their own. The engine also puts a decision to the user when the agent asks for that, and always when the decision would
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

While `drawdownCents ≥ stopLossCents`, every move is blocked. After each settlement of the paper market or each mark
of a live position (and after a policy change), `enforceStopLoss` ([`engine/ops.ts`](../core/src/engine/ops.ts))
checks the same condition; when it holds, every strategy holding capital is released and paused (a live position is
sold through its venue, and one still being entered is sold as soon as its entry fills), YOLO mode turns off, and one
executed decision and one agent message report it. From then on, moves wait for the user again.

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

## Real money: USDC on Base, through venues

Real money is digital dollars: USDC on Base, one USDC to the dollar, so every amount stays integer cents. Each user's
agent has an on-chain account of its own (`Wallet`, recorded with `setWallet`), and the money never leaves the user's
account except into a venue position held in it or out to the user.

### Deposits

The user funds the agent with any coin the deposit provider accepts (USDC, ETH, BTC, USDT, SOL, as `catalog.json`'s
`depositAssets` lists), sent straight to the wallet or through a hosted invoice, and it settles to the wallet as USDC.
The control plane reports each step with `trackDeposit` (`awaiting_payment`, `confirming`, `converting`, then
`credited`, or `expired` or `failed`). A report is matched to the deposit already recorded by the provider's
reference, a stale report never moves a deposit back, and a `credited` one writes a verified `deposit` entry of what
actually settled (`creditedCents`, with its transaction) under the id `dep_<ref>`, once however often it is reported.
The first credited deposit takes a paper workspace live (`goLive`): the paper strategies are released and retired, the
paper balance is retired with a `withdrawal` entry, YOLO mode turns off, and the live treasury starts at the deposit.

### Withdrawals

A withdrawal is the user's request (`requestWithdrawal`), never the agent's: no tool reaches it. It is refused unless
the workspace is live, the amount is a positive number of cents no larger than the cash outside strategies
(`total − deployed − held`, which includes the protected reserve), the address is an address on the wallet's chain,
and no other withdrawal is pending. It is recorded `pending`, which holds its amount at once; custody then reports it
(`settleWithdrawal`): `sending` keeps the hold, `sent` writes one verified `withdrawal` entry of the negative amount
with its transaction (id `wd_<id>`) and releases the hold, and `failed` releases the hold and records why, writing
nothing. Reporting the same outcome twice changes nothing.

### Paying a plan from the balance

Deposits are taken on any plan, but real money moves only on a plan that allows it (the `Plan` check): a user on the
free plan can fund the agent and then pay for a live plan from the balance, and until then the money waits in cash.

`payPlanFromBalance` pays a plan's month from a live treasury: one verified `fee` entry of the plan's price
(id `plan_<plan>_<renewsAt>`, so the same month is never charged twice) and the plan active until `renewsAt`. It is
refused for the free plan, on paper, and when the cash outside strategies does not cover the price. A fee lowers the
total and nothing else (`Treasury.feesPaidCents` reports it): it is a cost of the service, not a trading result, so it
never moves the result, today's result, the high-water mark, or the drawdown, and cannot trip the daily loss limit or
the stop loss.

Nothing renews on its own. When a tick finds that a month paid from the balance has run out (`renewsAt` passed, and no
newer month paid), the subscription goes back to the free plan, `canceled`, and the agent says so; the user stops
paying by not paying again. Positions already in venues stay put, and the `Plan` check stops new moves until a live
plan is paid. A month paid any other way (a card through Stripe) is ended by the billing provider, not here.

### Venues

A live strategy moves capital only through a venue the platform runs for every user (`catalog.json`'s `venues`): today
digital-dollar savings (`usdc-yield`, USDC lent in on-chain vaults), Ether (`swap-eth`), and Bitcoin (`swap-btc`), with
prediction markets listed as coming. A strategy names its venue (`Strategy.venue`), a venue serves a category, and the
policy's blocked categories block it. The engine reaches the venues through a `VenueGateway`
([`engine/contract.ts`](../core/src/engine/contract.ts)), which the control plane implements against the chain:

1. **Entering.** Once a live allocation passes the risk engine and, unless YOLO mode is on, the user,
   `executeDecision` marks the decision `executing` (its amount is held from then on) and calls `gateway.enter`.
   The fill writes the `allocation` entry for the amount the chain actually moved, with its transaction, makes the
   strategy active with that capital, and marks the decision `executed` with a `Fill` check. A refusal marks it
   `blocked` with a failed `Venue` check carrying the venue's reason, returns the strategy to simulation, and releases
   the hold. Without a gateway, a live allocation is blocked: real money cannot move.
2. **Marking.** On each tick of a live treasury the engine reads `gateway.marks` and revalues every open position
   (`applyMarks`): the change in value since the last mark is written as verified `income` or `loss`, together with a
   signed `allocation` of the same amount, so `deployed` always equals what the positions are worth and a gain still
   inside a position is never counted as cash the agent could spend or the user could withdraw. A strategy's
   `allocatedCents` is therefore its value as last marked, which is also the mark the next change is measured from.
   Then the daily loss limit and YOLO mode's stop loss are checked as on paper.
3. **Exiting.** A retirement, the daily loss limit, and the stop loss sell a live position through `gateway.exit`: the
   strategy takes its new status at once, and the fill writes the difference from the last mark as income or loss and
   then the `release` of what actually came back, with its transaction. A retirement is `executing` until the sale
   fills. A sale the venue refuses leaves the position open and is reported; the next tick offers it to the venue
   again.

A strategy has at most one venue call in flight; a second one is blocked until the first settles, and no mark touches
it meanwhile.

A venue call lives in the engine's memory, so a restart loses its answer. Its decision stays `executing`, keeping its
amount held, and its strategy is neither marked nor sold again. On startup, before the first tick, the control plane
lists those decisions (`executingDecisions`) and the sales a stop or a limit started (`pendingExits`), asks the venue
what actually happened to each (whether a transaction for the decision exists, and what it moved), and settles each
with `settleEntry` or `settleExit` from the venue's answer: a fill writes the ledger exactly as the venue's own answer
would have, and an error blocks the entry (releasing its hold) or leaves the position for the next tick to sell. So
nothing is counted twice and nothing is sold twice.

A transaction links to its block explorer through `explorerTxUrl` (and an address through `explorerAddressUrl`) in
[`chain.ts`](../core/src/chain.ts), the one place the explorers are named. Paper strategies never reach a venue: on paper, a strategy that names one runs on the paper market's
simulation of it (savings accrues 4–6% a year by the engine's clock and never loses; a swap settles in both
directions, bounded by its stop), so the demo shows the same venues a live treasury uses.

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
