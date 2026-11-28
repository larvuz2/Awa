-- This Source Code Form is subject to the terms of the Mozilla Public
-- License, v. 2.0. If a copy of the MPL was not distributed with this
-- file, You can obtain one at https://mozilla.org/MPL/2.0/.

-- AWA's database: one user's workspace, normalized.
--
-- The control plane is the only writer. It connects with the service role, which bypasses row-level
-- security, and keeps two things per user:
--
-- * `workspaces.snapshot`, the whole WorkspaceSnapshot as of `last_seq`, which is what a load reads
--   back in one row; and
-- * `events`, every event of the user's stream by `seq`, which a reconnecting client replays from
--   (`Last-Event-ID`).
--
-- The other tables are the same records, normalized, so that they can be queried, audited, and
-- read by the user directly through Supabase with their own token. Row-level security is on for
-- every table: a signed-in user may select their own rows and nothing else, and no role but the
-- service role may insert, update, or delete. The ledger is stricter still: a trigger refuses every
-- update and delete, the service role's included, so the money log can only grow.
--
-- Money is `bigint` cents throughout. Ids the engine mints (`led_…`, `dec_…`) are text, unique per
-- user, so every per-user table keys on (user_id, id).

-- Users ---------------------------------------------------------------------------------------

-- The account as the interface shows it; one row per Supabase auth user.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  name text not null default '',
  plan_id text not null default 'free' check (plan_id in ('free', 'pro', 'max')),
  created_at timestamptz not null default now()
);

-- The snapshot cache: the whole workspace as of the last event written, and the agent's session.
create table public.workspaces (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  snapshot jsonb not null,
  last_seq bigint not null default 0,
  -- The Claude Agent SDK session the principal agent resumes on its next turn, and the cumulative
  -- cost that session's results report, so a turn's own cost is the difference.
  agent_session_id text,
  agent_session_cost_usd numeric(12, 6) not null default 0,
  updated_at timestamptz not null default now()
);

-- The event stream, in `seq` order per user.
create table public.events (
  user_id uuid not null references public.profiles (id) on delete cascade,
  seq bigint not null,
  type text not null,
  body jsonb not null,
  at timestamptz not null,
  primary key (user_id, seq)
);

-- The money log -------------------------------------------------------------------------------

-- One immutable line per movement. `allocation` and `release` move cash between available and
-- deployed; every other kind changes the total by `amount_cents`.
create table public.ledger_entries (
  -- `restrict`: an account with a money log is not deleted out from under it.
  user_id uuid not null references public.profiles (id) on delete restrict,
  id text not null,
  at timestamptz not null,
  kind text not null check (kind in ('deposit', 'withdrawal', 'income', 'loss', 'expense', 'compute', 'allocation', 'release')),
  amount_cents bigint not null,
  description text not null,
  strategy_id text,
  decision_id text,
  run_id text,
  verified boolean not null,
  -- Which treasury the entry belongs to; a live treasury folds only its live entries.
  mode text not null default 'paper' check (mode in ('paper', 'live')),
  inserted_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index ledger_entries_user_at on public.ledger_entries (user_id, at desc);

-- Refuses any change to a ledger entry once written. A correction is a new entry.
create function public.awa_refuse_ledger_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'the ledger is append-only: % on ledger_entries is not allowed', tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger ledger_entries_immutable
  before update or delete on public.ledger_entries
  for each row execute function public.awa_refuse_ledger_change();

create trigger ledger_entries_no_truncate
  before truncate on public.ledger_entries
  for each statement execute function public.awa_refuse_ledger_change();

-- The agent's work ----------------------------------------------------------------------------

-- A choice the agent made or wants to make, with the risk engine's checks.
create table public.decisions (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  at timestamptz not null,
  kind text not null,
  title text not null,
  rationale text not null,
  status text not null check (status in ('proposed', 'awaiting_approval', 'approved', 'rejected', 'executed', 'blocked')),
  strategy_id text,
  amount_cents bigint,
  expected_return_cents bigint,
  max_loss_cents bigint,
  confidence double precision not null,
  checks jsonb not null default '[]',
  requires_approval boolean not null,
  resolved_at timestamptz,
  primary key (user_id, id)
);
create index decisions_user_status on public.decisions (user_id, status);

-- An economic activity the agent found, tests, and runs.
create table public.strategies (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  name text not null,
  category text not null,
  status text not null,
  hypothesis text not null,
  allocated_cents bigint not null,
  expected_return_cents bigint not null,
  max_loss_cents bigint not null,
  probability_of_success double precision not null,
  realized_revenue_cents bigint not null,
  realized_expenses_cents bigint not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (user_id, id)
);

-- An outside service and whether the user connected it.
create table public.connectors (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  name text not null,
  category text not null,
  status text not null check (status in ('connected', 'available', 'soon')),
  scopes text[] not null default '{}',
  connected_at timestamptz,
  primary key (user_id, id)
);

-- Evidence the agent kept. A screenshot's `url` points into the private `library` bucket below.
create table public.library_items (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  at timestamptz not null,
  kind text not null check (kind in ('screenshot', 'report', 'chart', 'document')),
  title text not null,
  caption text not null,
  url text not null,
  tags text[] not null default '{}',
  run_id text,
  decision_id text,
  primary key (user_id, id)
);

-- A specialist the principal spawned for one task.
create table public.subagents (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  name text not null,
  role text not null,
  task text not null,
  status text not null check (status in ('spawning', 'working', 'done', 'failed')),
  activity text not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  cost_cents bigint not null default 0,
  result text,
  primary key (user_id, id)
);

-- A turn of the conversation, written once it is done (the snapshot carries it while it streams).
create table public.messages (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  at timestamptz not null,
  role text not null check (role in ('user', 'agent')),
  text text not null,
  tools jsonb not null default '[]',
  subagent_ids text[] not null default '{}',
  decision_ids text[] not null default '{}',
  done boolean not null,
  primary key (user_id, id)
);
create index messages_user_at on public.messages (user_id, at);

-- The user's limits.
create table public.policies (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  protected_fraction double precision not null check (protected_fraction between 0 and 1),
  max_strategy_fraction double precision not null check (max_strategy_fraction between 0 and 1),
  auto_approve_limit_cents bigint not null check (auto_approve_limit_cents >= 0),
  daily_loss_limit_cents bigint not null check (daily_loss_limit_cents >= 0),
  monthly_compute_budget_cents bigint not null check (monthly_compute_budget_cents >= 0),
  blocked_categories text[] not null default '{}',
  -- YOLO mode: moves that pass every risk check run without the user. Only the user turns it on.
  autopilot boolean not null default false,
  -- YOLO mode's stop loss: the share of the peak the result may fall before everything is sold.
  stop_loss_fraction double precision not null default 0.15 check (stop_loss_fraction between 0.01 and 0.9),
  updated_at timestamptz not null default now()
);

-- Billing -------------------------------------------------------------------------------------

-- The user's plan, as Stripe last reported it.
create table public.subscriptions (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  plan_id text not null check (plan_id in ('free', 'pro', 'max')),
  status text not null check (status in ('active', 'trialing', 'past_due', 'canceled', 'none')),
  renews_at timestamptz,
  compute_used_cents bigint not null default 0,
  compute_budget_cents bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- A paid invoice or deposit. Its id is Stripe's (an invoice or a Checkout Session), which is also
-- what makes a webhook delivered twice record the money once.
create table public.invoices (
  user_id uuid not null references public.profiles (id) on delete cascade,
  id text not null,
  at timestamptz not null,
  description text not null,
  amount_cents bigint not null,
  status text not null check (status in ('paid', 'open', 'void', 'refunded')),
  url text,
  primary key (user_id, id)
);

-- The Stripe customer of each user.
create table public.stripe_customers (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  customer_id text not null unique,
  created_at timestamptz not null default now()
);

-- The agent's clock and costs -----------------------------------------------------------------

-- When each recurring job last ran for a user, which is how several control-plane instances agree
-- on who runs it (`awa_claim_task`).
create table public.scheduled_tasks (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('tick', 'wake')),
  last_run_at timestamptz,
  primary key (user_id, kind)
);

-- What each run of the agent cost, for the return-on-compute view and auditing.
create table public.compute_usage (
  user_id uuid not null references public.profiles (id) on delete cascade,
  run_id text not null,
  at timestamptz not null,
  cost_cents bigint not null check (cost_cents >= 0),
  summary text not null default '',
  primary key (user_id, run_id)
);

-- The Agent SDK's session transcripts, mirrored through its SessionStore so that any instance can
-- resume a user's session. Service role only: no policy below lets a user read them.
create table public.agent_transcripts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  session_id text not null,
  subpath text not null default '',
  idx bigint generated always as identity,
  uuid text,
  entry jsonb not null,
  primary key (user_id, session_id, subpath, idx)
);
-- Entries the SDK retries carry the same uuid; entries without one (titles, tags) are always new,
-- since nulls never collide in a unique index.
create unique index agent_transcripts_uuid on public.agent_transcripts (user_id, session_id, subpath, uuid);

