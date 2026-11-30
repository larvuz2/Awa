/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The money routes end to end, through the real control plane and engine, against a chain in
 * memory and a stand-in for NOWPayments: the wallet, direct deposits the watcher credits, invoice
 * deposits credited from the chain once however they are reported, withdrawals and every way they
 * are refused or fail, and paying a plan from the balance.
 * @module
 */
import { afterEach, describe, expect, test } from 'vitest';
import { getAddress } from 'viem';
import { z } from 'zod';
import { ROUTES, type Deposit, type WorkspaceSnapshot } from '@awa/core';
import type { ControlPlane } from '../app.ts';
import type { Env } from '../config.ts';
import { testPlane } from '../testkit.ts';
import { centsToUsdc, CHAINS, NATIVE_TOKEN } from './chain.ts';
import { NowPaymentsProvider } from './nowpayments.ts';
import { addMonth } from './rails.ts';
import { addressOf, FakeChain, FakeCustody, fakeNowPayments, signedIpn } from './testkit.ts';

const KEY = 'np_test_key';
const SECRET = 'np_ipn_secret';
const USER_ADDRESS = getAddress('0x9F663335Cd6Ad02a37B633602E98866CF944124d');

let plane: ControlPlane | undefined;

afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

/** A control plane with custody on a fake chain, and NOWPayments when asked. */
async function cryptoPlane(opts: { chain?: 'base' | 'base-sepolia'; provider?: boolean; env?: Env } = {}) {
  const fake = new FakeChain(opts.chain ?? 'base-sepolia');
  const custody = new FakeCustody(fake);
  const np = fakeNowPayments(KEY);
  const provider = opts.provider ? new NowPaymentsProvider({ apiKey: KEY, ipnSecret: SECRET, payoutCurrency: 'usdcbase', fetchImpl: np.fetch }) : undefined;
  const p = await testPlane({ env: { AWA_CHAIN: fake.chain, ...opts.env }, custody, reader: fake, provider });
  plane = p;
  const wallet = await p.app.inject({ method: 'GET', url: ROUTES.wallet });
  expect(wallet.statusCode).toBe(200);
  const address = getAddress(z.object({ wallet: z.object({ address: z.string() }) }).parse(JSON.parse(wallet.body)).wallet.address);
  return { plane: p, fake, custody, np, address };
}

function snapshot(p: ControlPlane): WorkspaceSnapshot {
  return p.engine.snapshot('local');
}

function deposits(p: ControlPlane): Deposit[] {
  return snapshot(p).deposits ?? [];
}

function depositEntries(p: ControlPlane) {
  return snapshot(p).ledger.filter((e) => e.kind === 'deposit' && e.mode === 'live');
}

/** Funds the wallet with USDC from outside and lets the watcher credit it, taking the workspace live. */
async function fund(p: ControlPlane, fake: FakeChain, address: `0x${string}`, cents: number): Promise<void> {
  fake.receive(fake.usdc, address, centsToUsdc(cents));
  await p.watcher?.pass();
}

describe('the wallet', () => {
  test('is opened on the first call, once, and recorded in the workspace', async () => {
    const { plane: p, custody, address } = await cryptoPlane();
    const again = await p.app.inject({ method: 'GET', url: ROUTES.wallet });
    expect(JSON.parse(again.body)).toEqual({
      wallet: { chain: 'base-sepolia', address, custody: 'fake-custody', createdAt: expect.any(String) },
      assets: ['USDC'],
      depositsEnabled: true,
    });
    expect(snapshot(p).wallet?.address).toBe(address);
    expect(snapshot(p).ledger.filter((e) => e.mode === 'live')).toHaveLength(0);
    expect(custody.opened).toHaveLength(1);
  });

  test('takes ETH directly where swaps run, and the provider’s coins on Base with a provider', async () => {
    const { plane: p } = await cryptoPlane({ chain: 'base', provider: true });
    const res = await p.app.inject({ method: 'GET', url: ROUTES.wallet });
    expect(JSON.parse(res.body)).toMatchObject({ assets: ['USDC', 'ETH', 'BTC', 'USDT', 'SOL'], depositsEnabled: true });
    const health = await p.app.inject({ method: 'GET', url: ROUTES.health });
    expect(JSON.parse(health.body)).toMatchObject({ mode: { custody: 'cdp', deposits: 'nowpayments', chain: 'base' } });
  });

  test('a testnet deployment offers no invoices, even with a provider, since the provider pays out on mainnet', async () => {
    const { plane: p } = await cryptoPlane({ chain: 'base-sepolia', provider: true });
    const health = await p.app.inject({ method: 'GET', url: ROUTES.health });
    expect(JSON.parse(health.body)).toMatchObject({ mode: { custody: 'cdp', deposits: 'direct', chain: 'base-sepolia' } });
    const res = await p.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'BTC', method: 'invoice', amountCents: 5_000 } });
    expect(res.statusCode).toBe(501);
  });
});

