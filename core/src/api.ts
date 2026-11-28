/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The control plane's HTTP contract, the one place its routes and bodies are named.
 *
 * Every route but the Stripe webhook and the health check takes the user's Supabase access token as
 * `Authorization: Bearer <token>`; the event stream, which an `EventSource` cannot give headers,
 * takes it as the `token` query parameter instead. A control plane without Supabase configured runs
 * as one local user and ignores the token, which is how `npm run dev` works with no accounts.
 *
 * | Method | Path | Body | Returns |
 * | --- | --- | --- | --- |
 * | GET | `/v1/health` | | `{ ok, mode }` |
 * | GET | `/v1/workspace` | | {@link WorkspaceSnapshot} |
 * | GET | `/v1/events` | | `text/event-stream` of {@link AwaEvent} |
 * | POST | `/v1/messages` | {@link SendMessageBody} | `{ messageId }` |
 * | POST | `/v1/agent/pause`, `/v1/agent/resume` | | `{ paused }` |
 * | POST | `/v1/decisions/:id/approve`, `/v1/decisions/:id/reject` | | {@link Decision} |
 * | POST | `/v1/connectors/:id/connect`, `/v1/connectors/:id/disconnect` | | {@link Connector} |
 * | PUT | `/v1/policy` | `Partial<RiskPolicy>` | {@link RiskPolicy} |
 * | GET | `/v1/billing` | | {@link BillingSnapshot} |
 * | POST | `/v1/billing/checkout` | {@link CheckoutBody} | {@link RedirectResponse} |
 * | POST | `/v1/billing/deposit` | {@link DepositBody} | {@link RedirectResponse} |
 * | POST | `/v1/billing/portal` | | {@link RedirectResponse} |
 * | POST | `/v1/stripe/webhook` | Stripe's signed event | `{ received }` |
 * | POST | `/v1/internal/cron` | | the scheduler's run summary |
 *
 * The health check answers {@link HealthResponse}. The cron route is for Google Cloud Scheduler: it
 * takes the deployment's `AWA_CRON_SECRET` as the `x-cron-secret` header (or as a bearer token)
 * instead of a user's token, and does not exist on a deployment without the secret.
 * @module
 */
import type { PlanId } from './types.ts';

/** The routes, so neither side spells one by hand. */
export const ROUTES = {
  health: '/v1/health',
  workspace: '/v1/workspace',
  events: '/v1/events',
  messages: '/v1/messages',
  pause: '/v1/agent/pause',
  resume: '/v1/agent/resume',
  approve: (id: string) => `/v1/decisions/${encodeURIComponent(id)}/approve`,
  reject: (id: string) => `/v1/decisions/${encodeURIComponent(id)}/reject`,
  connect: (id: string) => `/v1/connectors/${encodeURIComponent(id)}/connect`,
  disconnect: (id: string) => `/v1/connectors/${encodeURIComponent(id)}/disconnect`,
  policy: '/v1/policy',
  billing: '/v1/billing',
  checkout: '/v1/billing/checkout',
  deposit: '/v1/billing/deposit',
  portal: '/v1/billing/portal',
  stripeWebhook: '/v1/stripe/webhook',
  cron: '/v1/internal/cron',
} as const;

/** The header the cron route reads its shared secret from. */
export const CRON_SECRET_HEADER = 'x-cron-secret';

/** What the health check answers: whether the control plane is up, and which integrations it runs. */
export interface HealthResponse {
  ok: true;
  mode: {
    runtime: 'claude-agent-sdk' | 'scripted';
    store: 'supabase' | 'file' | 'memory';
    billing: 'stripe' | 'disabled';
  };
}

/** A message from the user to their agent. */
export interface SendMessageBody {
  text: string;
}

/** Start a subscription to a plan. */
export interface CheckoutBody {
  planId: PlanId;
}

/** Add money to the treasury. */
export interface DepositBody {
  amountCents: number;
}

/** Where to send the browser next (Stripe Checkout or the billing portal). */
export interface RedirectResponse {
  url: string;
}

/** The body of every error response. */
export interface ErrorResponse {
  error: string;
}