-- Claims a recurring job for a user when it is due: sets `last_run_at` to now and returns true when
-- the job last ran more than `p_interval_seconds` ago (or never), else returns false. One statement,
-- so two instances asking at once cannot both win.
create function public.awa_claim_task(p_user uuid, p_kind text, p_interval_seconds integer)
returns boolean
language plpgsql set search_path = public as $$
declare
  claimed integer;
begin
  insert into public.scheduled_tasks (user_id, kind, last_run_at)
  values (p_user, p_kind, now())
  on conflict (user_id, kind) do update
    set last_run_at = excluded.last_run_at
    where public.scheduled_tasks.last_run_at is null
       or public.scheduled_tasks.last_run_at <= now() - make_interval(secs => p_interval_seconds);
  get diagnostics claimed = row_count;
  return claimed > 0;
end;
$$;
revoke all on function public.awa_claim_task(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.awa_claim_task(uuid, text, integer) to service_role;

-- Row-level security --------------------------------------------------------------------------

-- Every table: on, readable by its owner, writable by nobody but the service role.
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'workspaces', 'events', 'ledger_entries', 'decisions', 'strategies', 'connectors',
    'library_items', 'subagents', 'messages', 'policies', 'subscriptions', 'invoices',
    'stripe_customers', 'scheduled_tasks', 'compute_usage', 'agent_transcripts'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end;
$$;

create policy "own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));

do $$
declare
  t text;
begin
  foreach t in array array[
    'workspaces', 'events', 'ledger_entries', 'decisions', 'strategies', 'connectors',
    'library_items', 'subagents', 'messages', 'policies', 'subscriptions', 'invoices',
    'stripe_customers', 'scheduled_tasks', 'compute_usage'
  ] loop
    execute format(
      'create policy "own rows" on public.%I for select to authenticated using (user_id = (select auth.uid()))',
      t
    );
  end loop;
end;
$$;

-- Storage -------------------------------------------------------------------------------------

-- Screenshots and reports the agent keeps, at `library/<user id>/<item id>.<ext>`. Private: the
-- owner reads their own folder (signed URLs or their own token); only the service role writes.
insert into storage.buckets (id, name, public)
values ('library', 'library', false)
on conflict (id) do nothing;

create policy "owner reads own library" on storage.objects for select to authenticated
  using (bucket_id = 'library' and (storage.foldername(name))[1] = (select auth.uid())::text);
