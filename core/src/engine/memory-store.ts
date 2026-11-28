/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A {@link Store} that keeps everything in memory: the demo's store, the tests', and the control
 * plane's when no database is configured.
 *
 * It keeps each user's latest snapshot and a bounded window of their recent events, enough for a
 * client that lost its connection for a moment to resume without gaps; a client further behind
 * than the window reloads the snapshot. Snapshots are replaced, never mutated, so keeping the
 * engine's own objects is safe.
 * @module
 */
import type { AwaEvent } from '../events.ts';
import type { WorkspaceSnapshot } from '../types.ts';
import type { Store } from './contract.ts';

/** Options of a {@link MemoryStore}. */
export interface MemoryStoreOptions {
  /** Events kept per user for {@link Store.eventsSince}; older ones are dropped. Default 2000. */
  maxEvents?: number;
  /** Snapshots to start with, for a demo restored from the browser's storage. */
  snapshots?: readonly WorkspaceSnapshot[];
}

/** A store in memory. */
export class MemoryStore implements Store {
  private readonly snapshots = new Map<string, WorkspaceSnapshot>();
  private readonly events = new Map<string, AwaEvent[]>();
  private readonly maxEvents: number;

  constructor(opts: MemoryStoreOptions = {}) {
    this.maxEvents = Math.max(0, opts.maxEvents ?? 2000);
    for (const s of opts.snapshots ?? []) this.snapshots.set(s.profile.id, s);
  }

  async load(userId: string): Promise<WorkspaceSnapshot | null> {
    return this.snapshots.get(userId) ?? null;
  }

  async create(snapshot: WorkspaceSnapshot): Promise<void> {
    this.snapshots.set(snapshot.profile.id, snapshot);
    this.events.set(snapshot.profile.id, []);
  }

  async persist(userId: string, event: AwaEvent, next: WorkspaceSnapshot): Promise<void> {
    this.snapshots.set(userId, next);
    if (this.maxEvents === 0) return;
    const log = this.events.get(userId) ?? [];
    log.push(event);
    if (log.length > this.maxEvents) log.splice(0, log.length - this.maxEvents);
    this.events.set(userId, log);
  }

  async eventsSince(userId: string, seq: number): Promise<AwaEvent[]> {
    return (this.events.get(userId) ?? []).filter((e) => e.seq > seq);
  }

  /** The latest snapshot of every user, synchronously: what a demo saves to the browser's storage. */
  dump(): WorkspaceSnapshot[] {
    return [...this.snapshots.values()];
  }

  /** Forgets a user. */
  delete(userId: string): void {
    this.snapshots.delete(userId);
    this.events.delete(userId);
  }
}
