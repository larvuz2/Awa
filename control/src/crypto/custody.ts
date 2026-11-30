/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The two seams the crypto rails act and read through: {@link Custody}, which holds each user's
 * keys and sends their transactions, and {@link ChainReader}, which reads the chain.
 *
 * Custody is the only thing that can move money on-chain, and only the control plane holds it: the
 * engine reaches it through the venue gateway once the risk engine and, where needed, the user said
 * yes, and the user reaches it through a withdrawal. The agent's process never sees either, nor any
 * credential behind them. Every method that sends returns only once the chain confirmed the
 * transaction, with its hash, so the ledger is always written from a confirmed transaction.
 *
 * Reading is a separate seam because it needs no keys and is the source of truth for what arrived:
 * a credit is counted from the transfer logs of a confirmed transaction, never from what a
 * provider or a request says moved.
 * @module
 */
import type { Address, Hex } from 'viem';
import type { ChainId, ChainTx } from '@awa/core';

/** One call of a transaction: a contract, its encoded call data, and any native value. */
export interface ContractCall {
  to: Address;
  data: Hex;
  value?: bigint;
}

/** A swap between two tokens, in base units of the token sold. */
export interface SwapRequest {
  fromToken: Address;
  toToken: Address;
  fromAmount: bigint;
  /** The most the price may move against the swap, in basis points. */
  slippageBps: number;
}

/**
 * What a send may carry: a key that makes sending the same thing twice send it once, and a hook
 * told the operation's id as soon as custody accepted it, before its confirmation is awaited, so a
 * caller can journal it and pick the very operation up again ({@link Custody.resume}) after a
 * restart cut the wait short.
 */
export interface SendOptions {
  idempotencyKey?: string;
  /** Called with the accepted operation's id; a throw makes the send report {@link UnconfirmedError}. */
  onSubmitted?(operation: string): Promise<void>;
}

/**
 * Thrown when a transaction was submitted but its confirmation did not come in time: it may still
 * land. A caller must not treat it as failed (a withdrawal stays `sending`); sending again with the
 * same idempotency key picks the same operation up again.
 */
export class UnconfirmedError extends Error {
  constructor(message = 'The transaction was sent but is not confirmed yet') {
    super(message);
    this.name = 'UnconfirmedError';
  }
}

/** Keys and transactions, one account per user. */
export interface Custody {
  /** Who keeps the keys, as `Wallet.custody` names it. */
  readonly provider: string;
  readonly chain: ChainId;
  /** Whether {@link swap} and {@link quote} work on this chain. */
  readonly swaps: boolean;
  /** Whether a paymaster pays the account's gas, so it needs no ETH of its own. */
  readonly sponsored: boolean;
  /**
   * The user's account, opened on first call and found again by the same stable name after.
   *
   * @returns Its address, checksummed.
   */
  account(userId: string): Promise<Address>;
  /**
   * Sends an ERC-20 token from the user's account and waits for the chain to confirm it.
   *
   * @throws {UnconfirmedError} When it was sent but not confirmed in time; otherwise, when the
   *   transfer is refused or fails on-chain, and nothing moved.
   */
  transfer(userId: string, token: Address, to: Address, amount: bigint, opts?: SendOptions): Promise<ChainTx>;
  /**
   * Sends calls from the user's account as one transaction, all or nothing, and waits for it.
   *
   * @throws {UnconfirmedError} When it was sent but not confirmed in time; otherwise, when it is
   *   refused or reverts, and nothing moved.
   */
  send(userId: string, calls: readonly ContractCall[], opts?: SendOptions): Promise<ChainTx>;
  /**
   * Swaps one token for another from the user's account and waits for it.
   *
   * @throws {UnconfirmedError} When it was sent but not confirmed in time; otherwise, when the
   *   chain has no swaps, liquidity is missing, or the swap fails.
   */
  swap(userId: string, request: SwapRequest, opts?: SendOptions): Promise<ChainTx>;
  /**
   * Picks up an operation a send accepted earlier, by the id {@link SendOptions.onSubmitted} was
   * told.
   *
   * @param wait Whether to wait for it to land (bounded); otherwise its state now is answered.
   * @returns Its confirmed transaction.
   * @throws {UnconfirmedError} While it has not landed; otherwise, when it failed or was dropped,
   *   and nothing moved.
   */
  resume(userId: string, operation: string, wait: boolean): Promise<ChainTx>;
  /**
   * What selling `fromAmount` would get now, for marking a position.
   *
   * @returns Base units of `toToken`, or `null` when there is no liquidity or no swaps on the chain.
   */
  quote(userId: string, request: Omit<SwapRequest, 'slippageBps'>): Promise<bigint | null>;
}

/** An ERC-20 transfer to an account, from a confirmed block. */
export interface TokenTransfer {
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  from: Address;
  to: Address;
  amount: bigint;
}

/** Reads the chain; holds no keys. */
export interface ChainReader {
  /** The newest block deep enough to count as confirmed. */
  confirmedBlock(): Promise<bigint>;
  /** Transfers of `token` to any of `to` in blocks `fromBlock` to `toBlock`, inclusive. */
  transfersTo(token: Address, to: readonly Address[], fromBlock: bigint, toBlock: bigint): Promise<TokenTransfer[]>;
  /**
   * Transfers of `token` to `account` within one confirmed transaction.
   *
   * @throws When the transaction is unknown or reverted.
   */
  transfersIn(txHash: Hex, token: Address, account: Address): Promise<TokenTransfer[]>;
  /**
   * Whether a transaction carries a user operation the account itself sent: its own swap, vault
   * exit, or withdrawal, never a deposit.
   */
  sentBy(txHash: Hex, account: Address): Promise<boolean>;
  /** An ERC-20 balance. */
  balanceOf(token: Address, account: Address): Promise<bigint>;
  /** The native coin's balance. */
  nativeBalance(account: Address): Promise<bigint>;
  /** An ERC-4626 vault's underlying asset. */
  vaultAsset(vault: Address): Promise<Address>;
  /** The account's shares in an ERC-4626 vault and what they redeem for now. */
  vaultPosition(vault: Address, account: Address): Promise<{ shares: bigint; assets: bigint }>;
}
