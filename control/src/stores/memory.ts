/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control store without a database: core's {@link MemoryStore} for the engine's records, maps
 * for the control plane's, and, when given a file, a JSON mirror of both.
 *
 * The file is development persistence, so `npm run dev` keeps a workspace across restarts: it holds
 * every user's latest snapshot and the control records, written at most once a second and on
 * shutdown, atomically (a temporary file renamed over the old one). Events are not kept: a browser
 * reconnecting after a restart is further behind than any window, and reloads the snapshot. The
 * Agent SDK's transcripts are the child's own files under the agent's home, so a session resumes
 * across restarts of one machine without a {@link ControlStore.transcripts} mirror.
 * @module
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { MemoryStore, type AwaEvent, type ChainId, type Invoice, type WorkspaceSnapshot } from '@awa/core';
import { isSnapshot } from './guards.ts';
import type { AgentSession, ControlStore, TaskKind } from './types.ts';

/** How long writes to the file are gathered before one write. */
const WRITE_DELAY_MS = 1_000;

/**
 * The file's shape. Snapshots are the engine's own records, which the engine wrote and only this
 * process reads back, so they are checked to be objects naming a user and otherwise trusted.
 */
const fileSchema = z.object({
  version: z.literal(1),
  snapshots: z.array(z.looseObject({ profile: z.looseObject({ id: z.string() }) })),
  sessions: z.record(z.string(), z.object({ sessionId: z.string(), costUsd: z.number() })),
  invoices: z.record(
    z.string(),
    z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        description: z.string(),
        amountCents: z.number().int(),
        status: z.enum(['paid', 'open', 'void', 'refunded']),
        url: z.string().optional(),
      }),
    ),
  ),
  customers: z.record(z.string(), z.string()),
  tasks: z.record(z.string(), z.number()),
  cursors: z.record(z.string(), z.number().int()).default({}),
  operations: z.record(z.string(), z.string()).default({}),
});

/** The control records, as the file and the maps hold them. */
type Records = Omit<z.infer<typeof fileSchema>, 'version' | 'snapshots'>;

/** A control store in memory, optionally mirrored to a JSON file. */
export class MemoryControlStore implements ControlStore {
  readonly kind: 'file' | 'memory';
  private readonly inner: MemoryStore;
  private readonly users = new Set<string>();
  private readonly records: Records;
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string | undefined,
    snapshots: readonly WorkspaceSnapshot[],
    records: Records,
  ) {
    this.kind = file ? 'file' : 'memory';
    this.inner = new MemoryStore({ snapshots });
    for (const s of snapshots) this.users.add(s.profile.id);
    this.records = records;
  }

  /**
   * Opens a store.
   *
   * @param file The JSON file to mirror to, created when missing; none keeps everything in memory.
   * @returns The store, with what the file held.
   * @throws When the file exists but is not a store's file, rather than overwrite it.
   */
  static async open(file?: string): Promise<MemoryControlStore> {
    const empty: Records = { sessions: {}, invoices: {}, customers: {}, tasks: {}, cursors: {}, operations: {} };
    if (!file) return new MemoryControlStore(undefined, [], empty);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      return new MemoryControlStore(file, [], empty);
    }
    const parsed = fileSchema.parse(JSON.parse(text));
    const snapshots = parsed.snapshots.flatMap((s: unknown) => (isSnapshot(s) ? [s] : []));
    return new MemoryControlStore(file, snapshots, {
      sessions: parsed.sessions,
      invoices: parsed.invoices,
      customers: parsed.customers,
      tasks: parsed.tasks,
      cursors: parsed.cursors,
      operations: parsed.operations,
    });
  }

  async load(userId: string): Promise<WorkspaceSnapshot | null> {
    return this.inner.load(userId);
  }

  async create(snapshot: WorkspaceSnapshot): Promise<void> {
    await this.inner.create(snapshot);
    this.users.add(snapshot.profile.id);
    this.schedule();
  }

  async persist(userId: string, event: AwaEvent, next: WorkspaceSnapshot): Promise<void> {
    await this.inner.persist(userId, event, next);
    this.users.add(userId);
    this.schedule();
  }

  async eventsSince(userId: string, seq: number): Promise<AwaEvent[]> {
    return this.inner.eventsSince(userId, seq);
  }

  async listUsers(): Promise<string[]> {
    return [...this.users];
  }

  async getAgentSession(userId: string): Promise<AgentSession | null> {
    return this.records.sessions[userId] ?? null;
  }

  async setAgentSession(userId: string, session: AgentSession | null): Promise<void> {
    if (session) this.records.sessions[userId] = session;
    else delete this.records.sessions[userId];
    this.schedule();
  }

  async listInvoices(userId: string): Promise<Invoice[]> {
    return [...(this.records.invoices[userId] ?? [])];
  }

  async recordInvoice(userId: string, invoice: Invoice): Promise<boolean> {
    const list = (this.records.invoices[userId] ??= []);
    if (list.some((i) => i.id === invoice.id)) return false;
    list.push(invoice);
    this.schedule();
    return true;
  }

  async getStripeCustomer(userId: string): Promise<string | null> {
    return this.records.customers[userId] ?? null;
  }

  async setStripeCustomer(userId: string, customerId: string): Promise<void> {
    this.records.customers[userId] = customerId;
    this.schedule();
  }

  async userForStripeCustomer(customerId: string): Promise<string | null> {
    return Object.entries(this.records.customers).find(([, c]) => c === customerId)?.[0] ?? null;
  }

  async claimTask(userId: string, kind: TaskKind, intervalMs: number, now: Date): Promise<boolean> {
    const key = `${userId}:${kind}`;
    const last = this.records.tasks[key];
    if (last !== undefined && now.getTime() - last < intervalMs) return false;
    this.records.tasks[key] = now.getTime();
    this.schedule();
    return true;
  }

  async getChainCursor(chain: ChainId): Promise<number | null> {
    return this.records.cursors[chain] ?? null;
  }

  async setChainCursor(chain: ChainId, block: number): Promise<void> {
    this.records.cursors[chain] = block;
    this.schedule();
  }

  async getVenueOperation(userId: string, key: string): Promise<string | null> {
    return this.records.operations[`${userId}:${key}`] ?? null;
  }

  async setVenueOperation(userId: string, key: string, operation: string): Promise<void> {
    this.records.operations[`${userId}:${key}`] = operation;
    this.schedule();
    // The journal is what a restart reads back, so it is on disk before the send goes on.
    await this.flush();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.writing = this.writing.then(() => this.write());
    }
    await this.writing;
  }

  /** Gathers changes for one write a moment later. */
  private schedule(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.writing = this.writing.then(() => this.write());
    }, WRITE_DELAY_MS);
    this.timer.unref();
  }

  private async write(): Promise<void> {
    if (!this.file) return;
    const body = JSON.stringify({ version: 1, snapshots: this.inner.dump(), ...this.records });
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(temporary, body, 'utf8');
      await rename(temporary, this.file);
    } catch (error) {
      process.emitWarning(`awa: could not write ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

