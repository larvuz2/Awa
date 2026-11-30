/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The HTTP API: every route of `ROUTES` (`core/src/api.ts`), on Fastify.
 *
 * Every route but the health check, the two webhooks, and the cron route resolves the caller
 * from their bearer token first and acts on that user's workspace only; the event stream reads the
 * token from its `token` query parameter, since a browser's `EventSource` cannot send headers.
 * Bodies are parsed with Zod where they enter. Errors are JSON `{ error }`: a refusal the engine or
 * billing explains carries its own status and message, and anything else is a 500 whose detail
 * goes to the log, not the response.
 *
 * **The event stream** (`GET /v1/events`) is server-sent events. Each event is one `data:` line of
 * the {@link AwaEvent} as JSON with its `seq` as the event's `id`, so a browser that reconnects
 * sends `Last-Event-ID` and the engine replays what it missed (`engine.subscribe(user, listener,
 * sinceSeq)`) before going live, with no gap and no repeat. A first connection may pass `since` (the
 * `seq` of the snapshot it loaded) for the same effect. A comment every 15 seconds keeps proxies and
 * load balancers from closing an idle stream.
 *
 * **The webhooks** (Stripe's, and the deposit provider's at `POST /v1/crypto/webhook`) read their
 * bodies as raw bytes, in a scope of their own, since each signature is over the exact bytes sent. A
 * deposit notification whose signature does not verify is answered 401 before its body is read.
 *
 * **Money routes.** The wallet, deposits, withdrawals, and paying a plan from the balance are the
 * user's own actions, through {@link CryptoRails}; no tool of the agent reaches them. Without
 * custody they answer 501.
 *
 * **CORS** allows the site's origins (`AWA_SITE_URL`, comma-separated) and nothing else.
 * @module
 */
import { timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CRON_SECRET_HEADER, EngineError, ROUTES, userPolicyPatchSchema, type AwaEvent, type EngineApi, type ErrorResponse, type HealthResponse } from '@awa/core';
import { bearer, type AuthUser, type Authenticator } from './auth.ts';
import type { Billing } from './billing.ts';
import type { Mode } from './config.ts';
import { SignatureError } from './crypto/provider.ts';
import type { CryptoRails } from './crypto/rails.ts';
import { HttpError, messageOf } from './errors.ts';
import type { Scheduler } from './scheduler.ts';

/** How often the event stream sends a keep-alive comment. */
export const HEARTBEAT_MS = 15_000;

/** What the server is built from. */
export interface ServerDeps {
  engine: EngineApi;
  auth: Authenticator;
  billing: Billing;
  rails: CryptoRails;
  scheduler: Pick<Scheduler, 'runOnce'>;
  mode: Mode;
  siteUrls: string[];
  cronSecret?: string;
  /** The logger requests log to; none for tests. */
  logger?: FastifyBaseLogger;
  heartbeatMs?: number;
}

const messageBody = z.object({ text: z.string() });
const checkoutBody = z.object({ planId: z.enum(['free', 'pro', 'max']) });
const createDepositBody = z.object({
  asset: z.string().trim().min(1).max(16),
  method: z.enum(['direct', 'invoice']),
  amountCents: z.number().int().positive().max(100_000_000).optional(),
});
const createWithdrawalBody = z.object({
  amountCents: z.number().int().positive(),
  address: z.string().trim().min(1).max(100),
  chain: z.enum(['base', 'base-sepolia']),
});
const idParams = z.object({ id: z.string().min(1).max(200) });
const eventsQuery = z.object({ token: z.string().optional(), since: z.coerce.number().int().min(0).optional() });

/** A route path of `ROUTES` with its id as a Fastify parameter. */
function withId(route: (id: string) => string): string {
  return route('ID').replace('ID', ':id');
}

/**
 * Parses a request part with a schema.
 *
 * @throws {HttpError} 400 naming what is wrong.
 */
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return result.data;
}

