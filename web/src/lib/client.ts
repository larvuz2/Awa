/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The one interface the app talks to its agent through, whichever side of the wire the agent is.
 *
 * {@link AwaClient} has two implementations. `HttpClient` (`http-client.ts`) calls the control
 * plane's `ROUTES` and follows its server-sent events; it is chosen when the build names a
 * control plane (`VITE_AWA_API_URL`). `DemoClient` (`demo-client.ts`) runs the real engine in the
 * browser with a memory store, a scripted mind, and paper money; it is chosen otherwise, so the
 * site works with no backend at all. The views never ask which one they have, except to word the
 * demo's banner and its billing toasts.
 *
 * Events cross into the app through {@link parseEvent}, the one place a wire message is checked
 * into an {@link AwaEvent}; the views only ever see events that passed it.
 * @module
 */
import type {
  AwaEvent,
  AwaEventType,
  BillingSnapshot,
  CreateDepositBody,
  CreateWithdrawalBody,
  Decision,
  Deposit,
  PlanId,
  RiskPolicy,
  Subscription,
  WalletResponse,
  Withdrawal,
  WorkspaceSnapshot,
} from '@awa/core';

/** Whether the stream is following the agent, or has lost it and is coming back. */
export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting';

/**
 * What a payment action leads to: a page to send the browser to (Stripe Checkout or the billing
 * portal), or a change the client applied at once (the demo, which charges nothing).
 */
export type PaymentResult = { url: string } | { applied: true; message?: string };

/** What the app asks of its agent. */
export interface AwaClient {
  /** `demo` runs the engine in this tab with paper money; `live` talks to a control plane. */
  readonly mode: 'demo' | 'live';
  /** Reads the whole workspace. */
  workspace(): Promise<WorkspaceSnapshot>;
  /**
   * Follows the user's events.
   *
   * @param onEvent Called with each event, in `seq` order.
   * @param sinceSeq Replay the events after this one first, where the side keeps them.
   * @param onStatus Called when the stream opens, drops, and comes back. A stream that had to be
   *   opened again from scratch reports `open` with `resync: true`: events may have been missed,
   *   so the caller reads the workspace again.
   * @returns Stops following.
   */
  subscribe(
    onEvent: (event: AwaEvent) => void,
    sinceSeq?: number,
    onStatus?: (status: ConnectionStatus, resync?: boolean) => void,
  ): () => void;
  sendMessage(text: string): Promise<{ messageId: string }>;
  /** @returns Whether the agent is paused now. */
  setPaused(paused: boolean): Promise<boolean>;
  approve(decisionId: string): Promise<Decision>;
  reject(decisionId: string): Promise<Decision>;
  updatePolicy(patch: Partial<RiskPolicy>): Promise<RiskPolicy>;
  billing(): Promise<BillingSnapshot>;
  /** Starts (or changes) a card subscription to a plan, where the deployment has card checkout. */
  checkout(planId: PlanId): Promise<PaymentResult>;
  /** Opens the card provider's billing portal. */
  portal(): Promise<PaymentResult>;
  /** The agent's on-chain account (opened on first call) and the coins it takes in. */
  wallet(): Promise<WalletResponse>;
  /**
   * Starts funding the agent: the wallet's own address for a direct deposit, or a hosted invoice.
   * The deposit's progress then arrives as `deposit.updated` events.
   */
  createDeposit(body: CreateDepositBody): Promise<Deposit>;
  /** Asks for money back as USDC; its progress arrives as `withdrawal.updated` events. */
  createWithdrawal(body: CreateWithdrawalBody): Promise<Withdrawal>;
  /** Pays a plan's month from the agent's own balance. */
  payFromBalance(planId: PlanId): Promise<Subscription>;
}

/**
 * Every event type, so a stream that names its events (`event: message.delta`) can be followed
 * as well as one that sends them all unnamed. `satisfies` keeps the list complete: a type added to
 * the union and missing here fails the build.
 */
const EVENT_TYPES = {
  'agent.state': true,
  'message.created': true,
  'message.delta': true,
  'message.done': true,
  'tool.started': true,
  'tool.finished': true,
  'subagent.updated': true,
  'decision.updated': true,
  'strategy.updated': true,
  'ledger.entry': true,
  'treasury.updated': true,
  'library.added': true,
  'connector.updated': true,
  'policy.updated': true,
  'subscription.updated': true,
  'wallet.updated': true,
  'deposit.updated': true,
  'withdrawal.updated': true,
  'run.started': true,
  'run.finished': true,
  error: true,
} as const satisfies Record<AwaEventType, true>;

