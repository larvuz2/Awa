/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the crypto tests share: a chain in memory ({@link FakeChain}) that is both the
 * {@link ChainReader} and the ground truth custody moves money on, a {@link FakeCustody} that decodes
 * the calls it is asked to send and applies them to that chain, and a stand-in for NOWPayments' API.
 *
 * The fake chain keeps ERC-20 balances, native balances, one ERC-4626 vault, and a log of every
 * transaction with its transfers and, for a user operation, the account that sent it, so the
 * watcher, the gateway, and the rails are tested against what a chain would show them: transfer
 * logs, confirmed blocks, and a vault whose shares change in value.
 * @module
 */
import { createHash } from 'node:crypto';
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from 'viem';
import type { ChainId, ChainTx } from '@awa/core';
import { ERC20_ABI, ERC4626_ABI } from './abi.ts';
import { CHAINS, chainTx, NATIVE_TOKEN } from './chain.ts';
import { UnconfirmedError, type ChainReader, type ContractCall, type Custody, type SendOptions, type SwapRequest, type TokenTransfer } from './custody.ts';
import { ipnSignature } from './nowpayments.ts';

/** A deterministic address from a seed. */
export function addressOf(seed: string): Address {
  return getAddress(`0x${createHash('sha256').update(seed).digest('hex').slice(0, 40)}`);
}

/** A transfer before it is in a transaction, with the token that moved (a real log's emitter). */
export type Moved = Omit<TokenTransfer, 'txHash' | 'blockNumber'> & { token: Address };

/** A transaction the fake chain recorded. */
interface FakeTx {
  transfers: (TokenTransfer & { token: Address })[];
  /** The smart account that sent it as a user operation, if one did. */
  sender?: Address;
  block: bigint;
}

/** A chain in memory. */
export class FakeChain implements ChainReader {
  readonly chain: ChainId;
  readonly usdc: Address;
  readonly vault = addressOf('vault');
  readonly router = addressOf('router');
  block = 1_000n;
  /** USDC base units one whole token is worth, by token. */
  readonly prices = new Map<Address, { usdcPerToken: bigint; decimals: number }>();
  /** The vault's assets per share, as a fraction. */
  sharePrice = { num: 1n, den: 1n };
  private readonly balances = new Map<string, bigint>();
  private readonly shares = new Map<Address, bigint>();
  private readonly txs = new Map<Hex, FakeTx>();
  private nonce = 0;
  /** How many transactions were recorded. */
  txCount = 0;

  constructor(chain: ChainId = 'base') {
    this.chain = chain;
    this.usdc = CHAINS[chain].usdc;
    this.prices.set(CHAINS[chain].weth, { usdcPerToken: 3_000_000_000n, decimals: 18 });
    const cbbtc = CHAINS[chain].cbbtc;
    if (cbbtc) this.prices.set(cbbtc, { usdcPerToken: 100_000_000_000n, decimals: 8 });
    this.prices.set(NATIVE_TOKEN, { usdcPerToken: 3_000_000_000n, decimals: 18 });
  }

  /** A balance. */
  balance(token: Address, account: Address): bigint {
    return this.balances.get(key(token, account)) ?? 0n;
  }

  /** Sets a balance outright (gas money, a test's starting point). */
  setBalance(token: Address, account: Address, amount: bigint): void {
    this.balances.set(key(token, account), amount);
  }

  /** Someone outside sends a token to an account: a deposit, as the chain shows it. */
  receive(token: Address, to: Address, amount: bigint, from: Address = addressOf('stranger')): Hex {
    return this.record([this.move(token, from, to, amount, true)]);
  }

  /** Records a transaction of transfers in a new block. */
  record(transfers: Moved[], sender?: Address): Hex {
    this.block += 1n;
    const hash: Hex = `0x${createHash('sha256').update(`tx${this.nonce++}`).digest('hex')}`;
    this.txCount += 1;
    this.txs.set(hash, {
      block: this.block,
      sender,
      transfers: transfers.map((t) => ({ ...t, txHash: hash, blockNumber: this.block })),
    });
    return hash;
  }

