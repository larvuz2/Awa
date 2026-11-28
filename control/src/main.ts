/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Starts the control plane: reads `.env` when there is one (development), the configuration from
 * the environment, builds every part, says in one line what it came up as, listens on `PORT`, and
 * starts the minute timer. On `SIGTERM` (Cloud Run's stop) or `SIGINT` it stops taking requests,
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
  redact: ['req.headers.authorization', 'req.headers["stripe-signature"]', 'req.headers["x-cron-secret"]'],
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
  `awa control plane: runtime ${mode.runtime}${mode.runtime === 'claude-agent-sdk' ? ` (${config.agent.model})` : ''}, store ${mode.store}, auth ${mode.auth}, billing ${mode.billing}, scheduler ${config.scheduler.inProcess ? 'in-process' : 'external'}${config.cronSecret ? ' + cron route' : ''}`,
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
