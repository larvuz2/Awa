/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Stripe webhook, signed the way Stripe signs it, with no network: what a paid deposit and a
 * changed subscription do to the workspace, and that a delivery repeated changes nothing.
 * @module
 */
import Stripe from 'stripe';
import { afterEach, describe, expect, test } from 'vitest';
import { ROUTES } from '@awa/core';
import type { ControlPlane } from './app.ts';
import { planOfSubscription, subscriptionStatus } from './billing.ts';
import { testPlane } from './testkit.ts';

const SECRET = 'whsec_test_secret';
const stripe = new Stripe('sk_test_offline');

let plane: ControlPlane | undefined;

afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

async function billingPlane(): Promise<ControlPlane> {
  plane = await testPlane({ env: { STRIPE_SECRET_KEY: 'sk_test_offline', STRIPE_WEBHOOK_SECRET: SECRET }, stripe });
  await plane.engine.workspace('local');
  return plane;
}

/** Delivers an event as Stripe would: the JSON body and its signature header. */
async function deliver(p: ControlPlane, event: Record<string, unknown>) {
  const payload = JSON.stringify({ object: 'event', api_version: '2026-11-18', created: 1_790_000_000, livemode: false, ...event });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return p.app.inject({
    method: 'POST',
    url: ROUTES.stripeWebhook,
    payload,
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
  });
}

/** A completed deposit Checkout Session. */
function depositSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cs_test_deposit_1',
    object: 'checkout.session',
    mode: 'payment',
    payment_status: 'paid',
    currency: 'usd',
    amount_total: 2_500,
    created: 1_790_000_000,
    customer: 'cus_test_1',
    client_reference_id: 'local',
    metadata: { userId: 'local', kind: 'deposit', amountCents: '9999999' },
    ...overrides,
  };
}

/** A subscription to a plan by its price's lookup key. */
function subscription(status: string, lookupKey: string): Record<string, unknown> {
  return {
    id: 'sub_test_1',
    object: 'subscription',
    status,
    customer: 'cus_test_1',
    metadata: { userId: 'local' },
    items: { object: 'list', data: [{ id: 'si_1', current_period_end: 1_792_000_000, price: { id: 'price_1', lookup_key: lookupKey } }] },
  };
}

