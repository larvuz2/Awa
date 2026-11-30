/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The engine's public pieces: the {@link Engine}, its {@link MemoryStore}, the
 * {@link ScriptedRuntime}, the agent's {@link TOOLS}, the generated evidence art, the paper
 * opportunity board, the {@link SimulatedGateway} that runs the venues in memory, and
 * {@link seedHistory} for a lived-in demo.
 * @module
 */
export * from './contract.ts';
export { Engine, type EngineOptions } from './engine.ts';
export { MemoryStore, type MemoryStoreOptions } from './memory-store.ts';
export { SimulatedGateway, type SimulatedGatewayOptions } from './simulated-gateway.ts';
export { ScriptedRuntime, routeIntent, type Intent, type ScriptedRuntimeOptions } from './scripted-runtime.ts';
export { TOOLS, findTool, verifiedPnl, edgeCents } from './tools.ts';
export { seedHistory, type SeedOptions } from './seed.ts';
export { EngineError, type VenueOutcome, applyMarks, enforceDailyLoss, enforceStopLoss, goLive, revalue, parsePolicyPatch, parseUserPolicyPatch, policyPatchSchema, userPolicyPatchSchema, type OpsEnv } from './ops.ts';
export { tickMarket, settlementCents, CYCLE, SETTLE_CHANCE, type MarketOptions, type TickResult } from './market.ts';
export { OPPORTUNITIES, opportunityByName, type Opportunity } from './opportunities.ts';
export { screenshotArt, reportArt, chartArt, svgDataUri, type ScreenshotArt, type ScreenshotVariant, type ReportArt, type ChartArt } from './art.ts';
export { createRng, hashSeed, type Rng } from './rng.ts';
