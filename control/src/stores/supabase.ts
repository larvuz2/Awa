/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control store on Supabase Postgres (`supabase/migrations/`, in order: the schema, then the
 * crypto rails' tables), through the service-role client.
 *
 * **What a persist writes.** Every event is inserted into `events`; the snapshot it led to replaces
 * `workspaces.snapshot` with its `seq`; and the record the event names is written to its own table:
 * a ledger entry is inserted and never updated (`on conflict do nothing`, so a retried write cannot
 * trip the ledger's immutability trigger), decisions, strategies, connectors, library items,
 * subagents, the policy, the subscription, the wallet, deposits, and withdrawals are upserted, a message is written whole once it is
 * created or done, and a run's cost goes to `compute_usage`. Text deltas and tool rows are carried by
 * the events and the snapshot only; the message row catches up when the message is done.
 *
 * **Batching.** A turn streams a delta event per fragment of text, so writes are gathered per user
 * for a moment and sent as one batch: one insert of every event, one upsert per table, one snapshot.
 * Batches of one user are written strictly one after another, in `seq` order. An event that records
 * money or a decision (`ledger.entry`, `decision.updated`, `strategy.updated`, `run.finished`, and
 * the wallet, deposit, and withdrawal events) is
 * sent at once instead of after the gathering delay, and its `persist` resolves only once it is
 * written; the rest resolve once queued. A batch that fails is put back at the front of the queue
 * and retried, so nothing is dropped while the database is briefly away; every write in a batch is
 * idempotent, so a batch written twice is the same as once. Events are written before the
 * snapshot, so a process that stops between the two leaves the snapshot behind the log, never
 * ahead of it, and a load folds the events it missed back in.
 *
 * **Reads.** A load reads the snapshot cache in one row, plus any events written after it. A resuming client's events come from
 * `events` after the user's pending batch is written, so a reconnect never misses an event this
 * process has not written yet.
 * @module
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { applyEvent, type AwaEvent, type ChainId, type Deposit, type Invoice, type Wallet, type Withdrawal, type WorkspaceSnapshot } from '@awa/core';
import { messageOf } from '../errors.ts';
import { isAwaEvent, isRecord, isSnapshot } from './guards.ts';
import type { AgentSession, ControlStore, TaskKind } from './types.ts';

/** How long a batch gathers events before it is written. */
const BATCH_MS = 250;

/** How long a failed batch waits before it is tried again. */
const RETRY_MS = 2_000;

/** The most events a resuming client is sent from the database; further behind, it reloads. */
const MAX_REPLAY = 2_000;

/** Rows read per request when paging. */
const PAGE = 1_000;

/** Events whose `persist` resolves only once written. */
const DURABLE = new Set<AwaEvent['type']>([
  'ledger.entry',
  'decision.updated',
  'strategy.updated',
  'run.finished',
  'wallet.updated',
  'deposit.updated',
  'withdrawal.updated',
]);

/** What a store logs. */
export interface StoreLog {
  warn(msg: string): void;
  error(msg: string): void;
}

/** One user's events waiting to be written, and who waits for them. */
interface Pending {
  events: AwaEvent[];
  snapshot: WorkspaceSnapshot;
  waiters: { resolve: () => void; reject: (error: unknown) => void }[];
  timer?: NodeJS.Timeout;
}

const invoiceRow = z.object({
  id: z.string(),
  at: z.string(),
  description: z.string(),
  amount_cents: z.coerce.number().int(),
  status: z.enum(['paid', 'open', 'void', 'refunded']),
  url: z.string().nullable(),
});

const sessionRow = z.object({ agent_session_id: z.string().nullable(), agent_session_cost_usd: z.coerce.number() });

/** The store on Supabase. */
export class SupabaseStore implements ControlStore {
  readonly kind = 'supabase' as const;
  private readonly db: SupabaseClient;
  private readonly pending = new Map<string, Pending>();
  private readonly chains = new Map<string, Promise<void>>();

  /**
   * @param url The project's URL.
   * @param secretKey The service-role (secret) key; it bypasses row-level security, so it never
   *   leaves the control plane.
   * @param log Where write failures are reported.
   * @param fetchImpl The HTTP client, which a test replaces.
   */
  constructor(
    url: string,
    secretKey: string,
    private readonly log: StoreLog,
    fetchImpl?: typeof fetch,
  ) {
    this.db = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: fetchImpl ? { fetch: fetchImpl } : undefined,
    });
  }

  // Store

  async load(userId: string): Promise<WorkspaceSnapshot | null> {
    const { data, error } = await this.db.from('workspaces').select('snapshot').eq('user_id', userId).maybeSingle();
    if (error) throw new Error(`load workspace: ${error.message}`);
    const row: unknown = data;
    if (!isRecord(row)) return null;
    if (!isSnapshot(row.snapshot)) throw new Error(`load workspace: the stored snapshot of ${userId} is not a workspace`);
    // A process that stopped between a batch's events and its snapshot left the snapshot behind
    // the log; the log is the record, so the snapshot catches up by folding what it missed.
    let snapshot = row.snapshot;
    const missed = await this.readEvents(userId, snapshot.seq ?? 0);
    for (const e of missed) snapshot = { ...applyEvent(snapshot, e), seq: e.seq };
    return snapshot;
  }

  async create(snapshot: WorkspaceSnapshot): Promise<void> {
    const userId = snapshot.profile.id;
    await this.write('profiles', this.db.from('profiles').upsert(profileRow(snapshot)));
    await this.write(
      'workspaces',
      this.db.from('workspaces').upsert({ user_id: userId, snapshot, last_seq: snapshot.seq ?? 0, updated_at: new Date().toISOString() }),
    );
    await this.write('policies', this.db.from('policies').upsert(policyRow(userId, snapshot)));
    await this.write('subscriptions', this.db.from('subscriptions').upsert(subscriptionRow(userId, snapshot)));
    await this.write('connectors', this.db.from('connectors').upsert(snapshot.connectors.map((c) => connectorRow(userId, c))));
    if (snapshot.ledger.length > 0) {
      await this.write(
        'ledger_entries',
        this.db.from('ledger_entries').upsert(snapshot.ledger.map((e) => ledgerRow(userId, e)), { onConflict: 'user_id,id', ignoreDuplicates: true }),
      );
    }
    await this.write('messages', this.db.from('messages').upsert(snapshot.messages.map((m) => messageRow(userId, m))));
  }

  persist(userId: string, event: AwaEvent, next: WorkspaceSnapshot): Promise<void> {
    let batch = this.pending.get(userId);
    if (!batch) {
      batch = { events: [], snapshot: next, waiters: [] };
      this.pending.set(userId, batch);
    }
    batch.events.push(event);
    batch.snapshot = next;
    if (DURABLE.has(event.type)) {
      const written = new Promise<void>((resolve, reject) => batch.waiters.push({ resolve, reject }));
      this.dispatch(userId);
      return written;
    }
    if (!batch.timer) {
      batch.timer = setTimeout(() => this.dispatch(userId), BATCH_MS);
      batch.timer.unref();
    }
    return Promise.resolve();
  }

  async eventsSince(userId: string, seq: number): Promise<AwaEvent[]> {
    await this.drain(userId);
    return this.readEvents(userId, seq);
  }

  /** The stored events of a user after `seq`, oldest first. */
  private async readEvents(userId: string, seq: number): Promise<AwaEvent[]> {
    const { data, error } = await this.db
      .from('events')
      .select('body')
      .eq('user_id', userId)
      .gt('seq', seq)
      .order('seq', { ascending: true })
      .limit(MAX_REPLAY);
    if (error) throw new Error(`read events: ${error.message}`);
    const rows: unknown = data;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((r: unknown) => (isRecord(r) && isAwaEvent(r.body) ? [r.body] : []));
  }

  // ControlStore

  async listUsers(): Promise<string[]> {
    const users: string[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.db.from('workspaces').select('user_id').order('user_id').range(from, from + PAGE - 1);
      if (error) throw new Error(`list users: ${error.message}`);
      const rows: unknown = data;
      if (!Array.isArray(rows)) break;
      for (const r of rows) if (isRecord(r) && typeof r.user_id === 'string') users.push(r.user_id);
      if (rows.length < PAGE) break;
    }
    return users;
  }

  async getAgentSession(userId: string): Promise<AgentSession | null> {
    const { data, error } = await this.db
      .from('workspaces')
      .select('agent_session_id, agent_session_cost_usd')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(`read agent session: ${error.message}`);
    const row = sessionRow.safeParse(data);
    if (!row.success || !row.data.agent_session_id) return null;
    return { sessionId: row.data.agent_session_id, costUsd: row.data.agent_session_cost_usd };
  }

  async setAgentSession(userId: string, session: AgentSession | null): Promise<void> {
    await this.write(
      'workspaces',
      this.db
        .from('workspaces')
        .update({ agent_session_id: session?.sessionId ?? null, agent_session_cost_usd: session?.costUsd ?? 0 })
        .eq('user_id', userId),
    );
  }

  transcriptsFor(userId: string): SessionStore {
    return new SupabaseTranscripts(this.db, userId);
  }

  async listInvoices(userId: string): Promise<Invoice[]> {
    const { data, error } = await this.db
      .from('invoices')
      .select('id, at, description, amount_cents, status, url')
      .eq('user_id', userId)
      .order('at', { ascending: false })
      .limit(200);
    if (error) throw new Error(`list invoices: ${error.message}`);
    const rows = z.array(invoiceRow).parse(data ?? []);
    return rows.map((r) => ({
      id: r.id,
      at: new Date(r.at).toISOString(),
      description: r.description,
      amountCents: r.amount_cents,
      status: r.status,
      url: r.url ?? undefined,
    }));
  }

  async recordInvoice(userId: string, invoice: Invoice): Promise<boolean> {
    const { data, error } = await this.db
      .from('invoices')
      .upsert(
        {
          user_id: userId,
          id: invoice.id,
          at: invoice.at,
          description: invoice.description,
          amount_cents: invoice.amountCents,
          status: invoice.status,
          url: invoice.url ?? null,
        },
        { onConflict: 'user_id,id', ignoreDuplicates: true },
      )
      .select('id');
    if (error) throw new Error(`record invoice: ${error.message}`);
    const rows: unknown = data;
    return Array.isArray(rows) && rows.length > 0;
  }

  async getStripeCustomer(userId: string): Promise<string | null> {
    const { data, error } = await this.db.from('stripe_customers').select('customer_id').eq('user_id', userId).maybeSingle();
    if (error) throw new Error(`read Stripe customer: ${error.message}`);
    const row: unknown = data;
    return isRecord(row) && typeof row.customer_id === 'string' ? row.customer_id : null;
  }

  async setStripeCustomer(userId: string, customerId: string): Promise<void> {
    await this.write('stripe_customers', this.db.from('stripe_customers').upsert({ user_id: userId, customer_id: customerId }));
  }

  async userForStripeCustomer(customerId: string): Promise<string | null> {
    const { data, error } = await this.db.from('stripe_customers').select('user_id').eq('customer_id', customerId).maybeSingle();
    if (error) throw new Error(`read Stripe customer: ${error.message}`);
    const row: unknown = data;
    return isRecord(row) && typeof row.user_id === 'string' ? row.user_id : null;
  }

  async claimTask(userId: string, kind: TaskKind, intervalMs: number): Promise<boolean> {
    const { data, error } = await this.db.rpc('awa_claim_task', {
      p_user: userId,
      p_kind: kind,
      p_interval_seconds: Math.max(1, Math.floor(intervalMs / 1000)),
    });
    if (error) throw new Error(`claim ${kind}: ${error.message}`);
    const claimed: unknown = data;
    return claimed === true;
  }

  async getChainCursor(chain: ChainId): Promise<number | null> {
    const { data, error } = await this.db.from('chain_cursors').select('block').eq('chain', chain).maybeSingle();
    if (error) throw new Error(`read chain cursor: ${error.message}`);
    const row = z.object({ block: z.coerce.number().int() }).safeParse(data);
    return row.success ? row.data.block : null;
  }

  async setChainCursor(chain: ChainId, block: number): Promise<void> {
    await this.write('chain_cursors', this.db.from('chain_cursors').upsert({ chain, block, updated_at: new Date().toISOString() }));
  }

  async getVenueOperation(userId: string, key: string): Promise<string | null> {
    const { data, error } = await this.db.from('venue_operations').select('operation').eq('user_id', userId).eq('key', key).maybeSingle();
    if (error) throw new Error(`read venue operation: ${error.message}`);
    const row = z.object({ operation: z.string() }).safeParse(data);
    return row.success ? row.data.operation : null;
  }

  async setVenueOperation(userId: string, key: string, operation: string): Promise<void> {
    await this.write('venue_operations', this.db.from('venue_operations').upsert({ user_id: userId, key, operation }, { onConflict: 'user_id,key' }));
  }

  async flush(): Promise<void> {
    await Promise.all([...new Set([...this.pending.keys(), ...this.chains.keys()])].map((u) => this.drain(u)));
  }

  // Batching

  /** Takes a user's pending batch and queues its write behind the user's earlier ones. */
  private dispatch(userId: string): void {
    const batch = this.pending.get(userId);
    if (!batch) return;
    this.pending.delete(userId);
    if (batch.timer) clearTimeout(batch.timer);
    const before = this.chains.get(userId) ?? Promise.resolve();
    const chain = before.then(() => this.writeBatch(userId, batch));
    this.chains.set(userId, chain);
    void chain.finally(() => {
      if (this.chains.get(userId) === chain) this.chains.delete(userId);
    });
  }

  /** Writes everything of a user that is pending or in flight. */
  private async drain(userId: string): Promise<void> {
    this.dispatch(userId);
    await this.chains.get(userId);
  }

  /** Writes one batch; on failure puts it back at the front and tries again shortly. */
  private async writeBatch(userId: string, batch: Pending): Promise<void> {
    try {
      await this.apply(userId, batch.events, batch.snapshot);
      for (const w of batch.waiters) w.resolve();
    } catch (error) {
      this.log.error(`store: writing ${batch.events.length} events of a workspace failed, retrying: ${messageOf(error)}`);
      const later = this.pending.get(userId);
      const merged: Pending = later
        ? { events: [...batch.events, ...later.events], snapshot: later.snapshot, waiters: [...batch.waiters, ...later.waiters] }
        : { events: batch.events, snapshot: batch.snapshot, waiters: batch.waiters };
      if (later?.timer) clearTimeout(later.timer);
      merged.timer = setTimeout(() => this.dispatch(userId), RETRY_MS);
      merged.timer.unref();
      this.pending.set(userId, merged);
    }
  }

  /** The writes of a batch: events, then each table's records, then the snapshot. */
  private async apply(userId: string, events: AwaEvent[], snapshot: WorkspaceSnapshot): Promise<void> {
    await this.write(
      'events',
      this.db
        .from('events')
        .upsert(
          events.map((e) => ({ user_id: userId, seq: e.seq, type: e.type, body: e, at: e.at })),
          { onConflict: 'user_id,seq', ignoreDuplicates: true },
        ),
    );

    const ledger = new Map<string, Record<string, unknown>>();
    const tables = new Map<string, Map<string, Record<string, unknown>>>();
    const put = (table: string, id: string, row: Record<string, unknown>): void => {
      let rows = tables.get(table);
      if (!rows) tables.set(table, (rows = new Map()));
      rows.set(id, row);
    };
    let policy = false;
    let subscription = false;
    for (const e of events) {
      switch (e.type) {
        case 'ledger.entry':
          ledger.set(e.entry.id, ledgerRow(userId, e.entry));
          break;
        case 'decision.updated':
          put('decisions', e.decision.id, decisionRow(userId, e.decision));
          break;
        case 'strategy.updated':
          put('strategies', e.strategy.id, strategyRow(userId, e.strategy));
          break;
        case 'connector.updated':
          put('connectors', e.connector.id, connectorRow(userId, e.connector));
          break;
        case 'library.added':
          put('library_items', e.item.id, libraryRow(userId, e.item));
          break;
        case 'subagent.updated':
          put('subagents', e.subagent.id, subagentRow(userId, e.subagent));
          break;
        case 'wallet.updated':
          put('wallets', userId, walletRow(userId, e.wallet));
          break;
        case 'deposit.updated':
          put('deposits', e.deposit.id, depositRow(userId, e.deposit));
          break;
        case 'withdrawal.updated':
          put('withdrawals', e.withdrawal.id, withdrawalRow(userId, e.withdrawal));
          break;
        case 'message.created':
        case 'message.done': {
          const id = e.type === 'message.created' ? e.message.id : e.messageId;
          const message = snapshot.messages.find((m) => m.id === id);
          if (message) put('messages', id, messageRow(userId, message));
          break;
        }
        case 'policy.updated':
          policy = true;
          break;
        case 'subscription.updated':
          subscription = true;
          break;
        case 'run.finished':
          put('compute_usage', e.runId, { user_id: userId, run_id: e.runId, at: e.at, cost_cents: e.costCents, summary: e.summary });
          break;
        default:
          break;
      }
    }
    if (ledger.size > 0) {
      await this.write(
        'ledger_entries',
        this.db.from('ledger_entries').upsert([...ledger.values()], { onConflict: 'user_id,id', ignoreDuplicates: true }),
      );
    }
    for (const [table, rows] of tables) {
      const onConflict = table === 'compute_usage' ? 'user_id,run_id' : table === 'wallets' ? 'user_id' : 'user_id,id';
      await this.write(table, this.db.from(table).upsert([...rows.values()], { onConflict }));
    }
    if (policy) await this.write('policies', this.db.from('policies').upsert(policyRow(userId, snapshot)));
    if (subscription) {
      await this.write('subscriptions', this.db.from('subscriptions').upsert(subscriptionRow(userId, snapshot)));
      await this.write('profiles', this.db.from('profiles').upsert(profileRow(snapshot)));
    }
    const last = events[events.length - 1];
    await this.write(
      'workspaces',
      this.db
        .from('workspaces')
        .upsert({ user_id: userId, snapshot, last_seq: snapshot.seq ?? last?.seq ?? 0, updated_at: new Date().toISOString() }),
    );
  }

  /** Awaits a write and throws its error with the table named. */
  private async write(table: string, request: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
    const { error } = await request;
    if (error) throw new Error(`write ${table}: ${error.message}`);
  }
}

