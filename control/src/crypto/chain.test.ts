/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The chain's units and the deployment's chain: cents to USDC and back without ever rounding a
 * credit up, the testnet unless mainnet is asked for by name, and no vault nobody chose.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../config.ts';
import { accountNames, idempotencyUuid } from './cdp.ts';
import { centsToUsdc, CHAINS, chainTx, parseChain, transferRef, usdcToCents } from './chain.ts';

describe('USDC units', () => {
  test('a cent is ten thousand base units, and a conversion back rounds down', () => {
    expect(centsToUsdc(1)).toBe(10_000n);
    expect(centsToUsdc(2_500)).toBe(25_000_000n);
    expect(usdcToCents(25_000_000n)).toBe(2_500);
    expect(usdcToCents(25_009_999n)).toBe(2_500);
    expect(usdcToCents(9_999n)).toBe(0);
  });

  test('a fractional, negative, or unsafe number of cents is refused', () => {
    expect(() => centsToUsdc(1.5)).toThrow();
    expect(() => centsToUsdc(-1)).toThrow();
    expect(() => centsToUsdc(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => usdcToCents(10n ** 40n)).toThrow();
  });
});

describe('the deployment’s chain', () => {
  test('is Base Sepolia unless base is set by name, and anything else is refused', () => {
    expect(parseChain(undefined)).toBe('base-sepolia');
    expect(parseChain('base')).toBe('base');
    expect(() => parseChain('ethereum')).toThrow(/AWA_CHAIN/);
    expect(loadConfig({}).crypto).toMatchObject({ chain: 'base-sepolia', rpcUrl: 'https://sepolia.base.org', publicRpc: true });
    expect(loadConfig({ AWA_CHAIN: 'base', BASE_RPC_URL: 'https://rpc.example/key' }).crypto).toMatchObject({
      chain: 'base',
      rpcUrl: 'https://rpc.example/key',
      publicRpc: false,
    });
  });

  test('custody needs all three CDP secrets, and the vault has no default', () => {
    expect(loadConfig({ CDP_API_KEY_ID: 'id', CDP_API_KEY_SECRET: 's' }).crypto.cdp).toBeUndefined();
    expect(loadConfig({ CDP_API_KEY_ID: 'id', CDP_API_KEY_SECRET: 's', CDP_WALLET_SECRET: 'w' }).crypto.cdp).toMatchObject({ apiKeyId: 'id' });
    expect(loadConfig({ AWA_CHAIN: 'base' }).crypto.usdcVault).toBeUndefined();
    expect(() => loadConfig({ AWA_USDC_VAULT: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'.replace('fcd', 'fCd') })).toThrow(/AWA_USDC_VAULT/);
  });

  test('the agent’s child process is never passed a custody, provider, or other credential, even when asked', () => {
    const passEnv = loadConfig({ AWA_AGENT_PASS_ENV: 'HTTPS_PROXY,CDP_API_KEY_SECRET,CDP_WALLET_SECRET,NOWPAYMENTS_IPN_SECRET,STRIPE_SECRET_KEY,SUPABASE_SECRET_KEY,BASE_RPC_URL' }).agent.passEnv;
    expect(passEnv).toEqual(['HTTPS_PROXY']);
  });

  test('USDC is Circle’s contract on each chain', () => {
    expect(CHAINS.base.usdc).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    expect(CHAINS['base-sepolia'].usdc).toBe('0x036CbD53842c5426634e7929541eC2318f3dCF7e');
    expect(CHAINS['base-sepolia'].swaps).toBe(false);
  });
});

describe('references', () => {
  test('a transaction links to its explorer, and a transfer’s reference names its chain, transaction, and log', () => {
    const hash = `0x${'ab'.repeat(32)}`;
    expect(chainTx('base', hash).url).toBe(`https://basescan.org/tx/${hash}`);
    expect(chainTx('base-sepolia', hash).url).toBe(`https://sepolia.basescan.org/tx/${hash}`);
    expect(transferRef('base', hash.toUpperCase().replace('0X', '0x'), 3)).toBe(`base:${hash}:3`);
  });

  test('account names are stable, within CDP’s limits, and do not contain the user id', () => {
    const names = accountNames('7b0c3c1e-2d6a-4f0b-9a7e-1f2e3d4c5b6a');
    expect(accountNames('7b0c3c1e-2d6a-4f0b-9a7e-1f2e3d4c5b6a')).toEqual(names);
    for (const name of [names.owner, names.smart]) {
      expect(name).toMatch(/^[A-Za-z0-9-]{2,36}$/);
      expect(name).not.toContain('7b0c3c1e');
    }
    expect(accountNames('another').smart).not.toBe(names.smart);
  });

  test('an idempotency key is a stable version-4 UUID of its seed', () => {
    const key = idempotencyUuid('withdrawal:u:wd_1');
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(idempotencyUuid('withdrawal:u:wd_1')).toBe(key);
    expect(idempotencyUuid('withdrawal:u:wd_2')).not.toBe(key);
  });
});