describe('the Stripe webhook', () => {
  test('a paid deposit takes the treasury live and credits the amount Stripe collected, once, however often it is delivered', async () => {
    const p = await billingPlane();
    const before = p.engine.snapshot('local').treasury.totalCents;
    const event = { id: 'evt_dep_1', type: 'checkout.session.completed', data: { object: depositSession() } };

    const first = await deliver(p, event);
    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ received: true });
    const again = await deliver(p, { ...event, id: 'evt_dep_1_retry' });
    expect(again.statusCode).toBe(200);

    const s = p.engine.snapshot('local');
    expect(before).toBeGreaterThan(0);
    expect(s.treasury).toMatchObject({ mode: 'live', totalCents: 2_500, contributedCents: 2_500 });
    const deposits = s.ledger.filter((e) => e.kind === 'deposit' && e.id === 'dep_cs_test_deposit_1');
    expect(deposits).toHaveLength(1);
    expect(deposits[0]?.verified).toBe(true);
    expect(await p.store.listInvoices('local')).toEqual([expect.objectContaining({ id: 'cs_test_deposit_1', amountCents: 2_500, status: 'paid' })]);
    expect(await p.store.userForStripeCustomer('cus_test_1')).toBe('local');
  });

  test('an unpaid deposit credits nothing until its payment succeeds', async () => {
    const p = await billingPlane();
    const before = p.engine.snapshot('local').treasury.totalCents;
    await deliver(p, { id: 'evt_a', type: 'checkout.session.completed', data: { object: depositSession({ payment_status: 'unpaid' }) } });
    expect(p.engine.snapshot('local').treasury.totalCents).toBe(before);
    await deliver(p, { id: 'evt_b', type: 'checkout.session.async_payment_succeeded', data: { object: depositSession() } });
    expect(p.engine.snapshot('local').treasury).toMatchObject({ mode: 'live', totalCents: 2_500 });
  });

  test('a deposit in another currency is ignored', async () => {
    const p = await billingPlane();
    const before = p.engine.snapshot('local').treasury.totalCents;
    const res = await deliver(p, { id: 'evt_eur', type: 'checkout.session.completed', data: { object: depositSession({ currency: 'eur' }) } });
    expect(res.statusCode).toBe(200);
    expect(p.engine.snapshot('local').treasury.totalCents).toBe(before);
  });

  test('a subscription update sets the plan, and its deletion returns the user to Starter', async () => {
    const p = await billingPlane();
    await deliver(p, { id: 'evt_s1', type: 'customer.subscription.updated', data: { object: subscription('active', 'awa_pro_monthly') } });
    let s = p.engine.snapshot('local');
    expect(s.subscription).toMatchObject({ planId: 'pro', status: 'active', computeBudgetCents: 3_000 });
    expect(s.subscription.renewsAt).toBe(new Date(1_792_000_000 * 1000).toISOString());
    expect(s.profile.planId).toBe('pro');

    await deliver(p, { id: 'evt_s2', type: 'customer.subscription.deleted', data: { object: subscription('canceled', 'awa_pro_monthly') } });
    s = p.engine.snapshot('local');
    expect(s.subscription).toMatchObject({ planId: 'free', status: 'canceled' });
  });

  test('a paid invoice is listed on the billing page', async () => {
    const p = await billingPlane();
    await p.store.setStripeCustomer('local', 'cus_test_1');
    await deliver(p, {
      id: 'evt_inv',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_test_1',
          object: 'invoice',
          customer: 'cus_test_1',
          amount_paid: 2_900,
          created: 1_790_000_000,
          hosted_invoice_url: 'https://invoice.stripe.com/i/test',
          status_transitions: { paid_at: 1_790_000_100 },
          lines: { object: 'list', data: [{ description: '1 × AWA Pro' }] },
        },
      },
    });
    const res = await p.app.inject({ method: 'GET', url: ROUTES.billing });
    expect(JSON.parse(res.body)).toMatchObject({
      checkoutEnabled: true,
      invoices: [{ id: 'in_test_1', amountCents: 2_900, description: '1 × AWA Pro', url: 'https://invoice.stripe.com/i/test' }],
    });
  });

  test('an event of a type AWA does not use is acknowledged', async () => {
    const p = await billingPlane();
    const res = await deliver(p, { id: 'evt_x', type: 'customer.created', data: { object: { id: 'cus_x', object: 'customer' } } });
    expect(res.statusCode).toBe(200);
  });
});

describe('plans and statuses', () => {
  test('a subscription’s plan comes from its metadata, else its lookup key, and never names Starter', () => {
    const fromKey = new Stripe('sk_test_x').webhooks.constructEvent(
      JSON.stringify({ id: 'evt', object: 'event', type: 'customer.subscription.updated', data: { object: subscription('active', 'awa_max_monthly') } }),
      stripe.webhooks.generateTestHeaderString({
        payload: JSON.stringify({ id: 'evt', object: 'event', type: 'customer.subscription.updated', data: { object: subscription('active', 'awa_max_monthly') } }),
        secret: SECRET,
      }),
      SECRET,
    );
    if (fromKey.type !== 'customer.subscription.updated') throw new Error('wrong event');
    expect(planOfSubscription({ ...fromKey.data.object, metadata: {} })).toBe('max');
    expect(planOfSubscription({ ...fromKey.data.object, metadata: { planId: 'pro' } })).toBe('pro');
    expect(planOfSubscription({ ...fromKey.data.object, metadata: { planId: 'free' } })).toBe('max');
  });

  test('Stripe’s statuses map to AWA’s', () => {
    expect(subscriptionStatus('active')).toBe('active');
    expect(subscriptionStatus('trialing')).toBe('trialing');
    expect(subscriptionStatus('unpaid')).toBe('past_due');
    expect(subscriptionStatus('incomplete')).toBe('past_due');
    expect(subscriptionStatus('incomplete_expired')).toBe('canceled');
    expect(subscriptionStatus('canceled')).toBe('canceled');
  });
});
