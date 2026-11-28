/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control plane put together: store, runtime, engine, auth, billing, scheduler, and server,
 * from one {@link Config}. `main.ts` runs it; the tests build it with a memory store and the
 * scripted runtime, or with parts of their own.
 *
 * One process owns its users. The engine keeps each loaded workspace in memory and runs its turns
 * there, and nothing tells a second process about an event the first emitted, so the service runs
 * as one instance (Cloud Run `--max-instances 1`). The store's job claims and the snapshot's
 * recovery from the event log are what make a restart, or a brief overlap during a deploy, safe.
 * @module
 */
import Stripe from 'stripe';
import { Engine, type AgentRuntime } from '@awa/core';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { LocalAuthenticator, SupabaseAuthenticator, type Authenticator } from './auth.ts';
import { Billing } from './billing.ts';
import type { Config, Mode } from './config.ts';
import { messageOf } from './errors.ts';
import { createRuntime } from './runtime/index.ts';
import { Scheduler } from './scheduler.ts';
import { buildServer } from './server.ts';
import { openStore } from './stores/index.ts';
import type { ControlStore } from './stores/types.ts';

/** What the control plane logs through. */
export interface Log {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug(msg: string): void;
}

/** The running parts. */
export interface ControlPlane {
  app: FastifyInstance;
  engine: Engine;
  store: ControlStore;
  runtime: AgentRuntime;
  scheduler: Scheduler;
  /** Which integrations are live. */
  mode: Mode;
  /** Stops the timer, closes the server, and writes what the store buffered. */
  close(): Promise<void>;
}

/** Parts a caller (a test) supplies instead of building them from the configuration. */
export interface Overrides {
  store?: ControlStore;
  runtime?: AgentRuntime;
  auth?: Authenticator;
  stripe?: Stripe;
  /** The request logger; none keeps requests out of the log (tests). */
  logger?: FastifyBaseLogger;
  heartbeatMs?: number;
  /** Extra engine options, such as a turn timeout for tests. */
  engine?: { incomeFlashMs?: number; turnTimeoutMs?: number };
}

/**
 * Builds the control plane.
 *
 * @param config The configuration.
 * @param log Where the parts log.
 * @param overrides Parts to use as they are.
 * @returns The parts, with the server built but not listening and the timer not started.
 */
export async function createControlPlane(config: Config, log: Log, overrides: Overrides = {}): Promise<ControlPlane> {
  const store = overrides.store ?? (await openStore(config, log));
  const runtime = overrides.runtime ?? (await createRuntime(config, store, log));
  const engine = new Engine({
    store,
    runtime,
    wakeOnApproval: true,
    incomeFlashMs: overrides.engine?.incomeFlashMs,
    turnTimeoutMs: overrides.engine?.turnTimeoutMs,
    onError: (error, context) => log.error(`engine: ${context}: ${messageOf(error)}`),
  });
  const auth = overrides.auth ?? (config.supabase ? new SupabaseAuthenticator(config.supabase.url, config.supabase.secretKey) : new LocalAuthenticator());
  const stripe = overrides.stripe ?? (config.stripe ? new Stripe(config.stripe.secretKey, { appInfo: { name: 'awa-control', version: '0.1.0' } }) : undefined);
  const billing = new Billing({
    engine,
    store,
    siteUrl: config.siteUrls[0] ?? 'http://localhost:5173',
    stripe,
    webhookSecret: config.stripe?.webhookSecret,
    log,
  });
  const scheduler = new Scheduler({ engine, store, tickMinutes: config.scheduler.tickMinutes, log });
  const mode: Mode = {
    runtime: runtime.name === 'claude-agent-sdk' ? 'claude-agent-sdk' : 'scripted',
    store: store.kind,
    billing: stripe ? 'stripe' : 'disabled',
    auth: auth.mode,
  };
  const app = await buildServer({
    engine,
    auth,
    billing,
    scheduler,
    mode,
    siteUrls: config.siteUrls,
    cronSecret: config.cronSecret,
    logger: overrides.logger,
    heartbeatMs: overrides.heartbeatMs,
  });
  return {
    app,
    engine,
    store,
    runtime,
    scheduler,
    mode,
    async close() {
      scheduler.stop();
      await app.close();
      await store.flush();
    },
  };
}
