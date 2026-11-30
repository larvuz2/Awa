/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The NOWPayments provider with no network: the IPN signature (good, missing, forged, tampered,
 * keys in any order), the status mapping, and what a payment request sends and reads back.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { HttpError } from '../errors.ts';
import { depositStatusOf, ipnSignature, NowPaymentsProvider, sortKeys, verifyIpn } from './nowpayments.ts';
import { SignatureError } from './provider.ts';
import { addressOf, fakeNowPayments, signedIpn } from './testkit.ts';

const SECRET = 'ipn_test_secret';

const body = {
  payment_id: 5_077_125_051,
  payment_status: 'finished',
  pay_address: 'bc1qexample',
  price_amount: 25,
  price_currency: 'usd',
  pay_amount: 0.00041,
  actually_paid: 0.00041,
  pay_currency: 'btc',
  order_id: 'user-1:abc',
  outcome_amount: 24.6,
  outcome_currency: 'usdcbase',
  fee: { currency: 'btc', depositFee: 0, withdrawalFee: 0, serviceFee: 0 },
};

describe('the IPN signature', () => {
  test('a body signed with the secret verifies', () => {
    const { payload, signature } = signedIpn(body, SECRET);
    expect(verifyIpn(Buffer.from(payload), signature, SECRET)).toBe(true);
  });

  test('the signature is over the keys sorted at every depth, so the order they arrive in does not matter', () => {
    const shuffled = Object.fromEntries(
      Object.entries({ ...body, fee: { serviceFee: 0, withdrawalFee: 0, depositFee: 0, currency: 'btc' } }).reverse(),
    );
    expect(JSON.stringify(sortKeys(shuffled))).toBe(JSON.stringify(sortKeys(body)));
    expect(verifyIpn(Buffer.from(JSON.stringify(shuffled)), ipnSignature(body, SECRET), SECRET)).toBe(true);
  });

  test('a missing, malformed, or wrong-secret signature does not verify', () => {
    const { payload } = signedIpn(body, SECRET);
    expect(verifyIpn(Buffer.from(payload), undefined, SECRET)).toBe(false);
    expect(verifyIpn(Buffer.from(payload), 'deadbeef', SECRET)).toBe(false);
    expect(verifyIpn(Buffer.from(payload), ipnSignature(body, 'another_secret'), SECRET)).toBe(false);
  });

  test('a body changed after signing does not verify', () => {
    const { signature } = signedIpn(body, SECRET);
    const tampered = JSON.stringify({ ...body, outcome_amount: 2_460 });
    expect(verifyIpn(Buffer.from(tampered), signature, SECRET)).toBe(false);
    const nested = JSON.stringify({ ...body, fee: { ...body.fee, serviceFee: 1 } });
    expect(verifyIpn(Buffer.from(nested), signature, SECRET)).toBe(false);
  });

  test('a body that is not a JSON object does not verify', () => {
    expect(verifyIpn(Buffer.from('not json'), ipnSignature({}, SECRET), SECRET)).toBe(false);
    expect(verifyIpn(Buffer.from('[1,2]'), ipnSignature([1, 2], SECRET), SECRET)).toBe(false);
  });

  test('the provider reads only the payment id of a verified notification, and refuses an unverified one', () => {
    const provider = new NowPaymentsProvider({ apiKey: 'k', ipnSecret: SECRET, payoutCurrency: 'usdcbase', fetchImpl: fakeNowPayments('k').fetch });
    const { payload, signature } = signedIpn(body, SECRET);
    expect(provider.notification(Buffer.from(payload), { 'x-nowpayments-sig': signature })).toBe('5077125051');
    expect(() => provider.notification(Buffer.from(payload), {})).toThrow(SignatureError);
    expect(() => provider.notification(Buffer.from(payload.replace('finished', 'finishee')), { 'x-nowpayments-sig': signature })).toThrow(SignatureError);
  });
});

describe('NOWPayments statuses', () => {
  test('map to deposit statuses, and only finished reads as credited', () => {
    expect(depositStatusOf('waiting')).toBe('awaiting_payment');
    expect(depositStatusOf('confirming')).toBe('confirming');
    expect(depositStatusOf('confirmed')).toBe('confirming');
    expect(depositStatusOf('partially_paid')).toBe('confirming');
    expect(depositStatusOf('sending')).toBe('converting');
    expect(depositStatusOf('finished')).toBe('credited');
    expect(depositStatusOf('expired')).toBe('expired');
    expect(depositStatusOf('failed')).toBe('failed');
    expect(depositStatusOf('refunded')).toBe('failed');
    expect(depositStatusOf('something_new')).toBe('confirming');
  });
});

describe('a NOWPayments payment', () => {
  test('is created for the dollar amount, paid out as USDC on Base to the user’s own wallet', async () => {
    const api = fakeNowPayments('k');
    const provider = new NowPaymentsProvider({
      apiKey: 'k',
      ipnSecret: SECRET,
      payoutCurrency: 'usdcbase',
      ipnCallbackUrl: 'https://api.awa.example/v1/crypto/webhook',
      fetchImpl: api.fetch,
    });
    const wallet = addressOf('wallet');
    const payment = await provider.create({ asset: 'BTC', amountCents: 2_500, payoutAddress: wallet, orderId: 'user-1:n1' });
    expect(api.requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1/payment',
      body: {
        price_amount: 25,
        price_currency: 'usd',
        pay_currency: 'btc',
        order_id: 'user-1:n1',
        payout_address: wallet,
        payout_currency: 'usdcbase',
        ipn_callback_url: 'https://api.awa.example/v1/crypto/webhook',
      },
    });
    expect(payment).toMatchObject({ status: 'awaiting_payment', orderId: 'user-1:n1', payAmount: '0.00041' });
    expect((await provider.status(payment.id)).status).toBe('awaiting_payment');
  });

  test('a refusal is a 400 with NOWPayments’ own short reason, and never carries the API key', async () => {
    const provider = new NowPaymentsProvider({ apiKey: 'k', ipnSecret: SECRET, payoutCurrency: 'usdcbase', fetchImpl: fakeNowPayments('k').fetch });
    const refused = await provider.create({ asset: 'BTC', amountCents: 500, payoutAddress: addressOf('w'), orderId: 'u:1' }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpError);
    expect(refused).toMatchObject({ status: 400, message: expect.stringContaining('too small') });
    const wrongKey = new NowPaymentsProvider({ apiKey: 'secret-key-123', ipnSecret: SECRET, payoutCurrency: 'usdcbase', fetchImpl: fakeNowPayments('k').fetch });
    const denied = await wrongKey.status('1').catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(HttpError);
    expect(String(denied instanceof Error ? denied.message : denied)).not.toContain('secret-key-123');
  });

  test('a coin the catalog does not map is refused before NOWPayments is asked', async () => {
    const api = fakeNowPayments('k');
    const provider = new NowPaymentsProvider({ apiKey: 'k', ipnSecret: SECRET, payoutCurrency: 'usdcbase', fetchImpl: api.fetch });
    await expect(provider.create({ asset: 'DOGE', amountCents: 5_000, payoutAddress: addressOf('w'), orderId: 'u:1' })).rejects.toMatchObject({ status: 400 });
    expect(api.requests).toHaveLength(0);
  });
});