describe('a direct deposit', () => {
  test('answers the wallet’s address, and refuses a coin that cannot be sent straight to it', async () => {
    const { plane: p, address } = await cryptoPlane();
    const res = await p.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'USDC', method: 'direct' } });
    expect(JSON.parse(res.body)).toMatchObject({ method: 'direct', asset: 'USDC', status: 'awaiting_payment', payAddress: address });
    const eth = await p.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'ETH', method: 'direct' } });
    expect(eth.statusCode).toBe(400);
    expect(deposits(p)).toHaveLength(0);
  });

  test('is credited by the watcher for exactly what arrived, with its transaction, once however often the chain is read', async () => {
    const { plane: p, fake, address } = await cryptoPlane();
    const hash = fake.receive(fake.usdc, address, 25_009_999n);
    await p.watcher?.pass();
    await p.watcher?.pass();
    await p.store.setChainCursor('base-sepolia', 0);
    await p.watcher?.pass();

    expect(deposits(p)).toEqual([
      expect.objectContaining({ method: 'direct', asset: 'USDC', status: 'credited', creditedCents: 2_500, tx: expect.objectContaining({ hash }) }),
    ]);
    expect(depositEntries(p)).toEqual([expect.objectContaining({ amountCents: 2_500, verified: true, tx: expect.objectContaining({ hash }) })]);
    expect(snapshot(p).treasury).toMatchObject({ mode: 'live', totalCents: 2_500 });
  });

  test('the account’s own operations and dust are never credited as deposits', async () => {
    const { plane: p, fake, address } = await cryptoPlane();
    fake.record([fake.move(fake.usdc, fake.vault, address, centsToUsdc(5_000), true)], address);
    fake.receive(fake.usdc, address, 9_999n);
    await p.watcher?.pass();
    expect(deposits(p)).toHaveLength(0);
    expect(snapshot(p).treasury.mode).toBe('paper');
  });

  test('ETH received is swapped to USDC where swaps run and credited at the USDC the swap delivered', async () => {
    const { plane: p, fake, address } = await cryptoPlane({ chain: 'base' });
    fake.setBalance(NATIVE_TOKEN, address, 10n ** 16n);
    await p.watcher?.pass();
    await p.watcher?.pass();
    expect(deposits(p)).toEqual([expect.objectContaining({ asset: 'ETH', method: 'direct', status: 'credited', creditedCents: 3_000 })]);
    expect(fake.balance(NATIVE_TOKEN, address)).toBe(0n);
    expect(fake.balance(fake.usdc, address)).toBe(centsToUsdc(3_000));
    expect(snapshot(p).treasury).toMatchObject({ mode: 'live', totalCents: 3_000 });
  });

  test('ETH is left alone where swaps do not run', async () => {
    const { plane: p, fake, address } = await cryptoPlane({ chain: 'base-sepolia' });
    fake.setBalance(NATIVE_TOKEN, address, 10n ** 16n);
    await p.watcher?.pass();
    expect(deposits(p)).toHaveLength(0);
    expect(fake.balance(NATIVE_TOKEN, address)).toBe(10n ** 16n);
  });
});

