/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The deposit provider's seam: a service that takes a coin AWA's custody cannot receive directly
 * (BTC, SOL, USDT on another chain) and pays the user's wallet in USDC on Base.
 *
 * A provider issues a payment for a coin and a dollar amount, with the payout going to the user's
 * own wallet; reports its progress by a signed notification and by a status read; and names the
 * payout transaction once it settled. It never says how much to credit: the payout transaction's
 * USDC transfer to the wallet, read from the chain, is what is credited.
 * @module
 */
import type { Address, Hex } from 'viem';
import type { DepositAsset, DepositStatus } from '@awa/core';

/** A payment the provider issued, as it reports it. */
export interface ProviderPayment {
  /** The provider's id of the payment. */
  id: string;
  status: DepositStatus;
  /** What the payment was created with: who it is for and the deposit it is. */
  orderId?: string;
  payAddress?: string;
  /** The amount of the coin to send, as a decimal string. */
  payAmount?: string;
  expiresAt?: string;
  /** The transaction that paid the user's wallet, once the provider sent it. */
  payoutTxHash?: Hex;
}

/** What a user asked to pay. */
export interface PaymentRequest {
  asset: DepositAsset;
  amountCents: number;
  /** The user's wallet, where the USDC goes. */
  payoutAddress: Address;
  /** Carried through the provider and back in its notifications. */
  orderId: string;
}

/**
 * Thrown when a notification's signature does not verify; the route answers 401 and reads nothing
 * of the body.
 */
export class SignatureError extends Error {
  constructor() {
    super('The notification signature does not verify.');
    this.name = 'SignatureError';
  }
}

/** A deposit provider. */
export interface DepositProvider {
  /** Its name, for logs and the health check. */
  readonly name: string;
  /** The coins it takes, of the catalog's. */
  assets(): DepositAsset[];
  /**
   * Issues a payment.
   *
   * @throws When the provider refuses it (an amount below its minimum for the coin, say); the
   *   message is safe to show.
   */
  create(request: PaymentRequest): Promise<ProviderPayment>;
  /** Reads a payment's current state from the provider itself. */
  status(id: string): Promise<ProviderPayment>;
  /**
   * Verifies a notification and reads which payment it is about.
   *
   * @param rawBody The body exactly as received.
   * @param headers The request's headers.
   * @returns The payment's id; its state is then read with {@link status}, never from the body.
   * @throws {SignatureError} When the signature is missing or wrong.
   */
  notification(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): string;
}
