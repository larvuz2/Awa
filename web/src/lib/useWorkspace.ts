/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The workspace as React state: one snapshot, kept current by folding every event through
 * `applyEvent`, plus the actions the views call.
 *
 * The hook reads the snapshot, then follows the stream. Each event passes through a reducer that
 * applies it with `applyEvent` (the same fold the control plane and the tests use) after dropping
 * any `seq` it already applied, so a replay after a reconnect never doubles a message's text. A
 * stream that had to start over (`resync`) reads the snapshot again rather than trusting that no
 * event was lost.
 *
 * Besides the snapshot the reducer keeps one thing the records do not: where in an agent
 * message's text each tool call, subagent, and decision arrived ({@link Anchor}). A message stores
 * its text and its tools separately, so this is what lets the conversation interleave them the
 * way they happened, as Claude Code does, for every message written while the page was open.
 *
 * Views that react to what just happened (the earnings glow, a pulsing badge) follow the events
 * through {@link WorkspaceValue.onEvent} instead of diffing snapshots.
 * @module
 */
import {
  applyEvent,
  type AwaEvent,
  type AwaEventBody,
  type CreateDepositBody,
  type CreateWithdrawalBody,
  type Deposit,
  type PlanId,
  type RiskPolicy,
  type WalletResponse,
  type Withdrawal,
  type WorkspaceSnapshot,
} from '@awa/core';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { AwaClient, ConnectionStatus } from './client.ts';

/** Where a tool call, subagent, or decision arrived inside an agent message's text. */
export interface Anchor {
  kind: 'tool' | 'subagent' | 'decision';
  id: string;
  /** The length of the message's text when it arrived. */
  offset: number;
}

/** What the hook holds. */
interface State {
  status: 'loading' | 'ready' | 'error';
  snapshot: WorkspaceSnapshot | null;
  error: string | null;
  connection: ConnectionStatus;
  anchors: Record<string, Anchor[]>;
  /** The highest `seq` applied, so a replayed event is applied once. */
  lastSeq: number;
}

type Action =
  | { type: 'loaded'; snapshot: WorkspaceSnapshot }
  | { type: 'failed'; error: string }
  | { type: 'event'; event: AwaEvent }
  | { type: 'local'; body: AwaEventBody }
  | { type: 'connection'; status: ConnectionStatus };

/**
 * Records where an event's item lands in its message's text, before the event is applied.
 *
 * @returns The anchors, unchanged when the event places nothing new.
 */
function anchor(anchors: State['anchors'], s: WorkspaceSnapshot, e: AwaEventBody): State['anchors'] {
  let messageId: string | undefined;
  let item: Anchor | null = null;
  if (e.type === 'tool.started' || e.type === 'tool.finished') {
    messageId = e.messageId;
    const m = s.messages.find((x) => x.id === messageId);
    if (m && !m.tools.some((t) => t.id === e.tool.id)) item = { kind: 'tool', id: e.tool.id, offset: m.text.length };
  } else if (e.type === 'subagent.updated' && e.messageId) {
    messageId = e.messageId;
    const m = s.messages.find((x) => x.id === messageId);
    if (m && !m.subagentIds.includes(e.subagent.id)) item = { kind: 'subagent', id: e.subagent.id, offset: m.text.length };
  } else if (e.type === 'decision.updated' && e.messageId) {
    messageId = e.messageId;
    const m = s.messages.find((x) => x.id === messageId);
    if (m && !m.decisionIds.includes(e.decision.id)) item = { kind: 'decision', id: e.decision.id, offset: m.text.length };
  } else if (e.type === 'message.created' && e.message.role === 'agent' && !anchors[e.message.id]) {
    return { ...anchors, [e.message.id]: [] };
  }
  if (!item || !messageId) return anchors;
  return { ...anchors, [messageId]: [...(anchors[messageId] ?? []), item] };
}

/** Applies one action. */
function reduce(state: State, action: Action): State {
  switch (action.type) {
    case 'loaded':
      return { ...state, status: 'ready', snapshot: action.snapshot, error: null, lastSeq: action.snapshot.seq ?? state.lastSeq };
    case 'failed':
      return state.snapshot ? state : { ...state, status: 'error', error: action.error };
    case 'connection':
      return { ...state, connection: action.status };
    case 'event': {
      if (!state.snapshot || action.event.seq <= state.lastSeq) return state;
      return {
        ...state,
        lastSeq: action.event.seq,
        anchors: anchor(state.anchors, state.snapshot, action.event),
        snapshot: applyEvent(state.snapshot, action.event),
      };
    }
    case 'local':
      return state.snapshot ? { ...state, snapshot: applyEvent(state.snapshot, action.body) } : state;
  }
}

