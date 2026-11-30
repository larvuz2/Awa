/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Supabase store's requests, against a recording stand-in for PostgREST: what a workspace's
 * events become in the database, that a ledger entry is only ever inserted, and that a load
 * catches a snapshot up with events written after it.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { Engine, ScriptedRuntime, applyEvent, type AwaEvent, type AwaEventBody, type Strategy, type WorkspaceSnapshot } from '@awa/core';
import { MemoryControlStore } from './memory.ts';
import { SupabaseStore } from './supabase.ts';

/** One request the store made. */
interface Request {
  method: string;
  table: string;
  query: URLSearchParams;
  prefer: string;
  body: unknown;
}

/** A PostgREST stand-in: records every request, answers reads from `rows`, and writes with 201. */
function postgrest(rows: Record<string, unknown[]> = {}): { fetch: typeof fetch; requests: Request[] } {
  const requests: Request[] = [];
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const table = url.pathname.replace(/^\/rest\/v1\/(rpc\/)?/, '');
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const text = typeof init?.body === 'string' ? init.body : '';
    requests.push({ method, table, query: url.searchParams, prefer: headers.get('prefer') ?? '', body: text ? JSON.parse(text) : undefined });
    if (method === 'GET') {
      const list = rows[table] ?? [];
      const single = (headers.get('accept') ?? '').includes('vnd.pgrst.object');
      return new Response(JSON.stringify(single ? (list[0] ?? null) : list), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(method === 'POST' && headers.get('prefer')?.includes('return=representation') ? '[]' : null, { status: 201 });
  };
  return { fetch: fake, requests };
}

const quiet = { warn: () => {}, error: () => {} };

/** A strategy record, for the tables test. */
function strategyOf(at: string): Strategy {
  return {
    id: 'str_1',
    name: 'Savings',
    category: 'yield',
    status: 'active',
    hypothesis: 'USDC lent in a vault earns its rate.',
    allocatedCents: 2_000,
    expectedReturnCents: 10,
    maxLossCents: 20,
    probabilityOfSuccess: 0.9,
    realizedRevenueCents: 0,
    realizedExpensesCents: 0,
    createdAt: at,
    updatedAt: at,
  };
}

/** A real workspace and a turn's events, from the engine on a memory store. */
async function recordedTurn(): Promise<{ first: WorkspaceSnapshot; events: AwaEvent[]; last: WorkspaceSnapshot }> {
  const engine = new Engine({ store: await MemoryControlStore.open(), runtime: new ScriptedRuntime({ speed: 0 }), incomeFlashMs: 0 });
  const first = await engine.workspace('00000000-0000-4000-8000-0000000000aa', { name: 'Ada' });
  const events: AwaEvent[] = [];
  await engine.subscribe(first.profile.id, (e) => events.push(e));
  await engine.deposit(first.profile.id, 5_000, 'cs_test_1');
  await engine.sendMessage(first.profile.id, 'Status?');
  await engine.idle(first.profile.id);
  return { first, events, last: engine.snapshot(first.profile.id) };
}

describe('the Supabase store', () => {
  test('writes events, then each record to its table, then the snapshot, and only ever inserts ledger entries', async () => {
    const { first, events } = await recordedTurn();
    const pg = postgrest();
    const store = new SupabaseStore('https://db.example', 'service-role', quiet, pg.fetch);
    await store.create(first);
    let snapshot = first;
    for (const e of events) {
      snapshot = { ...applyEvent(snapshot, e), seq: e.seq };
      await store.persist(first.profile.id, e, snapshot);
    }
    await store.flush();

    const ledgerWrites = pg.requests.filter((r) => r.table === 'ledger_entries');
    expect(ledgerWrites.length).toBeGreaterThan(0);
    expect(ledgerWrites.every((r) => r.method === 'POST' && r.prefer.includes('resolution=ignore-duplicates'))).toBe(true);
    expect(pg.requests.some((r) => r.table === 'ledger_entries' && (r.method === 'PATCH' || r.method === 'DELETE'))).toBe(false);

    const eventRows = pg.requests.filter((r) => r.table === 'events').flatMap((r) => (Array.isArray(r.body) ? r.body : []));
    expect(eventRows.map((row: { seq: number }) => row.seq)).toEqual(events.map((e) => e.seq));

    const deposit = ledgerWrites.flatMap((r) => (Array.isArray(r.body) ? r.body : [])).find((row: { id: string }) => row.id === 'dep_cs_test_1');
    expect(deposit).toMatchObject({ kind: 'deposit', amount_cents: 5_000, verified: true, user_id: first.profile.id });

    const lastWorkspace = pg.requests.filter((r) => r.table === 'workspaces').at(-1);
    expect(lastWorkspace?.body).toMatchObject({ last_seq: events.at(-1)?.seq });
    expect(pg.requests.some((r) => r.table === 'compute_usage')).toBe(true);
    expect(pg.requests.some((r) => r.table === 'messages')).toBe(true);
  });

  test('a load folds in events written after the stored snapshot', async () => {
    const { first, events, last } = await recordedTurn();
    const pg = postgrest({
      workspaces: [{ snapshot: first }],
      events: events.map((e) => ({ body: e })),
    });
    const store = new SupabaseStore('https://db.example', 'service-role', quiet, pg.fetch);
    const loaded = await store.load(first.profile.id);
    expect(loaded?.seq).toBe(events.at(-1)?.seq);
    expect(loaded?.treasury).toEqual(last.treasury);
    expect(loaded?.ledger.some((e) => e.id === 'dep_cs_test_1')).toBe(true);
    expect(loaded?.messages.some((m) => m.text === 'Status?')).toBe(true);
  });

  test('the wallet, deposits, withdrawals, a ledger entry’s transaction, and a strategy’s venue reach their tables, written before persist resolves', async () => {
    const { first } = await recordedTurn();
    const userId = first.profile.id;
    const pg = postgrest();
    const store = new SupabaseStore('https://db.example', 'service-role', quiet, pg.fetch);
    const at = '2026-11-30T12:00:00.000Z';
    const tx = { chain: 'base-sepolia' as const, hash: `0x${'ab'.repeat(32)}`, url: `https://sepolia.basescan.org/tx/0x${'ab'.repeat(32)}` };
    const bodyList: AwaEventBody[] = [
      { type: 'wallet.updated', wallet: { chain: 'base-sepolia', address: '0x9F663335Cd6Ad02a37B633602E98866CF944124d', custody: 'coinbase-cdp', createdAt: at } },
      { type: 'deposit.updated', deposit: { id: 'dep_1', at, asset: 'USDC', method: 'direct', status: 'credited', creditedCents: 2_500, ref: `base-sepolia:${tx.hash}:0`, tx } },
      { type: 'withdrawal.updated', withdrawal: { id: 'wd_1', at, amountCents: 1_000, address: '0x9F663335Cd6Ad02a37B633602E98866CF944124d', chain: 'base-sepolia', status: 'sent', tx } },
      { type: 'ledger.entry', entry: { id: 'led_1', at, kind: 'deposit', amountCents: 2_500, description: 'Deposit', verified: true, mode: 'live', tx } },
      { type: 'strategy.updated', strategy: { ...strategyOf(at), venue: 'usdc-yield' } },
    ];
    const bodies: AwaEvent[] = bodyList.map((e, i) => ({ ...e, seq: 100 + i, at }));
    let snapshot = first;
    for (const e of bodies) {
      snapshot = { ...applyEvent(snapshot, e), seq: e.seq };
      await store.persist(userId, e, snapshot);
      expect(pg.requests.some((r) => r.table === 'events' && Array.isArray(r.body) && r.body.some((row: { seq: number }) => row.seq === e.seq))).toBe(true);
    }
    const rowOf = (table: string): unknown => pg.requests.filter((r) => r.table === table).flatMap((r) => (Array.isArray(r.body) ? r.body : [r.body]))[0];
    expect(rowOf('wallets')).toMatchObject({ user_id: userId, chain: 'base-sepolia', custody: 'coinbase-cdp' });
    expect(rowOf('deposits')).toMatchObject({ id: 'dep_1', status: 'credited', credited_cents: 2_500, tx });
    expect(rowOf('withdrawals')).toMatchObject({ id: 'wd_1', status: 'sent', amount_cents: 1_000, tx });
    expect(rowOf('ledger_entries')).toMatchObject({ id: 'led_1', mode: 'live', tx });
    expect(rowOf('strategies')).toMatchObject({ venue: 'usdc-yield' });
    expect(pg.requests.find((r) => r.table === 'wallets')?.query.get('on_conflict')).toBe('user_id');
  });

  test('the deposit watcher’s cursor is kept per chain', async () => {
    const pg = postgrest({ chain_cursors: [{ block: '12345' }] });
    const store = new SupabaseStore('https://db.example', 'service-role', quiet, pg.fetch);
    expect(await store.getChainCursor('base')).toBe(12_345);
    await store.setChainCursor('base', 12_400);
    expect(pg.requests.at(-1)).toMatchObject({ method: 'POST', table: 'chain_cursors', body: { chain: 'base', block: 12_400 } });
  });

  test('a recurring job is claimed through the database, so instances agree', async () => {
    const pg = postgrest();
    const store = new SupabaseStore('https://db.example', 'service-role', quiet, pg.fetch);
    await store.claimTask('00000000-0000-4000-8000-0000000000aa', 'wake', 3_600_000);
    expect(pg.requests.at(-1)).toMatchObject({ method: 'POST', table: 'awa_claim_task', body: { p_kind: 'wake', p_interval_seconds: 3_600 } });
  });
});
