/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The live client: the control plane's routes over `fetch`, and its event stream over
 * `EventSource`.
 *
 * Every request carries the user's Supabase access token as `Authorization: Bearer`; the stream,
 * which an `EventSource` cannot give headers, carries it as `?token=`. Reconnection has two
 * rungs. A dropped connection is retried by the browser itself, which sends the last `id:` it
 * saw as `Last-Event-ID`, so the control plane resumes the stream without a gap. A stream the
 * browser gives up on (an expired token, a restarted server answering with an error) is opened
 * again here with a fresh token after a growing delay, and reported with `resync`, since the
 * events in between may be gone: the caller reads the workspace again.
 * @module
 */
import {
  ROUTES,
  type AwaEvent,
  type BillingSnapshot,
  type CheckoutBody,
  type CreateDepositBody,
  type CreateWithdrawalBody,
  type Decision,
  type Deposit,
  type PayFromBalanceResponse,
  type PlanId,
  type RedirectResponse,
  type RiskPolicy,
  type SendMessageBody,
  type Subscription,
  type WalletResponse,
  type Withdrawal,
  type WorkspaceSnapshot,
} from '@awa/core';
import { AWA_EVENT_TYPES, parseEvent, type AwaClient, type ConnectionStatus, type PaymentResult } from './client.ts';

/** An error the control plane answered with, carrying its status. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Takes a control-plane response body as the type its route returns.
 *
 * The control plane builds every body from the same `@awa/core` types this app imports, and the
 * route table (`ROUTES`) pairs each path with its type, so nothing here can check more than the
 * server already guaranteed; this is the one place the app says so. Events, which arrive one by
 * one and drive the reducer, are checked instead by `parseEvent`.
 */
function fromControlPlane<T>(body: unknown): T {
  return body as T;
}

/** The message of an error body, if it has one. */
function errorMessage(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') return body.error;
  return fallback;
}

/** Talks to a control plane. */
export class HttpClient implements AwaClient {
  readonly mode = 'live' as const;
  private readonly base: string;
  private readonly token: () => Promise<string | null>;

  /**
   * @param base The control plane's origin, for example `https://api.awa.example`.
   * @param token The user's access token, or `null` for a control plane running without accounts.
   */
  constructor(base: string, token: () => Promise<string | null>) {
    this.base = base.replace(/\/+$/, '');
    this.token = token;
  }

  /**
   * Calls a route.
   *
   * @throws {@link ApiError} with the server's message on any status but 2xx.
   */
  private async request<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
    const token = await this.token();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) throw new ApiError(res.status, errorMessage(parsed, `The server answered ${res.status}.`));
    return fromControlPlane<T>(parsed);
  }

  workspace(): Promise<WorkspaceSnapshot> {
    return this.request('GET', ROUTES.workspace);
  }

  subscribe(
    onEvent: (event: AwaEvent) => void,
    _sinceSeq?: number,
    onStatus?: (status: ConnectionStatus, resync?: boolean) => void,
  ): () => void {
    let source: EventSource | null = null;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reopened = false;

    const handle = (message: MessageEvent<unknown>) => {
      if (typeof message.data !== 'string') return;
      let value: unknown;
      try {
        value = JSON.parse(message.data);
      } catch {
        return;
      }
      const event = parseEvent(value);
      if (event) onEvent(event);
    };

    const open = async () => {
      onStatus?.(reopened ? 'reconnecting' : 'connecting');
      const token = await this.token().catch(() => null);
      if (stopped) return;
      const url = new URL(`${this.base}${ROUTES.events}`);
      if (token) url.searchParams.set('token', token);
      const es = new EventSource(url);
      source = es;
      es.onmessage = handle;
      for (const type of AWA_EVENT_TYPES) es.addEventListener(type, handle);
      es.onopen = () => {
        attempt = 0;
        onStatus?.('open', reopened);
        reopened = false;
      };
      es.onerror = () => {
        if (stopped) return;
        if (es.readyState === EventSource.CLOSED) {
          es.close();
          reopened = true;
          attempt += 1;
          onStatus?.('reconnecting');
          timer = setTimeout(() => void open(), Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
        } else {
          onStatus?.('reconnecting');
        }
      };
    };

    void open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      source?.close();
    };
  }

  sendMessage(text: string): Promise<{ messageId: string }> {
    const body: SendMessageBody = { text };
    return this.request('POST', ROUTES.messages, body);
  }

  async setPaused(paused: boolean): Promise<boolean> {
    const res = await this.request<{ paused: boolean }>('POST', paused ? ROUTES.pause : ROUTES.resume);
    return res.paused;
  }

  approve(decisionId: string): Promise<Decision> {
    return this.request('POST', ROUTES.approve(decisionId));
  }

  reject(decisionId: string): Promise<Decision> {
    return this.request('POST', ROUTES.reject(decisionId));
  }

  updatePolicy(patch: Partial<RiskPolicy>): Promise<RiskPolicy> {
    return this.request('PUT', ROUTES.policy, patch);
  }

  billing(): Promise<BillingSnapshot> {
    return this.request('GET', ROUTES.billing);
  }

  checkout(planId: PlanId): Promise<PaymentResult> {
    const body: CheckoutBody = { planId };
    return this.request<RedirectResponse>('POST', ROUTES.checkout, body);
  }

  portal(): Promise<PaymentResult> {
    return this.request<RedirectResponse>('POST', ROUTES.portal);
  }

  wallet(): Promise<WalletResponse> {
    return this.request('GET', ROUTES.wallet);
  }

  createDeposit(body: CreateDepositBody): Promise<Deposit> {
    return this.request('POST', ROUTES.deposits, body);
  }

  createWithdrawal(body: CreateWithdrawalBody): Promise<Withdrawal> {
    return this.request('POST', ROUTES.withdrawals, body);
  }

  payFromBalance(planId: PlanId): Promise<Subscription> {
    const body: CheckoutBody = { planId };
    return this.request<PayFromBalanceResponse>('POST', ROUTES.payFromBalance, body);
  }
}
