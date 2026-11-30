/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A {@link VenueGateway} that runs the catalog's venues in memory: for the tests, and for the
 * site's demo to show what a live treasury does without a chain.
 *
 * It keeps one position per user and strategy and answers like the control plane's venues do:
 * `enter` fills the amount asked (less an optional fee) and opens or adds to the position, `exit`
 * sells all of it or part, and `marks` moves every position's value and reports it. Values move by
 * the venue's kind, with time read from the clock it is given (so the demo's faster clock moves
 * them faster): a yield venue accrues its APY smoothly, a swap venue takes a random walk whose
 * daily volatility is set, in both directions. Every fill carries a made-up transaction, a
 * deterministic 32-byte hash with a Base Sepolia explorer address, so a page can show the proof's
 * shape; nothing here touches a network, and the hashes name no real transaction.
 *
 * The same seed, clock, and calls give the same fills and marks. A test can make the next call of a
 * kind fail ({@link SimulatedGateway.failNext}), set a position's value ({@link SimulatedGateway.setValue}),
 * or hold every call until it says so ({@link SimulatedGateway.hold}), which is how a decision is
 * kept `executing`.
 * @module
 */
import { venueById } from '../catalog.ts';
import { explorerTxUrl } from '../chain.ts';
import type { Cents, ChainId, ChainTx, VenueId } from '../types.ts';
import type { Fill, Mark, VenueGateway } from './contract.ts';
import { createRng, hashSeed, type Rng } from './rng.ts';

/** How a {@link SimulatedGateway} is built. */
export interface SimulatedGatewayOptions {
  /** Seeds the marks and the transaction hashes. Default 1. */
  seed?: number;
  /** The time fills are stamped with and marks accrue by; the demo passes its own. Default the wall's. */
  clock?: () => Date;
  /** The chain its made-up transactions name. Default `base-sepolia`. */
  chain?: ChainId;
  /** A yield venue's annual rate, 0..1. Default 0.05. */
  yieldApy?: number;
  /** A swap venue's daily volatility, as a fraction of value. Default 0.03. */
  swapDailyVolatility?: number;
  /** What a fill keeps as the venue's fee, in basis points of the amount. Default 0. */
  feeBps?: number;
}

/** One open position. */
interface Position {
  venue: VenueId;
  valueCents: Cents;
  /** Fractions of a cent the marks have accrued but not yet reported, so slow yield is not lost to rounding. */
  carry: number;
  markedAt: number;
}

/** A call held by {@link SimulatedGateway.hold}. */
type Held = () => void;

const DAY_MS = 86_400_000;
const YEAR_MS = 365 * DAY_MS;

/** The simulated venues. */
export class SimulatedGateway implements VenueGateway {
  private readonly clock: () => Date;
  private readonly chain: ChainId;
  private readonly yieldApy: number;
  private readonly volatility: number;
  private readonly feeBps: number;
  private readonly rng: Rng;
  private readonly seed: number;
  private readonly positions = new Map<string, Position>();
  private readonly failures = new Map<'enter' | 'exit' | 'marks', string>();
  private held: Held[] | undefined;
  private txCount = 0;

  constructor(opts: SimulatedGatewayOptions = {}) {
    this.seed = opts.seed ?? 1;
    this.clock = opts.clock ?? (() => new Date());
    this.chain = opts.chain ?? 'base-sepolia';
    this.yieldApy = opts.yieldApy ?? 0.05;
    this.volatility = opts.swapDailyVolatility ?? 0.03;
    this.feeBps = opts.feeBps ?? 0;
    this.rng = createRng(hashSeed(`gateway:${this.seed}`));
  }

