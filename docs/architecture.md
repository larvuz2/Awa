# Architecture

AWA gives each user a persistent agent that discovers, tests, and runs economic opportunities with that user's money,
inside limits the user sets. This page describes how the parts fit together. Each module's docblock carries its own
mechanism in detail.

## Who does what

AWA is built on Claude and the Claude Agent SDK. The split is deliberate: the model reasons, and deterministic code
that AWA owns holds the money.

| Anthropic provides | AWA provides |
| --- | --- |
| Claude, the model that reasons, researches, and writes | The treasury, derived from an immutable ledger |
| The Claude Agent SDK: the agent loop, tool calling, subagents, context management, and MCP | The tools the agent acts through, served to the SDK as an in-process MCP server |
| Extended thinking for hard decisions | The deterministic risk engine every proposal passes |
| | The allocator, the approval flow, and the user's policy |
| | Connectors, and the verification of what they report |
| | The evidence library, the scheduler, billing, the store, and the interface |

The agent never holds credentials to move money and never writes the ledger. It calls tools; the tools turn its
intent into proposals; the risk engine decides; the engine executes and records.

## Parts

| Part | What it is | Where it runs |
| --- | --- | --- |
| [`core/`](../core) | Records, the event stream, the HTTP contract, the catalog, the economics, and the engine | Inside the control plane and inside the browser |
| [`control/`](../control) | The control plane: the API, the agent runtime on the Claude Agent SDK, the Supabase store, the crypto rails, Stripe billing, and the scheduler | Google Cloud Run or Modal |
| [`web/`](../web) | The landing page and the app; the in-browser demo when no backend is configured | Netlify |
| [`supabase/`](../supabase) | Accounts, workspaces, the ledger, decisions, strategies, the library, and the event log | A Supabase project |
| [`agent/`](../agent) | The principal agent's constitution and its specialists | Read by the control plane's runtime |
| [`catalog.json`](../catalog.json) | The brand, plans, prices, and connectors | Read by every part |

## Module map

### `@awa/core`

| Module | Owns |
| --- | --- |
| [`types.ts`](../core/src/types.ts) | Every record: `Treasury`, `LedgerEntry`, `Strategy`, `Decision`, `Connector`, `LibraryItem`, `Subagent`, `Message`, `RiskPolicy`, `Plan`, `Subscription`, and the `WorkspaceSnapshot` the interface draws |
| [`events.ts`](../core/src/events.ts) | The `AwaEvent` union and `applyEvent`, the one function that folds an event into a snapshot |
| [`api.ts`](../core/src/api.ts) | The control plane's routes (`ROUTES`) and request and response bodies |
| [`catalog.ts`](../core/src/catalog.ts) | `catalog.json`, typed; plan lookup and Stripe price lookup keys |
| [`treasury.ts`](../core/src/treasury.ts) | The treasury as a fold over the ledger; formatting and parsing of dollars |
| [`risk.ts`](../core/src/risk.ts) | The risk engine (`evaluate`) and the default policy |
| [`allocator.ts`](../core/src/allocator.ts) | Target allocations per strategy |
| [`engine/engine.ts`](../core/src/engine/engine.ts) | The engine: per-user snapshots changed only by events, turns one at a time per user, pausing, and the turn's compute written to the ledger |
| [`engine/contract.ts`](../core/src/engine/contract.ts) | The engine's seams: a `Store` it keeps records in, an `AgentRuntime` that thinks for it, and the `ToolDef`s a runtime calls |
| [`engine/ops.ts`](../core/src/engine/ops.ts) | The one path money moves along: proposing a decision, executing it (with the risk engine run again), and writing the ledger |
| [`engine/tools.ts`](../core/src/engine/tools.ts) | The agent's tools (`TOOLS`) |
| [`engine/market.ts`](../core/src/engine/market.ts) | The paper market, which settles active strategies into verified income and losses |
| [`engine/opportunities.ts`](../core/src/engine/opportunities.ts) | The paper opportunity board `discover_opportunities` returns |
| [`engine/scripted-runtime.ts`](../core/src/engine/scripted-runtime.ts) | The scripted runtime of the demo and the tests |
| [`engine/memory-store.ts`](../core/src/engine/memory-store.ts) | The memory store of the demo, the tests, and a control plane with no database |

Nothing in `core/` does I/O. The engine is given its store, its runtime, and its clock, which is what lets the same
engine run on the server with Postgres and the Agent SDK, and in the browser with memory and a script.

### `@awa/control`

The control plane wires the engine to the outside world:

