# Working on this repository

These are the conventions for everyone who changes AWA, people and AI agents alike. `CLAUDE.md` points here.

AWA is an npm workspace of three packages and the files they read:

- `core/` (`@awa/core`): the records, the event stream, the HTTP contract, the catalog, the deterministic economics
  (the treasury as a fold over the ledger, the risk engine, the allocator), and `core/src/engine`: the engine, its
  memory store, its scripted runtime, and the agent's tools. It does no I/O, so it runs the same in Node and in the
  browser.
- `control/` (`@awa/control`): the control plane. Fastify, the Claude Agent SDK runtime, the Supabase store, the
  crypto rails (custody, deposits, the on-chain venues), Stripe billing, and the scheduler. Deployed to Google Cloud
  Run or Modal.
- `web/` (`@awa/web`): the site. The landing page (`index.html`) and the app (`app/index.html`), Vite, React, and
  Tailwind. Deployed to Netlify. With no backend configured it runs the engine in the browser as a demo.
- `agent/`: the principal agent's constitution (`principal/SYSTEM.md`) and the specialists it spawns (`specialists/`).
- `supabase/migrations/`: the database, in the order of the file names.
- `catalog.json`: the brand, the plans and their prices, the deposit coins, and the venues.

`docs/architecture.md` has the module map and how an event travels from the Agent SDK to the screen.

## The rules that keep money safe

These hold everywhere. A change that breaks one is a bug, whatever a test or a document says.

- **Claude proposes; the risk engine disposes.** A model never moves money. It calls tools; a tool that would move
  capital builds a proposal, the risk engine (`core/src/risk.ts`) evaluates it deterministically, and only the engine
  writes the ledger. No check asks a model, so the same proposal against the same treasury and policy gets the same
  verdict. A failed check blocks the decision; real money, or any move above the user's auto-approve limit, waits for
  the user's approval, unless the user turned on YOLO mode (`RiskPolicy.autopilot`).
- **YOLO mode is the user's alone, and it waives approval, nothing else.** It is off by default; only the user's own
  `PUT /v1/policy` turns it on, and an agent's request for it is refused by schema (`policyPatchSchema` has no
  `autopilot`). Every check still runs, and its stop loss (`stopLossFraction`, never zero) sells every position back to
  cash and turns it off when the result falls that far below its high-water mark (`enforceStopLoss`).
- **The ledger is immutable, and balances are derived.** A ledger entry is inserted and never updated or deleted.
  The treasury is a fold over the ledger (`deriveTreasury`), never a stored balance that could disagree with it. A
  correction is a new entry.
- **Verified, not claimed.** A ledger entry is `verified` only when a connector or the paper engine confirmed the
  amount. What the agent says it earned is a claim, shown as one, and never counted as confirmed.
- **Money is integer cents.** Every amount is a `Cents` (integer US cents), named `*Cents`. No floats of dollars, no
  rounding in the middle of a calculation; convert at the edges with `formatUsd` and `parseUsd`.
- **One user cannot reach another.** Every route and every query is scoped to the authenticated user, and the
  database's row-level security enforces the same. The agent sees its own user's workspace only.
- **Paper by default.** A new account starts in paper mode with simulated capital. Live money needs a plan that
  allows it and the user's own action.
- **Real money is USDC on Base, in the user's own account, and moves only through venues.** Each user's agent has an
  on-chain account of its own (`Wallet`); deposits in any accepted coin settle there as USDC, and a live strategy
  moves capital only through a venue the platform runs (`VenueGateway`), with the ledger written from the confirmed
  fill and its transaction, never from what was asked. A live strategy without a venue never executes.
- **Deposits and withdrawals are the user's, never the agent's.** No tool reaches them. A deposit is credited once
  per provider reference, from the amount that actually settled; a withdrawal is the user's request, checked against
  the cash outside strategies and held until custody reports it sent or failed. Custody and provider credentials stay
  in the control plane, out of the agent's process.

## One source of truth

- A price, plan, deposit coin, or venue is changed in `catalog.json` and nowhere else. Stripe prices are matched by lookup key
  (`awa_<plan>_monthly`), never by an id in code.
- A record's shape is defined once, in `core/src/types.ts`; an event in `core/src/events.ts`; a route in
  `core/src/api.ts` (`ROUTES`). The control plane, the site, and the demo import them; none redefines them.
- A snapshot changes only through `applyEvent`, so the server, every client, and the tests agree on what an event
  means.

## Code

- **TypeScript, strict.** No `any`: a value whose shape is not known is `unknown` and narrowed before use, and a
  request body or a wire message is parsed with Zod where it enters. No `as` that narrows a type; `as const` and
  widening are fine. Where nothing can check a type (the JSON import of `catalog.json`), one cast in one place says
  why in its docblock.
- **The engine is I/O-free and browser-safe.** Nothing under `core/` imports `node:*`, reads the environment, or opens
  a socket: storage comes from a `Store`, thinking from an `AgentRuntime`, and the engine's time from
  `TurnContext.now()` or a `now` parameter (the demo's clock runs faster than the wall's). That is what lets the demo
  run the real engine.
- **Every file opens with the MPL-2.0 header**, then a module docblock (`/** ... @module */`) that says what the
  module does, the mechanism, and why. Every exported type and every function that is not self-describing has a
  docblock; parameters, return values, and failures are described where they are not obvious. Rationale belongs in a
  docblock, not an inline comment; an inline comment is for a line that stays surprising.
- **American English** in code, comments, docs, and the interface: color, behavior, canceled, and the serial comma.
- **Comments describe the code as it is**, with no history, issue numbers, or narration of what changed.
- **Tests sit beside the code** (`risk.test.ts` next to `risk.ts`), are named for the behavior they hold as a
  sentence, and run under Vitest. The economics is tested exhaustively: every risk check passing and failing, the
  fold over every ledger kind, the allocator's edge cases.
- **Async code never blocks**: no synchronous file or network call on a request path, and a long computation leaves
  the event loop.
- **Log what happened, not which function ran.** Never log a token, a key, an email address, or a payment detail.

## Before pushing

```bash
npm run typecheck && npm test
```

and, if the site, `core/`, or `catalog.json` changed, `npm run build --workspace web`. CI runs the same. Install with
`npx -y npm@11 install` (or `ci`): npm 10's installer fails on this tree.

A pull request says what changed, how it was tested (for a bug: reproduced before, gone after), and whether it touches
money movement, risk, verification, billing, or authentication. A change to any of those gets a test that shows the
limit still holds.