describe('an invoice deposit', () => {
  async function invoice(amountCents = 2_500) {
    const ctx = await cryptoPlane({ chain: 'base', provider: true });
    const res = await ctx.plane.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'BTC', method: 'invoice', amountCents } });
    expect(res.statusCode).toBe(200);
    const deposit: unknown = JSON.parse(res.body);
    const payment = [...ctx.np.payments.values()][0];
    if (!payment) throw new Error('no payment');
    return { ...ctx, deposit, payment };
  }

  async function notify(p: ControlPlane, body: Record<string, unknown>, secret = SECRET, tamper?: (payload: string) => string) {
    const { payload, signature } = signedIpn(body, secret);
    return p.app.inject({
      method: 'POST',
      url: ROUTES.cryptoWebhook,
      payload: tamper ? tamper(payload) : payload,
      headers: { 'content-type': 'application/json', 'x-nowpayments-sig': signature },
    });
  }

  test('is issued in the coin asked, paid out to the user’s own wallet as USDC on Base, and tracked', async () => {
    const { plane: p, np, deposit, address } = await invoice();
    expect(np.requests[0]?.body).toMatchObject({ price_amount: 25, pay_currency: 'btc', payout_address: address, payout_currency: 'usdcbase' });
    expect(deposit).toMatchObject({ method: 'invoice', asset: 'BTC', status: 'awaiting_payment', requestedCents: 2_500, payAmount: '0.00041' });
    expect(deposits(p)).toHaveLength(1);
  });

  test('is at least the catalog’s minimum', async () => {
    const { plane: p } = await cryptoPlane({ chain: 'base', provider: true });
    const res = await p.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'BTC', method: 'invoice', amountCents: 999 } });
    expect(res.statusCode).toBe(400);
    const none = await p.app.inject({ method: 'POST', url: ROUTES.deposits, payload: { asset: 'BTC', method: 'invoice' } });
    expect(none.statusCode).toBe(400);
  });

  test('a notification with a missing, forged, or tampered signature is refused with 401 and changes nothing', async () => {
    const { plane: p, payment, np } = await invoice();
    const before = snapshot(p);
    payment.payment_status = 'finished';
    const unsigned = await p.app.inject({ method: 'POST', url: ROUTES.cryptoWebhook, payload: JSON.stringify(payment), headers: { 'content-type': 'application/json' } });
    expect(unsigned.statusCode).toBe(401);
    expect((await notify(p, { ...payment }, 'wrong-secret')).statusCode).toBe(401);
    expect((await notify(p, { ...payment }, SECRET, (s) => s.replace('"finished"', '"finishedx"'))).statusCode).toBe(401);
    expect(snapshot(p).deposits).toEqual(before.deposits);
    expect(snapshot(p).treasury).toEqual(before.treasury);
    expect(np.requests.filter((r) => r.method === 'GET')).toHaveLength(0);
  });

  test('moves through the statuses NOWPayments reports, read back from its API, not from the notification', async () => {
    const { plane: p, payment } = await invoice();
    payment.payment_status = 'confirming';
    expect((await notify(p, { ...payment, payment_status: 'finished' })).statusCode).toBe(200);
    expect(deposits(p)[0]).toMatchObject({ status: 'confirming' });
    payment.payment_status = 'sending';
    await notify(p, { ...payment });
    expect(deposits(p)[0]).toMatchObject({ status: 'converting' });
    expect(snapshot(p).treasury.mode).toBe('paper');
  });

  test('once finished, credits what the payout actually delivered on-chain, once, however often it is reported or seen', async () => {
    const { plane: p, payment, fake, address } = await invoice();
    const payout = fake.receive(fake.usdc, address, 24_600_000n, addressOf('nowpayments-hot-wallet'));
    payment.payment_status = 'finished';
    payment.payout_hash = payout;

    expect((await notify(p, { ...payment })).statusCode).toBe(200);
    await notify(p, { ...payment });
    await p.watcher?.pass();
    await p.scheduler.runOnce();

    expect(deposits(p)).toEqual([
      expect.objectContaining({ method: 'invoice', asset: 'BTC', status: 'credited', requestedCents: 2_500, creditedCents: 2_460, tx: expect.objectContaining({ hash: payout }) }),
    ]);
    expect(depositEntries(p)).toEqual([expect.objectContaining({ amountCents: 2_460, verified: true })]);
    expect(snapshot(p).treasury).toMatchObject({ mode: 'live', totalCents: 2_460 });
  });

  test('a payout the watcher sees before any notification credits the invoice itself, not a second deposit', async () => {
    const { plane: p, payment, fake, address } = await invoice();
    payment.payment_status = 'finished';
    payment.payout_hash = fake.receive(fake.usdc, address, 24_600_000n, addressOf('nowpayments-hot-wallet'));
    await p.watcher?.pass();
    await notify(p, { ...payment });
    expect(deposits(p)).toEqual([expect.objectContaining({ method: 'invoice', status: 'credited', creditedCents: 2_460 })]);
    expect(depositEntries(p)).toHaveLength(1);
  });

  test('finished at the provider but with no payout on-chain yet credits nothing until there is one', async () => {
    const { plane: p, payment } = await invoice();
    payment.payment_status = 'finished';
    await notify(p, { ...payment });
    expect(deposits(p)[0]).toMatchObject({ status: 'converting' });
    expect(snapshot(p).treasury.mode).toBe('paper');
  });
});