  /**
   * Moves a token between accounts.
   *
   * @param mint Whether the sender's balance is not checked (money from outside the test's world).
   * @returns The transfer, for {@link record}.
   */
  move(token: Address, from: Address, to: Address, amount: bigint, mint = false): Moved {
    const have = this.balance(token, from);
    if (!mint && have < amount) throw new Error('transfer amount exceeds balance');
    if (!mint) this.setBalance(token, from, have - amount);
    this.setBalance(token, to, this.balance(token, to) + amount);
    return { logIndex: this.nonce++, from, to, amount, token };
  }

  /** Mints or burns vault shares. */
  setShares(account: Address, shares: bigint): void {
    this.shares.set(account, shares);
  }

  /** An account's vault shares. */
  sharesOf(account: Address): bigint {
    return this.shares.get(account) ?? 0n;
  }

  /** What a swap of `amount` of `from` gets in `to`. */
  convert(from: Address, to: Address, amount: bigint): bigint {
    if (isAddressEqual(from, this.usdc)) {
      const p = this.priceOf(to);
      return (amount * 10n ** BigInt(p.decimals)) / p.usdcPerToken;
    }
    const p = this.priceOf(from);
    const usdc = (amount * p.usdcPerToken) / 10n ** BigInt(p.decimals);
    return isAddressEqual(to, this.usdc) ? usdc : this.convert(this.usdc, to, usdc);
  }

  private priceOf(token: Address): { usdcPerToken: bigint; decimals: number } {
    const p = [...this.prices].find(([t]) => isAddressEqual(t, token))?.[1];
    if (!p) throw new Error(`no price for ${token}`);
    return p;
  }

  // ChainReader

  async confirmedBlock(): Promise<bigint> {
    return this.block;
  }

  async transfersTo(token: Address, to: readonly Address[], fromBlock: bigint, toBlock: bigint): Promise<TokenTransfer[]> {
    const found: TokenTransfer[] = [];
    for (const tx of this.txs.values()) {
      if (tx.block < fromBlock || tx.block > toBlock) continue;
      for (const t of tx.transfers) if (isAddressEqual(t.token, token) && to.some((a) => isAddressEqual(a, t.to))) found.push(strip(t));
    }
    return found;
  }

  async transfersIn(txHash: Hex, token: Address, account: Address): Promise<TokenTransfer[]> {
    const tx = this.txs.get(txHash);
    if (!tx) throw new Error('unknown transaction');
    return tx.transfers.filter((t) => isAddressEqual(t.token, token) && isAddressEqual(t.to, account)).map(strip);
  }

  async sentBy(txHash: Hex, account: Address): Promise<boolean> {
    const sender = this.txs.get(txHash)?.sender;
    return sender !== undefined && isAddressEqual(sender, account);
  }

  async balanceOf(token: Address, account: Address): Promise<bigint> {
    return this.balance(token, account);
  }

  async nativeBalance(account: Address): Promise<bigint> {
    return this.balance(NATIVE_TOKEN, account);
  }

  async vaultAsset(vault: Address): Promise<Address> {
    if (!isAddressEqual(vault, this.vault)) throw new Error('not a vault');
    return this.usdc;
  }

  async vaultPosition(vault: Address, account: Address): Promise<{ shares: bigint; assets: bigint }> {
    if (!isAddressEqual(vault, this.vault)) throw new Error('not a vault');
    const shares = this.sharesOf(account);
    return { shares, assets: (shares * this.sharePrice.num) / this.sharePrice.den };
  }
}

/** A recorded transfer as a reader reports it, without the fake's note of the token. */
function strip(t: TokenTransfer & { token: Address }): TokenTransfer {
  return { txHash: t.txHash, logIndex: t.logIndex, blockNumber: t.blockNumber, from: t.from, to: t.to, amount: t.amount };
}

/** What a {@link FakeCustody} does with the next send. */
export type FakeOutcome = 'ok' | 'fail' | 'unconfirmed';

/** Custody over a {@link FakeChain}, recording what it was asked. */
export class FakeCustody implements Custody {
  readonly provider = 'fake-custody';
  readonly chain: ChainId;
  readonly swaps: boolean;
  sponsored = true;
  /** What the next send does. */
  next: FakeOutcome = 'ok';
  /** How long each send takes, so overlapping sends can be seen. */
  delayMs = 0;
  /** Sends in flight now, and the most there ever were at once, per user. */
  readonly inFlight = new Map<string, number>();
  readonly maxInFlight = new Map<string, number>();
  /** Every send, in order. */
  readonly sent: { userId: string; kind: 'transfer' | 'send' | 'swap'; idempotencyKey?: string }[] = [];
  readonly opened: string[] = [];
  private readonly keys = new Map<string, ChainTx>();
  /** Operations accepted, by id, with the transaction each landed in. */
  readonly operations = new Map<string, ChainTx>();

