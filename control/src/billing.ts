/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Billing through Stripe: plans, deposits into the treasury, the customer portal, and the webhook
 * that tells the engine what was paid.
 *
 * **Plans.** A plan's price is found by its lookup key (`priceLookupKey`, `awa_pro_monthly`), never
 * by an id in code or configuration. When no active price has the key, or the one that has it no
 * longer matches the catalog's amount, a product and a monthly price are created with that key
 * (`transfer_lookup_key`, so the newest price takes it over). A fresh Stripe account therefore works
 * with no dashboard setup, and a price changed in `catalog.json` reaches Stripe on the next checkout.
 *
 * **Deposits.** A deposit is a one-time Checkout Session in payment mode for the amount the user
 * typed, with `metadata.kind = 'deposit'`. Payment methods are not named in the session: Stripe
 * offers whatever the operator turned on in the dashboard's payment method settings (cards, wallets,
 * Link, bank debits, and so on). Turning on "Crypto" there makes stablecoin (digital-dollar)
 * payments available to depositors with no change to this code; Stripe settles them in USD like any
 * other method. Only a plan that allows live capital may deposit real money.
 *
 * **Webhook.** Stripe's signature is checked against the raw request body before anything is read
 * from it. Money is credited from what Stripe reports it collected (`amount_total`), never from the
 * amount the browser asked for, and only once it is `paid` (a delayed method completes later as
 * `checkout.session.async_payment_succeeded`). Every handler is idempotent: the engine's deposit is
 * keyed by the Checkout Session's id and an invoice is recorded once by its id, so an event Stripe
 * delivers twice changes nothing the second time.
 *
 * Without `STRIPE_SECRET_KEY` the snapshot still lists the plans, with `checkoutEnabled: false`, and
 * every checkout, deposit, and portal request answers 501, which the site's demo shows as "checkout
 * is not configured".
 * @module
 */
import Stripe from 'stripe';
import {
  CATALOG,
  planById,
  priceLookupKey,
  type BillingSnapshot,
  type EngineApi,
  type PlanId,
  type Profile,
  type RedirectResponse,
  type Subscription,
} from '@awa/core';
import { HttpError } from './errors.ts';
import type { ControlStore } from './stores/types.ts';

/** The smallest deposit, in cents. */
export const MIN_DEPOSIT_CENTS = 1_000;

/** The largest deposit one Checkout Session takes, in cents (Stripe's own ceiling is just under $1M). */
export const MAX_DEPOSIT_CENTS = 9_999_999;

/** What the billing service is built from. */
export interface BillingOptions {
  engine: EngineApi;
  store: ControlStore;
  /** The site's canonical origin, where Checkout returns. */
  siteUrl: string;
  /** Absent when Stripe is not configured. */
  stripe?: Stripe;
  webhookSecret?: string;
  log: { info(msg: string): void; warn(msg: string): void };
}

/** The user a billing call is for. */
export interface BillingUser {
  id: string;
  profile: Pick<Profile, 'email' | 'name' | 'planId'>;
  subscription: Subscription;
}

/** Plans, checkout, deposits, the portal, and the webhook. */
export class Billing {
  private readonly prices = new Map<PlanId, string>();

  constructor(private readonly opts: BillingOptions) {}

  /** Whether checkout works on this deployment. */
  get enabled(): boolean {
    return this.opts.stripe !== undefined;
  }

  /**
   * What the billing page reads.
   *
   * @param user The user.
   * @returns Their subscription, every plan, and their invoices, newest first.
   */
  async snapshot(user: BillingUser): Promise<BillingSnapshot> {
    const invoices = await this.opts.store.listInvoices(user.id);
    return {
      subscription: user.subscription,
      plans: CATALOG.plans,
      invoices: [...invoices].sort((a, b) => b.at.localeCompare(a.at)),
      checkoutEnabled: this.enabled,
    };
  }

