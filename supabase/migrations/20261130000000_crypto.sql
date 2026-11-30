-- This Source Code Form is subject to the terms of the Mozilla Public
-- License, v. 2.0. If a copy of the MPL was not distributed with this
-- file, You can obtain one at https://mozilla.org/MPL/2.0/.

-- The crypto rails: each agent's on-chain account, money coming in, and money going out.
--
-- Real money in AWA is USDC on Base, held in the user's own account (`wallets`), opened by the
-- control plane's custody provider. Deposits in any accepted coin settle there as USDC
-- (`deposits`); withdrawals go out as USDC to an address the user gives (`withdrawals`). The
-- ledger records each confirmed movement with its transaction (`ledger_entries.tx`) and the
-- service's own charges as `fee`, and a live strategy names the venue its capital is in
-- (`strategies.venue`). Live moves pass through `executing` while the chain fills them
-- (`decisions.status`), and the operation custody accepted for each is journaled
-- (`venue_operations`) so a restart resumes it rather than sending it again.
--
-- Same rules as the schema before it: row-level security on every table, a signed-in user may
-- select their own rows and nothing else, and only the service role writes. Money is `bigint`
-- cents; a transaction is `{ chain, hash, url }` as jsonb. The control plane writes these rows in
-- batches it retries until they land, so the columns check only what the engine's types already
-- guarantee: a check the engine could disagree with would hold a user's writes back forever.

-- The money log and the agent's work, extended -----------------------------------------------

alter table public.ledger_entries add column tx jsonb;

-- `fee`: what the service charges (a plan's month paid from the balance), which is not a result
-- of the agent's work and so counts in no profit or loss.
alter table public.ledger_entries drop constraint ledger_entries_kind_check;
alter table public.ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('deposit', 'withdrawal', 'income', 'loss', 'expense', 'fee', 'compute', 'allocation', 'release'));

alter table public.strategies add column venue text;
-- For a paper strategy on a yield venue: through when its interest is written, so fractions of a
-- cent carry to the next tick.
alter table public.strategies add column accrued_through timestamptz;

alter table public.decisions drop constraint decisions_status_check;
alter table public.decisions add constraint decisions_status_check
  check (status in ('proposed', 'awaiting_approval', 'approved', 'rejected', 'executing', 'executed', 'blocked'));

-- Wallets -------------------------------------------------------------------------------------

-- The agent's on-chain account, one per user. The address receives USDC (and ETH) on `chain`
-- directly; `custody` names who keeps its keys.
create table public.wallets (
  user_id uuid primary key references public.profiles (id) on delete restrict,
  chain text not null check (chain in ('base', 'base-sepolia')),
  address text not null unique check (address ~ '^0x[0-9a-fA-F]{40}$'),
  custody text not null,
  created_at timestamptz not null
);

-- Money in and out ----------------------------------------------------------------------------

-- A deposit, from the address or invoice it was sent to until it is credited. `ref` is the
-- provider's payment until the credit, then the on-chain transfer credited (`<chain>:<hash>:<log>`),
-- which is what the engine credits once.
create table public.deposits (
  user_id uuid not null references public.profiles (id) on delete restrict,
  id text not null,
  at timestamptz not null,
  asset text not null,
  method text not null check (method in ('direct', 'invoice')),
  status text not null check (status in ('awaiting_payment', 'confirming', 'converting', 'credited', 'expired', 'failed')),
  requested_cents bigint check (requested_cents is null or requested_cents > 0),
  credited_cents bigint check (credited_cents is null or credited_cents >= 0),
  pay_address text,
  -- The amount of `asset` to pay, as the provider quoted it: a decimal string, never a float.
  pay_amount text,
  invoice_url text,
  expires_at timestamptz,
  ref text not null,
  tx jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index deposits_user_at on public.deposits (user_id, at desc);
create index deposits_ref on public.deposits (ref);

-- A withdrawal the user asked for, held until custody reports it sent or failed.
create table public.withdrawals (
  user_id uuid not null references public.profiles (id) on delete restrict,
  id text not null,
  at timestamptz not null,
  amount_cents bigint not null check (amount_cents > 0),
  address text not null check (address ~ '^0x[0-9a-fA-F]{40}$'),
  chain text not null check (chain in ('base', 'base-sepolia')),
  status text not null check (status in ('pending', 'sending', 'sent', 'failed')),
  tx jsonb,
  error text,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index withdrawals_user_at on public.withdrawals (user_id, at desc);
create index withdrawals_in_flight on public.withdrawals (user_id) where status in ('pending', 'sending');

-- How far the deposit watcher has read each chain: the last block it finished. Service role only.
create table public.chain_cursors (
  chain text primary key check (chain in ('base', 'base-sepolia')),
  block bigint not null check (block >= 0),
  updated_at timestamptz not null default now()
);

-- The operations custody accepted, by the idempotency key of the venue call or withdrawal that
-- sent them, written before their confirmation is awaited: what a restart resumes instead of
-- sending anything twice. Service role only.
create table public.venue_operations (
  user_id uuid not null references public.profiles (id) on delete cascade,
  key text not null,
  operation text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- Row-level security --------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['wallets', 'deposits', 'withdrawals', 'chain_cursors', 'venue_operations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
  foreach t in array array['wallets', 'deposits', 'withdrawals'] loop
    execute format(
      'create policy "own rows" on public.%I for select to authenticated using (user_id = (select auth.uid()))',
      t
    );
  end loop;
end;
$$;

-- The cursor and the journal are the service's bookkeeping, not a user's: no one but the service
-- role reads them.
revoke select on public.chain_cursors, public.venue_operations from anon, authenticated;
