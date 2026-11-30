/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the explorer links.
 * @module
 */
import { expect, test } from 'vitest';
import { explorerAddressUrl, explorerTxUrl } from './chain.ts';

test('links a transaction and an address to Basescan, or its Sepolia instance for the test network', () => {
  expect(explorerTxUrl('base', '0xabc')).toBe('https://basescan.org/tx/0xabc');
  expect(explorerTxUrl('base-sepolia', '0xabc')).toBe('https://sepolia.basescan.org/tx/0xabc');
  expect(explorerAddressUrl('base', '0x12')).toBe('https://basescan.org/address/0x12');
  expect(explorerAddressUrl('base-sepolia', '0x12')).toBe('https://sepolia.basescan.org/address/0x12');
});

test('a value cannot leave the explorer page it is appended to', () => {
  expect(explorerTxUrl('base', '../../evil?x=1')).toBe('https://basescan.org/tx/..%2F..%2Fevil%3Fx%3D1');
});