/** What {@link useWorkspace} gives the views. */
export interface WorkspaceValue {
  status: State['status'];
  snapshot: WorkspaceSnapshot | null;
  error: string | null;
  connection: ConnectionStatus;
  anchors: Record<string, Anchor[]>;
  /** Reads the workspace again, after a failed first load. */
  retry(): void;
  /** Follows the events as they are applied. @returns Stops following. */
  onEvent(listener: (event: AwaEvent) => void): () => void;
  sendMessage(text: string): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  approve(decisionId: string): Promise<void>;
  reject(decisionId: string): Promise<void>;
  updatePolicy(patch: Partial<RiskPolicy>): Promise<void>;
  /** Reads the agent's on-chain account, opening it on first use, and folds it into the snapshot. */
  wallet(): Promise<WalletResponse>;
  /** Starts a deposit; its progress follows as `deposit.updated` events. */
  createDeposit(body: CreateDepositBody): Promise<Deposit>;
  /** Starts a withdrawal; its progress follows as `withdrawal.updated` events. */
  createWithdrawal(body: CreateWithdrawalBody): Promise<Withdrawal>;
  /** Pays a plan's month from the agent's balance. */
  payFromBalance(planId: PlanId): Promise<void>;
}

/**
 * Loads the workspace, follows its events, and exposes the actions.
 *
 * Each action's result is folded into the snapshot at once as the event it stands for (a decision,
 * the policy, the paused flag, the wallet, a deposit, a withdrawal, the plan), so the screen answers
 * the click before the stream echoes it; the echo is an upsert of the same record and changes
 * nothing. A failed action rejects with the
 * server's message for the caller to show.
 *
 * @param client The client, or `null` while it is being made.
 */
export function useWorkspace(client: AwaClient | null): WorkspaceValue {
  const [state, dispatch] = useReducer(reduce, {
    status: 'loading',
    snapshot: null,
    error: null,
    connection: 'connecting',
    anchors: {},
    lastSeq: 0,
  });
  const listeners = useRef(new Set<(event: AwaEvent) => void>());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  });
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!client) return;
    let canceled = false;
    const load = (): Promise<WorkspaceSnapshot | null> =>
      client.workspace().then(
        (snapshot) => {
          if (!canceled) dispatch({ type: 'loaded', snapshot });
          return snapshot;
        },
        (err: unknown) => {
          if (!canceled) dispatch({ type: 'failed', error: err instanceof Error ? err.message : String(err) });
          return null;
        },
      );
    let unsubscribe: (() => void) | null = null;
    void load().then((loaded) => {
      if (canceled || !loaded) return;
      unsubscribe = client.subscribe(
        (event) => {
          dispatch({ type: 'event', event });
          for (const l of listeners.current) l(event);
        },
        loaded.seq,
        (status, resync) => {
          dispatch({ type: 'connection', status });
          if (resync) void load();
        },
      );
    });
    return () => {
      canceled = true;
      unsubscribe?.();
    };
  }, [client, attempt]);

  const onEvent = useCallback((listener: (event: AwaEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const actions = useMemo(() => {
    const need = (): AwaClient => {
      if (!client) throw new Error('Not connected to your agent yet.');
      return client;
    };
    return {
      sendMessage: async (text: string) => {
        await need().sendMessage(text);
      },
      setPaused: async (paused: boolean) => {
        const now = await need().setPaused(paused);
        const s = stateRef.current.snapshot;
        if (s) dispatch({ type: 'local', body: { type: 'agent.state', state: now ? 'idle' : s.agentState, paused: now } });
      },
      approve: async (id: string) => {
        const decision = await need().approve(id);
        dispatch({ type: 'local', body: { type: 'decision.updated', decision } });
      },
      reject: async (id: string) => {
        const decision = await need().reject(id);
        dispatch({ type: 'local', body: { type: 'decision.updated', decision } });
      },
      updatePolicy: async (patch: Partial<RiskPolicy>) => {
        const policy = await need().updatePolicy(patch);
        dispatch({ type: 'local', body: { type: 'policy.updated', policy } });
      },
      wallet: async () => {
        const res = await need().wallet();
        dispatch({ type: 'local', body: { type: 'wallet.updated', wallet: res.wallet } });
        return res;
      },
      createDeposit: async (body: CreateDepositBody) => {
        const deposit = await need().createDeposit(body);
        dispatch({ type: 'local', body: { type: 'deposit.updated', deposit } });
        return deposit;
      },
      createWithdrawal: async (body: CreateWithdrawalBody) => {
        const withdrawal = await need().createWithdrawal(body);
        dispatch({ type: 'local', body: { type: 'withdrawal.updated', withdrawal } });
        return withdrawal;
      },
      payFromBalance: async (planId: PlanId) => {
        const subscription = await need().payFromBalance(planId);
        dispatch({ type: 'local', body: { type: 'subscription.updated', subscription } });
      },
    };
  }, [client]);

  return {
    status: state.status,
    snapshot: state.snapshot,
    error: state.error,
    connection: state.connection,
    anchors: state.anchors,
    retry,
    onEvent,
    ...actions,
  };
}
