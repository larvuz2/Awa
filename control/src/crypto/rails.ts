/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The money path in and out of a user's account: the wallet, deposits, withdrawals, and paying a
 * plan from the balance. The routes of `ROUTES.wallet`, `deposits`, `withdrawals`,
 * `payFromBalance`, and `cryptoWebhook` call this and nothing else.
 *
 * **The wallet** is opened on the user's first `GET /v1/wallet`: custody finds or creates their
 * account by a stable name, and the engine records it (`setWallet`), once.
 *
 * **Deposits.** A direct deposit is USDC (or ETH, where swaps run) sent straight to the wallet's
 * address on the deployment's chain; asking for one only answers the address, and the deposit
 * becomes a record when the chain watcher sees the money arrive. An invoice deposit is a payment the
 * deposit provider issues in any coin it takes, for at least the catalog's minimum, paid out to the
 * wallet as USDC on Base; it is recorded at once (`trackDeposit`) and moves through its statuses as
 * the provider reports them. Invoices run on Base mainnet only: the provider pays out on mainnet,
 * and a testnet deployment would never see the money.
 *
 * **Credit comes from the chain.** When the provider reports a payment finished, its payout
 * transaction is read from the chain and the USDC transfer to the wallet in it is what is credited,
 * under that transfer's reference ({@link transferRef}). The chain watcher credits a transfer it sees
 * under the same reference, so whichever sees it first, the engine credits it once. A notification
 * is believed only after its signature verifies, and even then only the payment's id is read from
 * it: the state is read back from the provider, and the amount from the chain.
 *
 * **Withdrawals** are the user's alone: the route is the only caller, and no tool reaches it. The
 * address is checked (a valid, correctly checksummed address on the deployment's chain, not the
 * wallet itself, a token contract, or zero); the engine holds the amount (`requestWithdrawal`,
 * which refuses more than the cash outside strategies); custody sends the USDC, under the user's
 * lock and with the withdrawal's id as idempotency key; and the engine records the outcome. A
 * definite failure releases the hold. A send whose confirmation did not come in time stays
 * `sending`, because the money may still move: it is never released on a guess. Its operation is
 * journaled the moment custody accepts it, and the scheduler's {@link CryptoRails.reconcile}
 * finishes it from there once the chain answers.
 *
 * **Paying a plan from the balance** writes the month's price as a verified expense
 * (`payPlanFromBalance`); with `AWA_REVENUE_ADDRESS` set the USDC is first sent there from the
 * user's account, so the chain and the ledger keep agreeing.
 * @module
 */
import { randomUUID } from 'node:crypto';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import {
  CATALOG,
  planById,
  type ChainId,
  type CreateDepositBody,
  type CreateWithdrawalBody,
  type Deposit,
  type DepositAsset,
  type EngineApi,
  type PlanId,
  type Subscription,
  type Wallet,
  type WalletResponse,
  type Withdrawal,
  type WorkspaceSnapshot,
} from '@awa/core';
import { HttpError, messageOf } from '../errors.ts';
import { idempotencyUuid } from './cdp.ts';
import { centsToUsdc, chainTx, CHAINS, transferRef, usdcToCents } from './chain.ts';
import { UnconfirmedError, type ChainReader, type Custody } from './custody.ts';
import type { ControlStore } from '../stores/types.ts';
import type { UserLocks } from './locks.ts';
import type { DepositProvider, ProviderPayment } from './provider.ts';

/** The engine methods the rails call. */
export type RailsEngine = Pick<
  EngineApi,
  'workspace' | 'setWallet' | 'trackDeposit' | 'requestWithdrawal' | 'settleWithdrawal' | 'payPlanFromBalance' | 'flush'
>;

/** What the rails are built from; custody absent means real money is off on this deployment. */
export interface RailsOptions {
  engine: RailsEngine;
  chain: ChainId;
  locks: UserLocks;
  custody?: Custody;
  reader?: ChainReader;
  provider?: DepositProvider;
  /** Where an accepted withdrawal's operation is journaled, so a later pass can finish it. */
  journal: Pick<ControlStore, 'getVenueOperation' | 'setVenueOperation'>;
  /** Whether a workspace exists, without creating one (a notification names its user). */
  knownUser(userId: string): Promise<boolean>;
  /** Where plan payments from the balance are sent; none keeps them in the user's account. */
  revenueAddress?: Address;
  log: { info(msg: string): void; warn(msg: string): void; error(msg: string): void };
  now?: () => Date;
}