  constructor(readonly fake: FakeChain) {
    this.chain = fake.chain;
    this.swaps = CHAINS[fake.chain].swaps;
  }

  async account(userId: string): Promise<Address> {
    this.opened.push(userId);
    return addressOf(`account:${userId}`);
  }

  async transfer(userId: string, token: Address, to: Address, amount: bigint, opts: SendOptions = {}): Promise<ChainTx> {
    return this.operate(userId, 'transfer', opts, async (from) => [this.fake.move(token, from, to, amount)]);
  }

  async send(userId: string, calls: readonly ContractCall[], opts: SendOptions = {}): Promise<ChainTx> {
    return this.operate(userId, 'send', opts, async (from) => {
      const transfers: Moved[] = [];
      for (const call of calls) transfers.push(...this.apply(from, call));
      return transfers;
    });
  }

  async swap(userId: string, request: SwapRequest, opts: SendOptions = {}): Promise<ChainTx> {
    if (!this.swaps) throw new Error(`Swaps are not available on ${this.chain}.`);
    return this.operate(userId, 'swap', opts, async (from) => {
      const out = this.fake.convert(request.fromToken, request.toToken, request.fromAmount);
      return [this.fake.move(request.fromToken, from, this.fake.router, request.fromAmount), this.fake.move(request.toToken, this.fake.router, from, out, true)];
    });
  }

  async resume(_userId: string, operation: string): Promise<ChainTx> {
    const tx = this.operations.get(operation);
    if (!tx) throw new Error('unknown operation');
    return tx;
  }

  async quote(_userId: string, request: Omit<SwapRequest, 'slippageBps'>): Promise<bigint | null> {
    if (!this.swaps || request.fromAmount === 0n) return null;
    return this.fake.convert(request.fromToken, request.toToken, request.fromAmount);
  }

  /** Runs one send: waits, applies its effect to the chain, and records the transaction. */
  private async operate(
    userId: string,
    kind: 'transfer' | 'send' | 'swap',
    opts: SendOptions,
    effect: (from: Address) => Promise<Moved[]>,
  ): Promise<ChainTx> {
    this.sent.push({ userId, kind, idempotencyKey: opts.idempotencyKey });
    const now = (this.inFlight.get(userId) ?? 0) + 1;
    this.inFlight.set(userId, now);
    this.maxInFlight.set(userId, Math.max(now, this.maxInFlight.get(userId) ?? 0));
    try {
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      const known = opts.idempotencyKey ? this.keys.get(opts.idempotencyKey) : undefined;
      if (known) return known;
      const outcome = this.next;
      this.next = 'ok';
      if (outcome === 'fail') throw new Error('execution reverted');
      const from = await this.account(userId);
      const transfers = await effect(from);
      const hash = this.fake.record(transfers, from);
      const tx = chainTx(this.chain, hash);
      if (opts.idempotencyKey) this.keys.set(opts.idempotencyKey, tx);
      const operation = `0x${hash.slice(2).split('').reverse().join('')}`;
      this.operations.set(operation, tx);
      await opts.onSubmitted?.(operation);
      if (outcome === 'unconfirmed') throw new UnconfirmedError();
      return tx;
    } finally {
      this.inFlight.set(userId, (this.inFlight.get(userId) ?? 1) - 1);
    }
  }

