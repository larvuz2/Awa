/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the chain helpers: the address check a withdrawal is held to before it is sent, and the
 * explorer link of the wallet.
 * @module
 */
import { describe, expect, it } from 'vitest';
import { addressUrl, isBaseAddress } from './chain.ts';

describe('isBaseAddress', () => {
  it('accepts 0x and forty hex digits, in either case, around whitespace', () => {
    expect(isBaseAddress('0x52908400098527886E0F7030069857D2E4169EE7')).toBe(true);
    expect(isBaseAddress(' 0x52908400098527886e0f7030069857d2e4169ee7 ')).toBe(true);
  });

  it('refuses a Bitcoin or Solana address, and a short or non-hex one', () => {
    expect(isBaseAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(false);
    expect(isBaseAddress('7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV')).toBe(false);
    expect(isBaseAddress('0x5290840009852788')).toBe(false);
    expect(isBaseAddress('0xZZ908400098527886E0F7030069857D2E4169EE7')).toBe(false);
  });
});

describe('addressUrl', () => {
  it('links an address to the explorer of its own chain', () => {
    expect(addressUrl('base', '0xabc')).toBe('https://basescan.org/address/0xabc');
    expect(addressUrl('base-sepolia', '0xabc')).toBe('https://sepolia.basescan.org/address/0xabc');
  });
});