/**
 * One user's Agent SDK transcripts in `agent_transcripts`.
 *
 * The SDK keys a transcript by a project key it derives from the working directory, which every
 * user's turns share; the user this store is bound to is what keeps one user's sessions from
 * another's, so the project key is not stored.
 */
class SupabaseTranscripts implements SessionStore {
  constructor(
    private readonly db: SupabaseClient,
    private readonly userId: string,
  ) {}

  async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const rows = entries.map((entry) => ({
      user_id: this.userId,
      session_id: key.sessionId,
      subpath: key.subpath ?? '',
      uuid: typeof entry.uuid === 'string' ? entry.uuid : null,
      entry,
    }));
    const { error } = await this.db
      .from('agent_transcripts')
      .upsert(rows, { onConflict: 'user_id,session_id,subpath,uuid', ignoreDuplicates: true });
    if (error) throw new Error(`append transcript: ${error.message}`);
  }

  async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    const entries: SessionStoreEntry[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.db
        .from('agent_transcripts')
        .select('entry')
        .eq('user_id', this.userId)
        .eq('session_id', key.sessionId)
        .eq('subpath', key.subpath ?? '')
        .order('idx', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`load transcript: ${error.message}`);
      const rows: unknown = data;
      if (!Array.isArray(rows)) break;
      for (const r of rows) if (isRecord(r) && isEntry(r.entry)) entries.push(r.entry);
      if (rows.length < PAGE) break;
    }
    return entries.length > 0 ? entries : null;
  }

  async listSubkeys(key: { projectKey: string; sessionId: string }): Promise<string[]> {
    const { data, error } = await this.db
      .from('agent_transcripts')
      .select('subpath')
      .eq('user_id', this.userId)
      .eq('session_id', key.sessionId)
      .neq('subpath', '')
      .limit(10_000);
    if (error) throw new Error(`list transcript keys: ${error.message}`);
    const rows: unknown = data;
    if (!Array.isArray(rows)) return [];
    return [...new Set(rows.flatMap((r: unknown) => (isRecord(r) && typeof r.subpath === 'string' ? [r.subpath] : [])))];
  }

  async delete(key: SessionKey): Promise<void> {
    let request = this.db.from('agent_transcripts').delete().eq('user_id', this.userId).eq('session_id', key.sessionId);
    if (key.subpath !== undefined) request = request.eq('subpath', key.subpath);
    const { error } = await request;
    if (error) throw new Error(`delete transcript: ${error.message}`);
  }
}

