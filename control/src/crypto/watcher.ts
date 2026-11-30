/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The chain watcher: what credits money sent straight to an agent's wallet. The scheduler runs one
 * {@link DepositWatcher.pass} a minute.
 *
 * **USDC.** A pass reads the USDC `Transfer` logs to every wallet of the deployment's chain, from
 * the block after the last one it finished (the store's chain cursor) up to the newest confirmed
 * block, in one request per block range for all wallets at once. Each transfer is then:
 *
 * - skipped when the wallet itself sent the transaction (its own vault exit, swap, or withdrawal
 *   arrives as a transfer too, and is the venue's or the withdrawal's business, not a deposit): the
 *   transaction's EntryPoint `UserOperationEvent` names the wallet as its sender;
 * - skipped when a deposit with its reference ({@link transferRef}) is already recorded;
 * - credited to the open invoice that names it as its payout, when one does;
 * - otherwise credited as a direct USDC deposit, for exactly the amount transferred, with its
 *   transaction.
 *
 * The engine credits a reference once, so a pass that runs twice over the same blocks (after a
 * restart, or alongside a notification about the same payout) credits nothing twice. A pass that
 * fails anywhere does not move the cursor, and the next one reads the same blocks again.
 *
 * **ETH.** Native ETH leaves no log, so each pass reads every wallet's ETH balance. Where swaps run,
 * ETH above a dust threshold (less the gas reserve an unsponsored account keeps) is swapped to USDC
 * under the user's lock, and the deposit is credited at the USDC the swap's own transaction
 * delivered to the wallet. Where swaps do not run (Base Sepolia), ETH is left as it is and nothing
 * is credited; the wallet answers only USDC as a direct deposit there.
 * @module
 */
import { getAddress, type Address } from 'viem';
import type { ChainId, Deposit, EngineApi } from '@awa/core';
import { messageOf } from '../errors.ts';
import type { ControlStore } from '../stores/types.ts';
import { chainTx, CHAINS, NATIVE_TOKEN, transferRef, txHashOf, usdcToCents } from './chain.ts';
import type { ChainReader, Custody, TokenTransfer } from './custody.ts';
import { DEFAULT_SLIPPAGE_BPS } from './gateway.ts';
import type { UserLocks } from './locks.ts';
import type { CryptoRails } from './rails.ts';

/** How far back a first scan starts: about a day of Base's two-second blocks. */
export const FIRST_SCAN_BLOCKS = 43_200;

/** The most blocks one pass reads, so a cursor far behind catches up over several passes. */
export const MAX_PASS_BLOCKS = 20_000;

/** ETH below this is dust, not worth a swap (0.0001 ETH). */
export const ETH_DUST_WEI = 100_000_000_000_000n;

/** ETH an account that pays its own gas keeps for it (0.0005 ETH). */
export const GAS_RESERVE_WEI = 500_000_000_000_000n;

/** What the watcher is built from. */
export interface WatcherOptions {
  engine: Pick<EngineApi, 'workspace' | 'trackDeposit' | 'flush'>;
  rails: Pick<CryptoRails, 'creditFromPayout'>;
  custody: Custody;
  reader: ChainReader;
  chain: ChainId;
  locks: UserLocks;
  store: Pick<ControlStore, 'listUsers' | 'getChainCursor' | 'setChainCursor'>;
  log: { info(msg: string): void; warn(msg: string): void; error(msg: string): void };
  now?: () => Date;
}

/** What one pass did. */
export interface WatchResult {
  fromBlock: number;
  toBlock: number;
  credited: number;
  converted: number;
}

/** Credits direct deposits from the chain. */
export class DepositWatcher {
  private running: Promise<WatchResult | null> | undefined;

  constructor(private readonly opts: WatcherOptions) {}

  /**
   * Runs one pass; a pass asked for while one runs joins it.
   *
   * @returns What it did, or `null` when there was nothing to read.
   */
  pass(): Promise<WatchResult | null> {
    this.running ??= this.run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(): Promise<WatchResult | null> {
    const { reader, store, chain } = this.opts;
    const wallets = await this.wallets();
    const confirmed = Number(await reader.confirmedBlock());
    const cursor = await store.getChainCursor(chain);
    const fromBlock = cursor === null ? Math.max(0, confirmed - FIRST_SCAN_BLOCKS) : cursor + 1;
    const toBlock = Math.min(confirmed, fromBlock + MAX_PASS_BLOCKS - 1);
    const result: WatchResult = { fromBlock, toBlock, credited: 0, converted: 0 };

    if (wallets.size > 0 && fromBlock <= toBlock) {
      const transfers = await reader.transfersTo(CHAINS[chain].usdc, [...wallets.keys()], BigInt(fromBlock), BigInt(toBlock));
      for (const t of transfers) {
        const userId = wallets.get(getAddress(t.to));
        if (userId && (await this.creditTransfer(userId, t))) result.credited += 1;
      }
    }
    if (fromBlock <= toBlock) await store.setChainCursor(chain, toBlock);

    for (const [address, userId] of wallets) {
      try {
        if (await this.convertEth(userId, address)) result.converted += 1;
      } catch (error) {
        this.opts.log.warn(`deposits: ETH received could not be converted yet: ${messageOf(error)}`);
      }
    }
    if (result.credited + result.converted > 0) {
      this.opts.log.info(`deposits: ${result.credited} direct deposits and ${result.converted} ETH conversions credited`);
    }
    return fromBlock <= toBlock || result.converted > 0 ? result : null;
  }

  /** Every wallet on this chain, by address, with its user. */
  private async wallets(): Promise<Map<Address, string>> {
    const map = new Map<Address, string>();
    for (const userId of await this.opts.store.listUsers()) {
      const wallet = (await this.opts.engine.workspace(userId)).wallet;
      if (wallet && wallet.chain === this.opts.chain) map.set(getAddress(wallet.address), userId);
    }
    return map;
  }

  /**
   * Credits one USDC transfer to a wallet, unless the wallet sent it or it is already recorded.
   *
   * @returns Whether it was credited now.
   */
  private async creditTransfer(userId: string, t: TokenTransfer): Promise<boolean> {
    const { engine, reader, chain } = this.opts;
    const ref = transferRef(chain, t.txHash, t.logIndex);
    const before = await engine.workspace(userId);
    if (before.deposits?.some((d) => d.ref === ref)) return false;
    if (await reader.sentBy(t.txHash, t.to)) return false;
    const cents = usdcToCents(t.amount);
    if (cents <= 0) return false;
    const invoice = await this.opts.rails.creditFromPayout(userId, t.txHash);
    if (invoice) return true;
    const deposit: Deposit = {
      id: depositIdOf(ref),
      at: this.now(),
      asset: 'USDC',
      method: 'direct',
      status: 'credited',
      creditedCents: cents,
      payAddress: t.to,
      ref,
      tx: chainTx(chain, t.txHash),
    };
    await engine.trackDeposit(userId, deposit);
    await engine.flush(userId);
    return true;
  }

  /**
   * Swaps ETH a wallet received to USDC and credits what the swap delivered.
   *
   * @returns Whether a conversion was credited.
   */
  private async convertEth(userId: string, address: Address): Promise<boolean> {
    const { custody, reader, chain, engine } = this.opts;
    if (!custody.swaps) return false;
    const reserve = custody.sponsored ? 0n : GAS_RESERVE_WEI;
    return this.opts.locks.run(userId, async () => {
      const balance = await reader.nativeBalance(address);
      const amount = balance - reserve;
      if (amount < ETH_DUST_WEI) return false;
      const tx = await custody.swap(userId, { fromToken: NATIVE_TOKEN, toToken: CHAINS[chain].usdc, fromAmount: amount, slippageBps: DEFAULT_SLIPPAGE_BPS });
      const transfers = await reader.transfersIn(txHashOf(tx.hash), CHAINS[chain].usdc, address);
      const first = transfers[0];
      const received = transfers.reduce((sum, t) => sum + t.amount, 0n);
      if (!first || received === 0n) throw new Error('the swap delivered no USDC');
      const ref = transferRef(chain, first.txHash, first.logIndex);
      await engine.trackDeposit(userId, {
        id: depositIdOf(ref),
        at: this.now(),
        asset: 'ETH',
        method: 'direct',
        status: 'credited',
        creditedCents: usdcToCents(received),
        payAddress: address,
        ref,
        tx,
      });
      await engine.flush(userId);
      return true;
    });
  }

  private now(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }
}

/** The deposit record of an on-chain transfer. */
export function depositIdOf(ref: string): string {
  const [chain = '', hash = '', index = ''] = ref.split(':');
  return `dep_${chain === 'base' ? 'b' : 's'}_${hash.slice(2, 18)}_${index}`;
}
