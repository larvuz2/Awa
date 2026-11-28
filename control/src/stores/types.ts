/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the control plane keeps beyond the engine's {@link Store}: the users it knows, each user's
 * Agent SDK session, billing records, and the scheduler's clock.
 *
 * The engine needs only its `Store`; everything here is the control plane's own bookkeeping, kept
 * by the same backend so that one Supabase project (or one memory map) holds a user's whole
 * account. A {@link ControlStore} is a `Store` with these added.
 * @module
 */
import type { SessionStore } from '@anthropic-ai/claude-agent-sdk';
import type { Invoice, Store } from '@awa/core';

/** The principal agent's Agent SDK session for a user. */
export interface AgentSession {
  sessionId: string;
  /**
   * The cumulative cost the session's last result reported. A resumed session's results carry the
   * total of every turn so far, so a turn's own cost is the new total less this one.
   */
  costUsd: number;
}

/** A recurring job of the scheduler. */
export type TaskKind = 'tick' | 'wake';

/** The engine's store, plus the control plane's records. */
export interface ControlStore extends Store {
  /** `supabase`, `file`, or `memory`, for the health check. */
  readonly kind: 'supabase' | 'file' | 'memory';
  /** Every user with a workspace, for the scheduler. */
  listUsers(): Promise<string[]>;

  getAgentSession(userId: string): Promise<AgentSession | null>;
  setAgentSession(userId: string, session: AgentSession | null): Promise<void>;
  /**
   * Where the Agent SDK mirrors a user's session transcripts, so another instance can resume them;
   * absent where the child's own files are enough (one process, local disk). Bound to one user, so
   * a turn can only ever load its own user's sessions.
   */
  transcriptsFor?(userId: string): SessionStore;

  listInvoices(userId: string): Promise<Invoice[]>;
  /**
   * Records an invoice or a deposit's receipt once.
   *
   * @returns `true` when it was new, `false` when one with the same id was already recorded, which
   *   is how a webhook Stripe delivers twice credits the treasury once.
   */
  recordInvoice(userId: string, invoice: Invoice): Promise<boolean>;

  getStripeCustomer(userId: string): Promise<string | null>;
  setStripeCustomer(userId: string, customerId: string): Promise<void>;
  userForStripeCustomer(customerId: string): Promise<string | null>;

  /**
   * Claims a recurring job for a user when it is due.
   *
   * @param intervalMs How long after its last run the job is due again.
   * @param now The current time.
   * @returns `true` when the job was due and is now marked as run; `false` when it is not due, or
   *   another instance claimed it first.
   */
  claimTask(userId: string, kind: TaskKind, intervalMs: number, now: Date): Promise<boolean>;

  /** Writes anything buffered; called before shutdown. */
  flush(): Promise<void>;
}