describe('a withdrawal', () => {
  test('sends USDC to the user’s address and writes the verified withdrawal with its transaction', async () => {
    const { plane: p, fake, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    const res = await p.app.inject({
      method: 'POST',
      url: ROUTES.withdrawals,
      payload: { amountCents: 4_000, address: USER_ADDRESS.toLowerCase(), chain: 'base-sepolia' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ status: 'sent', amountCents: 4_000, address: USER_ADDRESS, tx: { chain: 'base-sepolia' } });
    expect(fake.balance(fake.usdc, USER_ADDRESS)).toBe(centsToUsdc(4_000));
    expect(fake.balance(fake.usdc, address)).toBe(centsToUsdc(6_000));
    const entry = snapshot(p).ledger.find((e) => e.kind === 'withdrawal' && e.mode === 'live');
    expect(entry).toMatchObject({ amountCents: -4_000, verified: true, tx: expect.objectContaining({ chain: 'base-sepolia' }) });
    expect(snapshot(p).treasury.totalCents).toBe(6_000);
  });

  test('refuses an address that is not one, has a wrong checksum, is zero, or is the agent’s own wallet or a token contract', async () => {
    const { plane: p, fake, custody, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    const badChecksum = USER_ADDRESS.replace('F663', 'f663');
    for (const bad of ['not-an-address', '0x1234', badChecksum, '0x0000000000000000000000000000000000000000', address, CHAINS['base-sepolia'].usdc]) {
      const res = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 1_000, address: bad, chain: 'base-sepolia' } });
      expect(res.statusCode, bad).toBe(400);
    }
    expect(custody.sent.filter((s) => s.kind === 'transfer')).toHaveLength(0);
    expect(snapshot(p).withdrawals ?? []).toHaveLength(0);
  });

  test('refuses another chain', async () => {
    const { plane: p, fake, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    const res = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 1_000, address: USER_ADDRESS, chain: 'base' } });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: expect.stringContaining('base-sepolia') });
  });

  test('refuses more than the cash outside strategies, a non-positive amount, and a paper treasury, sending nothing', async () => {
    const { plane: p, fake, custody, address } = await cryptoPlane();
    const paper = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 1_000, address: USER_ADDRESS, chain: 'base-sepolia' } });
    expect(paper.statusCode).toBe(400);
    await fund(p, fake, address, 10_000);
    for (const amountCents of [10_001, 0, -5, 1.5]) {
      const res = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents, address: USER_ADDRESS, chain: 'base-sepolia' } });
      expect(res.statusCode, String(amountCents)).toBe(400);
    }
    expect(custody.sent.filter((s) => s.kind === 'transfer')).toHaveLength(0);
    expect(snapshot(p).treasury.totalCents).toBe(10_000);
  });

  test('that custody fails is recorded as failed, moves nothing, and releases the hold for the next one', async () => {
    const { plane: p, fake, custody, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    custody.next = 'fail';
    const failed = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 4_000, address: USER_ADDRESS, chain: 'base-sepolia' } });
    expect(JSON.parse(failed.body)).toMatchObject({ status: 'failed', error: expect.stringContaining('nothing left') });
    expect(snapshot(p).ledger.some((e) => e.kind === 'withdrawal' && e.mode === 'live')).toBe(false);
    expect(snapshot(p).treasury).toMatchObject({ totalCents: 10_000, availableCents: expect.any(Number) });
    expect(fake.balance(fake.usdc, address)).toBe(centsToUsdc(10_000));

    const next = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 10_000, address: USER_ADDRESS, chain: 'base-sepolia' } });
    expect(JSON.parse(next.body)).toMatchObject({ status: 'sent' });
  });

  test('sent but not confirmed in time stays sending, holding the money, blocks another, and is finished from its journaled operation', async () => {
    const { plane: p, fake, custody, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    custody.next = 'unconfirmed';
    const res = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 4_000, address: USER_ADDRESS, chain: 'base-sepolia' } });
    expect(JSON.parse(res.body)).toMatchObject({ status: 'sending' });
    const another = await p.app.inject({ method: 'POST', url: ROUTES.withdrawals, payload: { amountCents: 1_000, address: USER_ADDRESS, chain: 'base-sepolia' } });
    expect(another.statusCode).toBe(400);
    expect(custody.sent.filter((s) => s.kind === 'transfer')).toHaveLength(1);

    await p.scheduler.runOnce();
    expect(snapshot(p).withdrawals?.[0]).toMatchObject({ status: 'sent', tx: expect.objectContaining({ chain: 'base-sepolia' }) });
    expect(snapshot(p).treasury.totalCents).toBe(6_000);
    expect(custody.sent.filter((s) => s.kind === 'transfer')).toHaveLength(1);
  });
});

