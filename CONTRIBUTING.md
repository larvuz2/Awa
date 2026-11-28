# Contributing to AWA

Thank you for helping build AWA. This guide covers setting up, how the code is organized, the conventions a change
follows, and the recipes for the most common contributions. [`AGENTS.md`](AGENTS.md) holds the rules every change
keeps; read it first, especially the section on keeping money safe.

By contributing you agree that your contribution is licensed under the [Mozilla Public License 2.0](LICENSE), and
that you will follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are reported privately, as
[`SECURITY.md`](SECURITY.md) describes, never in an issue or a pull request.

## Setting up

You need Node.js 22 (`.nvmrc`; 22.18 or later) and npm 11.

```bash
git clone https://github.com/larvuz2/Awa.git
cd awa
npx -y npm@11 install
npm run dev
```

npm 10, which Node 22 ships with, has an installer bug that fails on this tree; `npx -y npm@11` runs npm 11 without
replacing your global npm. `npm run dev` starts the control plane on <http://localhost:8787> and the site on
<http://localhost:5173>. Open <http://localhost:5173/app/>.

With no keys at all, everything works in demo mode: the site runs the engine in the page, with the scripted runtime and
paper money. That is also the fastest loop for interface work (`npm run dev:web` runs the site alone).

To work against the local control plane, set `VITE_AWA_API_URL=http://localhost:8787` in `web/.env.local`. Without
other keys, the control plane runs as one local user, keeps records in memory (or in a JSON file under
`AWA_DATA_DIR`, to survive restarts), and runs the scripted runtime. To run the real agent on the Claude Agent SDK, put
`ANTHROPIC_API_KEY` in `control/.env`, which the control plane reads at startup. Supabase and Stripe are only needed to
test accounts and billing; [`docs/deploy.md`](docs/deploy.md) says how to set them up, and lists every variable.

## Workspaces

| Workspace | Package | What it is |
| --- | --- | --- |
| [`core/`](core) | `@awa/core` | Records, events, the API contract, the catalog, the economics, and the engine. No I/O. |
| [`control/`](control) | `@awa/control` | The control plane: Fastify, the Agent SDK runtime, Supabase, Stripe, the scheduler. |
| [`web/`](web) | `@awa/web` | The landing page and the app, and the in-browser demo. |

