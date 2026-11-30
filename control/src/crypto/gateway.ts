/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The venues on-chain: core's {@link VenueGateway} over the user's own account, through
 * {@link Custody} to act and {@link ChainReader} to read what happened.
 *
 * | Venue | Enter | Exit | Mark |
 * | --- | --- | --- | --- |
 * | `usdc-yield` | `approve` and `deposit` into the ERC-4626 vault, one operation | `redeem` the strategy's shares (all), or `withdraw` an amount | `convertToAssets(balanceOf(account))` |
 * | `swap-eth` | swap USDC for WETH | swap the strategy's WETH for USDC | WETH held × the swap price back to USDC |
 * | `swap-btc` | swap USDC for cbBTC | swap the strategy's cbBTC for USDC | cbBTC held × the swap price back to USDC |
 *
 * **What a fill says is what the chain did.** An entry's fill is the USDC that left (the exact
 * amount the vault or the swap took); an exit's is the USDC that came back, read from the transfer
 * logs of the exit's own transaction, never the amount asked or a balance read before and after
 * (a deposit landing in between would count as proceeds). A mark values a position by what it
 * would fetch now: the vault's own conversion, or a swap quote back to USDC, so fees and price
 * impact are already taken off.
 *
 * **Several strategies on one venue share one position.** The account holds one vault position and
 * one balance of each token, so each strategy's part is its share of the venue's allocated
 * capital (`allocatedCents`): an exit of a whole strategy takes that share, and marks split the
 * position's value the same way, the last strategy taking the rounding remainder so the parts add
 * up to the whole.
 *
 * **One move at a time per user**, through {@link UserLocks}: two moves of one account never race
 * for its nonce or its balance.
 *
 * **Asked twice, sent once.** The operation custody accepts for a call is journaled (the store's
 * `setVenueOperation`) before its confirmation is awaited. An entry is journaled under its
 * decision, which is also its idempotency key at CDP, so the same entry made again resumes the
 * operation already sent. A sale is journaled under its strategy (its latest sale): a sale asked
 * for again, after a restart (`recovery.ts`) or a confirmation that came too late, first resumes
 * that journaled sale, and if the ledger does not show its transaction yet, answers with it (the
 * position is gone by then, and the proceeds are read from that transaction) rather than sell
 * again. Its idempotency key at CDP (the strategy and its last change) covers the moment between
 * CDP accepting a sale and the journal recording it.
 *
 * **Availability.** A venue reports `unavailable` (its entry throws, which the engine records as a
 * blocked decision) when it cannot run here: the savings vault without `AWA_USDC_VAULT`, or whose
 * asset is not USDC; the swap venues on a chain CDP's swaps do not serve (Base Sepolia); anything
 * the catalog lists as coming.
 * @module
 */
import { encodeFunctionData, isAddressEqual, type Address } from 'viem';
import { venueById, type Cents, type ChainId, type ChainTx, type Fill, type Mark, type Strategy, type VenueGateway, type VenueId, type WorkspaceSnapshot } from '@awa/core';
import { ERC20_ABI, ERC4626_ABI } from './abi.ts';
import { centsToUsdc, CHAINS, txHashOf, usdcToCents } from './chain.ts';
import { idempotencyUuid } from './cdp.ts';
import { UnconfirmedError, type ChainReader, type Custody, type SendOptions } from './custody.ts';
import type { ControlStore } from '../stores/types.ts';
import type { UserLocks } from './locks.ts';

/** The most a swap's price may move against it, in basis points. */
export const DEFAULT_SLIPPAGE_BPS = 100;

/** What the gateway is built from. */
export interface GatewayOptions {
  custody: Custody;
  reader: ChainReader;
  chain: ChainId;
  /** The ERC-4626 USDC vault of `usdc-yield`; none makes the venue unavailable. */
  vault?: Address;
  locks: UserLocks;
  /** Where each accepted operation is journaled by its call's key, so a restart resumes it. */
  journal: Pick<ControlStore, 'getVenueOperation' | 'setVenueOperation'>;
  /** The user's workspace now: its strategies, to split a shared position, and its ledger, to tell a settled sale from one whose answer was lost. */
  workspace(userId: string): Promise<Pick<WorkspaceSnapshot, 'strategies' | 'ledger'>>;
  slippageBps?: number;
  now?: () => Date;
}

