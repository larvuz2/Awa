# Deploying AWA

A deployment has five parts: a Supabase project (accounts and the database), the control plane on Google Cloud Run,
the site on Netlify, Stripe for subscription billing, and the crypto rails for real money (Coinbase Developer
Platform for custody, a Base RPC endpoint, and NOWPayments for deposits in other coins). Set them up in this order:
the control plane needs the Supabase project, the site needs the control plane's address, and Stripe and the rails
need both. Without step 5 every workspace stays on paper.

Throughout, `<site>` is the site's address (for example `https://awa.example`) and `<api>` is the control plane's
(for example `https://api.awa.example`, or the `run.app` address Cloud Run prints).

## 1. Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. Run the migrations of [`supabase/migrations`](../supabase/migrations), in the order of their names. Either with the
   Supabase CLI:

   ```bash
   supabase link --project-ref <project-ref>
   supabase db push
   ```

   or by pasting each file into the dashboard's **SQL Editor** and running it. The migrations create every table with
   row-level security on, make the ledger append-only, and add the private Storage bucket `library` for the evidence
   library.
3. Under **Authentication**, **Sign In / Providers**, turn on:
   - **Email**, with magic links;
   - **Google**: create an OAuth client in the Google Cloud console (**APIs & Services**, **Credentials**, **OAuth
     client ID**, type **Web application**), add Supabase's callback address that the provider's page shows
     (`https://<project-ref>.supabase.co/auth/v1/callback`) as an authorized redirect URI, and paste the client ID and
     secret into Supabase.
4. Under **Authentication**, **URL Configuration**, set the **Site URL** to `<site>` and add `<site>/app/` to the
   **Redirect URLs**. Add `http://localhost:5173/app/` too if you will sign in from a local site against this project.
5. From **Project Settings**, **API Keys**, note:
   - the project URL (`https://<project-ref>.supabase.co`);
   - the **publishable** key (`sb_publishable_...`), for the site;
   - the **secret** key (`sb_secret_...`), for the control plane only. It bypasses row-level security; it never goes
     to the site or into the repository. A legacy `service_role` key works too.

## 2. The control plane on Google Cloud Run

You need a Google Cloud project with billing enabled and the `gcloud` CLI signed in.

```bash
PROJECT=<your-project-id>
REGION=us-central1
gcloud config set project "$PROJECT"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudscheduler.googleapis.com cloudbuild.googleapis.com
```

### Secrets

Keep every key in Secret Manager, never in a plain environment variable:

```bash
printf '%s' 'sb_secret_...'  | gcloud secrets create awa-supabase-secret-key --data-file=-
printf '%s' 'sk-ant-...'     | gcloud secrets create awa-anthropic-api-key   --data-file=-
printf '%s' 'sk_live_...'    | gcloud secrets create awa-stripe-secret-key   --data-file=-
printf '%s' 'whsec_...'      | gcloud secrets create awa-stripe-webhook-secret --data-file=-
openssl rand -base64 48 | tr -d '\n' | gcloud secrets create awa-cron-secret --data-file=-
# Step 5, real money:
printf '%s' '<CDP key id>'       | gcloud secrets create awa-cdp-api-key-id     --data-file=-
printf '%s' '<CDP key secret>'   | gcloud secrets create awa-cdp-api-key-secret --data-file=-
printf '%s' '<CDP wallet secret>'| gcloud secrets create awa-cdp-wallet-secret  --data-file=-
printf '%s' 'https://...'        | gcloud secrets create awa-base-rpc-url       --data-file=-
printf '%s' '<NOWPayments key>'  | gcloud secrets create awa-nowpayments-api-key    --data-file=-
printf '%s' '<IPN secret>'       | gcloud secrets create awa-nowpayments-ipn-secret --data-file=-
```

The Stripe webhook secret comes from step 4; create that secret then, and redeploy. Let the service's runtime account
read them:

```bash
SA="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
for s in awa-supabase-secret-key awa-anthropic-api-key awa-stripe-secret-key awa-stripe-webhook-secret awa-cron-secret; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
done
```

(A dedicated service account for the service, passed with `--service-account`, is better than the default compute
account in production.)

### Build and deploy