/** Whether a stored value is a transcript entry. */
function isEntry(value: unknown): value is SessionStoreEntry {
  return isRecord(value) && typeof value.type === 'string';
}

// Rows: the engine's records in the migration's column names.

type Snapshot = WorkspaceSnapshot;

function profileRow(s: Snapshot): Record<string, unknown> {
  return { id: s.profile.id, email: s.profile.email, name: s.profile.name, plan_id: s.profile.planId, created_at: s.profile.createdAt };
}

function policyRow(userId: string, s: Snapshot): Record<string, unknown> {
  const p = s.policy;
  return {
    user_id: userId,
    protected_fraction: p.protectedFraction,
    max_strategy_fraction: p.maxStrategyFraction,
    auto_approve_limit_cents: p.autoApproveLimitCents,
    daily_loss_limit_cents: p.dailyLossLimitCents,
    monthly_compute_budget_cents: p.monthlyComputeBudgetCents,
    blocked_categories: p.blockedCategories,
    autopilot: p.autopilot,
    stop_loss_fraction: p.stopLossFraction,
    updated_at: new Date().toISOString(),
  };
}

function subscriptionRow(userId: string, s: Snapshot): Record<string, unknown> {
  const sub = s.subscription;
  return {
    user_id: userId,
    plan_id: sub.planId,
    status: sub.status,
    renews_at: sub.renewsAt ?? null,
    compute_used_cents: sub.computeUsedCents,
    compute_budget_cents: sub.computeBudgetCents,
    updated_at: new Date().toISOString(),
  };
}