/** Whether two secrets are equal, in time that does not depend on where they differ. */
function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Builds the server; it is not listening yet.
 *
 * @param deps What the routes call.
 * @returns The Fastify instance, for `listen` or `inject`.
 */
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { engine, auth, billing, rails } = deps;
  // Streams never go idle, so a shutdown closes every connection rather than wait on them; browsers reconnect with Last-Event-ID.
  const options = { trustProxy: true, forceCloseConnections: true, disableRequestLogging: true } as const;
  const app = deps.logger ? Fastify({ ...options, loggerInstance: deps.logger }) : Fastify({ ...options, logger: false });
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  /** Open event streams, ended when the server closes. */
  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const end of [...streams]) end();
  });

  // Requests are logged by path only: the event stream's token travels in its query string.
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      { method: request.method, path: request.url.split('?')[0], status: reply.statusCode, ms: Math.round(reply.elapsedTime) },
      'request',
    );
  });

  await app.register(cors, {
    origin: deps.siteUrls,
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Last-Event-ID'],
    maxAge: 600,
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof SignatureError) {
      void reply.status(401).send({ error: error.message } satisfies ErrorResponse);
      return;
    }
    if (error instanceof HttpError || error instanceof EngineError) {
      void reply.status(error.status).send({ error: error.message } satisfies ErrorResponse);
      return;
    }
    const status = statusOf(error);
    if (status !== undefined && status >= 400 && status < 500) {
      void reply.status(status).send({ error: messageOf(error) } satisfies ErrorResponse);
      return;
    }
    request.log.error({ err: error }, 'request failed');
    void reply.status(500).send({ error: 'Something went wrong on our side.' } satisfies ErrorResponse);
  });
  app.setNotFoundHandler((_request, reply) => {
    void reply.status(404).send({ error: 'Not found' } satisfies ErrorResponse);
  });

  /** The caller, with their workspace loaded; 401 without a valid token. */
  async function caller(request: FastifyRequest, token = bearer(request.headers.authorization)): Promise<AuthUser> {
    const user = await auth.verify(token);
    if (!user) throw new HttpError(401, 'Sign in again: the session is missing or expired.');
    await engine.workspace(user.id, user.profile);
    return user;
  }

  /** The caller as billing needs them. */
  async function billingUser(request: FastifyRequest) {
    const user = await caller(request);
    const s = await engine.workspace(user.id);
    return { id: user.id, profile: s.profile, subscription: s.subscription };
  }

  app.get(ROUTES.health, async (): Promise<HealthResponse> => ({
    ok: true,
    mode: {
      runtime: deps.mode.runtime,
      store: deps.mode.store,
      billing: deps.mode.billing,
      custody: deps.mode.custody,
      deposits: deps.mode.deposits,
      chain: deps.mode.chain,
    },
  }));

  app.get(ROUTES.workspace, async (request) => {
    const user = await caller(request);
    return engine.workspace(user.id);
  });

  app.get(ROUTES.events, async (request, reply) => {
    const q = parse(eventsQuery, request.query);
    const user = await caller(request, q.token ?? bearer(request.headers.authorization));
    const header = request.headers['last-event-id'];
    const lastId = Number.parseInt(Array.isArray(header) ? (header[0] ?? '') : (header ?? ''), 10);
    const since = Number.isSafeInteger(lastId) && lastId >= 0 ? lastId : q.since;
    stream(request, reply, user.id, since);
  });

  /** Hands the connection over to the event stream until the client goes away. */
  function stream(request: FastifyRequest, reply: FastifyReply, userId: string, since: number | undefined): void {
    reply.hijack();
    const res = reply.raw;
    // Headers set before the hijack (CORS) are not written by Fastify any more, so copy them over.
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) res.setHeader(name, typeof value === 'number' ? String(value) : value);
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    let open = true;
    let unsubscribe: (() => void) | undefined;
    const send = (event: AwaEvent): void => {
      if (open) res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (open) res.write(': ping\n\n');
    }, heartbeatMs);
    const close = (): void => {
      if (!open) return;
      open = false;
      streams.delete(end);
      clearInterval(heartbeat);
      unsubscribe?.();
    };
    const end = (): void => {
      close();
      res.end();
    };
    streams.add(end);
    request.raw.on('close', close);
    res.on('error', close);
    engine
      .subscribe(userId, send, since)
      .then((off) => {
        if (open) unsubscribe = off;
        else off();
      })
      .catch((error: unknown) => {
        request.log.error({ err: error }, 'event stream failed');
        end();
      });
  }

  app.post(ROUTES.messages, async (request) => {
    const user = await caller(request);
    const body = parse(messageBody, request.body);
    return engine.sendMessage(user.id, body.text);
  });

  app.post(ROUTES.pause, async (request) => {
    const user = await caller(request);
    return { paused: await engine.setPaused(user.id, true) };
  });

  app.post(ROUTES.resume, async (request) => {
    const user = await caller(request);
    return { paused: await engine.setPaused(user.id, false) };
  });

  app.post(withId(ROUTES.approve), async (request) => {
    const user = await caller(request);
    return engine.approve(user.id, parse(idParams, request.params).id);
  });

  app.post(withId(ROUTES.reject), async (request) => {
    const user = await caller(request);
    return engine.reject(user.id, parse(idParams, request.params).id);
  });

  app.post(withId(ROUTES.connect), async (request) => {
    const user = await caller(request);
    return engine.setConnector(user.id, parse(idParams, request.params).id, true);
  });

  app.post(withId(ROUTES.disconnect), async (request) => {
    const user = await caller(request);
    return engine.setConnector(user.id, parse(idParams, request.params).id, false);
  });

  app.put(ROUTES.policy, async (request) => {
    const user = await caller(request);
    return engine.updatePolicy(user.id, parse(userPolicyPatchSchema, request.body ?? {}));
  });

  app.get(ROUTES.billing, async (request) => billing.snapshot(await billingUser(request)));

  app.post(ROUTES.checkout, async (request) => {
    const user = await billingUser(request);
    return billing.checkout(user, parse(checkoutBody, request.body).planId);
  });

  app.post(ROUTES.portal, async (request) => billing.portal(await billingUser(request)));

  app.post(ROUTES.payFromBalance, async (request) => {
    const user = await caller(request);
    return rails.payFromBalance(user.id, parse(checkoutBody, request.body).planId);
  });

  app.get(ROUTES.wallet, async (request) => {
    const user = await caller(request);
    return rails.wallet(user.id);
  });

  app.post(ROUTES.deposits, async (request) => {
    const user = await caller(request);
    return rails.createDeposit(user.id, parse(createDepositBody, request.body));
  });

  app.post(ROUTES.withdrawals, async (request) => {
    const user = await caller(request);
    return rails.withdraw(user.id, parse(createWithdrawalBody, request.body));
  });

  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_request, body, done) => done(null, body));
    raw.post(ROUTES.stripeWebhook, async (request) => {
      const body: unknown = request.body;
      const signature = request.headers['stripe-signature'];
      return billing.webhook(Buffer.isBuffer(body) ? body : Buffer.alloc(0), Array.isArray(signature) ? signature[0] : signature);
    });
    raw.post(ROUTES.cryptoWebhook, async (request) => {
      const body: unknown = request.body;
      return rails.notification(Buffer.isBuffer(body) ? body : Buffer.alloc(0), request.headers);
    });
  });

  app.post(ROUTES.cron, async (request) => {
    if (!deps.cronSecret) throw new HttpError(404, 'Not found');
    const header = request.headers[CRON_SECRET_HEADER];
    const given = bearer(request.headers.authorization) ?? (Array.isArray(header) ? header[0] : header);
    if (!sameSecret(given, deps.cronSecret)) throw new HttpError(401, 'Wrong cron secret.');
    return deps.scheduler.runOnce();
  });

  return app;
}

/** The HTTP status an error carries (Fastify's own errors carry `statusCode`), if any. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
}
