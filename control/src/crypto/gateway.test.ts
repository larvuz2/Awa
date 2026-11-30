/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The on-chain venues against a chain in memory: entering and leaving the savings vault and the
 * swaps, marks read from the chain, a shared position split between strategies, one move at a time
 * per user, and the venues that cannot run.
 * @module
 */
import { describe, expect, test } from 'vitest';
import type { LedgerEntry, Strategy } from '@awa/core';
import { centsToUsdc, CHAINS } from './chain.ts';
import { OnchainGateway, split } from './gateway.ts';
import { UserLocks } from './locks.ts';
import { FakeChain, FakeCustody, memoryJournal } from './testkit.ts';

const T = '2026-11-30T12:00:00.000Z';

function strategy(id: string, venue: string, allocatedCents: number): Strategy {
  return {
    id,
    name: id,
    category: venue === 'usdc-yield' ? 'yield' : 'markets',
    status: 'active',
    hypothesis: '',
    allocatedCents,
    expectedReturnCents: 0,
    maxLossCents: 0,
    probabilityOfSuccess: 0.5,
    realizedRevenueCents: 0,
    realizedExpensesCents: 0,
    venue,
    createdAt: T,
    updatedAt: T,
  };
}

/** A gateway on a fake chain, with the user's account funded with $1,000 of USDC. */
async function setup(opts: { chain?: 'base' | 'base-sepolia'; vault?: boolean } = {}) {
  const fake = new FakeChain(opts.chain ?? 'base');
  const custody = new FakeCustody(fake);
  const strategies: Strategy[] = [];
  const ledger: LedgerEntry[] = [];
  const gateway = new OnchainGateway({
    custody,
    reader: fake,
    chain: fake.chain,
    vault: opts.vault === false ? undefined : fake.vault,
    locks: new UserLocks(),
    journal: memoryJournal(),
    workspace: async () => ({ strategies, ledger }),
    now: () => new Date(T),
  });
  const account = await custody.account('u1');
  fake.setBalance(fake.usdc, account, centsToUsdc(100_000));
  return { fake, custody, gateway, strategies, ledger, account };
}

describe('the savings vault', () => {
  test('an entry deposits exactly the amount into the vault, in one operation, and the fill says so with its transaction', async () => {
    const { fake, custody, gateway, account } = await setup();
    const fill = await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 25_000, decisionId: 'dec_1' });
    expect(fill).toMatchObject({ amountCents: 25_000, at: T, tx: { chain: 'base', url: expect.stringMatching(/^https:\/\/basescan\.org\/tx\/0x/) } });
    expect(fake.balance(fake.usdc, account)).toBe(centsToUsdc(75_000));
    expect(fake.sharesOf(account)).toBe(centsToUsdc(25_000));
    expect(custody.sent).toEqual([{ userId: 'u1', kind: 'send', idempotencyKey: expect.any(String) }]);
  });

  test('marks read what the shares redeem for now, and an exit returns what the vault actually paid', async () => {
    const { fake, gateway, strategies, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 25_000, decisionId: 'dec_1' });
    strategies.push(strategy('s1', 'usdc-yield', 25_000));
    fake.sharePrice = { num: 1_004n, den: 1_000n };
    expect(await gateway.marks('u1')).toEqual([{ strategyId: 's1', valueCents: 25_100, at: T }]);

    const fill = await gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: null, reason: 'retire' });
    expect(fill.amountCents).toBe(25_100);
    expect(fake.sharesOf(account)).toBe(0n);
    expect(fake.balance(fake.usdc, account)).toBe(centsToUsdc(100_100));
  });

  test('a partial exit withdraws only the amount asked', async () => {
    const { fake, gateway, strategies, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 25_000, decisionId: 'dec_1' });
    strategies.push(strategy('s1', 'usdc-yield', 25_000));
    const fill = await gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 10_000, reason: 'trim' });
    expect(fill.amountCents).toBe(10_000);
    expect(fake.sharesOf(account)).toBe(centsToUsdc(15_000));
  });

  test('a deposit landing during an exit is not counted as the exit’s proceeds', async () => {
    const { fake, gateway, strategies, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 25_000, decisionId: 'dec_1' });
    strategies.push(strategy('s1', 'usdc-yield', 25_000));
    fake.receive(fake.usdc, account, centsToUsdc(5_000));
    const fill = await gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: null, reason: 'retire' });
    expect(fill.amountCents).toBe(25_000);
  });

  test('is unavailable without a configured vault, and its entry moves nothing', async () => {
    const { fake, custody, gateway, account } = await setup({ vault: false });
    expect(await gateway.unavailable('usdc-yield')).toMatch(/AWA_USDC_VAULT/);
    await expect(gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd' })).rejects.toThrow(/unavailable/);
    expect(custody.sent).toHaveLength(0);
    expect(fake.balance(fake.usdc, account)).toBe(centsToUsdc(100_000));
  });
});

