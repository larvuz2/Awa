/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Block explorer links for the chains AWA settles on, the one place they are spelled.
 *
 * A transaction or an address is shown to the user as proof, so the control plane, the site, and
 * the simulated venues all link to the same explorer: Basescan for Base, and its Sepolia instance
 * for the test network. Only the hash or address is appended, URI-encoded, so a value from outside
 * cannot turn a link into another page.
 * @module
 */
import type { ChainId } from './types.ts';

/** The explorer's origin for each chain. */
const EXPLORERS: Record<ChainId, string> = {
  base: 'https://basescan.org',
  'base-sepolia': 'https://sepolia.basescan.org',
};

/**
 * The explorer page of a transaction.
 *
 * @returns For example `https://basescan.org/tx/0x…`.
 */
export function explorerTxUrl(chain: ChainId, hash: string): string {
  return `${EXPLORERS[chain]}/tx/${encodeURIComponent(hash)}`;
}

/**
 * The explorer page of an address.
 *
 * @returns For example `https://sepolia.basescan.org/address/0x…`.
 */
export function explorerAddressUrl(chain: ChainId, address: string): string {
  return `${EXPLORERS[chain]}/address/${encodeURIComponent(address)}`;
}