  /**
   * Starts a subscription to a paid plan, or sends a subscriber to the portal to change theirs.
   *
   * @throws {HttpError} 501 without Stripe; 400 for the free plan.
   */
  async checkout(user: BillingUser, planId: PlanId): Promise<RedirectResponse> {
    const stripe = this.require();
    const plan = planById(planId);
    if (plan.id !== planId || plan.priceMonthlyCents <= 0) throw new HttpError(400, 'Choose a paid plan to check out.');
    const current = user.subscription;
    if (current.planId !== 'free' && (current.status === 'active' || current.status === 'trialing' || current.status === 'past_due')) {
      return this.portal(user);
    }
    const customer = await this.customer(user);
    const price = await this.price(planId);
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      client_reference_id: user.id,
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      metadata: { userId: user.id, kind: 'subscription', planId },
      subscription_data: { metadata: { userId: user.id, planId } },
      success_url: this.returnUrl('success'),
      cancel_url: this.returnUrl('canceled'),
    });
    if (!session.url) throw new HttpError(502, 'Stripe did not return a checkout address.');
    return { url: session.url };
  }

  /**
   * Starts a deposit into the treasury.
   *
   * @param amountCents What the user wants to put in.
   * @throws {HttpError} 501 without Stripe; 400 for an amount out of range; 403 on a plan without
   *   live capital.
   */
  async deposit(user: BillingUser, amountCents: number): Promise<RedirectResponse> {
    const stripe = this.require();
    if (!Number.isSafeInteger(amountCents) || amountCents < MIN_DEPOSIT_CENTS || amountCents > MAX_DEPOSIT_CENTS) {
      throw new HttpError(400, `Deposits are between $${MIN_DEPOSIT_CENTS / 100} and $${Math.floor(MAX_DEPOSIT_CENTS / 100).toLocaleString('en-US')}.`);
    }
    if (!planById(user.profile.planId).live) throw new HttpError(403, 'Deposits of real money need a plan with live capital.');
    const customer = await this.customer(user);
    const metadata = { userId: user.id, kind: 'deposit', amountCents: String(amountCents) };
    // No `payment_method_types`: Stripe shows the methods enabled in the dashboard (see the module docblock).
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer,
      client_reference_id: user.id,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: amountCents,
            product_data: { name: `${CATALOG.brand} treasury deposit`, description: 'Funds your agent may put to work within your limits.' },
          },
        },
      ],
      metadata,
      payment_intent_data: { metadata, description: `${CATALOG.brand} treasury deposit` },
      success_url: this.returnUrl('success'),
      cancel_url: this.returnUrl('canceled'),
    });
    if (!session.url) throw new HttpError(502, 'Stripe did not return a checkout address.');
    return { url: session.url };
  }

  /**
   * Opens Stripe's customer portal: payment methods, invoices, plan changes, cancellation.
   *
   * @throws {HttpError} 501 without Stripe.
   */
  async portal(user: BillingUser): Promise<RedirectResponse> {
    const stripe = this.require();
    const customer = await this.customer(user);
    const session = await stripe.billingPortal.sessions.create({ customer, return_url: `${this.opts.siteUrl}/app/` });
    return { url: session.url };
  }

  /**
   * Handles one webhook delivery.
   *
   * @param rawBody The request body exactly as received; the signature covers its bytes.
   * @param signature The `Stripe-Signature` header.
   * @throws {HttpError} 501 without Stripe or a webhook secret; 400 for a bad signature.
   */
  async webhook(rawBody: Buffer, signature: string | undefined): Promise<{ received: true }> {
    const stripe = this.require();
    const secret = this.opts.webhookSecret;
    if (!secret) throw new HttpError(501, 'STRIPE_WEBHOOK_SECRET is not set on this deployment.');
    if (!signature) throw new HttpError(400, 'Missing Stripe-Signature header.');
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      throw new HttpError(400, 'Invalid Stripe signature.');
    }
    await this.handle(event);
    // Stripe stops retrying once it has a 2xx, so what the event recorded is written first.
    await this.opts.store.flush();
    return { received: true };
  }

  /** Applies a verified event. */
  private async handle(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await this.completed(event.data.object);
        return;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await this.subscriptionChanged(event.data.object, event.type === 'customer.subscription.deleted');
        return;
      case 'invoice.paid':
        await this.invoicePaid(event.data.object);
        return;
      default:
        return;
    }
  }

  /** A Checkout Session finished: credit a paid deposit, or record a new subscription. */
  private async completed(session: Stripe.Checkout.Session): Promise<void> {
    const userId = session.metadata?.userId ?? session.client_reference_id ?? null;
    if (!userId) {
      this.opts.log.warn(`billing: checkout session ${session.id} names no user; ignored`);
      return;
    }
    const customer = idOf(session.customer);
    if (customer) await this.opts.store.setStripeCustomer(userId, customer);

    if (session.mode === 'payment' && session.metadata?.kind === 'deposit') {
      if (session.payment_status !== 'paid') return;
      const amount = session.amount_total;
      if (session.currency !== 'usd' || amount === null || !Number.isSafeInteger(amount) || amount <= 0) {
        this.opts.log.warn(`billing: deposit session ${session.id} has no usable USD amount; ignored`);
        return;
      }
      await this.opts.engine.deposit(userId, amount, session.id, { live: true });
      await this.opts.store.recordInvoice(userId, {
        id: session.id,
        at: new Date(session.created * 1000).toISOString(),
        description: 'Treasury deposit',
        amountCents: amount,
        status: 'paid',
      });
      this.opts.log.info(`billing: deposit of ${amount} cents credited (${session.id})`);
      return;
    }

    if (session.mode === 'subscription' && this.opts.stripe) {
      const id = idOf(session.subscription);
      if (!id) return;
      const subscription = await this.opts.stripe.subscriptions.retrieve(id);
      await this.subscriptionChanged(subscription, false, userId);
    }
  }

  /** A subscription was created, changed, or ended: tell the engine the plan. */
  private async subscriptionChanged(sub: Stripe.Subscription, deleted: boolean, knownUser?: string): Promise<void> {
    const userId = knownUser ?? sub.metadata?.userId ?? (await this.userOf(sub.customer));
    if (!userId) {
      this.opts.log.warn(`billing: subscription ${sub.id} has no known user; ignored`);
      return;
    }
    const item = sub.items.data[0];
    const planId = planOfSubscription(sub);
    if (deleted || !planId) {
      await this.opts.engine.setPlan(userId, 'free', 'canceled');
      return;
    }
    const renewsAt = item ? new Date(item.current_period_end * 1000).toISOString() : undefined;
    await this.opts.engine.setPlan(userId, planId, subscriptionStatus(sub.status), renewsAt);
  }

  /** An invoice was paid: list it on the billing page. */
  private async invoicePaid(invoice: Stripe.Invoice): Promise<void> {
    const userId = await this.userOf(invoice.customer);
    if (!userId || !invoice.id) return;
    await this.opts.store.recordInvoice(userId, {
      id: invoice.id,
      at: new Date((invoice.status_transitions?.paid_at ?? invoice.created) * 1000).toISOString(),
      description: invoice.lines.data[0]?.description ?? `${CATALOG.brand} subscription`,
      amountCents: invoice.amount_paid,
      status: 'paid',
      url: invoice.hosted_invoice_url ?? undefined,
    });
  }

  /** The user a Stripe customer belongs to. */
  private async userOf(customer: string | Stripe.Customer | Stripe.DeletedCustomer | null): Promise<string | null> {
    const id = idOf(customer);
    return id ? this.opts.store.userForStripeCustomer(id) : null;
  }

  /** The user's Stripe customer, created on first need. */
  private async customer(user: BillingUser): Promise<string> {
    const stripe = this.require();
    const known = await this.opts.store.getStripeCustomer(user.id);
    if (known) return known;
    const created = await stripe.customers.create({
      email: user.profile.email || undefined,
      name: user.profile.name || undefined,
      metadata: { userId: user.id },
    });
    await this.opts.store.setStripeCustomer(user.id, created.id);
    return created.id;
  }

  /** The price of a plan, found by its lookup key and created when missing or out of date. */
  private async price(planId: PlanId): Promise<string> {
    const cached = this.prices.get(planId);
    if (cached) return cached;
    const stripe = this.require();
    const plan = planById(planId);
    const lookupKey = priceLookupKey(planId);
    const found = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
    const existing = found.data[0];
    let id: string;
    if (existing && existing.unit_amount === plan.priceMonthlyCents && existing.currency === 'usd' && existing.recurring?.interval === 'month') {
      id = existing.id;
    } else {
      const product =
        existing && typeof existing.product === 'string'
          ? existing.product
          : (await stripe.products.create({ name: `${CATALOG.brand} ${plan.name}`, description: plan.tagline, metadata: { planId } })).id;
      const created = await stripe.prices.create({
        product,
        currency: 'usd',
        unit_amount: plan.priceMonthlyCents,
        recurring: { interval: 'month' },
        lookup_key: lookupKey,
        transfer_lookup_key: true,
        metadata: { planId },
      });
      this.opts.log.info(`billing: created Stripe price ${lookupKey} at ${plan.priceMonthlyCents} cents a month`);
      id = created.id;
    }
    this.prices.set(planId, id);
    return id;
  }

  private returnUrl(outcome: 'success' | 'canceled'): string {
    return `${this.opts.siteUrl}/app/?billing=${outcome}`;
  }

  private require(): Stripe {
    if (!this.opts.stripe) throw new HttpError(501, 'Checkout is not configured on this deployment (STRIPE_SECRET_KEY is not set).');
    return this.opts.stripe;
  }
}

/** The id of an expandable Stripe field. */
function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

/**
 * The plan a subscription is for: its metadata, else its price's lookup key.
 *
 * @returns The plan, or `null` when neither names a paid plan of the catalog.
 */
export function planOfSubscription(sub: Stripe.Subscription): PlanId | null {
  const named = sub.metadata?.planId;
  const fromKey = sub.items.data[0]?.price.lookup_key?.match(/^awa_([a-z]+)_monthly$/)?.[1];
  for (const candidate of [named, fromKey]) {
    const plan = CATALOG.plans.find((p) => p.id === candidate && p.priceMonthlyCents > 0);
    if (plan) return plan.id;
  }
  return null;
}

/**
 * Stripe's subscription status as AWA's.
 *
 * @param status Stripe's.
 * @returns AWA's: `unpaid`, `incomplete`, and `paused` read as `past_due` (the plan is not paid
 *   for), `incomplete_expired` as `canceled`.
 */
export function subscriptionStatus(status: Stripe.Subscription.Status): Subscription['status'] {
  switch (status) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    default:
      return 'past_due';
  }
}