The image is built from the repository root, because the control plane imports `@awa/core` and `catalog.json`
through the npm workspaces, and it reads the agent's constitution from `agent/`. `control/cloudbuild.yaml` builds
`control/Dockerfile` with the repository as its context: it installs with npm 11, bundles the control plane with
esbuild, and starts `node control/dist/main.js` with `agent/` beside it.

```bash
gcloud artifacts repositories create awa --repository-format=docker --location="$REGION"
IMAGE="$REGION-docker.pkg.dev/$PROJECT/awa/control:$(git rev-parse --short HEAD)"

gcloud builds submit --config control/cloudbuild.yaml --substitutions "_IMAGE=$IMAGE" .
```

```bash
gcloud run deploy awa-control \
  --image "$IMAGE" \
  --region "$REGION" \
  --allow-unauthenticated \
  --min-instances 1 \
  --max-instances 1 \
  --no-cpu-throttling \
  --memory 2Gi \
  --timeout 3600 \
  --set-env-vars "AWA_SITE_URL=<site>,SUPABASE_URL=https://<project-ref>.supabase.co" \
  --set-secrets "SUPABASE_SECRET_KEY=awa-supabase-secret-key:latest,ANTHROPIC_API_KEY=awa-anthropic-api-key:latest,STRIPE_SECRET_KEY=awa-stripe-secret-key:latest,STRIPE_WEBHOOK_SECRET=awa-stripe-webhook-secret:latest,AWA_CRON_SECRET=awa-cron-secret:latest"
```

Why these flags:

- `--allow-unauthenticated`: the site and Stripe call the API from the internet; the API authenticates every request
  itself (a Supabase access token, Stripe's signature, or the cron secret).
- `--min-instances 1` and `--no-cpu-throttling`: an agent's turn keeps running after the request that started it has
  answered, and the event stream is a long-lived connection. A throttled or scaled-to-zero instance would stall both.
- `--timeout 3600`: the longest a single request, and so an event-stream connection, may stay open. The site
  reconnects with `Last-Event-ID` and loses nothing.
- `--memory 2Gi`: each turn of the Agent SDK runs its own child process.

For real money (step 5), add `AWA_CHAIN` (and `AWA_USDC_VAULT`, `AWA_REVENUE_ADDRESS`, `AWA_API_URL`) to
`--set-env-vars` and the step-5 secrets to `--set-secrets`, for example
`CDP_API_KEY_ID=awa-cdp-api-key-id:latest,CDP_API_KEY_SECRET=awa-cdp-api-key-secret:latest,CDP_WALLET_SECRET=awa-cdp-wallet-secret:latest,BASE_RPC_URL=awa-base-rpc-url:latest`
and the two NOWPayments secrets; grant the runtime account `secretAccessor` on each, as above.

The deploy prints the service's address: that is `<api>`. Check it with `curl <api>/v1/health`, which reports which
integrations are on (`runtime`, `store`, `billing`, `custody`, `deposits`, `chain`).

### Configuration

| Variable | Value |
| --- | --- |
| `AWA_SITE_URL` | The site's address, for CORS and Stripe's return addresses; several comma-separated, the first canonical |
| `SUPABASE_URL` | The Supabase project's URL |
| `SUPABASE_SECRET_KEY` | Its secret key (secret) |
| `ANTHROPIC_API_KEY` | The Anthropic API key the agent runs on (secret); without it the agent is the scripted runtime |
| `ANTHROPIC_BASE_URL` | A gateway in front of the Anthropic API, where there is one |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe's keys (secrets); without them checkout is off |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET` | Coinbase Developer Platform's keys (secrets); all three turn custody, and so real money, on |
| `AWA_CHAIN` | `base-sepolia` (the testnet) unless set to `base` |
| `BASE_RPC_URL` | The Base JSON-RPC endpoint for `AWA_CHAIN` (secret, since it usually carries a key); the public endpoint unless set |
| `CDP_PAYMASTER_URL` | The paymaster that pays gas on mainnet (secret if it carries a key) |
| `AWA_USDC_VAULT` | The ERC-4626 USDC vault of the savings venue; without it the venue is unavailable |
| `AWA_REVENUE_ADDRESS` | Where plan payments from the balance are sent, as USDC |
| `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET` | NOWPayments' keys (secrets); deposits in other coins, mainnet only |
| `NOWPAYMENTS_PAYOUT_CURRENCY` | NOWPayments' ticker for USDC on Base, `usdcbase` unless set |
| `AWA_API_URL` | `<api>`, so each payment names `<api>/v1/crypto/webhook` as its notification address |
| `DISABLE_CDP_USAGE_TRACKING`, `DISABLE_CDP_ERROR_REPORTING` | `true` to stop the CDP SDK reporting usage and errors to Coinbase |
| `AWA_CRON_SECRET` | The secret Cloud Scheduler sends (secret); without it the cron route is off |
| `AWA_MODEL` | The principal agent's model, `claude-opus-5-5` unless set |
| `AWA_SUBAGENT_MODEL` | The specialists' model where a specialist's definition names none, `sonnet` unless set |
| `AWA_FALLBACK_MODEL` | A model to use when the principal's is unavailable |
| `AWA_EFFORT` | `low`, `medium`, `high`, `xhigh`, or `max`; `high` unless set |
| `AWA_MAX_TURNS` | The most model round trips one turn may take, `40` unless set |
| `AWA_TURN_BUDGET_CENTS` | The most one turn may spend, in cents, `100` unless set; the user's remaining compute budget also bounds it |
| `AWA_SCHEDULER` | `false` to turn off the in-process timer and rely on Cloud Scheduler alone; on unless set |
| `AWA_TICK_MINUTES` | How often each user's paper market advances, `5` unless set |
| `AWA_DATA_DIR` | Without Supabase, a directory the in-memory store mirrors to as JSON, so a restart keeps the records; development only |
| `LOG_LEVEL` | `info` unless set |

Cloud Run sets `PORT`. [`control/.env.example`](../control/.env.example) lists every variable.

### Cloud Scheduler

Cloud Scheduler calls the control plane once a minute. Each call runs the scheduler's minute
([`control/src/scheduler.ts`](../control/src/scheduler.ts)): every user's paper market advances when its tick is due,
and every agent wakes when its plan's cadence (Starter daily, Pro hourly, Max every fifteen minutes) or a task it
scheduled for itself comes due. Each job is claimed in the database in the same step that checks it, so several
instances, or the in-process timer and Cloud Scheduler together, never run one job twice. The in-process timer
(`AWA_SCHEDULER`, on unless set) does the same on an always-on instance; Cloud Scheduler keeps the agents working if
the instance restarts or the service scales out.

```bash
CRON_SECRET="$(gcloud secrets versions access latest --secret=awa-cron-secret)"
gcloud scheduler jobs create http awa-cron \
  --location "$REGION" \
  --schedule "* * * * *" \
  --http-method POST \
  --uri "<api>/v1/internal/cron" \
  --headers "x-cron-secret=$CRON_SECRET" \
  --attempt-deadline 300s
```

The `x-cron-secret` header (or `Authorization: Bearer <secret>`) must carry exactly the value of `AWA_CRON_SECRET`;
a request without it is refused, and with no `AWA_CRON_SECRET` set the route does not exist. To rotate the secret, add
a new version, redeploy the service, and update the job with `gcloud scheduler jobs update http awa-cron
--update-headers "x-cron-secret=..."`.

### Alternative: Modal

[`control/modal_app.py`](../control/modal_app.py) runs the same image on Modal as one always-on container, with the
scheduler inside it, so it needs no Cloud Scheduler job. Create the Modal Secret `awa` (in the Modal dashboard, or with
`modal secret create`) holding the variables of [Configuration](#configuration); it must have `SUPABASE_URL`,
`SUPABASE_SECRET_KEY`, and `AWA_SITE_URL`. Then, from the repository root:

```bash
modal deploy control/modal_app.py
```

The deploy prints the service's address, `https://<workspace>--awa-control-control.modal.run`, which is `<api>` in
the steps below. The server refuses to start in production without Supabase, so a missing key shows in the container's
logs rather than as one workspace shared by every visitor.

## 3. The site on Netlify

1. In Netlify, **Add new site**, **Import an existing project**, and pick this repository (or open
   <https://app.netlify.com/start/deploy?repository=https://github.com/larvuz2/Awa>, which does the same in one step).
   The build settings come
   from [`netlify.toml`](../netlify.toml): it builds from the repository root with npm 11 (`npx -y npm@11 ci && npm
   run build --workspace web`) and publishes `web/dist`. Leave the dashboard's build fields empty.
2. Under **Site configuration**, **Environment variables**, set:

   | Variable | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | The Supabase project's URL |
   | `VITE_SUPABASE_PUBLISHABLE_KEY` | Its publishable key (`sb_publishable_...`) |
   | `VITE_AWA_API_URL` | `<api>` |

   These are read at build time, so trigger a new deploy after changing one. Without them the site builds and runs its
   in-browser demo.
3. Under **Domain management**, add your custom domain and follow Netlify's DNS instructions; Netlify provisions the
   certificate. Then make sure the domain is `<site>` everywhere: Supabase's Site URL and redirect URL (step 1) and the
   control plane's `AWA_SITE_URL` (step 2).

The site has two pages: `/` (the landing page) and `/app/` (the app). Netlify serves the app's page for every path
under `/app/`, so client routes such as `/app/billing` load directly. `netlify.toml` also sets the security headers;
its Content-Security-Policy allows connections to any HTTPS origin (the API and Supabase) and frames from Stripe
Checkout only.

## 4. Stripe

1. In the [Stripe dashboard](https://dashboard.stripe.com), copy the secret key (**Developers**, **API keys**) into the
   `awa-stripe-secret-key` secret. Use test-mode keys (`sk_test_...`) until everything works.
2. Under **Developers**, **Webhooks**, add an endpoint at `<api>/v1/stripe/webhook` listening for:
   - `checkout.session.completed`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid`

   and also `customer.subscription.created`.

   Copy its signing secret (`whsec_...`) into `awa-stripe-webhook-secret`, and redeploy the control plane so it reads
   both. Every webhook is verified against that secret; an event with a bad signature is refused.
3. Under **Settings**, **Billing**, **Customer portal**, turn the portal on and choose what customers may do (update
   payment methods, cancel, switch plans). The app's billing page opens it through `POST /v1/billing/portal`.
4. Prices need no setup. The plans and their prices are defined in [`catalog.json`](../catalog.json); the control plane
   creates each paid plan's product and monthly price in Stripe from it, under the lookup key `awa_<plan>_monthly`
   (`awa_pro_monthly`, `awa_max_monthly`), and finds them by that key. To change a price, change `catalog.json` and
   deploy. Never put a Stripe price id in code or configuration.

Stripe bills plan subscriptions only. It never funds a treasury: money for the agent comes in through step 5.

To test webhooks against a local control plane, use the Stripe CLI:

```bash
stripe listen --forward-to localhost:8787/v1/stripe/webhook
```

and put the signing secret it prints in `STRIPE_WEBHOOK_SECRET`.

## 5. Real money: USDC on Base

Real money in AWA is USDC on Base. Each user's agent has its own on-chain account, a Coinbase Developer Platform (CDP)
smart account the control plane opens on the user's first visit to their wallet. Deposits settle there as USDC; the
agent moves capital only through the platform's venues (an ERC-4626 USDC savings vault, swaps into ETH and Bitcoin);
withdrawals go out as USDC to an address the user gives. The keys below stay in the control plane: the agent's
process never receives them, and no tool of the agent reaches a deposit or a withdrawal.

Do everything on **Base Sepolia** (the testnet, `AWA_CHAIN` unset) first, and switch to `base` only once a deposit, a
vault entry, and a withdrawal have worked there.

### Coinbase Developer Platform

1. Create a project at [portal.cdp.coinbase.com](https://portal.cdp.coinbase.com).
2. Under **API Keys**, create a **Secret API key**. Its id and secret are `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET`.
3. Under **Server Wallet** (Wallet API v2), generate the **wallet secret**: `CDP_WALLET_SECRET`. It authorizes every
   account and signing request; it is shown once, so store it in Secret Manager at once.
4. Gas. On Base Sepolia CDP sponsors every smart-account operation, so nothing is needed. On Base mainnet, open
   **Paymaster**, enable it for Base, allowlist the contracts the accounts call (USDC, the vault in `AWA_USDC_VAULT`,
   and CDP's swap contracts), set a spending limit, and copy its endpoint into `CDP_PAYMASTER_URL` (or configure the
   paymaster in the Portal, which then applies without the variable). Without one, each account pays its own gas in
   ETH.
5. Set `DISABLE_CDP_USAGE_TRACKING=true` and `DISABLE_CDP_ERROR_REPORTING=true` unless you want the SDK to report to
   Coinbase.

Accounts are named from a hash of the user's id (`awa-…`), so opening one is idempotent across restarts and
instances, and CDP never sees the id itself. On Base Sepolia, fund a test wallet with test USDC from
[Circle's faucet](https://faucet.circle.com) (the address is on the app's wallet page, or `GET <api>/v1/wallet`).

### A Base RPC endpoint

The control plane reads the chain itself (deposits arriving, vault positions, the transfers of each transaction), so
it needs a JSON-RPC endpoint for the chain: Coinbase's own (CDP Portal, **Node**), Alchemy, QuickNode, or any other.
Put its URL in `BASE_RPC_URL` (a secret: the URL usually carries a key). Without it the chain's public endpoint is
used, which is rate-limited and only for development. Use a Sepolia endpoint on the testnet and a mainnet one on
`base`.

### The savings vault

`AWA_USDC_VAULT` is the ERC-4626 vault the `usdc-yield` venue lends USDC in on `AWA_CHAIN`: a Morpho vault or an
Aave-based ERC-4626 wrapper whose asset is USDC. There is no default: choose one, check its asset, curator, and
liquidity, and set its address. The control plane checks the vault's `asset()` is USDC before using it; without one,
the venue reports itself unavailable and decisions for it are blocked. The swap venues run on mainnet only (CDP's swap
API does not serve Base Sepolia).

### NOWPayments (mainnet)

NOWPayments takes deposits in BTC, ETH, SOL, USDT, and USDC on other chains and pays each one out to the user's own
wallet as USDC on Base. It pays out on mainnet only, so invoices are offered only with `AWA_CHAIN=base`; on the
testnet, deposits are direct USDC transfers.

1. Create an account at [nowpayments.io](https://nowpayments.io) and, under **Store Settings**, create an API key
   (`NOWPAYMENTS_API_KEY`).
2. Under **Payment Settings**, generate the **IPN secret key** (`NOWPAYMENTS_IPN_SECRET`) and set the IPN callback URL
   to `<api>/v1/crypto/webhook`. Set `AWA_API_URL=<api>` as well, so each payment names that address itself.
3. Under **Payout wallets**, add a USDC on Base payout wallet (any of yours): the account needs one, but each payment
   overrides it with the user's own wallet (`payout_address`), so deposits never pass through it.
4. Check the payout coin's ticker with `curl -H "x-api-key: $KEY" https://api.nowpayments.io/v1/currencies` and set
   `NOWPAYMENTS_PAYOUT_CURRENCY` if it is not `usdcbase`.

Every notification is checked against the IPN secret (HMAC-SHA512 of the sorted body) and refused with 401 when it
does not match. Even a verified one only names the payment: its state is read back from NOWPayments, and the amount
credited is the USDC its payout transaction actually delivered to the wallet, read from the chain, once.

### Revenue

Plans can be paid from the balance (`POST /v1/billing/pay-from-balance`). Set `AWA_REVENUE_ADDRESS` to the address
those payments are sent to as USDC; without it the ledger records the fee and the USDC stays in the user's account.

## Checklist

- [ ] Supabase: migrations run, email magic link and Google on, Site URL `<site>`, redirect `<site>/app/`.
- [ ] Cloud Run: secrets in Secret Manager, deployed with `--min-instances 1` and `--no-cpu-throttling`,
      `<api>/v1/health` reports `supabase`, `claude-agent-sdk`, and `stripe`.
- [ ] Cloud Scheduler: `awa-cron` posts to `<api>/v1/internal/cron` every minute with `x-cron-secret`.
- [ ] Netlify: the three `VITE_` variables set, custom domain on, the site rebuilt.
- [ ] Stripe: webhook at `<api>/v1/stripe/webhook` with the five events, customer portal on.
- [ ] Real money, on Base Sepolia first: CDP keys and wallet secret in Secret Manager, `BASE_RPC_URL` set,
      `<api>/v1/health` reports `custody: cdp`; a test deposit, a vault entry, and a withdrawal done on the testnet.
- [ ] Mainnet: `AWA_CHAIN=base`, a mainnet RPC endpoint, `CDP_PAYMASTER_URL`, `AWA_USDC_VAULT`, and NOWPayments with
      its IPN at `<api>/v1/crypto/webhook`; health reports `deposits: nowpayments`.
