/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The {@link DepositProvider} on NOWPayments (https://nowpayments.io), through its REST API
 * (https://documenter.getpostman.com/view/7907941/2s93JusNJt).
 *
 * **A payment per deposit, paid out to the user's wallet.** `POST /v1/payment` takes the dollar
 * amount (`price_amount`, `price_currency: usd`), the coin the user pays in (`pay_currency`), and,
 * per payment, where the proceeds go: `payout_address` (the user's own wallet) and
 * `payout_currency` (USDC on Base, `NOWPAYMENTS_PAYOUT_CURRENCY`). It answers the address and
 * amount to pay (`pay_address`, `pay_amount`). The per-payment payout fields are the ones
 * NOWPayments' own client sends (`@nowpaymentsio/nowpayments-api-js`, `createPayment`); the
 * hosted-invoice endpoint takes no payout address, so it is not used.
 *
 * **Notifications** (IPN) arrive as a POST with `x-nowpayments-sig`: the HMAC-SHA512, in hex, of
 * the body's JSON with its keys sorted at every depth, keyed with the IPN secret
 * (`NOWPAYMENTS_IPN_SECRET`), as NOWPayments' Node example computes it. The signature is compared
 * in constant time before anything is read; then only the payment's id is taken from the body, and
 * its state is read back from `GET /v1/payment/:id`, so even a notification that verified cannot
 * make AWA believe a state NOWPayments does not report.
 *
 * **Statuses**, NOWPayments' to AWA's (`DepositStatus`):
 *
 * | NOWPayments | AWA |
 * | --- | --- |
 * | `waiting` | `awaiting_payment` |
 * | `confirming`, `confirmed`, `partially_paid` | `confirming` |
 * | `sending` | `converting` |
 * | `finished` | `credited`, once the payout's transfer is read on-chain |
 * | `expired` | `expired` |
 * | `failed`, `refunded` | `failed` |
 *
 * `partially_paid` stays open: the payer may still send the rest, and whatever NOWPayments does pay
 * out to the wallet is credited from the chain like any transfer.
 * @module
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isHex } from 'viem';
import type { DepositAsset, DepositStatus } from '@awa/core';
import { HttpError } from '../errors.ts';
import { SignatureError, type DepositProvider, type PaymentRequest, type ProviderPayment } from './provider.ts';

/** NOWPayments' API. */
export const NOWPAYMENTS_API = 'https://api.nowpayments.io';

/**
 * The NOWPayments ticker of each catalog coin. USDT is taken on Tron, its most used network; USDC
 * and ETH on Ethereum (on Base they are sent straight to the wallet instead).
 */
export const NOWPAYMENTS_TICKERS: Readonly<Record<string, string>> = {
  BTC: 'btc',
  ETH: 'eth',
  SOL: 'sol',
  USDT: 'usdttrc20',
  USDC: 'usdc',
};

/** What the NOWPayments provider is configured with. */
export interface NowPaymentsOptions {
  apiKey: string;
  ipnSecret: string;
  /** The ticker of USDC on Base, what every payment pays out in. */
  payoutCurrency: string;
  /** Where notifications go: `<api>/v1/crypto/webhook`; none uses the dashboard's setting. */
  ipnCallbackUrl?: string;
  /** The API's address; the sandbox's for tests. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

const id = z.union([z.number().int(), z.string().min(1)]).transform(String);
const decimal = z.union([z.number(), z.string()]).transform(String);

const paymentSchema = z.looseObject({
  payment_id: id,
  payment_status: z.string(),
  order_id: z.string().nullish(),
  pay_address: z.string().nullish(),
  pay_amount: decimal.nullish(),
  expiration_estimate_date: z.string().nullish(),
  valid_until: z.string().nullish(),
  payout_hash: z.string().nullish(),
});

const notificationSchema = z.looseObject({ payment_id: id });

/**
 * NOWPayments' status as AWA's.
 *
 * @param status The `payment_status` NOWPayments reports.
 * @returns AWA's status; `finished` maps to `credited`, which the rails confirm on-chain before
 *   anything is credited. Unknown statuses read as `confirming`, which credits nothing.
 */
export function depositStatusOf(status: string): DepositStatus {
  switch (status) {
    case 'waiting':
      return 'awaiting_payment';
    case 'sending':
      return 'converting';
    case 'finished':
      return 'credited';
    case 'expired':
      return 'expired';
    case 'failed':
    case 'refunded':
      return 'failed';
    default:
      return 'confirming';
  }
}

/**
 * A value with its object keys sorted at every depth, the form NOWPayments signs.
 *
 * @param value Parsed JSON.
 */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortKeys(Reflect.get(value, key));
  return sorted;
}

/**
 * Signs a notification body the way NOWPayments does.
 *
 * @param body The parsed body.
 * @param secret The IPN secret.
 * @returns The hex HMAC-SHA512.
 */
export function ipnSignature(body: unknown, secret: string): string {
  return createHmac('sha512', secret).update(JSON.stringify(sortKeys(body))).digest('hex');
}

/**
 * Whether a notification is signed with the secret.
 *
 * @param rawBody The body as received.
 * @param signature The `x-nowpayments-sig` header.
 * @param secret The IPN secret.
 */
export function verifyIpn(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return false;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const expected = Buffer.from(ipnSignature(body, secret), 'hex');
  const given = Buffer.from(signature.toLowerCase(), 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Deposits through NOWPayments. */
export class NowPaymentsProvider implements DepositProvider {
  readonly name = 'nowpayments';
  private readonly baseUrl: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: NowPaymentsOptions) {
    this.baseUrl = (opts.baseUrl ?? NOWPAYMENTS_API).replace(/\/+$/, '');
    this.fetch = opts.fetchImpl ?? fetch;
  }

  assets(): DepositAsset[] {
    return Object.keys(NOWPAYMENTS_TICKERS);
  }

  async create(request: PaymentRequest): Promise<ProviderPayment> {
    const ticker = NOWPAYMENTS_TICKERS[request.asset];
    if (!ticker) throw new HttpError(400, `Deposits in ${request.asset} are not taken.`);
    const body = await this.call('POST', '/v1/payment', {
      // Dollars at the edge: NOWPayments prices in decimal units of the price currency.
      price_amount: request.amountCents / 100,
      price_currency: 'usd',
      pay_currency: ticker,
      order_id: request.orderId,
      order_description: 'AWA deposit',
      payout_address: request.payoutAddress,
      payout_currency: this.opts.payoutCurrency,
      is_fixed_rate: true,
      is_fee_paid_by_user: false,
      ...(this.opts.ipnCallbackUrl ? { ipn_callback_url: this.opts.ipnCallbackUrl } : {}),
    });
    return paymentOf(body);
  }

  async status(paymentId: string): Promise<ProviderPayment> {
    return paymentOf(await this.call('GET', `/v1/payment/${encodeURIComponent(paymentId)}`));
  }

  notification(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): string {
    const header = headers['x-nowpayments-sig'];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!verifyIpn(rawBody, signature, this.opts.ipnSecret)) throw new SignatureError();
    const parsed = notificationSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    if (!parsed.success) throw new HttpError(400, 'The notification names no payment.');
    return parsed.data.payment_id;
  }

  /**
   * One API request.
   *
   * @throws {HttpError} 400 with a safe message when NOWPayments refuses the request (4xx); 502
   *   when it fails otherwise. The API key and the response body never reach the message.
   */
  private async call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown> {
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { 'x-api-key': this.opts.apiKey, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (response.status >= 400 && response.status < 500) {
      throw new HttpError(400, `The deposit provider refused the request${refusalOf(text)}.`);
    }
    if (!response.ok) throw new HttpError(502, 'The deposit provider is not answering; try again shortly.');
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed;
    } catch {
      throw new HttpError(502, 'The deposit provider answered something unreadable.');
    }
  }
}

/** A payment response as a {@link ProviderPayment}. */
function paymentOf(body: unknown): ProviderPayment {
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(502, 'The deposit provider answered without a payment.');
  const p = parsed.data;
  const payout = p.payout_hash ?? undefined;
  return {
    id: p.payment_id,
    status: depositStatusOf(p.payment_status),
    orderId: p.order_id ?? undefined,
    payAddress: p.pay_address ?? undefined,
    payAmount: p.pay_amount ?? undefined,
    expiresAt: isoOrUndefined(p.expiration_estimate_date ?? p.valid_until ?? undefined),
    payoutTxHash: payout && isHex(payout) && payout.length === 66 ? payout : undefined,
  };
}

/** A timestamp as ISO, or nothing when it is not one. */
function isoOrUndefined(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** NOWPayments' own reason for a refusal, when it gives a short one (a minimum amount, say). */
function refusalOf(text: string): string {
  try {
    const parsed = z.looseObject({ message: z.string() }).safeParse(JSON.parse(text));
    if (parsed.success && parsed.data.message.length <= 200) return `: ${parsed.data.message}`;
  } catch {
    return '';
  }
  return '';
}
