/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * {@link Custody} on Coinbase Developer Platform Server Wallets v2 (`@coinbase/cdp-sdk`).
 *
 * **One smart account per user.** Each user's account is a CDP smart account (ERC-4337) owned by a
 * CDP server account, both found or created by stable names derived from the user's id
 * ({@link accountNames}: a hash, so CDP never sees the id itself). `getOrCreateAccount` and
 * `getOrCreateSmartAccount` make opening it idempotent: a second call, from this process or
 * another, finds the same account. CDP keeps the owner's key in its secure enclave; the control
 * plane holds only the API key and the wallet secret that authorize it.
 *
 * **Gas.** A smart account's operations can be paid by a paymaster, so a user never needs ETH for
 * gas. On Base Sepolia CDP sponsors every user operation by default. On Base mainnet the operations
 * name `CDP_PAYMASTER_URL` (the CDP Paymaster endpoint of the project, or any ERC-7677 paymaster)
 * when it is set; without it, or without a paymaster configured in the CDP Portal, the account pays
 * its own gas in ETH. Transfers, swaps, and contract calls all go out as user operations, so the
 * same paymaster covers every one.
 *
 * **Every send is a user operation, confirmed.** A transfer is an ERC-20 `transfer` call and a vault
 * entry is its `approve` and `deposit` calls in one operation, all or nothing. Each send carries an
 * idempotency key when the caller gives one (CDP answers a repeated key with the operation it
 * already accepted) and a hook that journals the operation's id the moment CDP accepts it, then
 * waits for the operation to land; {@link CdpCustody.resume} picks a journaled operation up again
 * by that id. A refusal CDP states (a 4xx) is a
 * failure; anything else after the operation may have been accepted (a timeout, a dropped
 * connection) is an {@link UnconfirmedError}, never a failure, so a withdrawal is not released
 * while its money may still be moving.
 *
 * **Swaps** use CDP's swap API, on Base mainnet only (the SDK lists no swaps for Base Sepolia). A
 * quote that reports a missing Permit2 allowance gets an `approve` of exactly the amount sold, then
 * a fresh quote, then the swap. With an idempotency key, each quote and the swap carry keys
 * derived from it, so a swap sent again with the same key meets the same quote and the operation
 * CDP already accepted, never a second sale; a quote that has gone stale by then makes the
 * operation fail on-chain, and nothing moves.
 * @module
 */
import { createHash } from 'node:crypto';
import { CdpClient, NetworkError, type EvmSmartAccount } from '@coinbase/cdp-sdk';
import { encodeFunctionData, getAddress, isHex, type Address, type Hex } from 'viem';
import type { ChainId, ChainTx } from '@awa/core';
import { ERC20_ABI } from './abi.ts';
import { CHAINS, chainTx } from './chain.ts';
import { UnconfirmedError, type ContractCall, type Custody, type SendOptions, type SwapRequest } from './custody.ts';

/** How long a send waits for its operation to land before reporting it unconfirmed. */
const CONFIRM_TIMEOUT_SECONDS = 120;

/** What the CDP custody is configured with. */
export interface CdpCustodyOptions {
  apiKeyId: string;
  apiKeySecret: string;
  walletSecret: string;
  chain: ChainId;
  /** A paymaster for every operation; none uses CDP's default (sponsored on Base Sepolia). */
  paymasterUrl?: string;
}

/**
 * The CDP account names of a user: the owner and the smart account, each `awa-` and a hash of the
 * id, within CDP's 2–36 characters of letters, digits, and hyphens.
 */
export function accountNames(userId: string): { owner: string; smart: string } {
  const hash = createHash('sha256').update(`awa:${userId}`).digest('hex');
  return { owner: `awa-o-${hash.slice(0, 30)}`, smart: `awa-${hash.slice(0, 32)}` };
}

/**
 * An idempotency key in the UUID form CDP accepts, derived from any stable string, so sending the
 * same withdrawal twice presents CDP the same key.
 */
