/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The {@link ChainReader} over a Base JSON-RPC endpoint (`BASE_RPC_URL`), through a viem public
 * client.
 *
 * **Confirmed means deep enough.** Base's sequencer orders blocks at once and reorganizations past
 * a few blocks have not been seen, so a block {@link CONFIRMATIONS} below the head counts as
 * confirmed: about half a minute at Base's two-second blocks. The deposit watcher reads only up to
 * there, so a credit never rests on a block that could still change.
 *
 * **Logs in ranges.** Public and hosted endpoints cap how many blocks one `eth_getLogs` may span, so
 * a scan is split into ranges of {@link MAX_LOG_RANGE}, each one request for every watched account
 * at once (the `to` topic takes a list).
 * @module
 */
import { createPublicClient, getAddress, http, isAddressEqual, parseEventLogs, type Address, type Hex, type HttpTransport, type PublicClient } from 'viem';
import { ENTRY_POINT_ABI, ERC20_ABI, ERC4626_ABI } from './abi.ts';
import { ENTRY_POINTS } from './chain.ts';
import type { ChainReader, TokenTransfer } from './custody.ts';

/** Blocks below the head a block must be to count as confirmed. */
export const CONFIRMATIONS = 12n;

/** The most blocks one log request spans. */
export const MAX_LOG_RANGE = 2_000n;

const TRANSFER = ERC20_ABI.filter((item) => item.type === 'event');

/** Reads Base through JSON-RPC. */
export class RpcChainReader implements ChainReader {
  private readonly client: PublicClient<HttpTransport>;

  /**
   * @param rpcUrl The endpoint of the deployment's chain; it may carry a key in its path, so it is
   *   never logged.
   */
  constructor(rpcUrl: string) {
    this.client = createPublicClient({ transport: http(rpcUrl, { retryCount: 2 }) });
  }

  async confirmedBlock(): Promise<bigint> {
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    return head > CONFIRMATIONS ? head - CONFIRMATIONS : 0n;
  }

  async transfersTo(token: Address, to: readonly Address[], fromBlock: bigint, toBlock: bigint): Promise<TokenTransfer[]> {
    if (to.length === 0 || fromBlock > toBlock) return [];
    const found: TokenTransfer[] = [];
    for (let start = fromBlock; start <= toBlock; start += MAX_LOG_RANGE) {
      const end = start + MAX_LOG_RANGE - 1n < toBlock ? start + MAX_LOG_RANGE - 1n : toBlock;
      const logs = await this.client.getLogs({
        address: token,
        event: TRANSFER[0],
        args: { to: [...to] },
        fromBlock: start,
        toBlock: end,
        strict: true,
      });
      for (const log of logs) {
        if (log.transactionHash === null || log.logIndex === null || log.blockNumber === null) continue;
        found.push({
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          blockNumber: log.blockNumber,
          from: getAddress(log.args.from),
          to: getAddress(log.args.to),
          amount: log.args.value,
        });
      }
    }
    return found;
  }

  async transfersIn(txHash: Hex, token: Address, account: Address): Promise<TokenTransfer[]> {
    const receipt = await this.client.getTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') throw new Error('the transaction reverted');
    return parseEventLogs({ abi: TRANSFER, logs: receipt.logs, strict: true })
      .filter((log) => isAddressEqual(log.address, token) && isAddressEqual(log.args.to, account))
      .map((log) => ({
        txHash,
        logIndex: log.logIndex,
        blockNumber: log.blockNumber,
        from: getAddress(log.args.from),
        to: getAddress(log.args.to),
        amount: log.args.value,
      }));
  }

  async sentBy(txHash: Hex, account: Address): Promise<boolean> {
    const receipt = await this.client.getTransactionReceipt({ hash: txHash });
    return parseEventLogs({ abi: ENTRY_POINT_ABI, logs: receipt.logs, strict: true }).some(
      (log) => ENTRY_POINTS.some((e) => isAddressEqual(e, log.address)) && isAddressEqual(log.args.sender, account),
    );
  }

  async balanceOf(token: Address, account: Address): Promise<bigint> {
    return this.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [account] });
  }

  async nativeBalance(account: Address): Promise<bigint> {
    return this.client.getBalance({ address: account });
  }

  async vaultAsset(vault: Address): Promise<Address> {
    return getAddress(await this.client.readContract({ address: vault, abi: ERC4626_ABI, functionName: 'asset' }));
  }

  async vaultPosition(vault: Address, account: Address): Promise<{ shares: bigint; assets: bigint }> {
    const shares = await this.client.readContract({ address: vault, abi: ERC4626_ABI, functionName: 'balanceOf', args: [account] });
    const assets = shares === 0n ? 0n : await this.client.readContract({ address: vault, abi: ERC4626_ABI, functionName: 'convertToAssets', args: [shares] });
    return { shares, assets };
  }
}