| Module | Owns |
| --- | --- |
| [`server.ts`](../control/src/server.ts) | The HTTP API of [`api.ts`](../core/src/api.ts) on Fastify, the server-sent event stream, and the cron route |
| [`auth.ts`](../control/src/auth.ts) | Resolving a Supabase access token to a user; without Supabase, the one local user |
| [`runtime/`](../control/src/runtime) | The principal agent on the Claude Agent SDK (`claude.ts`), the mapping of what the SDK reports to AWA's events (`mapping.ts`), and the specialists read from [`agent/`](../agent) (`specialists.ts`) |
| [`stores/`](../control/src/stores) | The `Store` over Supabase's Postgres (`supabase.ts`), and the memory store with an optional JSON file (`memory.ts`) |
| [`crypto/`](../control/src/crypto) | Real money, USDC on Base: custody of each agent's own account (`cdp.ts`), reading the chain (`reader.ts`), the venues the engine moves live capital through (`gateway.ts`), deposits from the chain (`watcher.ts`) and from NOWPayments (`nowpayments.ts`), the money routes (`rails.ts`), and the settling of venue calls a restart cut off (`recovery.ts`) |
| [`billing.ts`](../control/src/billing.ts) | Stripe: plan subscriptions by card, the customer portal, and the webhook |
| [`scheduler.ts`](../control/src/scheduler.ts) | The agent's clock: paper-market ticks and scheduled wake-ups, each claimed so it runs once |
| [`config.ts`](../control/src/config.ts) | The configuration, read once from the environment |

Every integration switches on when its keys are present. With no Supabase it runs as one local user, with records in
memory (mirrored to a JSON file under `AWA_DATA_DIR` when set); with no `ANTHROPIC_API_KEY` it runs the scripted
runtime; with no Stripe keys checkout is off; with no CDP keys real money is off and every workspace stays on paper.
That is how `npm run dev` works with no keys.

### `@awa/web`

Two pages, built by Vite as separate entries so a visitor to the landing page downloads none of the app:

- `/` (`web/index.html`): the landing page.
- `/app/` (`web/app/index.html`): the app. A conversation with the agent, like Claude Code, beside a right panel of
  earnings (the money log, win or lose), decisions, connectors, the library, and subagents.

With `VITE_AWA_API_URL` set, the app talks to the control plane. Without it, it runs the engine in the browser with
the memory store and the scripted runtime: a visitor sees the real ledger, risk engine, and approval flow, with a
scripted mind and paper money.

## A cycle

An agent runs in cycles. Each one is a turn of the engine:

1. **Wake.** A turn starts for a reason (`TurnReason`): the user sent a message, the schedule came due (Cloud
   Scheduler calls the control plane's cron route, which wakes every agent that is due on its plan's cadence), an
   event happened, or the user approved a decision. A user's turns run one at a time; a new one waits behind a
   running one. A paused agent holds the user's messages until it resumes and drops scheduled wake-ups, and a
   scheduled wake-up is skipped once the month's compute reaches the plan's budget.
2. **Load context.** The runtime reads the workspace snapshot: the treasury, strategies, open decisions, connectors,
   the policy, and the recent conversation.
3. **Reason.** Claude works out what to do, researching with read-only tools and spawning specialists for focused
   tasks.
4. **Propose.** A tool that would move capital turns the intent into a `Proposal` with its amount, expected return,
   maximum loss, and confidence.
5. **Validate.** The risk engine evaluates the proposal and records each check on a `Decision`: `blocked`,
   `awaiting_approval`, or `approved`.
6. **Execute.** The engine carries out an approved decision and writes the ledger. A decision awaiting approval waits
   for the user, whose approval starts a turn of its own.
7. **Reconcile.** Results are settled against a source of record: the paper engine settles active strategies on
   paper, and connectors confirm real money. Only a confirmed amount is `verified`. Evidence (screenshots, reports)
   goes to the library.
8. **Sleep.** Whether the turn finished, failed, or was cut short by a pause, the engine closes its open tool rows
   and subagents, marks the message done, writes the turn's compute cost as a `compute` ledger entry, and returns the
   agent to `idle` until the next wake.

Between turns the paper market (`tickMarket` in [`engine/market.ts`](../core/src/engine/market.ts)) keeps settling
what is deployed on paper, writing verified income and losses, retiring a strategy whose losses pass its maximum loss,
and pausing every strategy when the day's losses reach the policy's limit.

## Events, from the Agent SDK to the screen

Everything the interface shows arrives as an `AwaEvent` ([`events.ts`](../core/src/events.ts)), on the server and in
the demo alike.

```
Claude Agent SDK              engine                         control plane         browser
────────────────              ──────                         ─────────────         ───────
assistant text      ┐                                                              EventSource
tool use / result   ├─ runtime ─▶ emit(AwaEventBody) ─▶ seq, at ─▶ store.persist     │
subagent task       ┘                    ▲                      └─▶ subscribers ─▶ GET /v1/events (SSE) ─▶ applyEvent ─▶ React
                          tools ─────────┘
                          (decision, ledger, treasury, library, strategy, connector)
```

