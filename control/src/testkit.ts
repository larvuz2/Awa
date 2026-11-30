/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the control plane's tests share: a control plane on a memory store with the scripted
 * runtime at full speed and no network, a runtime that proposes one allocation above the
 * auto-approve limit (so a test has a decision to approve), and a quiet log.
 * @module
 */
import type Stripe from 'stripe';
import { ScriptedRuntime, type AgentRuntime, type Turn, type TurnContext } from '@awa/core';
import type { Authenticator } from './auth.ts';
import { createControlPlane, type ControlPlane, type Log, type Overrides } from './app.ts';
import { loadConfig, type Env } from './config.ts';
import { MemoryControlStore } from './stores/memory.ts';

/** A log that keeps what it was told, for assertions. */
export function quietLog(): Log & { lines: string[] } {
  const lines: string[] = [];
  const keep = (msg: string): void => {
    lines.push(msg);
  };
  return { lines, info: keep, warn: keep, error: keep, debug: () => {} };
}

/**
 * A control plane for a test.
 *
 * @param opts `env`: variables on top of an empty environment; `runtime`, `auth`, `stripe`: parts
 *   to use instead of the defaults (the scripted runtime at speed 0, the local user, no Stripe);
 *   `custody`, `reader`, `provider`: the crypto rails' parts (none: real money off).
 */
export async function testPlane(
  opts: { env?: Env; runtime?: AgentRuntime; auth?: Authenticator; stripe?: Stripe; heartbeatMs?: number } & Pick<
    Overrides,
    'custody' | 'reader' | 'provider'
  > = {},
): Promise<ControlPlane & { log: ReturnType<typeof quietLog> }> {
  const log = quietLog();
  const config = loadConfig({ AWA_SITE_URL: 'https://awa.example', ...opts.env });
  const plane = await createControlPlane(config, log, {
    store: await MemoryControlStore.open(),
    runtime: opts.runtime ?? new ScriptedRuntime({ speed: 0 }),
    auth: opts.auth,
    stripe: opts.stripe,
    custody: opts.custody,
    reader: opts.reader,
    provider: opts.provider,
    heartbeatMs: opts.heartbeatMs,
    engine: { incomeFlashMs: 0 },
  });
  return Object.assign(plane, { log });
}

/**
 * A runtime that registers one strategy and proposes $80 into it, above the default $50
 * auto-approve limit and inside every other limit, so the decision waits for the user.
 */
export class ProposingRuntime implements AgentRuntime {
  readonly name = 'proposing';

  async run(turn: Turn, ctx: TurnContext): Promise<{ costCents: number }> {
    const registered = await ctx.call('register_opportunity', {
      name: 'Template shop',
      category: 'digital_products',
      hypothesis: 'Notion templates for freelancers sell steadily.',
      expectedReturnCents: 2_000,
      maxLossCents: 3_000,
      probabilityOfSuccess: 0.6,
    });
    const strategyId = strategyIdOf(registered.data);
    await ctx.call('propose_allocation', {
      strategyId,
      amountCents: 8_000,
      maxLossCents: 3_000,
      rationale: 'A small first stake to test demand.',
    });
    ctx.emit({ type: 'message.delta', messageId: turn.messageId, text: 'Proposed $80 for your approval.' });
    return { costCents: 3 };
  }
}

/** The strategy id in a `register_opportunity` result's data. */
function strategyIdOf(data: unknown): string {
  if (typeof data === 'object' && data !== null && 'strategy' in data) {
    const strategy: unknown = data.strategy;
    if (typeof strategy === 'object' && strategy !== null && 'id' in strategy && typeof strategy.id === 'string') return strategy.id;
  }
  throw new Error('register_opportunity returned no strategy');
}