  /** One decoded call against the fake chain. */
  private apply(from: Address, call: ContractCall): Moved[] {
    const fake = this.fake;
    if (isAddressEqual(call.to, fake.vault)) {
      const decoded = decodeFunctionData({ abi: ERC4626_ABI, data: call.data });
      const { num, den } = fake.sharePrice;
      if (decoded.functionName === 'deposit') {
        const [assets] = decoded.args;
        fake.setShares(from, fake.sharesOf(from) + (assets * den) / num);
        return [fake.move(fake.usdc, from, fake.vault, assets)];
      }
      if (decoded.functionName === 'redeem') {
        const [shares] = decoded.args;
        if (shares > fake.sharesOf(from)) throw new Error('redeem exceeds shares');
        fake.setShares(from, fake.sharesOf(from) - shares);
        return [fake.move(fake.usdc, fake.vault, from, (shares * num) / den, true)];
      }
      if (decoded.functionName === 'withdraw') {
        const [assets] = decoded.args;
        const shares = (assets * den + num - 1n) / num;
        if (shares > fake.sharesOf(from)) throw new Error('withdraw exceeds shares');
        fake.setShares(from, fake.sharesOf(from) - shares);
        return [fake.move(fake.usdc, fake.vault, from, assets, true)];
      }
      throw new Error(`unexpected vault call ${decoded.functionName}`);
    }
    const decoded = decodeFunctionData({ abi: ERC20_ABI, data: call.data });
    if (decoded.functionName === 'approve') return [];
    if (decoded.functionName === 'transfer') {
      const [to, amount] = decoded.args;
      return [fake.move(call.to, from, to, amount)];
    }
    throw new Error(`unexpected token call ${decoded.functionName}`);
  }
}

/** A NOWPayments payment as the stand-in keeps it. */
export interface FakePayment {
  payment_id: number;
  payment_status: string;
  order_id: string;
  pay_address: string;
  pay_amount: number;
  pay_currency: string;
  price_amount: number;
  payout_address: string;
  payout_currency: string;
  payout_hash?: string;
}

/** A stand-in for NOWPayments' API, served through `fetchImpl`. */
export function fakeNowPayments(apiKey = 'np_test_key'): {
  fetch: typeof fetch;
  payments: Map<string, FakePayment>;
  requests: { method: string; path: string; body: unknown }[];
} {
  const payments = new Map<string, FakePayment>();
  const requests: { method: string; path: string; body: unknown }[] = [];
  let next = 5_000_000_001;
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: url.pathname, body });
    if (new Headers(init?.headers).get('x-api-key') !== apiKey) return Response.json({ message: 'Invalid api key' }, { status: 403 });
    if (method === 'POST' && url.pathname === '/v1/payment' && typeof body === 'object' && body !== null) {
      const field = (name: string): unknown => Reflect.get(body, name);
      const price = Number(field('price_amount'));
      if (price < 10) return Response.json({ message: 'amountFrom is too small' }, { status: 400 });
      const payment: FakePayment = {
        payment_id: next++,
        payment_status: 'waiting',
        order_id: String(field('order_id')),
        pay_address: 'bc1qexampleexampleexampleexample0000',
        pay_amount: 0.00041,
        pay_currency: String(field('pay_currency')),
        price_amount: price,
        payout_address: String(field('payout_address')),
        payout_currency: String(field('payout_currency')),
      };
      payments.set(String(payment.payment_id), payment);
      return Response.json(payment, { status: 201 });
    }
    const match = /^\/v1\/payment\/(\d+)$/.exec(url.pathname);
    if (method === 'GET' && match) {
      const payment = payments.get(match[1] ?? '');
      return payment ? Response.json(payment) : Response.json({ message: 'not found' }, { status: 404 });
    }
    return Response.json({ message: 'no such route' }, { status: 404 });
  };
  return { fetch: fake, payments, requests };
}

/** An IPN body and its signature, as NOWPayments would send them. */
export function signedIpn(body: Record<string, unknown>, secret: string): { payload: string; signature: string } {
  return { payload: JSON.stringify(body), signature: ipnSignature(body, secret) };
}

/** The balance map's key of a token and an account. */
function key(token: Address, account: Address): string {
  return `${token.toLowerCase()}:${account.toLowerCase()}`;
}

/** A venue-operation journal in memory, for gateway tests that need no store. */
export function memoryJournal(): { getVenueOperation(userId: string, key: string): Promise<string | null>; setVenueOperation(userId: string, key: string, operation: string): Promise<void> } {
  const entries = new Map<string, string>();
  return {
    getVenueOperation: async (userId, key) => entries.get(`${userId}:${key}`) ?? null,
    setVenueOperation: async (userId, key, operation) => {
      entries.set(`${userId}:${key}`, operation);
    },
  };
}