function ledgerRow(userId: string, e: Snapshot['ledger'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: e.id,
    at: e.at,
    kind: e.kind,
    amount_cents: e.amountCents,
    description: e.description,
    strategy_id: e.strategyId ?? null,
    decision_id: e.decisionId ?? null,
    run_id: e.runId ?? null,
    verified: e.verified,
    mode: e.mode ?? 'paper',
    tx: e.tx ?? null,
  };
}

function decisionRow(userId: string, d: Snapshot['decisions'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: d.id,
    at: d.at,
    kind: d.kind,
    title: d.title,
    rationale: d.rationale,
    status: d.status,
    strategy_id: d.strategyId ?? null,
    amount_cents: d.amountCents ?? null,
    expected_return_cents: d.expectedReturnCents ?? null,
    max_loss_cents: d.maxLossCents ?? null,
    confidence: d.confidence,
    checks: d.checks,
    requires_approval: d.requiresApproval,
    resolved_at: d.resolvedAt ?? null,
  };
}

function strategyRow(userId: string, s: Snapshot['strategies'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: s.id,
    name: s.name,
    category: s.category,
    status: s.status,
    hypothesis: s.hypothesis,
    allocated_cents: s.allocatedCents,
    expected_return_cents: s.expectedReturnCents,
    max_loss_cents: s.maxLossCents,
    probability_of_success: s.probabilityOfSuccess,
    realized_revenue_cents: s.realizedRevenueCents,
    realized_expenses_cents: s.realizedExpensesCents,
    venue: s.venue ?? null,
    accrued_through: s.accruedThrough ?? null,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
  };
}