export function idempotencyUuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  const variant = ((Number.parseInt(h[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Custody on CDP Server Wallets v2. */
export class CdpCustody implements Custody {
  readonly provider = 'coinbase-cdp';
  readonly chain: ChainId;
  readonly swaps: boolean;
  readonly sponsored: boolean;
  private readonly cdp: CdpClient;
  private readonly accounts = new Map<string, Promise<EvmSmartAccount>>();

  /**
   * @param opts The keys and the chain. The keys stay in this object; nothing logs them.
   * @param client A client to use instead of one built from the keys.
   */
  constructor(
    private readonly opts: CdpCustodyOptions,
    client?: CdpClient,
  ) {
    this.chain = opts.chain;
    this.swaps = CHAINS[opts.chain].swaps;
    this.sponsored = opts.chain === 'base-sepolia' || opts.paymasterUrl !== undefined;
    this.cdp = client ?? new CdpClient({ apiKeyId: opts.apiKeyId, apiKeySecret: opts.apiKeySecret, walletSecret: opts.walletSecret });
  }

  async account(userId: string): Promise<Address> {
    return getAddress((await this.smart(userId)).address);
  }

  async transfer(userId: string, token: Address, to: Address, amount: bigint, opts: SendOptions = {}): Promise<ChainTx> {
    const data = encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] });
    return this.send(userId, [{ to: token, data }], opts);
  }

  async send(userId: string, calls: readonly ContractCall[], opts: SendOptions = {}): Promise<ChainTx> {
    const smart = await this.smart(userId);
    const sent = await this.submit(() =>
      this.cdp.evm.sendUserOperation({
        smartAccount: smart,
        network: this.chain,
        calls: calls.map((c) => ({ to: c.to, data: c.data, value: c.value ?? 0n })),
        paymasterUrl: this.opts.paymasterUrl,
        idempotencyKey: opts.idempotencyKey,
      }),
    );
    await submitted(opts, sent.userOpHash);
    return this.confirm(smart, sent.userOpHash);
  }

  async swap(userId: string, request: SwapRequest, opts: SendOptions = {}): Promise<ChainTx> {
    if (this.chain !== 'base') throw new Error(`Swaps are not available on ${this.chain}.`);
    const smart = await this.smart(userId);
    let attempt = 0;
    const quoteOnce = () =>
      smart.quoteSwap({
        network: 'base',
        fromToken: request.fromToken,
        toToken: request.toToken,
        fromAmount: request.fromAmount,
        slippageBps: request.slippageBps,
        idempotencyKey: opts.idempotencyKey ? idempotencyUuid(`${opts.idempotencyKey}:quote:${attempt++}`) : undefined,
      });
    let quote = await quoteOnce();
    if (!quote.liquidityAvailable) throw new Error('There is not enough liquidity for this swap right now.');
    const allowance = quote.issues.allowance;
    if (allowance) {
      const data = encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [allowance.spender, request.fromAmount] });
      await this.send(userId, [{ to: request.fromToken, data }], {
        idempotencyKey: opts.idempotencyKey ? idempotencyUuid(`${opts.idempotencyKey}:approve`) : undefined,
      });
      quote = await quoteOnce();
      if (!quote.liquidityAvailable) throw new Error('There is not enough liquidity for this swap right now.');
    }
    if (quote.issues.balance) throw new Error('The account does not hold enough of the token to swap.');
    const swapQuote = quote;
    const sent = await this.submit(() => smart.swap({ swapQuote, paymasterUrl: this.opts.paymasterUrl, idempotencyKey: opts.idempotencyKey }));
    await submitted(opts, sent.userOpHash);
    return this.confirm(smart, sent.userOpHash);
  }

  async resume(userId: string, operation: string, wait: boolean): Promise<ChainTx> {
    if (!isHex(operation) || operation.length !== 66) throw new Error('not a user operation hash');
    const smart = await this.smart(userId);
    if (wait) return this.confirm(smart, operation);
    let op;
    try {
      op = await this.cdp.evm.getUserOperation({ smartAccount: smart, userOpHash: operation });
    } catch {
      throw new UnconfirmedError('CDP did not answer about the operation.');
    }
    if (op.status === 'complete' && op.transactionHash) return chainTx(this.chain, op.transactionHash);
    if (op.status === 'failed' || op.status === 'dropped') throw new Error('The transaction failed on-chain; nothing moved.');
    throw new UnconfirmedError();
  }

  async quote(userId: string, request: Omit<SwapRequest, 'slippageBps'>): Promise<bigint | null> {
    if (this.chain !== 'base' || request.fromAmount === 0n) return null;
    const smart = await this.smart(userId);
    const price = await this.cdp.evm.getSwapPrice({
      network: 'base',
      fromToken: request.fromToken,
      toToken: request.toToken,
      fromAmount: request.fromAmount,
      taker: smart.address,
      signerAddress: smart.owners[0]?.address,
    });
    return price.liquidityAvailable ? price.toAmount : null;
  }

  /** The user's smart account, opened once per process and found by name after. */
  private smart(userId: string): Promise<EvmSmartAccount> {
    let account = this.accounts.get(userId);
    if (!account) {
      const names = accountNames(userId);
      account = (async () => {
        const owner = await this.cdp.evm.getOrCreateAccount({ name: names.owner });
        return this.cdp.evm.getOrCreateSmartAccount({ name: names.smart, owner });
      })();
      account.catch(() => this.accounts.delete(userId));
      this.accounts.set(userId, account);
    }
    return account;
  }

  /**
   * Submits an operation: a refusal CDP states is a failure, anything else may have been accepted.
   *
   * @throws The refusal; or {@link UnconfirmedError} when the outcome is unknown.
   */
  private async submit<T>(send: () => Promise<T>): Promise<T> {
    try {
      return await send();
    } catch (error) {
      if (isRefusal(error)) throw error;
      throw new UnconfirmedError('The transaction may have been sent, but CDP did not answer.');
    }
  }

  /** Waits for an operation to land. */
  private async confirm(smart: EvmSmartAccount, userOpHash: Hex): Promise<ChainTx> {
    let result;
    try {
      result = await this.cdp.evm.waitForUserOperation({
        smartAccountAddress: smart.address,
        userOpHash,
        waitOptions: { timeoutSeconds: CONFIRM_TIMEOUT_SECONDS },
      });
    } catch {
      throw new UnconfirmedError();
    }
    if (result.status !== 'complete') throw new Error('The transaction failed on-chain; nothing moved.');
    return chainTx(this.chain, result.transactionHash);
  }
}

/**
 * Tells a send's hook the operation CDP accepted.
 *
 * @throws {UnconfirmedError} When the hook fails: the operation is on its way, but unrecorded.
 */
async function submitted(opts: SendOptions, userOpHash: Hex): Promise<void> {
  if (!opts.onSubmitted) return;
  try {
    await opts.onSubmitted(userOpHash);
  } catch {
    throw new UnconfirmedError('The transaction was sent but could not be journaled.');
  }
}

/** Whether CDP refused a request outright (a 4xx that is not a network failure). */
function isRefusal(error: unknown): boolean {
  if (error instanceof NetworkError) return false;
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return false;
  const status = error.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
}
