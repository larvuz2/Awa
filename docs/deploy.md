# Deploying AWA

A deployment has four parts: a Supabase project (accounts and the database), the control plane on Google Cloud Run,
the site on Netlify, and Stripe for billing. Set them up in this order: the control plane needs the Supabase project,
the site needs the control plane's address, and Stripe needs both.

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

The deploy prints the service's address: that is `<api>`. Check it with `curl <api>/v1/health`, which reports which
integrations are on (`runtime`, `store`, `billing`).

### Configuration

| Variable | Value |
| --- | --- |
| `AWA_SITE_URL` | The site's address, for CORS and Stripe's return addresses; several comma-separated, the first canonical |
| `SUPABASE_URL` | The Supabase project's URL |
| `SUPABASE_SECRET_KEY` | Its secret key (secret) |
| `ANTHROPIC_API_KEY` | The Anthropic API key the agent runs on (secret); without it the agent is the scripted runtime |
| `ANTHROPIC_BASE_URL` | A gateway in front of the Anthropic API, where there is one |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe's keys (secrets); without them checkout is off |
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

   and also `checkout.session.async_payment_succeeded`, which is how a payment method that settles later (a bank
   debit) completes a deposit, and `customer.subscription.created`. The control plane handles both; without the first,
   a delayed payment is never credited.

   Copy its signing secret (`whsec_...`) into `awa-stripe-webhook-secret`, and redeploy the control plane so it reads
   both. Every webhook is verified against that secret; an event with a bad signature is refused.
3. Under **Settings**, **Billing**, **Customer portal**, turn the portal on and choose what customers may do (update
   payment methods, cancel, switch plans). The app's billing page opens it through `POST /v1/billing/portal`.
4. Prices need no setup. The plans and their prices are defined in [`catalog.json`](../catalog.json); the control plane
   creates each paid plan's product and monthly price in Stripe from it, under the lookup key `awa_<plan>_monthly`
   (`awa_pro_monthly`, `awa_max_monthly`), and finds them by that key. To change a price, change `catalog.json` and
   deploy. Never put a Stripe price id in code or configuration.

Payment methods: everything enabled in Stripe's Payment methods settings appears in checkout automatically (cards,
wallets, Link, bank debits, and digital-dollar/stablecoin payments where Stripe supports them) — no code change needed.

To test webhooks against a local control plane, use the Stripe CLI:

```bash
stripe listen --forward-to localhost:8787/v1/stripe/webhook
```

and put the signing secret it prints in `STRIPE_WEBHOOK_SECRET`.

## Checklist

- [ ] Supabase: migrations run, email magic link and Google on, Site URL `<site>`, redirect `<site>/app/`.
- [ ] Cloud Run: secrets in Secret Manager, deployed with `--min-instances 1` and `--no-cpu-throttling`,
      `<api>/v1/health` reports `supabase`, `claude-agent-sdk`, and `stripe`.
- [ ] Cloud Scheduler: `awa-cron` posts to `<api>/v1/internal/cron` every minute with `x-cron-secret`.
- [ ] Netlify: the three `VITE_` variables set, custom domain on, the site rebuilt.
- [ ] Stripe: webhook at `<api>/v1/stripe/webhook` with the six events, customer portal on.
