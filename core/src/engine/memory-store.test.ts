/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the memory store.
 * @module
 */
import { expect, test } from 'vitest';
import type { AwaEvent } from '../events.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { ScriptedRuntime } from './scripted-runtime.ts';

test('it keeps only the most recent events, in order', async () => {
  const store = new MemoryStore({ maxEvents: 3 });
  const engine = new Engine({ store, runtime: new ScriptedRuntime({ speed: 0 }) });
  const snap = await engine.workspace('u');
  for (let seq = 1; seq <= 5; seq++) {
    const e: AwaEvent = { type: 'error', message: String(seq), seq, at: '' };
    await store.persist('u', e, snap);
  }
  expect((await store.eventsSince('u', 0)).map((e) => e.seq)).toEqual([3, 4, 5]);
  expect((await store.eventsSince('u', 4)).map((e) => e.seq)).toEqual([5]);
  expect(await store.eventsSince('other', 0)).toEqual([]);
  expect(await store.load('other')).toBeNull();
  store.delete('u');
  expect(await store.load('u')).toBeNull();
});