/** Statuses after which a deposit changes no more. */
const FINAL: ReadonlySet<Deposit['status']> = new Set(['credited', 'expired', 'failed']);

/** The wallet, deposits, withdrawals, and plan payments. */
export class CryptoRails {
  constructor(private readonly opts: RailsOptions) {}

  /** Whether custody is configured, which is what turns real money on. */
  get enabled(): boolean {
    return this.opts.custody !== undefined;
  }

  /** Whether the deposit provider's invoices are offered here. */
  get invoices(): boolean {
    return this.opts.provider !== undefined && this.opts.chain === 'base';
  }

  /**
   * The user's wallet, opened on first call, and what it takes.
   *
   * @throws {HttpError} 501 without custody.
   */
  async wallet(userId: string): Promise<WalletResponse> {
    const wallet = await this.openWallet(userId);
    return { wallet, assets: this.assets(), depositsEnabled: this.opts.reader !== undefined };
  }

  /**
   * Starts a deposit.
   *
   * @throws {HttpError} 501 without custody, or for an invoice without a provider here; 400 for a
   *   coin or amount not taken.
   */
  async createDeposit(userId: string, body: CreateDepositBody): Promise<Deposit> {
    const wallet = await this.openWallet(userId);
    const now = this.now().toISOString();
    if (body.method === 'direct') {
      if (!this.directAssets().includes(body.asset)) {
        throw new HttpError(400, `${body.asset} cannot be sent straight to the wallet here; ${this.directAssets().join(' and ')} can.`);
      }
      return {
        id: `direct_${body.asset.toLowerCase()}`,
        at: now,
        asset: body.asset,
        method: 'direct',
        status: 'awaiting_payment',
        payAddress: wallet.address,
        ref: `direct:${wallet.chain}:${wallet.address}:${body.asset}`,
      };
    }
    const provider = this.opts.provider;
    if (!provider || !this.invoices) throw new HttpError(501, 'Deposits in other coins are not configured on this deployment.');
    if (!provider.assets().includes(body.asset)) throw new HttpError(400, `Deposits in ${body.asset} are not taken.`);
    const minimum = CATALOG.settlement.minimumDepositCents;
    const amountCents = body.amountCents;
    if (amountCents === undefined || !Number.isSafeInteger(amountCents) || amountCents < minimum) {
      throw new HttpError(400, `An invoice is for at least $${(minimum / 100).toFixed(2)}.`);
    }
    const payment = await provider.create({
      asset: body.asset,
      amountCents,
      payoutAddress: getAddress(wallet.address),
      orderId: `${userId}:${randomUUID()}`,
    });
    const deposit: Deposit = {
      id: invoiceDepositId(payment.id),
      at: now,
      asset: body.asset,
      method: 'invoice',
      status: payment.status === 'credited' ? 'confirming' : payment.status,
      requestedCents: amountCents,
      payAddress: payment.payAddress,
      payAmount: payment.payAmount,
      expiresAt: payment.expiresAt,
      ref: invoiceRef(payment.id),
    };
    const tracked = await this.opts.engine.trackDeposit(userId, deposit);
    this.opts.log.info(`deposits: invoice issued in ${body.asset} for ${amountCents} cents`);
    return tracked;
  }