  /**
   * Buys into a venue for a strategy.
   *
   * @throws {Error} For a venue the catalog does not list as live, an amount that is not a
   *   positive number of cents, or a failure set by {@link failNext}.
   */
  async enter(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents; decisionId: string }): Promise<Fill> {
    await this.gate();
    this.fail('enter');
    const venue = venueById(req.venue);
    if (!venue || venue.status !== 'live') throw new Error(`${req.venue} is not a live venue`);
    if (!Number.isSafeInteger(req.amountCents) || req.amountCents <= 0) throw new Error('an entry is a positive number of cents');
    const filled = req.amountCents - Math.floor((req.amountCents * this.feeBps) / 10_000);
    const key = this.key(req.userId, req.strategyId);
    const now = this.clock().getTime();
    const p = this.positions.get(key);
    if (p) {
      if (p.venue !== req.venue) throw new Error(`strategy ${req.strategyId} already holds ${p.venue}`);
      p.valueCents += filled;
    } else {
      this.positions.set(key, { venue: req.venue, valueCents: filled, carry: 0, markedAt: now });
    }
    return { amountCents: filled, tx: this.tx(), at: new Date(now).toISOString() };
  }

  /**
   * Sells a strategy's position back to USDC, all of it for an `amountCents` of `null`.
   *
   * @throws {Error} When the strategy holds nothing here, or a failure set by {@link failNext}.
   */
  async exit(req: { userId: string; strategyId: string; venue: VenueId; amountCents: Cents | null; reason: string }): Promise<Fill> {
    await this.gate();
    this.fail('exit');
    const key = this.key(req.userId, req.strategyId);
    const p = this.positions.get(key);
    if (!p) throw new Error(`strategy ${req.strategyId} holds nothing in ${req.venue}`);
    const amount = req.amountCents === null ? p.valueCents : Math.max(0, Math.min(p.valueCents, Math.round(req.amountCents)));
    p.valueCents -= amount;
    if (p.valueCents <= 0) this.positions.delete(key);
    return { amountCents: amount, tx: this.tx(), at: this.clock().toISOString() };
  }

  /**
   * Moves every position of the user by the time since its last mark and reports its value.
   *
   * @throws {Error} A failure set by {@link failNext}.
   */
  async marks(userId: string): Promise<Mark[]> {
    await this.gate();
    this.fail('marks');
    const now = this.clock().getTime();
    const out: Mark[] = [];
    const prefix = `${userId}\u0000`;
    for (const [key, p] of this.positions) {
      if (!key.startsWith(prefix)) continue;
      const dt = Math.max(0, now - p.markedAt);
      p.markedAt = now;
      const kind = venueById(p.venue)?.kind;
      let move = 0;
      if (kind === 'yield') move = p.valueCents * this.yieldApy * (dt / YEAR_MS);
      else if (kind === 'swap' && dt > 0) move = p.valueCents * this.volatility * Math.sqrt(dt / DAY_MS) * this.gaussian();
      const exact = move + p.carry;
      const whole = Math.trunc(exact);
      p.carry = exact - whole;
      p.valueCents = Math.max(0, p.valueCents + whole);
      out.push({ strategyId: key.slice(prefix.length), valueCents: p.valueCents, at: new Date(now).toISOString() });
    }
    return out;
  }

  /** Makes the next call of `kind` fail with `message`. */
  failNext(kind: 'enter' | 'exit' | 'marks', message: string): void {
    this.failures.set(kind, message);
  }

  /** Sets what a position is worth, as if the market had moved it. */
  setValue(userId: string, strategyId: string, valueCents: Cents): void {
    const p = this.positions.get(this.key(userId, strategyId));
    if (p) p.valueCents = valueCents;
  }

  /** What a strategy's position is worth now, without moving it; zero when it holds none. */
  valueOf(userId: string, strategyId: string): Cents {
    return this.positions.get(this.key(userId, strategyId))?.valueCents ?? 0;
  }

  /** Holds every call from now on until {@link release}. */
  hold(): void {
    this.held ??= [];
  }

  /** Lets the held calls, and every later one, run. */
  release(): void {
    const waiting = this.held ?? [];
    this.held = undefined;
    for (const go of waiting) go();
  }

  private gate(): Promise<void> {
    const held = this.held;
    if (!held) return Promise.resolve();
    return new Promise<void>((resolve) => held.push(resolve));
  }

  private fail(kind: 'enter' | 'exit' | 'marks'): void {
    const message = this.failures.get(kind);
    if (message === undefined) return;
    this.failures.delete(kind);
    throw new Error(message);
  }

  private key(userId: string, strategyId: string): string {
    return `${userId}\u0000${strategyId}`;
  }

  /** A standard normal draw (Box–Muller). */
  private gaussian(): number {
    const u = Math.max(1e-12, this.rng.next());
    const v = this.rng.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** A made-up transaction: a deterministic 32-byte hash and its explorer page. */
  private tx(): ChainTx {
    this.txCount += 1;
    let hex = '';
    for (let i = 0; i < 8; i++) hex += hashSeed(`tx:${this.seed}:${this.txCount}:${i}`).toString(16).padStart(8, '0');
    const hash = `0x${hex}`;
    return { chain: this.chain, hash, url: explorerTxUrl(this.chain, hash) };
  }
}
