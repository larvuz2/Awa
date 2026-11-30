<p align="center">
  <img src="web/public/favicon.svg" alt="AWA" width="96" height="96">
</p>

<h1 align="center">AWA</h1>

<p align="center"><strong>An AI wealth company that works for you 24/7.</strong></p>

<p align="center">
  <a href="https://github.com/larvuz2/Awa/actions/workflows/ci.yml"><img src="https://github.com/larvuz2/Awa/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MPL%202.0-brightgreen.svg" alt="License: MPL 2.0"></a>
</p>

AWA, the Autonomous Wealth Agent, is a personal economic engine that discovers, executes, and compounds opportunities.
Each user gets a persistent Claude agent, built on the Claude Agent SDK, that works around the clock: it researches
opportunities, models their economics, tests them on paper, proposes what to do with the user's capital, and runs
what the user's limits allow. You talk to it the way you talk to Claude Code. Beside the conversation, a panel shows
everything it does with your money: every dollar earned or lost, every decision and why, the transactions behind
them, the evidence it kept, and the specialists it put to work.

You fund it with crypto, and there is nothing else to set up: no bank to link, no broker, no API keys. Send Bitcoin,
Ether, USDC, Tether, or Solana; it is settled as digital dollars (USDC) in your agent's own account on Base, which
anyone can look up on a block explorer. The agent puts that money to work only through venues AWA runs for every
account (digital-dollar savings, Ether, and Bitcoin today, prediction markets soon), and withdrawals go back to your
address as USDC on Base whenever you ask. Plans are paid from the same balance. Every account starts with $1,000 of
paper money to watch; the first real deposit takes it live.

The agent never touches money directly. It proposes; a deterministic risk engine decides; an immutable money log
records. Real money waits for your approval, and only results a source of record confirmed count as earned.

<p align="center">
  <img src="docs/assets/app-desktop.png" alt="The AWA app: the conversation with the agent on the left, and the earnings, decisions, agents, library, and settings panel on the right" width="900">
</p>

## What it does

- **Finds opportunities.** The agent scans markets, marketplaces, and the web for ways your capital and its work can
  earn, and writes each one up as a strategy with a hypothesis, an expected return, a worst case, and a probability.
- **Proves them on paper.** A new idea gets a small, bounded stake and a test with a defined end. Capital follows
  evidence, not enthusiasm.
- **Runs them inside your limits.** You set the protected reserve, the most any one strategy may hold, the daily loss
  limit, the compute budget, what runs without asking, and the venues it may use.
- **Compounds what works.** An allocator moves capital toward strategies with a proven edge and away from those
  without one, and the agent retires what does not work, saying why.
- **Shows its work.** Every movement of money is a line in the money log, every decision records the risk checks it
  passed or failed, and screenshots and reports of what the agent acted on go to an evidence library.
- **Delegates.** The principal agent spawns specialists (a researcher, an analyst, a risk reviewer, an executor, and a
  builder) for focused tasks, and you can watch each one work.

## Quick start

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/larvuz2/Awa)

The button deploys the site as it is: the landing page and the app's in-browser demo, with no keys. [Deploying
AWA](docs/deploy.md) adds the database, the control plane, and billing.

To run it on your own machine:

You need Node.js 22.18 or later and npm 11.

```bash
git clone https://github.com/larvuz2/Awa.git
cd Awa
npx -y npm@11 install
npm run dev
```

npm 10, which ships with Node 22, has an installer bug that fails on this tree; `npx -y npm@11` runs npm 11 without
changing your global npm.

`npm run dev` starts the control plane on <http://localhost:8787> and the site on <http://localhost:5173>. Open
<http://localhost:5173/app/> to talk to your agent.

**It works with zero keys.** With nothing configured, AWA runs in demo mode: the site runs the engine in the page with a
scripted agent and paper money, so you can watch the whole loop (research, proposals, risk checks, approvals, the money
log) without an account or an API key. Add funds and Withdraw work there too, on a simulated Base Sepolia account: a
deposit walks from waiting for payment to credited in a few seconds and takes the demo live, and live strategies
execute through simulated venues with made-up transactions. Nothing real moves.

**To run the real agent**, point the site at the local control plane and give the control plane an Anthropic API key:

```bash
echo 'VITE_AWA_API_URL=http://localhost:8787' > web/.env.local
echo 'ANTHROPIC_API_KEY=sk-ant-...' > control/.env
npm run dev
```

The control plane then runs Claude on the Claude Agent SDK, still with paper money and one local user.

Accounts (Supabase) and billing (Stripe) are optional for local work; [`docs/deploy.md`](docs/deploy.md) sets up both,
along with Google Cloud Run and Netlify.

## Architecture

