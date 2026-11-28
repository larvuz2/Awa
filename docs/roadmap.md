# Roadmap

AWA is built in phases. Each phase has a goal and the work that reaches it. A phase can start before the one before
it is finished; the order is the order in which each one becomes useful. Proposals for any phase are welcome as
issues.

## 1. Foundation

A persistent agent per user, with the records and the guarantees everything else stands on.

- The shared records, the event stream, and the API contract (`@awa/core`).
- The treasury as a fold over an immutable ledger, in integer cents.
- The deterministic risk engine and the default policy.
- The engine, its store and runtime seams, and the scripted runtime.
- The control plane on Fastify, with accounts on Supabase and a row-level-secured schema.
- The site: the landing page, the app, and the in-browser demo with paper money.

## 2. Intelligence

The agent reasons well and knows its limits.

- The principal agent on the Claude Agent SDK, with its constitution.
- Specialist subagents: researcher, analyst, executor, risk, and builder.
- Skills and strategy templates the agent can pick up.
- Deep reasoning on decisions that move significant capital.
- Memory across turns: what worked, what failed, and why.

## 3. Economics

Capital goes where the evidence says it should.

- The allocator: Bayesian shrinkage, an exploration bonus, and a concentration cap.
- Return on intelligence: compute is a cost every decision has to earn back.
- Strategy lifecycle from discovered to retired, with realized revenue and expenses per strategy.
- Rebalancing and retiring strategies on evidence, not on the agent's word.

## 4. Simulation

Every idea proves itself on paper before it touches money.

- A paper market that settles strategies realistically, with fees and slippage.
- Backtests and dry runs for each strategy template.
- Paper results that are comparable to live ones, so promotion to live money is a decision on evidence.

## 5. Evolution

The agent gets better with every cycle.

- Strategy performance fed back into the allocator's evidence.
- New strategy templates proposed from what worked.
- Evaluation suites for the agent's decisions, run on every change to the constitution or the tools.

## 6. Dashboard

The user always knows what their agent is doing and why.

- The conversation, with tool calls, subagents, and decisions inline.
- The right panel: earnings (the money log, win or lose), decisions, connectors, the evidence library, and subagents.
- The net-worth curve, per-strategy results, and verified versus claimed income.
- Notifications for approvals and confirmed income.

## 7. Integrations

The agent can act where opportunities are.

- Payments, bank accounts, and digital wallets for funding and withdrawals.
- Brokerages, exchanges, and prediction markets, within the user's limits and where legal.
- Commerce (Shopify, Gumroad), work marketplaces, and GitHub for products and services the agent builds.
- Market data and web research.
- Verification from each connector's own record, so results are confirmed rather than claimed.

## 8. Production

AWA is safe to run with real money for many users.

- Live money behind plans, approvals, and per-user limits.
- Billing on Stripe, with plans and prices from the catalog.
- Audit trails, rate limits, abuse prevention, and incident response.
- Jurisdiction-aware eligibility, so a strategy runs only where it is legal for the user.
- Observability, backups, and a tested recovery path for the ledger.
