/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control plane's configuration, read once from the environment at startup.
 *
 * Every variable is optional: with none set the server runs as one local user, keeps records in
 * memory, thinks with the scripted runtime, and has checkout turned off, which is what `npm run dev`
 * gives a contributor with no accounts. Each integration switches on when its keys are present, and
 * the control plane reports which did ({@link Mode}) in its startup log and health check.
 * `.env.example` documents every variable.
 *
 * Nothing else in the control plane reads `process.env` (the runtime reads `PATH` and the variables
 * it passes to its child from the environment it is given): modules take a {@link Config}, so a
 * test builds one with {@link loadConfig} from a plain object.
 * @module
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the repository's `agent/` folder is, relative to this file in `src/` or in `dist/`. */
const DEFAULT_AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent');

/** Everything the control plane is configured with. */
export interface Config {
  /** The port to listen on; Cloud Run sets `PORT`. */
  port: number;
  host: string;
  /** The site's origins, for CORS and for Stripe's return addresses. The first is canonical. */
  siteUrls: string[];
  supabase?: { url: string; secretKey: string };
  anthropic?: {
    apiKey: string;
    /** A gateway in front of the API, when there is one. */
    baseUrl?: string;
  };
  agent: {
    /** The principal's model. */
    model: string;
    /** The specialists' default model, where a specialist's file names none. */
    subagentModel: string;
    fallbackModel?: string;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    /** Most model round trips one turn may take. */
    maxTurns: number;
    /** Most one turn may spend, in cents, before the remaining compute budget is considered. */
    turnBudgetCents: number;
    /** The repository's `agent/` folder: the constitution, the specialists, and the one folder `Read` reaches. */
    dir: string;
    /** A private directory for the Agent SDK's child process: its home, config, and transcripts. */
    home: string;
    /** Extra variables of this process the child also gets (a proxy's address, a CA bundle). */
    passEnv: string[];
  };
  stripe?: { secretKey: string; webhookSecret?: string };
  /** The shared secret Cloud Scheduler sends to `POST /v1/internal/cron`; the route is off without it. */
  cronSecret?: string;
  scheduler: {
    /** Whether this process runs the minute timer itself. */
    inProcess: boolean;
    /** How often each user's paper market advances. */
    tickMinutes: number;
  };
  /** A JSON file the memory store mirrors to, so `npm run dev` survives restarts. */
  dataFile?: string;
  logLevel: string;
}

/** The variables, by name, as the process has them. */
export type Env = Readonly<Record<string, string | undefined>>;

/**
 * Reads the configuration.
 *
 * @param env The environment, `process.env` in production.
 * @returns The configuration.
 * @throws When a variable is set to something that cannot be used (a port that is not a number).
 */
export function loadConfig(env: Env): Config {
  const text = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value ? value : undefined;
  };
  const integer = (name: string, fallback: number): number => {
    const value = text(name);
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer, got "${value}"`);
    return parsed;
  };
  const flag = (name: string, fallback: boolean): boolean => {
    const value = text(name)?.toLowerCase();
    if (value === undefined) return fallback;
    return value === '1' || value === 'true' || value === 'yes';
  };

  const siteUrls = (text('AWA_SITE_URL') ?? 'http://localhost:5173')
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const supabaseUrl = text('SUPABASE_URL');
  const supabaseKey = text('SUPABASE_SECRET_KEY') ?? text('SUPABASE_SERVICE_ROLE_KEY');
  const anthropicKey = text('ANTHROPIC_API_KEY');
  const stripeKey = text('STRIPE_SECRET_KEY');
  const effort = text('AWA_EFFORT') ?? 'high';
  if (!isEffort(effort)) throw new Error(`AWA_EFFORT must be low, medium, high, xhigh, or max, got "${effort}"`);

  const dataDir = text('AWA_DATA_DIR');
  return {
    port: integer('PORT', 8787),
    host: text('HOST') ?? '0.0.0.0',
    siteUrls,
    supabase: supabaseUrl && supabaseKey ? { url: supabaseUrl, secretKey: supabaseKey } : undefined,
    anthropic: anthropicKey ? { apiKey: anthropicKey, baseUrl: text('ANTHROPIC_BASE_URL') } : undefined,
    agent: {
      model: text('AWA_MODEL') ?? 'claude-opus-5-5',
      subagentModel: text('AWA_SUBAGENT_MODEL') ?? 'sonnet',
      fallbackModel: text('AWA_FALLBACK_MODEL'),
      effort,
      maxTurns: integer('AWA_MAX_TURNS', 40),
      turnBudgetCents: integer('AWA_TURN_BUDGET_CENTS', 100),
      dir: path.resolve(text('AWA_AGENT_DIR') ?? DEFAULT_AGENT_DIR),
      home: path.resolve(text('AWA_AGENT_HOME') ?? path.join(text('TMPDIR') ?? '/tmp', 'awa-agent')),
      passEnv: (text('AWA_AGENT_PASS_ENV') ?? 'HTTPS_PROXY,HTTP_PROXY,NO_PROXY,NODE_EXTRA_CA_CERTS,SSL_CERT_FILE')
        .split(',')
        .map((n) => n.trim())
        .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)),
    },
    stripe: stripeKey ? { secretKey: stripeKey, webhookSecret: text('STRIPE_WEBHOOK_SECRET') } : undefined,
    cronSecret: text('AWA_CRON_SECRET'),
    scheduler: {
      inProcess: flag('AWA_SCHEDULER', true),
      tickMinutes: Math.max(1, integer('AWA_TICK_MINUTES', 5)),
    },
    dataFile: dataDir ? path.join(path.resolve(dataDir), 'workspaces.json') : undefined,
    logLevel: text('LOG_LEVEL') ?? 'info',
  };
}

function isEffort(value: string): value is Config['agent']['effort'] {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max';
}

/** Which integrations are live, as the health check reports them. */
export interface Mode {
  runtime: 'claude-agent-sdk' | 'scripted';
  store: 'supabase' | 'file' | 'memory';
  billing: 'stripe' | 'disabled';
  auth: 'supabase' | 'local';
}
