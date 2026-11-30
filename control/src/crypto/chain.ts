/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The chains AWA settles on and the contracts it uses there: the one place a token or contract
 * address is written down.
 *
 * A deployment runs on one chain, `AWA_CHAIN`: `base-sepolia` (the testnet, the default) or `base`
 * (mainnet, only when set explicitly). Each chain's entry names its USDC, the tokens the swap venues
 * hold, its public RPC endpoint, and whether CDP's swap API serves it; its block explorer is core's
 * (`explorerTxUrl`). Every
 * address is from its issuer's or the chain's own documentation, cited beside it; the savings vault
 * has no default on any chain and comes from `AWA_USDC_VAULT`, so a deployment never puts money in
 * a vault nobody chose.
 *
 * Money crosses into the chain's units here and nowhere else: USDC has 6 decimals, so one cent is
 * 10,000 base units. A conversion to cents rounds down, so a credit never exceeds what arrived.
 * @module
 */
import { getAddress, isHex, type Address, type Hex } from 'viem';
import { explorerTxUrl, type ChainId, type ChainTx } from '@awa/core';

/** What AWA knows about one chain. */
export interface ChainInfo {
  id: ChainId;
  /** The EVM chain id. */
  chainId: number;
  usdc: Address;
  /** Wrapped ether, what the `swap-eth` venue holds. */
  weth: Address;
  /** Coinbase Wrapped BTC, what the `swap-btc` venue holds; absent where it is not deployed. */
  cbbtc?: Address;
  /** The chain's public RPC endpoint, rate-limited; `BASE_RPC_URL` replaces it in production. */
  publicRpc: string;
  /** Whether CDP's swap API (and so the swap venues and the ETH-to-USDC conversion) serves it. */
  swaps: boolean;
}

/**
 * The chains.
 *
 * - USDC: Circle, "USDC Contract Addresses" (https://developers.circle.com/stablecoins/usdc-contract-addresses):
 *   Base `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, Base Sepolia `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.
 * - WETH: the OP Stack predeploy at `0x4200000000000000000000000000000000000006` on every OP Stack
 *   chain, Base and Base Sepolia included (https://docs.base.org/base-chain/network-information/base-contracts).
 * - cbBTC: Coinbase Wrapped BTC on Base, `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf`, 8 decimals
 *   (Chainlink's CCIP token directory, https://docs.chain.link/ccip/directory/mainnet/token/cbBTC). Not on Base Sepolia.
 * - Swaps: `NETWORK_CAPABILITIES` in `@coinbase/cdp-sdk` lists `swap` and `quoteSwap` for `base`
 *   and not for `base-sepolia`.
 * - Public RPC: `https://mainnet.base.org` and `https://sepolia.base.org`, Base's own endpoints
 *   (https://docs.base.org/base-chain/quickstart/connecting-to-base), rate-limited and not for
 *   production.
 */
export const CHAINS: Record<ChainId, ChainInfo> = {
  base: {
    id: 'base',
    chainId: 8453,
    usdc: getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'),
    weth: getAddress('0x4200000000000000000000000000000000000006'),
    cbbtc: getAddress('0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf'),
    publicRpc: 'https://mainnet.base.org',
    swaps: true,
  },
  'base-sepolia': {
    id: 'base-sepolia',
    chainId: 84532,
    usdc: getAddress('0x036CbD53842c5426634e7929541eC2318f3dCF7e'),
    weth: getAddress('0x4200000000000000000000000000000000000006'),
    publicRpc: 'https://sepolia.base.org',
    swaps: false,
  },
};

/**
 * The address CDP's swap API (like the 0x API it fronts) uses for the chain's native coin. The SDK
 * itself uses the same sentinel for native ETH (`spend-permissions/utils.js`).
 */
export const NATIVE_TOKEN: Address = getAddress('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE');

/**
 * The ERC-4337 EntryPoint contracts, v0.6, v0.7, and v0.8, whose `UserOperationEvent` names the
 * smart account that sent an operation (https://github.com/eth-infinitism/account-abstraction/releases).
 * Same addresses on every chain.
 */
export const ENTRY_POINTS: readonly Address[] = [
  getAddress('0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789'),
  getAddress('0x0000000071727De22E5E9d8BAf0edAc6f37da032'),
  getAddress('0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108'),
];

/** USDC's decimals on every chain AWA uses. */
export const USDC_DECIMALS = 6;

/** Base units of USDC in one cent. */
const UNITS_PER_CENT = 10n ** BigInt(USDC_DECIMALS - 2);

/**
 * Reads a chain id.
 *
 * @param value `AWA_CHAIN`, or nothing for the testnet.
 * @throws For anything but `base` and `base-sepolia`.
 */
export function parseChain(value: string | undefined): ChainId {
  if (value === undefined || value === 'base-sepolia') return 'base-sepolia';
  if (value === 'base') return 'base';
  throw new Error(`AWA_CHAIN must be base-sepolia or base, got "${value}"`);
}

/**
 * Cents as USDC base units.
 *
 * @param cents A non-negative integer of cents.
 * @throws For anything but a non-negative safe integer.
 */
export function centsToUsdc(cents: number): bigint {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`not an amount of cents: ${cents}`);
  return BigInt(cents) * UNITS_PER_CENT;
}

/**
 * USDC base units as cents, rounded down: what arrived, never more.
 *
 * @throws When the amount is beyond what cents can hold exactly.
 */
export function usdcToCents(units: bigint): number {
  const cents = (units < 0n ? -units : units) / UNITS_PER_CENT;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('amount beyond exact cents');
  return units < 0n ? -Number(cents) : Number(cents);
}

/**
 * A transaction as AWA records it, with its explorer page (core's `explorerTxUrl`).
 *
 * @param chain The chain it is on.
 * @param hash Its hash.
 */
export function chainTx(chain: ChainId, hash: string): ChainTx {
  return { chain, hash, url: explorerTxUrl(chain, hash) };
}

/**
 * The id a credit from one ERC-20 transfer carries everywhere: the chain, the transaction, and the
 * log within it. Whichever path sees a transfer first (the deposit provider's notification or the
 * chain watcher), the engine credits it once by this reference.
 */
export function transferRef(chain: ChainId, txHash: string, logIndex: number): string {
  return `${chain}:${txHash.toLowerCase()}:${logIndex}`;
}

/**
 * A transaction hash, checked to be one.
 *
 * @throws When it is not 32 bytes of hex.
 */
export function txHashOf(hash: string): Hex {
  if (!isHex(hash) || hash.length !== 66) throw new Error('not a transaction hash');
  return hash;
}