describe('paying a plan from the balance', () => {
  test('charges the month as a verified expense and activates the plan for a month', async () => {
    const { plane: p, fake, address } = await cryptoPlane();
    await fund(p, fake, address, 10_000);
    const before = new Date();
    const res = await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'pro' } });
    expect(res.statusCode).toBe(200);
    const sub = z.looseObject({ renewsAt: z.string() }).parse(JSON.parse(res.body));
    expect(sub).toMatchObject({ planId: 'pro', status: 'active', computeBudgetCents: 3_000 });
    const renewsAt = Date.parse(sub.renewsAt);
    expect(renewsAt).toBeGreaterThanOrEqual(addMonth(before).getTime() - 1_000);
    expect(snapshot(p).ledger.find((e) => e.id.startsWith('plan_pro_'))).toMatchObject({ amountCents: -2_900, verified: true, mode: 'live' });
    expect(snapshot(p).treasury.totalCents).toBe(7_100);
  });

  test('with a revenue address, the USDC goes there from the user’s account, so the chain and the ledger agree', async () => {
    const revenue = addressOf('revenue');
    const { plane: p, fake, address } = await cryptoPlane({ env: { AWA_REVENUE_ADDRESS: revenue } });
    await fund(p, fake, address, 10_000);
    await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'max' } });
    expect(fake.balance(fake.usdc, revenue)).toBe(centsToUsdc(9_900));
    expect(fake.balance(fake.usdc, address)).toBe(centsToUsdc(100));
    expect(snapshot(p).treasury.totalCents).toBe(100);
  });

  test('is refused for the free plan, a paper treasury, or a balance that does not cover it, moving nothing', async () => {
    const revenue = addressOf('revenue');
    const { plane: p, fake, address } = await cryptoPlane({ env: { AWA_REVENUE_ADDRESS: revenue } });
    expect((await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'pro' } })).statusCode).toBe(400);
    await fund(p, fake, address, 2_000);
    expect((await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'free' } })).statusCode).toBe(400);
    expect((await p.app.inject({ method: 'POST', url: ROUTES.payFromBalance, payload: { planId: 'pro' } })).statusCode).toBe(400);
    expect(fake.balance(fake.usdc, revenue)).toBe(0n);
    expect(snapshot(p).subscription.planId).toBe('free');
  });

  test('a month later is the same day of the next month, or its last day', () => {
    expect(addMonth(new Date('2026-01-31T10:00:00Z')).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonth(new Date('2028-01-31T10:00:00Z')).toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addMonth(new Date('2026-11-30T10:00:00Z')).toISOString()).toBe('2026-12-30T10:00:00.000Z');
    expect(addMonth(new Date('2026-12-15T00:00:00Z')).toISOString()).toBe('2027-01-15T00:00:00.000Z');
  });
});
