/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Picks the store the configuration asks for: Supabase when its URL and secret key are set, else
 * memory mirrored to a JSON file when `AWA_DATA_DIR` is set, else memory alone.
 * @module
 */
import type { Config } from '../config.ts';
import { MemoryControlStore } from './memory.ts';
import { SupabaseStore, type StoreLog } from './supabase.ts';
import type { ControlStore } from './types.ts';

export type { AgentSession, ControlStore, TaskKind } from './types.ts';
export { MemoryControlStore } from './memory.ts';
export { SupabaseStore } from './supabase.ts';

/**
 * Opens the configured store.
 *
 * @param config The configuration.
 * @param log Where the Supabase store reports write failures.
 * @returns The store.
 */
export async function openStore(config: Config, log: StoreLog): Promise<ControlStore> {
  if (config.supabase) return new SupabaseStore(config.supabase.url, config.supabase.secretKey, log);
  return MemoryControlStore.open(config.dataFile);
}
