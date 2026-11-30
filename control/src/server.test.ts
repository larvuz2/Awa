/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The HTTP API through `fastify.inject` (and one real socket for the event stream), on a memory
 * store with the scripted runtime at speed 0.
 * @module
 */
import Stripe from 'stripe';
import { afterEach, describe, expect, test } from 'vitest';
import { ROUTES, type AwaEvent, type Decision, type WorkspaceSnapshot } from '@awa/core';
import type { Authenticator } from './auth.ts';
import { isAwaEvent, isRecord, isSnapshot } from './stores/guards.ts';
import { ProposingRuntime, testPlane } from './testkit.ts';
import type { ControlPlane } from './app.ts';

let plane: ControlPlane | undefined;

afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

/** The parsed JSON body of a response. */
function json(res: { body: string }): unknown {
  return JSON.parse(res.body);
}

function snapshotOf(res: { body: string }): WorkspaceSnapshot {
  const body = json(res);
  if (!isSnapshot(body)) throw new Error('not a workspace');
  return body;
}

function decisionOf(res: { body: string }): Decision {
  const body = json(res);
  if (!isRecord(body) || typeof body.id !== 'string' || typeof body.status !== 'string') throw new Error('not a decision');
  const snapshotDecision = plane?.engine.snapshot('local').decisions.find((d) => d.id === body.id);
  if (!snapshotDecision) throw new Error('unknown decision');
  return snapshotDecision;
}

