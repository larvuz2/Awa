/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The memory store and its JSON mirror: a workspace and the control records survive a restart,
 * an invoice is recorded once, and a recurring job is claimed once per interval.
 * @module
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { Engine, ScriptedRuntime } from '@awa/core';
import { MemoryControlStore } from './memory.ts';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('the memory store', () => {
  test('a workspace written to the file is there after a restart, with its seq', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'awa-store-'));
    const file = path.join(dir, 'workspaces.json');
    const store = await MemoryControlStore.open(file);
    const engine = new Engine({ store, runtime: new ScriptedRuntime({ speed: 0 }), incomeFlashMs: 0 });
    await engine.workspace('u1', { name: 'Ada' });
    await engine.sendMessage('u1', 'hello');
    await engine.idle('u1');
    await store.setAgentSession('u1', { sessionId: 's1', costUsd: 0.5 });
    await store.setStripeCustomer('u1', 'cus_1');
    const seq = engine.snapshot('u1').seq;
    await store.flush();
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 1 });

    const reopened = await MemoryControlStore.open(file);
    const loaded = await reopened.load('u1');
    expect(loaded?.seq).toBe(seq);
    expect(loaded?.messages.some((m) => m.text === 'hello')).toBe(true);
    expect(await reopened.listUsers()).toEqual(['u1']);
    expect(await reopened.getAgentSession('u1')).toEqual({ sessionId: 's1', costUsd: 0.5 });
    expect(await reopened.userForStripeCustomer('cus_1')).toBe('u1');
  });

  test('a file that is not a store’s is refused rather than overwritten', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'awa-store-'));
    const file = path.join(dir, 'workspaces.json');
    await writeFile(file, '{"something":"else"}');
    await expect(MemoryControlStore.open(file)).rejects.toThrow();
  });

  test('an invoice is recorded once by its id', async () => {
    const store = await MemoryControlStore.open();
    const invoice = { id: 'in_1', at: '2026-11-28T00:00:00.000Z', description: 'Pro', amountCents: 2_900, status: 'paid' as const };
    expect(await store.recordInvoice('u1', invoice)).toBe(true);
    expect(await store.recordInvoice('u1', { ...invoice, amountCents: 1 })).toBe(false);
    expect(await store.listInvoices('u1')).toEqual([invoice]);
    expect(await store.listInvoices('u2')).toEqual([]);
  });

  test('a recurring job is claimed once per interval', async () => {
    const store = await MemoryControlStore.open();
    const t = new Date('2026-11-28T12:00:00Z');
    expect(await store.claimTask('u1', 'wake', 60_000, t)).toBe(true);
    expect(await store.claimTask('u1', 'wake', 60_000, new Date(t.getTime() + 59_999))).toBe(false);
    expect(await store.claimTask('u1', 'tick', 60_000, t)).toBe(true);
    expect(await store.claimTask('u1', 'wake', 60_000, new Date(t.getTime() + 60_000))).toBe(true);
  });
});
