<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

# AWA control plane

The backend of AWA: a Fastify server that gives each user a persistent Claude agent, around
`@awa/core`'s engine (the treasury, the immutable money log, the risk engine, approvals). Claude
proposes; the engine's deterministic risk checks and the user's approval dispose. The agent never
holds keys to money: it calls AWA's tools, and a tool that would move capital becomes a decision.

| Part | File | Without configuration | With configuration |
| --- | --- | --- | --- |
| HTTP API and event stream | `src/server.ts` | | |
| Accounts | `src/auth.ts` | one local user, `local` | Supabase Auth (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`) |
| Records | `src/stores/` | memory (or a JSON file with `AWA_DATA_DIR`) | Supabase Postgres (`supabase/migrations/`) |
| The agent | `src/runtime/` | core's scripted runtime | the Claude Agent SDK (`ANTHROPIC_API_KEY`) |
| Clock | `src/scheduler.ts` | in-process minute timer | plus `POST /v1/internal/cron` (`AWA_CRON_SECRET`) |
| Real money | `src/crypto/` | off: paper only, wallet routes answer 501 | CDP custody (`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET`) on `AWA_CHAIN`, read through `BASE_RPC_URL`; NOWPayments invoices (`NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`) |
| Billing | `src/billing.ts` | plans listed, checkout answers 501 | Stripe subscriptions (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) |

Every variable is documented in [`.env.example`](.env.example).

## Run it locally

From the repository root:

```bash
npx -y npm@11 install          # npm 10's installer fails on this workspace
cp control/.env.example control/.env   # optional; every variable may stay empty
npm run dev --workspace control        # http://localhost:8787, reloads on change
curl localhost:8787/v1/health
```

With no keys this is a complete, offline AWA: one local user on $1,000 of paper capital, the
scripted agent (real tools, real risk engine, no model), checkout off, and real money off. The
startup line says what came up:

```
awa control plane: runtime scripted, store file, auth local, billing disabled, custody disabled on base-sepolia, deposits disabled, scheduler in-process
```

Add `ANTHROPIC_API_KEY` to think with Claude (`AWA_MODEL`, default `claude-opus-5-5`; specialists
on `AWA_SUBAGENT_MODEL`, default `sonnet`). Run the site beside it with `npm run dev` at the root.

```bash
npm run typecheck --workspace control
npm test --workspace control
npm run build --workspace control && npm start --workspace control   # the bundle in dist/
```

## The API

Every route of `ROUTES` in `core/src/api.ts`. All but the health check, the webhook, and the cron
route take `Authorization: Bearer <Supabase access token>`; errors are `{ "error": "…" }`.

| Method | Path | Does |
| --- | --- | --- |
| GET | `/v1/health` | `{ ok, mode: { runtime, store, billing, custody, deposits, chain } }` |
| GET | `/v1/workspace` | the user's `WorkspaceSnapshot` (created on first sight) |
| GET | `/v1/events?token=…&since=…` | server-sent events; resumes from `Last-Event-ID` (or `since`), keep-alive every 15 s |
| POST | `/v1/messages` | `{ text }` → `{ messageId }`; the agent's turn streams on `/v1/events` |
| POST | `/v1/agent/pause`, `/v1/agent/resume` | `{ paused }` |
| POST | `/v1/decisions/:id/approve`, `/reject` | the decision; approving re-runs the risk checks and executes |
| POST | `/v1/connectors/:id/connect`, `/disconnect` | the connector |
| PUT | `/v1/policy` | a partial `RiskPolicy` → the policy |
| GET | `/v1/billing` | plans, subscription, invoices, `checkoutEnabled` |
| POST | `/v1/billing/checkout` | `{ planId }` → `{ url }` (Stripe Checkout, or the portal for a subscriber) |
| POST | `/v1/billing/portal` | `{ url }` of Stripe's customer portal |
| POST | `/v1/billing/pay-from-balance` | `{ planId }` → the subscription, the month paid from the live balance |
| POST | `/v1/stripe/webhook` | Stripe's signed events |
| GET | `/v1/wallet` | `{ wallet, assets, depositsEnabled }`; opens the agent's on-chain account on first call |
| POST | `/v1/deposits` | `{ asset, method: 'direct' \| 'invoice', amountCents? }` → the `Deposit` (the wallet's address, or the provider's payment) |
| POST | `/v1/withdrawals` | `{ amountCents, address, chain }` → the `Withdrawal`, `sent`, `failed`, or `sending` |
| POST | `/v1/crypto/webhook` | NOWPayments' signed notifications (`x-nowpayments-sig`); 401 on a bad signature |
| POST | `/v1/internal/cron` | one scheduler pass; `Authorization: Bearer $AWA_CRON_SECRET` |

## The agent

`src/runtime/claude.ts` runs one Agent SDK `query()` per turn, resumed on the user's session (kept in
the store), with:

- AWA's tools (`TOOLS` from core) as an in-process MCP server `awa`; each handler calls the
  engine's `ctx.call`, so the engine writes the tool row and the risk engine sees every proposal;
- the built-ins `Agent`, `WebSearch`, `WebFetch`, and `Read` only (no shell, no file writes). A
  `PreToolUse` hook keeps `Read` inside `agent/` and `WebFetch` on public addresses, and the
  permission callback denies any other tool;
- the constitution `agent/principal/SYSTEM.md` and the specialists `agent/specialists/*.md`
  (researcher, analyst, risk, executor, builder) as subagents, each with only its listed tools;
- a child process that receives the Anthropic key, `PATH`, and a private `HOME`, and none of this
  server's other secrets;
- a per-turn budget (`AWA_TURN_BUDGET_CENTS`, capped by what is left of the month's compute budget).
  A turn's cost is read from the SDK's `total_cost_usd` (a session's running total, so the
  difference from the last turn) and written to the ledger by the engine as `compute`.

`src/runtime/mapping.ts` turns the SDK's messages into AWA's events (`message.delta`,
`tool.started`/`tool.finished` for the built-ins, `subagent.updated`, `agent.state`, `error`); its
docblock has the full table.

### A future runtime: Claude Managed Agents

Not built. On Claude Managed Agents, Anthropic hosts the agent loop and its sandbox, and the
control plane would only create a session per user and answer tool calls. It would be a third
`AgentRuntime` beside the two in `src/runtime/index.ts`:

- create the agent once (its system prompt from `agent/principal/SYSTEM.md`, AWA's tools as custom
  tools with the same Zod schemas converted to JSON Schema, the specialists as its subagents), and
  keep its id in configuration;
- per user, keep a Managed Agents session id where `AgentSession` is kept now (`setAgentSession`);
- per turn, send the briefing and the user's words as a user message, follow the session's event
  stream, answer each custom tool call with `ctx.call(name, input, { toolCallId })` and its
  result, and map the stream's text, tool, and subagent events the way `TurnMapper` maps the SDK's;
- read the turn's cost from the session's usage, as `costCents`.

Money stays where it is now: Managed Agents would run no tool that moves capital, only AWA's custom
tools, which the engine and its risk checks answer.

## Deploy to Google Cloud Run

Build the image from the repository root (it bundles `core/` and copies `agent/`):

```bash
gcloud artifacts repositories create awa --repository-format docker --location us-central1
gcloud builds submit --config control/cloudbuild.yaml \
  --substitutions _IMAGE=us-central1-docker.pkg.dev/$PROJECT/awa/control .
```

Keep secrets in Secret Manager and deploy:

```bash
for s in anthropic-api-key supabase-secret-key stripe-secret-key stripe-webhook-secret awa-cron-secret; do
  gcloud secrets create $s --replication-policy automatic   # then: gcloud secrets versions add $s --data-file -
done

gcloud run deploy awa-control \
  --image us-central1-docker.pkg.dev/$PROJECT/awa/control \
  --region us-central1 --allow-unauthenticated \
  --min-instances 1 --max-instances 1 --cpu 1 --memory 1Gi --no-cpu-throttling --timeout 3600 \
  --set-env-vars AWA_SITE_URL=https://awa.example,SUPABASE_URL=https://xyz.supabase.co \
  --set-secrets ANTHROPIC_API_KEY=anthropic-api-key:latest,SUPABASE_SECRET_KEY=supabase-secret-key:latest,STRIPE_SECRET_KEY=stripe-secret-key:latest,STRIPE_WEBHOOK_SECRET=stripe-webhook-secret:latest,AWA_CRON_SECRET=awa-cron-secret:latest
```

Why those flags: the engine keeps each loaded workspace in memory and runs its turns there, so one
instance owns the users (`--max-instances 1`; several instances would each run turns for the same
user). Turns and event streams outlive a request (`--timeout 3600`, and `--no-cpu-throttling` so the
agent keeps thinking between requests). `--min-instances 1` keeps the in-process scheduler awake.
The agent's child process writes only under `AWA_AGENT_HOME` (`/tmp/awa-agent` in the image).

### Cloud Scheduler instead of the in-process timer

Every job is claimed in the store before it runs, so the timer and the cron route never double up.
To drive the clock from outside (for example to let the service scale to zero), set
`AWA_SCHEDULER=false` and call the cron route every minute:

```bash
gcloud scheduler jobs create http awa-cron --location us-central1 --schedule "* * * * *" \
  --http-method POST --uri https://awa-control-xyz.a.run.app/v1/internal/cron \
  --headers "Authorization=Bearer $(gcloud secrets versions access latest --secret awa-cron-secret)"
```

## Supabase

Apply the schema in `supabase/migrations/` (`supabase db push`, or paste it into the SQL editor):
the tables, an append-only trigger on `ledger_entries`, row-level security on every table (users
read their own rows; only the service role writes), the `awa_claim_task` function the scheduler
uses, and a private `library` storage bucket (`library/<user id>/…`, readable by its owner).
Point the site at the same project's URL and publishable key, and the control plane at its URL and
secret (service-role) key.

## Real money: USDC on Base

`src/crypto/` holds the rails, one interface per axis with the provider behind it:

| Seam | Interface | Provider | Fake for tests |
| --- | --- | --- | --- |
| Keys and transactions | `Custody` (`custody.ts`) | `CdpCustody` (`cdp.ts`): a CDP smart account per user, gas paid by a paymaster | `FakeCustody` (`testkit.ts`) |
| Reading the chain | `ChainReader` (`custody.ts`) | `RpcChainReader` (`reader.ts`): viem over `BASE_RPC_URL` | `FakeChain` |
| Deposits in other coins | `DepositProvider` (`provider.ts`) | `NowPaymentsProvider` (`nowpayments.ts`) | `fakeNowPayments` |
| Where live capital goes | core's `VenueGateway` | `OnchainGateway` (`gateway.ts`): an ERC-4626 USDC vault, swaps into WETH and cbBTC | |

`rails.ts` is the money path the routes call (the wallet, deposits, withdrawals, plan payments);
`watcher.ts` credits money sent straight to a wallet, from the chain's transfer logs, once a
minute; `recovery.ts` settles venue calls a restart cut off, at startup, from the operations
journaled when custody accepted them. Every move of one user's account runs through one queue
(`locks.ts`). The agent's process gets none of these keys, and no tool reaches a deposit or a
withdrawal. Start on `base-sepolia` (the default) and set `AWA_CHAIN=base` only for real money;
[`docs/deploy.md`](../docs/deploy.md) has the setup.

## Stripe

Stripe bills plan subscriptions by card, and nothing else: money for the agent comes in as USDC
(above), and a plan can be paid from that balance too.

Nothing to set up in the dashboard: the first checkout of a plan creates its product and price
with the lookup key `awa_<plan>_monthly` (`catalog.json` holds the prices).

Webhooks: point an endpoint at `https://<service>/v1/stripe/webhook` with the events
`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, and `invoice.paid`, and set its signing secret as
`STRIPE_WEBHOOK_SECRET`. Locally:

```bash
stripe listen --forward-to localhost:8787/v1/stripe/webhook   # prints the whsec_… to use
stripe trigger customer.subscription.updated
```

Every handler is idempotent, so a redelivered webhook is harmless.