Beside them: [`agent/`](agent) (the principal agent's constitution and its specialists),
[`supabase/migrations/`](supabase/migrations) (the database), and [`catalog.json`](catalog.json) (brand, plans,
prices, connectors). [`docs/architecture.md`](docs/architecture.md) maps the modules.

Run a script in one workspace with `--workspace`, for example `npm test --workspace core`.

## Conventions

The full list is in [`AGENTS.md`](AGENTS.md). In short:

- TypeScript, strict, with no `any`. Parse what enters from outside with Zod.
- Every file starts with the MPL-2.0 header and a module docblock that explains the mechanism and why.
- Money is integer cents (`Cents`), never floats of dollars.
- `core/` does no I/O and runs in the browser.
- The model proposes, the deterministic risk engine decides, and only the engine writes the ledger.
- A ledger entry is never updated or deleted, and only a connector or the paper engine marks it `verified`.
- `catalog.json` and the types in `core/src` are the single sources of truth.
- American English everywhere.

The MPL-2.0 header for a TypeScript file:

```ts
/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
```

and for SQL, YAML, TOML, or shell, the same three lines after `--` or `#`.

## Tests

Tests are Vitest files beside the code they test (`treasury.test.ts` next to `treasury.ts`), named for the behavior
they hold:

```ts
it('blocks an allocation that would breach the protected reserve', () => { ... });
```

```bash
npm run typecheck && npm test          # every workspace, what CI runs
npm run build --workspace web          # the site, as Netlify builds it
```

The economics in `core/` is where a bug costs money, so a change there comes with tests for each case it touches,
passing and failing. The engine runs against the memory store and the scripted runtime in tests, with no network and
no keys. A bug fix starts with a test that fails on the old code.

## Recipes

### Add a tool

A tool is what the agent can do. Tools are `ToolDef`s (`core/src/engine/contract.ts`) in
[`core/src/engine/tools.ts`](core/src/engine/tools.ts): a name, a description the model reads, an input schema as a
Zod object, whether it only reads, and a `run` function. The same definition serves both runtimes: the Agent SDK
runtime serves it as a tool of the in-process MCP server `awa`, and the scripted runtime calls it through
`TurnContext.call`.

1. Write the `ToolDef` beside the existing tools. Describe it for the model: what it is for, when to use it, and what
   it returns.
2. Make the input schema as narrow as the tool needs (`z.number().int().min(0)` for cents, enums for kinds, bounded
   strings).
3. Set `readOnly: true` only if it changes nothing.
4. Change the workspace only through the operations of [`core/src/engine/ops.ts`](core/src/engine/ops.ts), which emit
   the events the interface and the store follow. A tool that moves capital calls `proposeDecision`: the risk engine
   evaluates it, and `executeDecision`, the same path a user's approval runs, writes the ledger. A tool never writes a
   ledger entry itself.
5. Add it to `TOOLS`. A specialist gets it only if its file under [`agent/specialists`](agent/specialists) names it.
6. Test it against the memory store and the scripted runtime: what it returns, what events it emits, and that it
   refuses invalid input. A tool that proposes is also tested against a policy that blocks it.
7. List it in [`docs/agent.md`](docs/agent.md), and in the constitution
   ([`agent/principal/SYSTEM.md`](agent/principal/SYSTEM.md)) if the agent should know when to reach for it.

### Add a connector

A connector is an outside service the agent acts through.

1. Add an entry to `connectors` in [`catalog.json`](catalog.json): `id`, `name`, `category` (one of the
   `ConnectorCategory` values in `core/src/types.ts`), a one-line `description`, and `scopes` in the user's words.
   This alone shows it in the Connectors panel and lets a user connect it in the demo.
2. To make it do something, add the tools that act through it (above). Every scope that moves money goes through the
   risk engine and the approval flow.
3. Verification: the connector, not the agent, confirms money moved (a webhook or a transactions endpoint), and only
   that confirmation marks a ledger entry `verified`.
4. Credentials belong to the control plane and the user's row, never the browser, the event stream, or a log.

Open a [new connector](.github/ISSUE_TEMPLATE/new_connector.yml) issue first for anything beyond the catalog entry.

### Add a strategy template

A strategy template is a candidate on the opportunity board: `OPPORTUNITIES` in
[`core/src/engine/opportunities.ts`](core/src/engine/opportunities.ts), which `discover_opportunities` returns and the
scripted runtime narrates. Each one has a hypothesis, a source, the connector that would run it live, a suggested
stake, an expected return and a maximum loss per cycle of the paper market, a probability of success, the stop that
bounds its worst case, the evidence its scout keeps, and the keywords a user might use for it.

1. Propose it with a [new strategy](.github/ISSUE_TEMPLATE/new_strategy.yml) issue: the hypothesis, the connectors,
   the economics (capital, expected return, worst-case loss, compute), the paper test, how income is verified, and
   the risks and legal limits.
2. Add it to `OPPORTUNITIES` with a `StrategyCategory` from `core/src/types.ts` (or a new one, which the type allows).
   Size it as the board's docblock says: for the $1,000 paper account under the default policy, with a worst case the
   daily loss limit covers. A deliberately thin edge is fine; it gives the agent something to decline.
3. Run the demo and check that the agent discovers, evaluates, and proposes it as you expect.

A template must be legal where it runs and honest with the people it deals with; one that depends on deception or on
evading a platform's rules is declined.

### Add a specialist agent

Specialists are the subagents the principal agent spawns for one task: `researcher`, `analyst`, `executor`, `risk`,
and `builder` (`SubagentRole` in `core/src/types.ts`).

1. Add a Markdown file to [`agent/specialists`](agent/specialists), with the same frontmatter as the others (`name`,
   `description`, `model`, `tools`): what it does, the fewest tools it needs, and what it hands back.
2. A new role is added to `SubagentRole`, so the interface can show it.
3. Name it in the constitution's list of specialists so the principal knows when to spawn it, and in
   [`docs/agent.md`](docs/agent.md).

A specialist has no more power than its principal: everything it does that moves capital still goes through the risk
engine.

### Change a plan or a price

Edit the plan in [`catalog.json`](catalog.json): `priceMonthlyCents` (integer cents), `features`,
`computeBudgetCents`, `live`, or `performanceFee`. The site and the control plane read it from there.

Stripe prices are matched by lookup key, `awa_<plan>_monthly` (`priceLookupKey` in `core/src/catalog.ts`). Stripe
prices cannot change amount, so the control plane creates a new price under the same lookup key when the catalog's
amount differs ([`docs/deploy.md`](docs/deploy.md)). Never put a Stripe price id in code. A new plan id is also added
to `PlanId` in `core/src/types.ts`.

## Pull requests

1. Open an issue first for anything larger than a fix, so the approach can be agreed before you build it.
2. Branch from `main`, keep the change to one purpose, and keep commits readable.
3. Fill in the [pull request template](.github/PULL_REQUEST_TEMPLATE.md) completely.

Checklist:

- [ ] `npm run typecheck && npm test` passes; so does `npm run build --workspace web` if the site, `core/`, or the
      catalog changed.
- [ ] A bug fix comes with a test that failed before it.
- [ ] Anything touching money movement, risk, verification, billing, or authentication is called out in the pull
      request, with tests showing the limits still hold.
- [ ] New files have the MPL-2.0 header and a module docblock; exported items have docblocks.
- [ ] Money is integer cents; prices and connectors changed only in `catalog.json`.
- [ ] A new database change is a new migration, never an edit to one already released, and keeps row-level security
      on every table that holds a user's data.
- [ ] Docs updated where behavior changed.

A maintainer reviews every pull request. Changes to `core/src/risk.ts`, `core/src/treasury.ts`,
`core/src/allocator.ts`, the engine, billing, or the migrations get the closest review.