/** The event types, as a list. */
export const AWA_EVENT_TYPES = Object.keys(EVENT_TYPES);

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a string names an event type. */
function isEventType(value: unknown): value is AwaEventType {
  return typeof value === 'string' && Object.hasOwn(EVENT_TYPES, value);
}

/**
 * Checks a wire message into an event.
 *
 * The check is the envelope (a known `type`, a numeric `seq`, an `at`) and the field each type's
 * reducer reads first; the records inside are the control plane's, built from the same
 * `@awa/core` types, so they are taken as they come once the envelope holds.
 *
 * @param value Parsed JSON.
 * @returns The event, or `null` for anything that is not one.
 */
export function parseEvent(value: unknown): AwaEvent | null {
  if (!isRecord(value)) return null;
  const type = value.type;
  if (!isEventType(type) || typeof value.seq !== 'number' || typeof value.at !== 'string') return null;
  return hasPayload(type, value) ? value : null;
}

/** Whether an event-shaped record carries the field its type needs. */
function hasPayload(type: AwaEventType, value: Record<string, unknown>): value is AwaEvent {
  switch (type) {
    case 'agent.state':
      return typeof value.state === 'string' && typeof value.paused === 'boolean';
    case 'message.created':
      return isRecord(value.message) && typeof value.message.id === 'string';
    case 'message.delta':
      return typeof value.messageId === 'string' && typeof value.text === 'string';
    case 'message.done':
      return typeof value.messageId === 'string';
    case 'tool.started':
    case 'tool.finished':
      return typeof value.messageId === 'string' && isRecord(value.tool) && typeof value.tool.id === 'string';
    case 'subagent.updated':
      return isRecord(value.subagent) && typeof value.subagent.id === 'string';
    case 'decision.updated':
      return isRecord(value.decision) && typeof value.decision.id === 'string';
    case 'strategy.updated':
      return isRecord(value.strategy) && typeof value.strategy.id === 'string';
    case 'ledger.entry':
      return isRecord(value.entry) && typeof value.entry.amountCents === 'number';
    case 'treasury.updated':
      return isRecord(value.treasury) && typeof value.treasury.totalCents === 'number';
    case 'library.added':
      return isRecord(value.item) && typeof value.item.id === 'string';
    case 'connector.updated':
      return isRecord(value.connector) && typeof value.connector.id === 'string';
    case 'policy.updated':
      return isRecord(value.policy) && typeof value.policy.protectedFraction === 'number';
    case 'subscription.updated':
      return isRecord(value.subscription) && typeof value.subscription.planId === 'string';
    case 'wallet.updated':
      return isRecord(value.wallet) && typeof value.wallet.address === 'string';
    case 'deposit.updated':
      return isRecord(value.deposit) && typeof value.deposit.id === 'string' && typeof value.deposit.status === 'string';
    case 'withdrawal.updated':
      return isRecord(value.withdrawal) && typeof value.withdrawal.id === 'string' && typeof value.withdrawal.status === 'string';
    case 'run.started':
    case 'run.finished':
      return typeof value.runId === 'string';
    case 'error':
      return typeof value.message === 'string';
  }
}

/** Whether the build names a control plane, which makes the app live rather than a demo. */
export function hasBackend(): boolean {
  return Boolean(import.meta.env.VITE_AWA_API_URL);
}

/**
 * Makes the client for this build.
 *
 * Both implementations are loaded on demand, so a live build downloads none of the engine and a
 * demo none of the HTTP layer.
 *
 * @param token Returns the user's access token, for a live client behind sign-in.
 * @returns The client.
 */
export async function createClient(token?: () => Promise<string | null>): Promise<AwaClient> {
  const api = import.meta.env.VITE_AWA_API_URL;
  if (api) {
    const { HttpClient } = await import('./http-client.ts');
    return new HttpClient(api, token ?? (() => Promise.resolve(null)));
  }
  const { demoClient } = await import('./demo-client.ts');
  return demoClient();
}