describe('the swap venues', () => {
  test('buying ETH swaps USDC for WETH; its mark is the WETH’s price back in USDC; selling returns what the swap paid', async () => {
    const { fake, gateway, strategies, account } = await setup();
    const fill = await gateway.enter({ userId: 'u1', strategyId: 'e1', venue: 'swap-eth', amountCents: 30_000, decisionId: 'dec_e' });
    expect(fill.amountCents).toBe(30_000);
    expect(fake.balance(CHAINS.base.weth, account)).toBe(10n ** 17n);
    strategies.push(strategy('e1', 'swap-eth', 30_000));

    fake.prices.set(CHAINS.base.weth, { usdcPerToken: 3_300_000_000n, decimals: 18 });
    expect(await gateway.marks('u1')).toEqual([{ strategyId: 'e1', valueCents: 33_000, at: T }]);

    const out = await gateway.exit({ userId: 'u1', strategyId: 'e1', venue: 'swap-eth', amountCents: null, reason: 'take profit' });
    expect(out.amountCents).toBe(33_000);
    expect(fake.balance(CHAINS.base.weth, account)).toBe(0n);
  });

  test('buying Bitcoin holds cbBTC', async () => {
    const { fake, gateway, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 'b1', venue: 'swap-btc', amountCents: 10_000, decisionId: 'dec_b' });
    expect(fake.balance(CHAINS.base.cbbtc ?? fake.usdc, account)).toBe(100_000n);
  });

  test('are unavailable on Base Sepolia, where CDP runs no swaps, and so is anything the catalog lists as coming', async () => {
    const { gateway } = await setup({ chain: 'base-sepolia' });
    expect(await gateway.unavailable('swap-eth')).toMatch(/base-sepolia/);
    expect(await gateway.unavailable('swap-btc')).toMatch(/base-sepolia/);
    expect(await gateway.unavailable('prediction')).toMatch(/not open/);
    expect(await gateway.unavailable('nowhere')).not.toBeNull();
    expect(await gateway.unavailable('usdc-yield')).toBeNull();
  });
});

describe('a shared position', () => {
  test('is split among its strategies by allocated capital, in whole cents that add up to the whole', () => {
    const marks = split([strategy('a', 'usdc-yield', 1), strategy('b', 'usdc-yield', 2)], 1_000, T);
    expect(marks).toEqual([
      { strategyId: 'a', valueCents: 333, at: T },
      { strategyId: 'b', valueCents: 667, at: T },
    ]);
  });

  test('a whole exit of one strategy redeems only its share', async () => {
    const { fake, gateway, strategies, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 'a', venue: 'usdc-yield', amountCents: 10_000, decisionId: 'd1' });
    await gateway.enter({ userId: 'u1', strategyId: 'b', venue: 'usdc-yield', amountCents: 30_000, decisionId: 'd2' });
    strategies.push(strategy('a', 'usdc-yield', 10_000), strategy('b', 'usdc-yield', 30_000));
    const fill = await gateway.exit({ userId: 'u1', strategyId: 'a', venue: 'usdc-yield', amountCents: null, reason: 'retire' });
    expect(fill.amountCents).toBe(10_000);
    expect(fake.sharesOf(account)).toBe(centsToUsdc(30_000));
  });
});

describe('one move at a time', () => {
  test('two moves of one user never overlap, while another user’s run beside them', async () => {
    const { fake, custody, gateway } = await setup();
    fake.setBalance(fake.usdc, await custody.account('u2'), centsToUsdc(100_000));
    custody.delayMs = 15;
    await Promise.all([
      gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd1' }),
      gateway.enter({ userId: 'u1', strategyId: 's2', venue: 'swap-eth', amountCents: 1_000, decisionId: 'd2' }),
      gateway.enter({ userId: 'u1', strategyId: 's3', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd3' }),
      gateway.enter({ userId: 'u2', strategyId: 't1', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd4' }),
      gateway.enter({ userId: 'u2', strategyId: 't2', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd5' }),
    ]);
    expect(custody.maxInFlight.get('u1')).toBe(1);
    expect(custody.maxInFlight.get('u2')).toBe(1);
    expect(custody.sent.filter((s) => s.userId === 'u1')).toHaveLength(3);
  });

  test('a failed move releases the queue for the next', async () => {
    const { custody, gateway } = await setup();
    custody.next = 'fail';
    const first = gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd1' });
    const second = gateway.enter({ userId: 'u1', strategyId: 's2', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd2' });
    await expect(first).rejects.toThrow(/reverted/);
    await expect(second).resolves.toMatchObject({ amountCents: 1_000 });
  });

  test('a sale whose confirmation came too late is answered from that sale when asked again, never sold twice', async () => {
    const { fake, custody, gateway, strategies, ledger, account } = await setup();
    await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 25_000, decisionId: 'd1' });
    strategies.push(strategy('s1', 'usdc-yield', 25_000));
    custody.next = 'unconfirmed';
    await expect(gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: null, reason: 'stop loss' })).rejects.toThrow(/not confirmed/);
    expect(fake.sharesOf(account)).toBe(0n);

    strategies[0] = { ...strategy('s1', 'usdc-yield', 25_000), updatedAt: '2026-11-30T12:05:00.000Z' };
    const again = await gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: null, reason: 'stop loss' });
    expect(again.amountCents).toBe(25_000);
    expect(custody.sent.filter((x) => x.kind === 'send')).toHaveLength(2);

    ledger.push({ id: 'led_r', at: T, kind: 'release', amountCents: 25_000, description: '', verified: true, mode: 'live', tx: again.tx });
    await gateway.enter({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 5_000, decisionId: 'd2' });
    strategies[0] = { ...strategy('s1', 'usdc-yield', 5_000), updatedAt: '2026-11-30T13:00:00.000Z' };
    const later = await gateway.exit({ userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: null, reason: 'retire' });
    expect(later.amountCents).toBe(5_000);
    expect(later.tx).not.toEqual(again.tx);
    expect(fake.sharesOf(account)).toBe(0n);
  });

  test('an entry retried with the same decision is sent once', async () => {
    const { fake, gateway, account } = await setup();
    const req = { userId: 'u1', strategyId: 's1', venue: 'usdc-yield', amountCents: 1_000, decisionId: 'd1' };
    const a = await gateway.enter(req);
    const b = await gateway.enter(req);
    expect(b.tx).toEqual(a.tx);
    expect(fake.sharesOf(account)).toBe(centsToUsdc(1_000));
  });
});