describe('the API', () => {
  test('the health check reports the runtime, store, billing, custody, deposits, and chain it runs with', async () => {
    plane = await testPlane();
    const res = await plane.app.inject({ method: 'GET', url: ROUTES.health });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toEqual({
      ok: true,
      mode: { runtime: 'scripted', store: 'memory', billing: 'disabled', custody: 'disabled', deposits: 'disabled', chain: 'base-sepolia' },
    });
  });

  test('a new user gets a paper workspace with the grant', async () => {
    plane = await testPlane();
    const s = snapshotOf(await plane.app.inject({ method: 'GET', url: ROUTES.workspace }));
    expect(s.profile.id).toBe('local');
    expect(s.treasury.mode).toBe('paper');
    expect(s.treasury.totalCents).toBe(100_000);
  });

  test('a message starts a turn whose reply lands in the workspace', async () => {
    plane = await testPlane();
    const events: AwaEvent[] = [];
    await plane.engine.subscribe('local', (e) => events.push(e));
    const res = await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'How are we doing?' } });
    expect(res.statusCode).toBe(200);
    const body = json(res);
    expect(isRecord(body) && typeof body.messageId === 'string').toBe(true);
    await plane.engine.idle('local');

    const types = events.map((e) => e.type);
    expect(types).toContain('message.created');
    expect(types).toContain('run.started');
    expect(types).toContain('message.delta');
    expect(types).toContain('message.done');
    expect(types).toContain('run.finished');
    const s = plane.engine.snapshot('local');
    const reply = s.messages.at(-1);
    expect(reply?.role).toBe('agent');
    expect(reply?.done).toBe(true);
    expect(reply?.text.length).toBeGreaterThan(0);
    expect(s.agentState).toBe('idle');
  });

  test('a message with no text is refused with a JSON error', async () => {
    plane = await testPlane();
    const missing = await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(json(missing)).toEqual({ error: expect.stringContaining('text') });
    const empty = await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: '   ' } });
    expect(empty.statusCode).toBe(400);
    expect(json(empty)).toEqual({ error: 'The message is empty' });
  });

  test('a decision above the auto-approve limit waits, and approving it executes it', async () => {
    plane = await testPlane({ runtime: new ProposingRuntime() });
    await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'Go' } });
    await plane.engine.idle('local');
    const waiting = plane.engine.snapshot('local').decisions.find((d) => d.status === 'awaiting_approval');
    expect(waiting?.amountCents).toBe(8_000);
    if (!waiting) return;

    const approved = await plane.app.inject({ method: 'POST', url: ROUTES.approve(waiting.id) });
    expect(approved.statusCode).toBe(200);
    expect(decisionOf(approved).status).toBe('executed');
    expect(plane.engine.snapshot('local').treasury.deployedCents).toBe(8_000);

    const again = await plane.app.inject({ method: 'POST', url: ROUTES.approve(waiting.id) });
    expect(again.statusCode).toBe(409);
    expect(json(again)).toEqual({ error: expect.stringContaining('not awaiting approval') });
  });

  test('rejecting a decision leaves the treasury untouched', async () => {
    plane = await testPlane({ runtime: new ProposingRuntime() });
    await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'Go' } });
    await plane.engine.idle('local');
    const waiting = plane.engine.snapshot('local').decisions.find((d) => d.status === 'awaiting_approval');
    if (!waiting) throw new Error('no decision to reject');
    const rejected = await plane.app.inject({ method: 'POST', url: ROUTES.reject(waiting.id) });
    expect(rejected.statusCode).toBe(200);
    expect(decisionOf(rejected).status).toBe('rejected');
    expect(plane.engine.snapshot('local').treasury.deployedCents).toBe(0);
  });

  test('an unknown decision is a 404', async () => {
    plane = await testPlane();
    const res = await plane.app.inject({ method: 'POST', url: ROUTES.approve('dec_nope') });
    expect(res.statusCode).toBe(404);
    expect(json(res)).toEqual({ error: expect.stringContaining('dec_nope') });
  });

  test('pause and resume report the new state', async () => {
    plane = await testPlane();
    expect(json(await plane.app.inject({ method: 'POST', url: ROUTES.pause }))).toEqual({ paused: true });
    expect(plane.engine.snapshot('local').paused).toBe(true);
    expect(json(await plane.app.inject({ method: 'POST', url: ROUTES.resume }))).toEqual({ paused: false });
  });

  test('connectors connect and disconnect, and a missing one is a 404', async () => {
    plane = await testPlane();
    const on = json(await plane.app.inject({ method: 'POST', url: ROUTES.connect('stripe') }));
    expect(isRecord(on) && on.status).toBe('connected');
    const off = json(await plane.app.inject({ method: 'POST', url: ROUTES.disconnect('stripe') }));
    expect(isRecord(off) && off.status).toBe('available');
    expect((await plane.app.inject({ method: 'POST', url: ROUTES.connect('nope') })).statusCode).toBe(404);
  });

  test('the policy takes valid limits and refuses unknown or out-of-range ones', async () => {
    plane = await testPlane();
    const ok = await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { autoApproveLimitCents: 2_500 } });
    expect(ok.statusCode).toBe(200);
    expect(json(ok)).toMatchObject({ autoApproveLimitCents: 2_500, protectedFraction: 0.4 });
    expect((await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { protectedFraction: 2 } })).statusCode).toBe(400);
    expect((await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { bogus: 1 } })).statusCode).toBe(400);
  });

  test('the user turns YOLO mode on with a stop loss through the policy route, and cannot turn the stop loss off', async () => {
    plane = await testPlane();
    const on = await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { autopilot: true, stopLossFraction: 0.1 } });
    expect(on.statusCode).toBe(200);
    expect(json(on)).toMatchObject({ autopilot: true, stopLossFraction: 0.1 });
    expect((await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { stopLossFraction: 0 } })).statusCode).toBe(400);
    expect((await plane.app.inject({ method: 'PUT', url: ROUTES.policy, payload: { autopilot: 'yes' } })).statusCode).toBe(400);
  });

  test('an unknown route is a JSON 404', async () => {
    plane = await testPlane();
    const res = await plane.app.inject({ method: 'GET', url: '/v1/nothing' });
    expect(res.statusCode).toBe(404);
    expect(json(res)).toEqual({ error: 'Not found' });
  });

  test('the site origin gets CORS headers and another origin does not', async () => {
    plane = await testPlane({ env: { AWA_SITE_URL: 'https://awa.example,https://preview.awa.example' } });
    const ok = await plane.app.inject({ method: 'GET', url: ROUTES.health, headers: { origin: 'https://preview.awa.example' } });
    expect(ok.headers['access-control-allow-origin']).toBe('https://preview.awa.example');
    const other = await plane.app.inject({ method: 'GET', url: ROUTES.health, headers: { origin: 'https://evil.example' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('authentication', () => {
  /** Accepts one token as user `u1`. */
  const oneToken: Authenticator = {
    mode: 'supabase',
    async verify(token) {
      return token === 'good' ? { id: 'u1', profile: { email: 'u1@example.com', name: 'Ada' } } : null;
    },
  };

  test('a request without a valid token is a 401 and touches no workspace', async () => {
    plane = await testPlane({ auth: oneToken });
    const none = await plane.app.inject({ method: 'GET', url: ROUTES.workspace });
    expect(none.statusCode).toBe(401);
    expect(json(none)).toEqual({ error: expect.any(String) });
    const bad = await plane.app.inject({ method: 'GET', url: ROUTES.workspace, headers: { authorization: 'Bearer bad' } });
    expect(bad.statusCode).toBe(401);
    expect(await plane.store.listUsers()).toEqual([]);
  });

  test('a valid token reaches that user’s own workspace, named from their profile', async () => {
    plane = await testPlane({ auth: oneToken });
    const res = await plane.app.inject({ method: 'GET', url: ROUTES.workspace, headers: { authorization: 'Bearer good' } });
    expect(res.statusCode).toBe(200);
    expect(snapshotOf(res).profile).toMatchObject({ id: 'u1', name: 'Ada' });
  });

  test('the health check needs no token', async () => {
    plane = await testPlane({ auth: oneToken });
    expect((await plane.app.inject({ method: 'GET', url: ROUTES.health })).statusCode).toBe(200);
  });
});

describe('the event stream', () => {
  /** Reads server-sent events from a live socket until `enough` says stop. */
  async function readEvents(url: string, headers: Record<string, string>, enough: (events: AwaEvent[]) => boolean): Promise<{ events: AwaEvent[]; raw: string; contentType: string | null }> {
    const controller = new AbortController();
    const res = await fetch(url, { headers, signal: controller.signal });
    const reader = res.body?.getReader();
    if (!reader) throw new Error('no body');
    const decoder = new TextDecoder();
    const events: AwaEvent[] = [];
    let raw = '';
    let buffer = '';
    const deadline = Date.now() + 5_000;
    while (!enough(events) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      raw += chunk;
      buffer += chunk;
      let end = buffer.indexOf('\n\n');
      while (end !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame.split('\n').find((l) => l.startsWith('data: '));
        if (data) {
          const parsed: unknown = JSON.parse(data.slice(6));
          if (isAwaEvent(parsed)) events.push(parsed);
        }
        end = buffer.indexOf('\n\n');
      }
    }
    controller.abort();
    return { events, raw, contentType: res.headers.get('content-type') };
  }

  test('streams events with their seq as the id, and replays from Last-Event-ID', async () => {
    plane = await testPlane({ heartbeatMs: 50 });
    await plane.app.listen({ port: 0, host: '127.0.0.1' });
    const address = plane.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const base = `http://127.0.0.1:${address.port}`;

    const start = (await plane.engine.workspace('local')).seq ?? 0;
    await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'Status?' } });
    await plane.engine.idle('local');

    const replay = await readEvents(`${base}${ROUTES.events}`, { 'Last-Event-ID': String(start) }, (e) => e.some((x) => x.type === 'run.finished'));
    expect(replay.contentType).toContain('text/event-stream');
    expect(replay.events[0]?.seq).toBe(start + 1);
    expect(replay.events.map((e) => e.seq)).toEqual(replay.events.map((_, i) => start + 1 + i));
    expect(replay.raw).toContain(`id: ${start + 1}\n`);

    const live = readEvents(`${base}${ROUTES.events}?token=anything`, {}, (e) => e.some((x) => x.type === 'message.done'));
    await new Promise((r) => setTimeout(r, 100));
    await plane.app.inject({ method: 'POST', url: ROUTES.messages, payload: { text: 'Again?' } });
    const got = await live;
    expect(got.events.some((e) => e.type === 'message.created')).toBe(true);
    expect(got.raw).toContain(': ping');
  });

  test('a stream without a valid token is refused', async () => {
    plane = await testPlane({ auth: { mode: 'supabase', verify: async () => null } });
    const res = await plane.app.inject({ method: 'GET', url: `${ROUTES.events}?token=bad` });
    expect(res.statusCode).toBe(401);
  });
});

describe('billing routes', () => {
  test('the billing page lists the plans with checkout off when Stripe is not configured', async () => {
    plane = await testPlane();
    const res = await plane.app.inject({ method: 'GET', url: ROUTES.billing });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ checkoutEnabled: false, invoices: [], subscription: { planId: 'free' } });
    const body = json(res);
    expect(isRecord(body) && Array.isArray(body.plans) && body.plans.length).toBe(3);
  });

  test('checkout, portal, and the webhook answer 501 without Stripe', async () => {
    plane = await testPlane();
    for (const [url, payload] of [
      [ROUTES.checkout, { planId: 'pro' }],
      [ROUTES.portal, {}],
    ] as const) {
      const res = await plane.app.inject({ method: 'POST', url, payload });
      expect(res.statusCode).toBe(501);
      expect(json(res)).toEqual({ error: expect.stringContaining('not configured') });
    }
    const hook = await plane.app.inject({ method: 'POST', url: ROUTES.stripeWebhook, payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(hook.statusCode).toBe(501);
  });

  test('a webhook with a bad signature is refused and changes nothing', async () => {
    plane = await testPlane({ env: { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test' }, stripe: new Stripe('sk_test_x') });
    await plane.engine.workspace('local');
    const before = plane.engine.snapshot('local').treasury.totalCents;
    const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: {} } });
    const unsigned = await plane.app.inject({ method: 'POST', url: ROUTES.stripeWebhook, payload, headers: { 'content-type': 'application/json' } });
    expect(unsigned.statusCode).toBe(400);
    const forged = await plane.app.inject({
      method: 'POST',
      url: ROUTES.stripeWebhook,
      payload,
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=deadbeef' },
    });
    expect(forged.statusCode).toBe(400);
    expect(json(forged)).toEqual({ error: 'Invalid Stripe signature.' });
    expect(plane.engine.snapshot('local').treasury.totalCents).toBe(before);
  });

  test('Stripe takes no deposits: the old deposit route does not exist', async () => {
    plane = await testPlane({ env: { STRIPE_SECRET_KEY: 'sk_test_x' }, stripe: new Stripe('sk_test_x') });
    const res = await plane.app.inject({ method: 'POST', url: ROUTES.deposit, payload: { amountCents: 5_000 } });
    expect(res.statusCode).toBe(404);
  });

  test('the wallet, deposits, and withdrawals answer 501 without custody', async () => {
    plane = await testPlane();
    const wallet = await plane.app.inject({ method: 'GET', url: ROUTES.wallet });
    expect(wallet.statusCode).toBe(501);
    expect(json(wallet)).toEqual({ error: expect.stringContaining('CDP_API_KEY_ID') });
    const deposit = await plane.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'USDC', method: 'direct' } });
    expect(deposit.statusCode).toBe(501);
    const withdrawal = await plane.app.inject({
      method: 'POST',
      url: ROUTES.withdrawals,
      payload: { amountCents: 1_000, address: '0x9F663335Cd6Ad02a37B633602E98866CF944124d', chain: 'base-sepolia' },
    });
    expect(withdrawal.statusCode).toBe(501);
    const hook = await plane.app.inject({ method: 'POST', url: ROUTES.cryptoWebhook, payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(hook.statusCode).toBe(501);
  });
});

describe('the cron route', () => {
  test('is off without a secret', async () => {
    plane = await testPlane();
    expect((await plane.app.inject({ method: 'POST', url: '/v1/internal/cron' })).statusCode).toBe(404);
  });

  test('refuses a wrong secret and runs a pass with the right one', async () => {
    plane = await testPlane({ env: { AWA_CRON_SECRET: 'cron-secret' } });
    await plane.engine.workspace('local');
    const wrong = await plane.app.inject({ method: 'POST', url: '/v1/internal/cron', headers: { 'x-cron-secret': 'nope' } });
    expect(wrong.statusCode).toBe(401);
    const right = await plane.app.inject({ method: 'POST', url: '/v1/internal/cron', headers: { authorization: 'Bearer cron-secret' } });
    expect(right.statusCode).toBe(200);
    expect(json(right)).toMatchObject({ users: 1, ticked: 1, woke: 1 });
    await plane.engine.idle('local');
  });
});