/** The venues on the user's own account. */
export class OnchainGateway implements VenueGateway {
  private vaultChecked: Promise<boolean> | undefined;

  constructor(private readonly opts: GatewayOptions) {}

  /**
   * Why a venue cannot run here.
   *
   * @returns `null` when it can; otherwise the reason, for the user.
   */
  async unavailable(venue: VenueId): Promise<string | null> {
    const listed = venueById(venue);
    if (!listed || listed.status !== 'live') return 'it is not open yet';
    if (venue === 'usdc-yield') {
      if (!this.opts.vault) return 'no savings vault is configured (AWA_USDC_VAULT)';
      return (await this.vaultIsUsdc()) ? null : 'the configured vault does not hold USDC';
    }
    if (venue === 'swap-eth' || venue === 'swap-btc') {
      if (!this.opts.custody.swaps) return `swaps are not available on ${this.opts.chain}`;
      return this.token(venue) ? null : `the token is not deployed on ${this.opts.chain}`;
    }
    return 'it is not a venue this deployment runs';
  }

  enter(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents; decisionId: string }): Promise<Fill> {
    return this.opts.locks.run(req.userId, async () => {
      await this.require(req.venue);
      if (!Number.isSafeInteger(req.amountCents) || req.amountCents <= 0) throw new Error('An entry needs a positive amount.');
      const { custody } = this.opts;
      const usdc = CHAINS[this.opts.chain].usdc;
      const amount = centsToUsdc(req.amountCents);
      const idempotencyKey = idempotencyUuid(`enter:${req.userId}:${req.decisionId}`);
      const resumed = await this.resumed(req.userId, idempotencyKey);
      if (resumed) return { amountCents: req.amountCents, tx: resumed, at: this.now() };
      const send = this.sendOptions(req.userId, idempotencyKey);
      if (req.venue === 'usdc-yield') {
        const vault = this.vault();
        const account = await custody.account(req.userId);
        const tx = await custody.send(
          req.userId,
          [
            { to: usdc, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [vault, amount] }) },
            { to: vault, data: encodeFunctionData({ abi: ERC4626_ABI, functionName: 'deposit', args: [amount, account] }) },
          ],
          send,
        );
        return { amountCents: req.amountCents, tx, at: this.now() };
      }
      const tx = await custody.swap(
        req.userId,
        { fromToken: usdc, toToken: this.tokenOf(req.venue), fromAmount: amount, slippageBps: this.slippage() },
        send,
      );
      return { amountCents: req.amountCents, tx, at: this.now() };
    });
  }

  exit(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents | null; reason: string }): Promise<Fill> {
    return this.opts.locks.run(req.userId, async () => {
      await this.require(req.venue);
      if (req.amountCents !== null && (!Number.isSafeInteger(req.amountCents) || req.amountCents <= 0)) {
        throw new Error('An exit needs a positive amount, or none for the whole position.');
      }
      const { custody, reader } = this.opts;
      const usdc = CHAINS[this.opts.chain].usdc;
      const account = await custody.account(req.userId);
      const part = await this.part(req.userId, req.strategyId, req.venue);
      // One journal entry per strategy: its latest sale. A sale whose transaction the ledger does not
      // show yet is one whose answer was lost, and is answered again from its own transaction.
      const journalKey = `exit:${req.userId}:${req.strategyId}`;
      const unsettled = await this.unsettledSale(req.userId, journalKey);
      const idempotencyKey = idempotencyUuid(`exit:${req.userId}:${req.strategyId}:${part.since}:${req.amountCents ?? 'all'}`);
      const send: SendOptions = {
        idempotencyKey,
        onSubmitted: (operation) => this.opts.journal.setVenueOperation(req.userId, journalKey, operation),
      };
      const tx = unsettled ?? (await this.sell(req.userId, req.venue, req.amountCents, account, part, send));
      const received = (await reader.transfersIn(txHashOf(tx.hash), usdc, account)).reduce((sum, t) => sum + t.amount, 0n);
      return { amountCents: usdcToCents(received), tx, at: this.now() };
    });
  }

  /** Sends a strategy's sale: its part of the vault position or of the token held. */
  private async sell(
    userId: string,
    venue: VenueId,
    amountCents: Cents | null,
    account: Address,
    part: { num: bigint; den: bigint },
    send: SendOptions,
  ): Promise<ChainTx> {
    const { custody, reader } = this.opts;
    const usdc = CHAINS[this.opts.chain].usdc;
    if (venue === 'usdc-yield') {
      const vault = this.vault();
      const position = await reader.vaultPosition(vault, account);
      const shares = (position.shares * part.num) / part.den;
      if (shares === 0n) throw new Error('There is no position in the savings vault to exit.');
      const ownAssets = (position.assets * part.num) / part.den;
      const call =
        amountCents === null || centsToUsdc(amountCents) >= ownAssets
          ? encodeFunctionData({ abi: ERC4626_ABI, functionName: 'redeem', args: [shares, account, account] })
          : encodeFunctionData({ abi: ERC4626_ABI, functionName: 'withdraw', args: [centsToUsdc(amountCents), account, account] });
      return custody.send(userId, [{ to: vault, data: call }], send);
    }
    const token = this.tokenOf(venue);
    const held = ((await reader.balanceOf(token, account)) * part.num) / part.den;
    if (held === 0n) throw new Error('There is no position to sell.');
    let amount = held;
    if (amountCents !== null) {
      const worth = await custody.quote(userId, { fromToken: token, toToken: usdc, fromAmount: held });
      if (worth === null || worth === 0n) throw new Error('There is no price for this position right now.');
      const want = centsToUsdc(amountCents);
      if (want < worth) amount = (held * want) / worth;
    }
    return custody.swap(userId, { fromToken: token, toToken: usdc, fromAmount: amount, slippageBps: this.slippage() }, send);
  }

  async marks(userId: string): Promise<Mark[]> {
    const { custody, reader } = this.opts;
    const strategies = (await this.opts.workspace(userId)).strategies.filter((s) => s.venue !== undefined && s.allocatedCents > 0);
    if (strategies.length === 0) return [];
    const account = await custody.account(userId);
    const usdc = CHAINS[this.opts.chain].usdc;
    const at = this.now();
    const marks: Mark[] = [];
    for (const venue of new Set(strategies.map((s) => s.venue ?? ''))) {
      if ((await this.unavailable(venue)) !== null) continue;
      let valueCents: number;
      if (venue === 'usdc-yield') {
        valueCents = usdcToCents((await reader.vaultPosition(this.vault(), account)).assets);
      } else {
        const token = this.tokenOf(venue);
        const held = await reader.balanceOf(token, account);
        const worth = held === 0n ? 0n : await custody.quote(userId, { fromToken: token, toToken: usdc, fromAmount: held });
        if (worth === null) continue;
        valueCents = usdcToCents(worth);
      }
      marks.push(...split(strategies.filter((s) => s.venue === venue), valueCents, at));
    }
    return marks;
  }

  /**
   * A strategy's share of its venue's position, as a fraction, and the strategy's last change
   * (`updatedAt`), which keys its exit: an exit asked for again before the strategy changed (after a
   * restart lost its answer) carries the same idempotency key and meets the sale already sent.
   */
  private async part(userId: string, strategyId: string, venue: VenueId): Promise<{ num: bigint; den: bigint; since: string }> {
    const { strategies } = await this.opts.workspace(userId);
    const since = strategies.find((s) => s.id === strategyId)?.updatedAt ?? '';
    const onVenue = strategies.filter((s) => s.venue === venue && s.allocatedCents > 0);
    const own = onVenue.find((s) => s.id === strategyId);
    const total = onVenue.reduce((sum, s) => sum + s.allocatedCents, 0);
    if (!own || total <= 0 || onVenue.length === 1) return { num: 1n, den: 1n, since };
    return { num: BigInt(own.allocatedCents), den: BigInt(total), since };
  }

  /**
   * The transaction of an operation already journaled under the call's key, waiting for it to land.
   *
   * @returns `null` when none was journaled (the call was never accepted).
   * @throws {UnconfirmedError} When it still has not landed.
   */
  private async resumed(userId: string, key: string): Promise<ChainTx | null> {
    const operation = await this.opts.journal.getVenueOperation(userId, key);
    return operation ? this.opts.custody.resume(userId, operation, true) : null;
  }

  /**
   * The strategy's last journaled sale, when the ledger does not show its transaction yet.
   *
   * @returns Its transaction; `null` when there is none, it is already in the ledger, or it failed
   *   on-chain (nothing moved, so the sale is sent anew).
   * @throws {UnconfirmedError} When it still has not landed.
   */
  private async unsettledSale(userId: string, journalKey: string): Promise<ChainTx | null> {
    const operation = await this.opts.journal.getVenueOperation(userId, journalKey);
    if (!operation) return null;
    let tx: ChainTx;
    try {
      tx = await this.opts.custody.resume(userId, operation, true);
    } catch (error) {
      if (error instanceof UnconfirmedError) throw error;
      return null;
    }
    const { ledger } = await this.opts.workspace(userId);
    return ledger.some((e) => e.tx?.hash.toLowerCase() === tx.hash.toLowerCase()) ? null : tx;
  }

  /** A send's options: its idempotency key, and the journal entry written once custody accepts it. */
  private sendOptions(userId: string, key: string): SendOptions {
    return { idempotencyKey: key, onSubmitted: (operation) => this.opts.journal.setVenueOperation(userId, key, operation) };
  }

  /** @throws When the venue cannot run here. */
  private async require(venue: VenueId): Promise<void> {
    const reason = await this.unavailable(venue);
    if (reason !== null) throw new Error(`The ${venueById(venue)?.name ?? venue} venue is unavailable: ${reason}.`);
  }

  private async vaultIsUsdc(): Promise<boolean> {
    const vault = this.opts.vault;
    if (!vault) return false;
    this.vaultChecked ??= this.opts.reader.vaultAsset(vault).then(
      (asset) => isAddressEqual(asset, CHAINS[this.opts.chain].usdc),
      (error: unknown) => {
        this.vaultChecked = undefined;
        throw error;
      },
    );
    return this.vaultChecked;
  }

  private vault(): Address {
    if (!this.opts.vault) throw new Error('No savings vault is configured.');
    return this.opts.vault;
  }

  private token(venue: VenueId): Address | undefined {
    const chain = CHAINS[this.opts.chain];
    return venue === 'swap-eth' ? chain.weth : venue === 'swap-btc' ? chain.cbbtc : undefined;
  }

  private tokenOf(venue: VenueId): Address {
    const token = this.token(venue);
    if (!token) throw new Error(`No token for ${venue} on ${this.opts.chain}.`);
    return token;
  }

  private slippage(): number {
    return this.opts.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  }

  private now(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }
}

/**
 * Splits a venue's value among its strategies by their allocated capital, in whole cents that add
 * up to the value: each takes its floor, and the last the remainder.
 */
export function split(strategies: readonly Strategy[], valueCents: number, at: string): Mark[] {
  const total = strategies.reduce((sum, s) => sum + s.allocatedCents, 0);
  let given = 0;
  return strategies.map((s, i) => {
    const last = i === strategies.length - 1;
    const share = last ? valueCents - given : total > 0 ? Number((BigInt(valueCents) * BigInt(s.allocatedCents)) / BigInt(total)) : 0;
    given += share;
    return { strategyId: s.id, valueCents: share, at };
  });
}
