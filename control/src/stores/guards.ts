/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Checks for records a store reads back from its own storage: snapshots and events the engine wrote.
 *
 * What comes back from a database or a file is `unknown` to TypeScript. These are the narrowing
 * checks that turn it back into the engine's types. They check the parts every record of the kind
 * has, rather than validate every field again: the writer was the engine, and the check is against
 * a truncated file, a hand-edited row, or a row of a different shape, not against a hostile writer
 * (only the service role writes, see the migration).
 * @module
 */
import type { AwaEvent, AwaEventType, WorkspaceSnapshot } from '@awa/core';

/** Every event type, as a record so that a type added to the union must be added here. */
const EVENT_TYPES: Record<AwaEventType, true> = {
  'agent.state': true,
  'message.created': true,
  'message.delta': true,
  'message.done': true,
  'tool.started': true,
  'tool.finished': true,
  'subagent.updated': true,
  'decision.updated': true,
  'strategy.updated': true,
  'ledger.entry': true,
  'treasury.updated': true,
  'library.added': true,
  'connector.updated': true,
  'policy.updated': true,
  'subscription.updated': true,
  'wallet.updated': true,
  'deposit.updated': true,
  'withdrawal.updated': true,
  'run.started': true,
  'run.finished': true,
  error: true,
};

/** Whether a value is an object, for the checks below. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a value read back is a workspace snapshot.
 *
 * @param value What storage returned.
 */
export function isSnapshot(value: unknown): value is WorkspaceSnapshot {
  if (!isRecord(value) || !isRecord(value.profile) || typeof value.profile.id !== 'string') return false;
  const lists = ['ledger', 'decisions', 'strategies', 'connectors', 'library', 'subagents', 'messages', 'equity'];
  return (
    lists.every((key) => Array.isArray(value[key])) &&
    isRecord(value.treasury) &&
    isRecord(value.policy) &&
    isRecord(value.subscription)
  );
}

/**
 * Whether a value read back is an event of the stream.
 *
 * @param value What storage returned.
 */
export function isAwaEvent(value: unknown): value is AwaEvent {
  return (
    isRecord(value) &&
    typeof value.type === 'string' &&
    Object.hasOwn(EVENT_TYPES, value.type) &&
    typeof value.seq === 'number' &&
    typeof value.at === 'string'
  );
}
