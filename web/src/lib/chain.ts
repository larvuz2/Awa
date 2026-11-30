/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the app says about the chains money settles on: each one's name, its block explorer, and
 * whether an address looks like one of its own.
 *
 * Transactions carry their explorer page (`ChainTx.url`); an address's page comes from core's
 * `explorerAddressUrl`, the one table of explorers. The address check is a format check (`0x` and forty hex
 * digits), the same on Base and Base Sepolia; it catches a Bitcoin or Solana address pasted by
 * mistake, which is the costly error, and leaves the checksum to the wallet that sends.
 * @module
 */
import { explorerAddressUrl, type ChainId } from '@awa/core';

/** Each chain as the interface names and links it. */
export const CHAINS: Record<ChainId, { name: string; test: boolean }> = {
  base: { name: 'Base', test: false },
  'base-sepolia': { name: 'Base Sepolia', test: true },
};

/**
 * The explorer page of an address.
 *
 * @returns For example `https://basescan.org/address/0x…`.
 */
export function addressUrl(chain: ChainId, address: string): string {
  return explorerAddressUrl(chain, address);
}

/** Whether a string is shaped like an address on Base. */
export function isBaseAddress(text: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(text.trim());
}