function connectorRow(userId: string, c: Snapshot['connectors'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: c.id,
    name: c.name,
    category: c.category,
    status: c.status,
    scopes: c.scopes,
    connected_at: c.connectedAt ?? null,
  };
}

function libraryRow(userId: string, i: Snapshot['library'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: i.id,
    at: i.at,
    kind: i.kind,
    title: i.title,
    caption: i.caption,
    url: i.url,
    tags: i.tags,
    run_id: i.runId ?? null,
    decision_id: i.decisionId ?? null,
  };
}

function subagentRow(userId: string, a: Snapshot['subagents'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: a.id,
    name: a.name,
    role: a.role,
    task: a.task,
    status: a.status,
    activity: a.activity,
    started_at: a.startedAt,
    ended_at: a.endedAt ?? null,
    cost_cents: a.costCents,
    result: a.result ?? null,
  };
}

function messageRow(userId: string, m: Snapshot['messages'][number]): Record<string, unknown> {
  return {
    user_id: userId,
    id: m.id,
    at: m.at,
    role: m.role,
    text: m.text,
    tools: m.tools,
    subagent_ids: m.subagentIds,
    decision_ids: m.decisionIds,
    done: m.done,
  };
}

function walletRow(userId: string, w: Wallet): Record<string, unknown> {
  return { user_id: userId, chain: w.chain, address: w.address, custody: w.custody, created_at: w.createdAt };
}

function depositRow(userId: string, d: Deposit): Record<string, unknown> {
  return {
    user_id: userId,
    id: d.id,
    at: d.at,
    asset: d.asset,
    method: d.method,
    status: d.status,
    requested_cents: d.requestedCents ?? null,
    credited_cents: d.creditedCents ?? null,
    pay_address: d.payAddress ?? null,
    pay_amount: d.payAmount ?? null,
    invoice_url: d.invoiceUrl ?? null,
    expires_at: d.expiresAt ?? null,
    ref: d.ref,
    tx: d.tx ?? null,
    updated_at: new Date().toISOString(),
  };
}

function withdrawalRow(userId: string, w: Withdrawal): Record<string, unknown> {
  return {
    user_id: userId,
    id: w.id,
    at: w.at,
    amount_cents: w.amountCents,
    address: w.address,
    chain: w.chain,
    status: w.status,
    tx: w.tx ?? null,
    error: w.error ?? null,
    updated_at: new Date().toISOString(),
  };
}