  /**
   * Handles the deposit provider's notification.
   *
   * @throws {SignatureError} When the signature does not verify (the route answers 401).
   * @throws {HttpError} 501 without a provider.
   */
  async notification(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<{ received: true }> {
    const provider = this.opts.provider;
    if (!provider) throw new HttpError(501, 'No deposit provider is configured on this deployment.');
    const paymentId = provider.notification(rawBody, headers);
    await this.settleInvoice(await provider.status(paymentId));
    return { received: true };
  }

  /**
   * Brings one provider payment's deposit up to date: its status, and its credit once the payout
   * is on-chain.
   *
   * @returns The deposit as it now stands, or `null` when the payment names no known user.
   */
  async settleInvoice(payment: ProviderPayment): Promise<Deposit | null> {
    const userId = userOfOrder(payment.orderId);
    if (!userId || !(await this.opts.knownUser(userId))) {
      this.opts.log.warn('deposits: a provider payment names no known workspace; ignored');
      return null;
    }
    const s = await this.opts.engine.workspace(userId);
    const id = invoiceDepositId(payment.id);
    const existing = s.deposits?.find((d) => d.id === id);
    if (existing && FINAL.has(existing.status)) return existing;
    const base: Deposit = existing ?? {
      id,
      at: this.now().toISOString(),
      asset: 'USDC',
      method: 'invoice',
      status: 'awaiting_payment',
      payAddress: payment.payAddress,
      payAmount: payment.payAmount,
      expiresAt: payment.expiresAt,
      ref: invoiceRef(payment.id),
    };
    if (payment.status !== 'credited') {
      if (existing && existing.status === payment.status) return existing;
      return this.opts.engine.trackDeposit(userId, { ...base, status: payment.status });
    }
    const credit = await this.payoutCredit(s, payment);
    if (!credit) {
      // Finished at the provider, but the payout is not readable on-chain yet: a later pass credits it.
      return base.status === 'converting' ? base : this.opts.engine.trackDeposit(userId, { ...base, status: 'converting' });
    }
    const deposit = await this.opts.engine.trackDeposit(userId, { ...base, status: 'credited', ...credit });
    await this.opts.engine.flush(userId);
    this.opts.log.info(`deposits: invoice credited ${credit.creditedCents} cents`);
    return deposit;
  }

  /**
   * Polls the provider for every open invoice of a user, so a missed notification still settles.
   *
   * @returns How many deposits changed.
   */
  async reconcileInvoices(userId: string): Promise<number> {
    const provider = this.opts.provider;
    if (!provider) return 0;
    const s = await this.opts.engine.workspace(userId);
    let changed = 0;
    for (const d of s.deposits ?? []) {
      if (d.method !== 'invoice' || FINAL.has(d.status) || !d.ref.startsWith('nowpayments:')) continue;
      try {
        const after = await this.settleInvoice(await provider.status(d.ref.slice('nowpayments:'.length)));
        if (after && after.status !== d.status) changed += 1;
      } catch (error) {
        this.opts.log.warn(`deposits: an open invoice could not be checked: ${messageOf(error)}`);
      }
    }
    return changed;
  }

  /**
   * Credits a transfer the chain watcher saw to the open invoice it pays out, if it pays one out.
   *
   * @param txHash The transfer's transaction.
   * @returns The invoice's deposit, credited, or `null` when no open invoice of the user names the
   *   transaction as its payout (the transfer is then a direct deposit).
   */
  async creditFromPayout(userId: string, txHash: string): Promise<Deposit | null> {
    const provider = this.opts.provider;
    if (!provider) return null;
    const s = await this.opts.engine.workspace(userId);
    for (const d of s.deposits ?? []) {
      if (d.method !== 'invoice' || FINAL.has(d.status) || !d.ref.startsWith('nowpayments:')) continue;
      const payment = await provider.status(d.ref.slice('nowpayments:'.length));
      if (payment.payoutTxHash?.toLowerCase() !== txHash.toLowerCase()) continue;
      const after = await this.settleInvoice(payment);
      if (after?.status === 'credited') return after;
    }
    return null;
  }

  /**
   * Sends money back to the user.
   *
   * @throws {HttpError} 501 without custody; 400 for a bad address or chain; the engine's refusal
   *   (an amount over the cash outside strategies, a workspace that is not live, a withdrawal
   *   already pending).
   * @returns The withdrawal: `sent`, `failed`, or `sending` when the chain has not confirmed yet.
   */
  async withdraw(userId: string, body: CreateWithdrawalBody): Promise<Withdrawal> {
    const custody = this.requireCustody();
    if (body.chain !== this.opts.chain) {
      throw new HttpError(400, `Withdrawals go out on ${this.opts.chain}; the address must be on ${this.opts.chain}.`);
    }
    const wallet = await this.openWallet(userId);
    const address = checkedAddress(body.address);
    const chain = CHAINS[this.opts.chain];
    const own = [wallet.address, chain.usdc, chain.weth, ...(chain.cbbtc ? [chain.cbbtc] : [])];
    if (own.some((a) => isAddressEqual(getAddress(a), address))) {
      throw new HttpError(400, 'Withdraw to an address of your own, not to the agent wallet or a token contract.');
    }
    const pending = await this.opts.engine.requestWithdrawal(userId, { amountCents: body.amountCents, address, chain: this.opts.chain });
    return this.opts.locks.run(userId, async () => {
      await this.opts.engine.settleWithdrawal(userId, pending.id, { status: 'sending' });
      try {
        const key = withdrawalKey(userId, pending.id);
        const tx = await custody.transfer(userId, chain.usdc, address, centsToUsdc(pending.amountCents), {
          idempotencyKey: key,
          onSubmitted: (operation) => this.opts.journal.setVenueOperation(userId, key, operation),
        });
        const sent = await this.opts.engine.settleWithdrawal(userId, pending.id, { status: 'sent', tx });
        this.opts.log.info(`withdrawals: ${pending.amountCents} cents sent`);
        return sent;
      } catch (error) {
        if (error instanceof UnconfirmedError) {
          this.opts.log.warn('withdrawals: a withdrawal was sent but not confirmed yet; it stays sending until the chain answers');
          const s = await this.opts.engine.workspace(userId);
          return s.withdrawals?.find((w) => w.id === pending.id) ?? { ...pending, status: 'sending' };
        }
        this.opts.log.warn(`withdrawals: a withdrawal failed: ${messageOf(error)}`);
        return this.opts.engine.settleWithdrawal(userId, pending.id, { status: 'failed', error: 'The transfer could not be sent; nothing left the account.' });
      }
    });
  }

  /**
   * Brings a user's open money movements up to date: polls open invoices, and finishes withdrawals
   * left `sending` from their journaled operation (sent, or failed with nothing moved). A sending
   * withdrawal with no journaled operation is never released on a guess: it is logged for the
   * operator.
   *
   * @returns How many changed.
   */
  async reconcile(userId: string): Promise<number> {
    let changed = await this.reconcileInvoices(userId);
    const custody = this.opts.custody;
    if (!custody) return changed;
    const s = await this.opts.engine.workspace(userId);
    for (const w of s.withdrawals ?? []) {
      if (w.status !== 'sending') continue;
      const operation = await this.opts.journal.getVenueOperation(userId, withdrawalKey(userId, w.id));
      if (!operation) {
        this.opts.log.error('withdrawals: a withdrawal is sending with no journaled operation; check the account on-chain');
        continue;
      }
      try {
        const tx = await custody.resume(userId, operation, false);
        await this.opts.engine.settleWithdrawal(userId, w.id, { status: 'sent', tx });
        changed += 1;
      } catch (error) {
        if (error instanceof UnconfirmedError) continue;
        await this.opts.engine.settleWithdrawal(userId, w.id, { status: 'failed', error: 'The transfer failed on-chain; nothing left the account.' });
        changed += 1;
      }
    }
    return changed;
  }

  /**
   * Pays a plan's month from the balance.
   *
   * @throws {HttpError} 400 for the free plan or a plan already paid through Stripe; the engine's
   *   refusal when the cash outside strategies does not cover it.
   */
  async payFromBalance(userId: string, planId: PlanId): Promise<Subscription> {
    const plan = planById(planId);
    if (plan.id !== planId || plan.priceMonthlyCents <= 0) throw new HttpError(400, 'Choose a paid plan.');
    const renewsAt = addMonth(this.now()).toISOString();
    const revenue = this.opts.revenueAddress;
    const custody = this.opts.custody;
    await this.opts.locks.run(userId, async () => {
      if (revenue && custody) {
        // The engine's own checks, made before any money moves, since the transfer cannot be undone.
        const s = await this.opts.engine.workspace(userId);
        const t = s.treasury;
        if (t.mode !== 'live' || t.totalCents - t.deployedCents - (t.heldCents ?? 0) < plan.priceMonthlyCents) {
          throw new HttpError(400, 'The balance outside strategies does not cover the plan.');
        }
        const paidUntil = s.subscription.renewsAt ? Date.parse(s.subscription.renewsAt) : Number.NaN;
        if (s.subscription.planId === plan.id && s.subscription.status === 'active' && paidUntil >= Date.parse(renewsAt)) {
          throw new HttpError(409, `${plan.name} is already paid through ${s.subscription.renewsAt ?? ''}.`);
        }
        await custody.transfer(userId, CHAINS[this.opts.chain].usdc, revenue, centsToUsdc(plan.priceMonthlyCents), {
          idempotencyKey: idempotencyUuid(`plan:${userId}:${planId}:${renewsAt.slice(0, 10)}`),
        });
      }
      await this.opts.engine.payPlanFromBalance(userId, planId, renewsAt);
    });
    return (await this.opts.engine.workspace(userId)).subscription;
  }

  /** The coins a deposit may be made in here, in the catalog's order. */
  assets(): DepositAsset[] {
    const direct = this.directAssets();
    const invoiced = this.invoices && this.opts.provider ? this.opts.provider.assets() : [];
    return CATALOG.depositAssets.map((a) => a.id).filter((id) => direct.includes(id) || invoiced.includes(id));
  }

  /** The coins that can be sent straight to the wallet: USDC, and ETH where it can be swapped. */
  private directAssets(): DepositAsset[] {
    if (!this.opts.custody || !this.opts.reader) return [];
    return CATALOG.depositAssets
      .filter((a) => a.direct && (a.id === 'USDC' || (a.id === 'ETH' && this.opts.custody?.swaps === true)))
      .map((a) => a.id);
  }

  /** The user's wallet, opened and recorded on first need. */
  private async openWallet(userId: string): Promise<Wallet> {
    const custody = this.requireCustody();
    const s = await this.opts.engine.workspace(userId);
    if (s.wallet && s.wallet.chain === this.opts.chain) return s.wallet;
    const address = await custody.account(userId);
    const wallet: Wallet = { chain: this.opts.chain, address, custody: custody.provider, createdAt: this.now().toISOString() };
    await this.opts.engine.setWallet(userId, wallet);
    this.opts.log.info(`wallets: an agent wallet was opened on ${this.opts.chain}`);
    return wallet;
  }

  /** The credit a finished payment's payout makes: its transfer to the wallet, read on-chain. */
  private async payoutCredit(s: WorkspaceSnapshot, payment: ProviderPayment): Promise<Pick<Deposit, 'creditedCents' | 'tx' | 'ref'> | null> {
    const reader = this.opts.reader;
    const wallet = s.wallet;
    if (!reader || !wallet || !payment.payoutTxHash) return null;
    let transfers;
    try {
      transfers = await reader.transfersIn(payment.payoutTxHash, CHAINS[this.opts.chain].usdc, getAddress(wallet.address));
    } catch (error) {
      this.opts.log.warn(`deposits: a payout could not be read yet: ${messageOf(error)}`);
      return null;
    }
    const first = transfers[0];
    if (!first) return null;
    return {
      creditedCents: usdcToCents(first.amount),
      tx: chainTx(this.opts.chain, first.txHash),
      ref: transferRef(this.opts.chain, first.txHash, first.logIndex),
    };
  }

  private requireCustody(): Custody {
    if (!this.opts.custody) throw new HttpError(501, 'Real money is not configured on this deployment (CDP_API_KEY_ID, CDP_API_KEY_SECRET, and CDP_WALLET_SECRET are not set).');
    return this.opts.custody;
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }
}

/** The journal and idempotency key of a withdrawal. */
function withdrawalKey(userId: string, withdrawalId: string): string {
  return idempotencyUuid(`withdrawal:${userId}:${withdrawalId}`);
}

/** The deposit record of a provider payment. */
export function invoiceDepositId(paymentId: string): string {
  return `dep_np_${paymentId}`;
}

/** The provider reference of an invoice until it is credited. */
function invoiceRef(paymentId: string): string {
  return `nowpayments:${paymentId}`;
}

/** The user an order id names (`<user id>:<nonce>`). */
function userOfOrder(orderId: string | undefined): string | null {
  if (!orderId) return null;
  const at = orderId.lastIndexOf(':');
  return at > 0 ? orderId.slice(0, at) : null;
}

/**
 * An address the user typed, checked: valid, with a correct checksum when it has one, not zero.
 *
 * @throws {HttpError} 400 otherwise.
 */
export function checkedAddress(value: string): Address {
  const trimmed = value.trim();
  if (!isAddress(trimmed, { strict: true })) throw new HttpError(400, 'That is not a valid address on Base (check every character).');
  const address = getAddress(trimmed);
  if (isAddressEqual(address, zeroAddress)) throw new HttpError(400, 'That is the zero address; money sent there is lost.');
  return address;
}

/** The same moment a calendar month later, in UTC (31 January to the last day of February). */
export function addMonth(date: Date): Date {
  const next = new Date(date.getTime());
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, last));
  return next;
}