| Part | What it is | Where it runs |
| --- | --- | --- |
| [`core/`](core) | `@awa/core`: the shared records, the event stream, the API contract, the catalog, the deterministic economics (the treasury as a fold over the ledger, the risk engine, the allocator), and the engine with its memory store, scripted runtime, and tools | Inside the control plane, and in the browser for the demo |
| [`control/`](control) | `@awa/control`: the control plane. The HTTP API on Fastify, the agent runtime on the Claude Agent SDK, the Supabase store, Stripe billing, and the scheduler | Google Cloud Run |
| [`web/`](web) | `@awa/web`: the landing page and the app, on Vite, React, and Tailwind; a full in-browser demo when no backend is configured | Netlify ([`netlify.toml`](netlify.toml)) |
| [`supabase/`](supabase) | Accounts, workspaces, the append-only ledger, decisions, strategies, the evidence library, and the event log, with row-level security on every table | A Supabase project |
| [`agent/`](agent) | The principal agent's constitution and its specialists | Read by the control plane's runtime |
| [`catalog.json`](catalog.json) | The brand, the plans and their prices, and the connectors | Read by every part; the one place to change a price |

[`docs/architecture.md`](docs/architecture.md) has the module map and how an event travels from the Agent SDK to the
screen.

## How a cycle happens

1. **Wake.** A turn starts when you send a message, when your plan's schedule comes due, when an event arrives, or
   when you approve a decision.
2. **Load context.** The agent reads its workspace: the treasury, strategies, open decisions, connectors, your
   policy, and the conversation.
3. **Reason.** Claude works out what to do, researching and spawning specialists where the task calls for it.
4. **Propose.** Anything that would move capital becomes a proposal with an amount, an expected return, a worst case,
   and a confidence.
5. **Validate.** The risk engine checks the proposal against the treasury and your policy, and records every check:
   blocked, waiting for your approval, or approved.
6. **Execute.** The engine carries out an approved decision and writes the money log.
7. **Reconcile.** Results are settled against a source of record (the paper market, or a connector for real money),
   and only confirmed amounts count as verified. Evidence goes to the library.
8. **Sleep.** The turn's compute cost is recorded, and the agent rests until the next wake.

## Safety model

- **Claude never touches funds directly.** The agent holds no credentials that move money and cannot write the
  ledger. It acts only through tools, and a tool that would move capital can only propose.
- **A deterministic risk engine decides.** Every proposal is checked against available capital, the concentration
  limit, the protected reserve, the daily loss limit, blocked categories, the compute budget, and return on compute.
  No model is in that loop, so the same proposal under the same policy always gets the same verdict, and the agent
  cannot argue its way past one.
- **Real money needs your approval.** In live mode every move of capital waits for you, and in paper mode so does
  anything above your auto-approve limit.
- **Unless you turn on YOLO mode.** Off by default, and only you can switch it on (in Settings). Your agent then
  executes every move that passes the risk checks without asking, real money included, and reports each one. Every
  check still applies, and a stop loss you set sells everything back to cash and turns YOLO mode off if your result
  falls that far below its peak.
- **Verified, not claimed.** A result counts as earned only when a connector or the paper engine confirmed it. What
  the agent expects is labeled a forecast.
- **The money log is immutable.** Ledger entries are append-only, enforced by the database itself, and every balance
  is derived from them, so the two can never disagree.
- **Your data is yours.** Every record is scoped to its owner, and row-level security keeps every user's workspace
  from every other.

Found a way around any of this? Please report it privately: [`SECURITY.md`](SECURITY.md).

## Roadmap

| Phase | Goal |
| --- | --- |
| 1. Foundation | A persistent agent per user, the ledger, the risk engine, the engine, and the demo |
| 2. Intelligence | The principal agent on the Agent SDK, specialists, skills, and memory |
| 3. Economics | The allocator, return on intelligence, and the strategy lifecycle |
| 4. Simulation | A realistic paper market and backtests before any idea touches money |
| 5. Evolution | Feedback from results into allocation and new strategies |
| 6. Dashboard | Full visibility into what the agent did, why, and what it earned |
| 7. Integrations | Payments, markets, commerce, work, and data connectors, each with verification |
| 8. Production | Live money at scale: billing, audit, abuse prevention, and jurisdiction-aware eligibility |

Details are in [`docs/roadmap.md`](docs/roadmap.md).

## Documentation

- [`docs/architecture.md`](docs/architecture.md): the parts, the modules, the cycle, and the event flow.
- [`docs/agent.md`](docs/agent.md): the agent's constitution, tools, and specialists.
- [`docs/economics.md`](docs/economics.md): the treasury, the risk checks, and the allocator's math.
- [`docs/deploy.md`](docs/deploy.md): Supabase, Google Cloud Run, Netlify, and Stripe, step by step.
- [`docs/roadmap.md`](docs/roadmap.md): the phases ahead.

## Contributing

AWA is open source and contributions are welcome: tools, connectors, strategy templates, specialists, the interface,
and the docs. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md) and the conventions in [`AGENTS.md`](AGENTS.md), and
follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

AWA is licensed under the [Mozilla Public License 2.0](LICENSE).

## Disclaimer

AWA is software, not a financial adviser, and nothing it or this project says is financial, investment, tax, or legal
advice. Every account starts in paper mode with simulated money, and it stays there until you choose otherwise.
Strategies can lose money, including real money you approve, and past results do not predict future ones. You are
responsible for whether you may legally use each strategy, market, and service in your jurisdiction, and for the
decisions you approve.