1. The runtime normalizes what the Agent SDK reports into AWA's events: text as `message.delta`, tool calls as
   `tool.started` and `tool.finished`, subagent tasks as `subagent.updated`, and the agent's activity as
   `agent.state`.
2. Tools and the engine add the events only AWA knows: `decision.updated`, `strategy.updated`, `ledger.entry`,
   `treasury.updated`, `policy.updated`, `library.added`, `connector.updated`. A runtime cannot publish these: its
   `ctx.emit` takes only what a mind may publish (text, its own tool rows, subagents, its state, and errors), so a
   ledger entry or a decision can only come from a tool and the engine.
3. The engine stamps each event with a per-user, monotonically increasing `seq` and a time, folds it into the
   snapshot with `applyEvent`, persists it, and hands it to every subscriber.
4. The control plane streams a user's events as server-sent events from `GET /v1/events`. A reconnecting client sends
   the last `seq` it saw as `Last-Event-ID` and gets the events after it, so it resumes without gaps.
5. The browser applies each event with the same `applyEvent`, so the server and every client agree on what an event
   means.

In the demo, steps 3 to 5 happen in the page itself, with the same functions.

### Motion states

The agent's state (`AgentState`) is also which motion of the AWA mark the interface plays
([`web/src/motion`](../web/src/motion)):

| State | Motion | When |
| --- | --- | --- |
| `idle` | The static isotype | Between turns |
| `thinking` | Neural Morph | Reasoning about the next step |
| `researching` | Pixel Ascension | Reading and gathering with read-only tools |
| `executing` | Intelligence Pulse | Carrying out a decision |
| `deep_reasoning` | Living Shader | Extended thinking on a hard decision |
| `spawning` | Chromatic Flow | Starting specialist subagents |
| `income` | Kinetic Growth Arrow | Income was confirmed |
| loading | Horizon Rise | The interface is loading data (an interface state, not an `AgentState`) |

## The money path

Real money in AWA is digital dollars: USDC on Base, one to the dollar, so every amount stays in integer cents. It
lives in the user's own on-chain account, and the agent never holds a key to it.

```
 user's coins ──▶ deposit ──▶ agent's wallet (USDC on Base) ──▶ venues ──▶ wallet ──▶ withdrawal ──▶ user's address
  BTC, ETH, SOL,   direct transfer,   a CDP smart account,         savings vault,           USDC on Base,
  USDT, USDC       or NOWPayments     one per user                 ETH, Bitcoin             the user's request only
```

1. **Wallet.** On the user's first `GET /v1/wallet`, custody (Coinbase Developer Platform Server Wallets) finds or
   creates the user's smart account by a name derived from their id, and the engine records it (`wallet.updated`).
   A paymaster pays its gas, so the user never needs ETH.
2. **Deposit.** USDC sent straight to the address is seen by the chain watcher in the USDC `Transfer` logs (each
   minute, up to a confirmed block) and credited for exactly what arrived, with its transaction; ETH sent there is
   swapped to USDC and credited at what the swap delivered. A deposit in another coin is a NOWPayments payment paid
   out to the same address as USDC: its signed notification is verified, its state read back from NOWPayments, and
   the credit is the payout transaction's USDC transfer, read from the chain. Either way the credit's reference is
   the transfer itself, so the engine credits it once however many times it is reported. The first live deposit
   takes a paper workspace live.
3. **Venues.** A live strategy names a venue of the catalog. When the risk engine and, where needed, the user say yes,
   the engine marks the decision `executing`, holding its amount, and the gateway acts on the user's account: an
   `approve` and `deposit` into the ERC-4626 vault, or a swap into WETH or cbBTC. The ledger is written from the
   confirmed fill and its transaction, never from what was asked. Each tick values open positions from the chain
   (the vault's `convertToAssets`, a swap quote back to USDC) and writes the change as verified income or loss. Every
   move of one account runs one at a time, and each accepted operation is journaled, so a restart settles it from
   the chain instead of sending it twice.
4. **Withdrawal.** Only the user's own `POST /v1/withdrawals` sends money out. The address is checked (a valid,
   checksummed Base address, not the wallet itself or a token contract), the engine holds the amount against the cash
   outside strategies, custody sends the USDC, and the engine writes the verified `withdrawal` entry with its
   transaction, or releases the hold when the transfer definitely failed. A transfer whose confirmation is late stays
   `sending`, never released on a guess.

Plans can be paid from the same balance (`POST /v1/billing/pay-from-balance`, a verified `fee` entry); Stripe bills
plans by card and never funds a treasury.

## Data and isolation

Every record belongs to one user. The control plane resolves the user from the access token and scopes every read and
write to them, and the database's row-level security enforces the same, so no route, query, or tool can reach another
user's workspace. The ledger table accepts inserts only. Connector, custody, and deposit-provider credentials stay in
the control plane; they never reach the agent's process, the browser, the event stream, or a log.
