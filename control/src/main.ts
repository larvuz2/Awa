/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Starts the control plane: reads `.env` when there is one (development), the configuration from
 * the environment, builds every part, says in one line what it came up as (and warns about what
 * real money is missing: custody, a private RPC endpoint, a mainnet paymaster, the vault), listens
 * on `PORT`, and starts the minute timer. On `SIGTERM` (Cloud Run's stop) or `SIGINT` it stops taking requests,
 * writes what the store buffered, and exits. In production it refuses to start without Supabase,
 * since every visitor would then share the one local user's workspace.
 * @module
 */
import { existsSync } from 'node:fs';
import { pino } from 'pino';
import { createControlPlane, type Log } from './app.ts';
import { loadConfig } from './config.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const config = loadConfig(process.env);
const logger = pino({
  level: config.logLevel,
  // Tokens and keys never reach the log, even if a request's headers are logged.
  redact: ['req.headers.authorization', 'req.headers["stripe-signature"]', 'req.headers["x-cron-secret"]', 'req.headers["x-nowpayments-sig"]'],
});
const log: Log = {
  info: (msg) => logger.info(msg),
  warn: (msg) => logger.warn(msg),
  error: (msg) => logger.error(msg),
  debug: (msg) => logger.debug(msg),
};

const plane = await createControlPlane(config, log, { logger });
const { mode } = plane;
logger.info(
  `awa control plane: runtime ${mode.runtime}${mode.runtime === 'claude-agent-sdk' ? ` (${config.agent.model})` : ''}, store ${mode.store}, auth ${mode.auth}, billing ${mode.billing}, custody ${mode.custody} on ${mode.chain}, deposits ${mode.deposits}, scheduler ${config.scheduler.inProcess ? 'in-process' : 'external'}${config.cronSecret ? ' + cron route' : ''}`,
);
if (mode.auth === 'local') {
  // A production deploy without Supabase would hand every visitor the same workspace.
  if (process.env.NODE_ENV === 'production' && process.env.AWA_ALLOW_LOCAL !== '1') {
    logger.error('auth: refusing to start in production without SUPABASE_URL and SUPABASE_SECRET_KEY (set AWA_ALLOW_LOCAL=1 to run as one shared local user anyway)');
    process.exit(1);
  }
  logger.warn('auth: SUPABASE_URL and SUPABASE_SECRET_KEY are not set, so every request is the one local user "local" (development mode)');
}
if (mode.runtime === 'scripted') logger.warn('runtime: ANTHROPIC_API_KEY is not set, so the agent is the scripted runtime');
if (mode.custody === 'disabled') {
  logger.warn('custody: CDP_API_KEY_ID, CDP_API_KEY_SECRET, and CDP_WALLET_SECRET are not set, so real money is off (paper only)');
} else {
  if (config.crypto.publicRpc) logger.warn(`chain: BASE_RPC_URL is not set, so ${mode.chain} is read through its rate-limited public endpoint`);
  if (mode.chain === 'base' && !config.crypto.cdp?.paymasterUrl) {
    logger.warn('custody: CDP_PAYMASTER_URL is not set on mainnet, so each account pays its own gas unless a paymaster is set in the CDP Portal');
  }
  if (mode.chain === 'base' && !config.crypto.usdcVault) logger.warn('venues: AWA_USDC_VAULT is not set, so the savings venue is unavailable');
  if (config.crypto.nowpayments && mode.deposits !== 'nowpayments') logger.warn('deposits: NOWPayments is configured but invoices run on base only');
}

// Before anything can tick: a live entry or sale a restart cut off is settled from the chain first.
await plane.recover();
await plane.app.listen({ port: config.port, host: config.host });
if (config.scheduler.inProcess) plane.scheduler.start();

let stopping = false;
const stop = async (signal: string): Promise<void> => {
  if (stopping) return;
  stopping = true;
  logger.info(`stopping on ${signal}`);
  try {
    await plane.close();
  } finally {
    process.exit(0);
  }
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
