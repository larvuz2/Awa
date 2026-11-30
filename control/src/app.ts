/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control plane put together: store, runtime, engine, auth, billing, the crypto rails, the
 * scheduler, and server, from one {@link Config}. `main.ts` runs it; the tests build it with a memory store and the
 * scripted runtime, or with parts of their own.
 *
 * One process owns its users. The engine keeps each loaded workspace in memory and runs its turns
 * there, and nothing tells a second process about an event the first emitted, so the service runs
 * as one instance (Cloud Run `--max-instances 1`). The store's job claims and the snapshot's
 * recovery from the event log are what make a restart, or a brief overlap during a deploy, safe.
 *
 * Real money turns on with custody (CDP's keys): the chain reader, the venue gateway the engine
 * moves live capital through, the chain watcher, and the deposit provider when its keys are set,
 * all sharing one per-user lock so two moves of one account never race. The gateway reads the
 * user's workspace back from the engine it is given to, so it is built first and finds the
 * engine once it exists.
 * @module
 */
import Stripe from 'stripe';
import { Engine, ROUTES, type AgentRuntime } from '@awa/core';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { LocalAuthenticator, SupabaseAuthenticator, type Authenticator } from './auth.ts';
import { Billing } from './billing.ts';
import type { Config, Mode } from './config.ts';
import { CdpCustody } from './crypto/cdp.ts';
import type { ChainReader, Custody } from './crypto/custody.ts';
import { OnchainGateway } from './crypto/gateway.ts';
import { UserLocks } from './crypto/locks.ts';
import { NowPaymentsProvider } from './crypto/nowpayments.ts';
import type { DepositProvider } from './crypto/provider.ts';
import { CryptoRails } from './crypto/rails.ts';
import { RpcChainReader } from './crypto/reader.ts';
import { recoverVenueCalls, type RecoveryResult } from './crypto/recovery.ts';
import { DepositWatcher } from './crypto/watcher.ts';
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
  /** The wallet, deposits, withdrawals, and plan payments. */
  rails: CryptoRails;
  /** The chain watcher for direct deposits; absent without custody. */
  watcher?: DepositWatcher;
  /** Which integrations are live. */
  mode: Mode;
  /**
   * Settles the venue calls a restart cut off; run once at startup, before the first tick.
   *
   * @returns What it settled, or `null` where no venues run.
   */
  recover(): Promise<RecoveryResult | null>;
  /** Stops the timer, closes the server, and writes what the store buffered. */
  close(): Promise<void>;
}

/** Parts a caller (a test) supplies instead of building them from the configuration. */
export interface Overrides {
  store?: ControlStore;
  runtime?: AgentRuntime;
  auth?: Authenticator;
  stripe?: Stripe;
  /** Custody, the chain, and the deposit provider, instead of CDP, the RPC endpoint, and NOWPayments. */
  custody?: Custody;
  reader?: ChainReader;
  provider?: DepositProvider;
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

  // Real money: custody and the chain reader together, or neither. The agent's child process gets
  // none of these keys; only this process holds them.
  const { chain } = config.crypto;
  const locks = new UserLocks();
  const cdp = config.crypto.cdp;
  const custody = overrides.custody ?? (cdp ? new CdpCustody({ ...cdp, chain }) : undefined);
  const reader = custody ? (overrides.reader ?? new RpcChainReader(config.crypto.rpcUrl)) : undefined;
  const np = config.crypto.nowpayments;
  const provider =
    overrides.provider ??
    (np ? new NowPaymentsProvider({ ...np, ipnCallbackUrl: config.apiUrl ? `${config.apiUrl}${ROUTES.cryptoWebhook}` : undefined }) : undefined);
  let built: Engine | undefined;
  const gateway =
    custody && reader
      ? new OnchainGateway({
          custody,
          reader,
          chain,
          vault: config.crypto.usdcVault,
          locks,
          journal: store,
          workspace: async (userId) => {
            if (!built) throw new Error('the engine is not built yet');
            return built.workspace(userId);
          },
        })
      : undefined;
  const engine = new Engine({
    store,
    runtime,
    wakeOnApproval: true,
    incomeFlashMs: overrides.engine?.incomeFlashMs,
    turnTimeoutMs: overrides.engine?.turnTimeoutMs,
    gateway,
    onError: (error, context) => log.error(`engine: ${context}: ${messageOf(error)}`),
  });
  built = engine;
  const rails = new CryptoRails({
    engine,
    chain,
    locks,
    custody,
    reader,
    provider,
    journal: store,
    knownUser: async (userId) => (await store.load(userId)) !== null,
    revenueAddress: config.crypto.revenueAddress,
    log,
  });
  const watcher = custody && reader ? new DepositWatcher({ engine, rails, custody, reader, chain, locks, store, log }) : undefined;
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
  const scheduler = new Scheduler({ engine, store, tickMinutes: config.scheduler.tickMinutes, log, watcher, reconcile: custody ? rails : undefined });
  const mode: Mode = {
    runtime: runtime.name === 'claude-agent-sdk' ? 'claude-agent-sdk' : 'scripted',
    store: store.kind,
    billing: stripe ? 'stripe' : 'disabled',
    auth: auth.mode,
    custody: custody ? 'cdp' : 'disabled',
    deposits: !watcher ? 'disabled' : rails.invoices ? 'nowpayments' : 'direct',
    chain,
  };
  const app = await buildServer({
    engine,
    auth,
    billing,
    rails,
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
    rails,
    watcher,
    mode,
    async recover() {
      return gateway ? recoverVenueCalls(engine, gateway, await store.listUsers(), log) : null;
    },
    async close() {
      scheduler.stop();
      await app.close();
      await store.flush();
    },
  };
}
