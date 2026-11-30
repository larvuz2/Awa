/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The event stream the interface follows, one union for the control plane's server-sent events and
 * the in-browser demo alike.
 *
 * The control plane normalizes what the Claude Agent SDK reports (assistant text, tool use, tool
 * results, subagent tasks) into these events, and adds the ones only AWA knows (ledger entries,
 * decisions, the treasury). A client applies them to its {@link WorkspaceSnapshot} with
 * {@link applyEvent}, so the server and every client agree on what an event means. Each event
 * carries a monotonically increasing `seq` per user, which a reconnecting client sends back as
 * `Last-Event-ID` to resume without gaps.
 * @module
 */
import type {
  AgentState,
  Connector,
  Decision,
  Deposit,
  Wallet,
  Withdrawal,
  LedgerEntry,
  LibraryItem,
  Message,
  RiskPolicy,
  Strategy,
  Subagent,
  Subscription,
  ToolCall,
  Treasury,
  EquityPoint,
  WorkspaceSnapshot,
} from './types.ts';

/** Every event the stream carries, by `type`. */
export type AwaEventBody =
  | { type: 'agent.state'; state: AgentState; paused: boolean }
  | { type: 'message.created'; message: Message }
  | { type: 'message.delta'; messageId: string; text: string }
  | { type: 'message.done'; messageId: string }
  | { type: 'tool.started'; messageId: string; tool: ToolCall }
  | { type: 'tool.finished'; messageId: string; tool: ToolCall }
  | { type: 'subagent.updated'; messageId?: string; subagent: Subagent }
  | { type: 'decision.updated'; messageId?: string; decision: Decision }
  | { type: 'strategy.updated'; strategy: Strategy }
  | { type: 'ledger.entry'; entry: LedgerEntry }
  | { type: 'treasury.updated'; treasury: Treasury; point?: EquityPoint }
  | { type: 'library.added'; item: LibraryItem }
  | { type: 'connector.updated'; connector: Connector }
  | { type: 'policy.updated'; policy: RiskPolicy }
  | { type: 'subscription.updated'; subscription: Subscription }
  | { type: 'wallet.updated'; wallet: Wallet }
  | { type: 'deposit.updated'; deposit: Deposit }
  | { type: 'withdrawal.updated'; withdrawal: Withdrawal }
  | { type: 'run.started'; runId: string; reason: string }
  | { type: 'run.finished'; runId: string; costCents: number; summary: string }
  | { type: 'error'; message: string };

/** An event as it crosses the wire. */
export type AwaEvent = AwaEventBody & { seq: number; at: string };

/** The `type` of an event. */
export type AwaEventType = AwaEventBody['type'];

/**
 * Replaces the element with the same id, or appends it.
 *
 * @param list The list, not modified.
 * @param item The new version.
 * @param prepend Put a new item first instead of last (newest-first lists).
 * @returns A new list.
 */
export function upsert<T extends { id: string }>(list: T[], item: T, prepend = false): T[] {
  const index = list.findIndex((x) => x.id === item.id);
  if (index === -1) return prepend ? [item, ...list] : [...list, item];
  const next = list.slice();
  next[index] = item;
  return next;
}

/**
 * Applies one event to a snapshot, returning the next snapshot.
 *
 * Pure, so a React reducer, the control plane's cache, and a test can all use it. Newest-first
 * lists (ledger, decisions, library) take new items at the front; the conversation and the
 * subagents keep their order of creation. A `treasury.updated` whose treasury changes mode is how
 * a workspace goes live; it starts the equity curve afresh.
 *
 * @param s The snapshot, not modified.
 * @param e The event.
 * @returns The snapshot after the event.
 */
export function applyEvent(s: WorkspaceSnapshot, e: AwaEventBody): WorkspaceSnapshot {
  switch (e.type) {
    case 'agent.state':
      return { ...s, agentState: e.state, paused: e.paused };
    case 'message.created':
      return { ...s, messages: upsert(s.messages, e.message) };
    case 'message.delta':
      return {
        ...s,
        messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, text: m.text + e.text } : m)),
      };
    case 'message.done':
      return { ...s, messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, done: true } : m)) };
    case 'tool.started':
    case 'tool.finished':
      return {
        ...s,
        messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, tools: upsert(m.tools, e.tool) } : m)),
      };
    case 'subagent.updated': {
      const messages = e.messageId
        ? s.messages.map((m) =>
            m.id === e.messageId && !m.subagentIds.includes(e.subagent.id)
              ? { ...m, subagentIds: [...m.subagentIds, e.subagent.id] }
              : m,
          )
        : s.messages;
      return { ...s, messages, subagents: upsert(s.subagents, e.subagent) };
    }
    case 'decision.updated': {
      const messages = e.messageId
        ? s.messages.map((m) =>
            m.id === e.messageId && !m.decisionIds.includes(e.decision.id)
              ? { ...m, decisionIds: [...m.decisionIds, e.decision.id] }
              : m,
          )
        : s.messages;
      return { ...s, messages, decisions: upsert(s.decisions, e.decision, true) };
    }
    case 'strategy.updated':
      return { ...s, strategies: upsert(s.strategies, e.strategy) };
    case 'ledger.entry':
      return { ...s, ledger: upsert(s.ledger, e.entry, true) };
    case 'treasury.updated': {
      // A change of mode (paper to live) starts a fresh equity series: the two are not one curve.
      const base = e.treasury.mode === s.treasury.mode ? s.equity : [];
      return { ...s, treasury: e.treasury, equity: e.point ? [...base, e.point] : base };
    }
    case 'library.added':
      return { ...s, library: upsert(s.library, e.item, true) };
    case 'connector.updated':
      return { ...s, connectors: upsert(s.connectors, e.connector) };
    case 'policy.updated':
      return { ...s, policy: e.policy };
    case 'wallet.updated':
      return { ...s, wallet: e.wallet };
    case 'deposit.updated':
      return { ...s, deposits: upsert(s.deposits ?? [], e.deposit, true) };
    case 'withdrawal.updated':
      return { ...s, withdrawals: upsert(s.withdrawals ?? [], e.withdrawal, true) };
    case 'subscription.updated':
      return {
        ...s,
        subscription: e.subscription,
        profile: { ...s.profile, planId: e.subscription.planId },
      };
    case 'run.started':
    case 'run.finished':
    case 'error':
      return s;
  }
}
