/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * `@awa/core`: what the control plane and the site share. The records (`types`), the event stream
 * and how it folds into a snapshot (`events`), the HTTP contract (`api`), the catalog, the block
 * explorer links (`chain`), and the deterministic economics: the treasury as a fold over the
 * ledger, the risk engine, and the allocator, and the engine that runs them (`engine`). No module
 * here does I/O, so each runs the
 * same in Node and the browser.
 * @module
 */
export * from './types.ts';
export * from './events.ts';
export * from './api.ts';
export * from './catalog.ts';
export * from './chain.ts';
export * from './treasury.ts';
export * from './risk.ts';
export * from './allocator.ts';
export * from './engine/index.ts';
