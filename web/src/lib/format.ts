/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * How the app words what the engine records: relative times, tool names as a person would say
 * them, statuses, and percentages.
 *
 * Money is formatted by `formatUsd` from `@awa/core` and nowhere else; this module only adds the
 * words around it, so every view of the same record reads the same.
 * @module
 */
import type { Cents, DecisionStatus, DepositStatus, LedgerEntry, StrategyStatus, Subagent, Withdrawal } from '@awa/core';

/**
 * Says how long ago a moment was, the way a feed does.
 *
 * @param iso The moment.
 * @param now The present, so the demo's faster clock and the wall's both work.
 * @returns `just now`, `4m ago`, `3h ago`, `2d ago`, or a date past a week.
 */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return shortDate(iso);
}

/**
 * A date as a short label.
 *
 * @returns For example `Nov 28`.
 */
export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * A date and time as a short label.
 *
 * @returns For example `Nov 28, 4:12 PM`.
 */
export function shortDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Verbs that open a tool's name, as the conversation says them. */
const TOOL_VERBS: Record<string, string> = {
  get: 'Read',
  read: 'Read',
  list: 'List',
  search: 'Search',
  find: 'Find',
  fetch: 'Fetch',
  scan: 'Scan',
  propose: 'Propose',
  spawn: 'Spawn',
  run: 'Run',
  simulate: 'Simulate',
  backtest: 'Backtest',
  evaluate: 'Evaluate',
  analyze: 'Analyze',
  capture: 'Capture',
  screenshot: 'Screenshot',
  save: 'Save',
  write: 'Write',
  record: 'Record',
  update: 'Update',
  set: 'Set',
  create: 'Create',
  publish: 'Publish',
  execute: 'Execute',
  place: 'Place',
  retire: 'Retire',
  allocate: 'Allocate',
  rebalance: 'Rebalance',
  check: 'Check',
  estimate: 'Estimate',
  price: 'Price',
  report: 'Report',
};

/**
 * Turns a tool's identifier into the words the conversation shows.
 *
 * An MCP prefix (`mcp__awa__`) is dropped, the leading verb is said as a person would say it,
 * and the rest is spaced out: `get_treasury` reads "Read treasury", `mcp__awa__search_markets`
 * reads "Search markets".
 *
 * @param name The tool's identifier.
 * @returns A short label in sentence case.
 */
export function humanizeTool(name: string): string {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
  const words = bare
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .split(/[_\-\s.]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return name;
  const verb = TOOL_VERBS[words[0]];
  const rest = verb ? words.slice(1) : words;
  const head = verb ?? capitalize(rest.shift() ?? '');
  return [head, ...rest].join(' ').trim();
}

/** Capitalizes the first letter. */
export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Says an identifier with underscores as words.
 *
 * @returns For example `digital_products` reads "Digital products".
 */
export function humanize(id: string): string {
  return capitalize(id.replace(/_/g, ' '));
}

/**
 * A fraction as a percentage.
 *
 * @param fraction 0..1.
 * @param digits Decimals to keep.
 */
export function percent(fraction: number, digits = 0): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}

/**
 * The return on what the user put in.
 *
 * @returns The fraction, or 0 when nothing was put in.
 */
export function returnOn(pnlCents: Cents, contributedCents: Cents): number {
  return contributedCents > 0 ? pnlCents / contributedCents : 0;
}

/** The tone a status reads in: good, waiting, bad, or neutral. */
export type Tone = 'gain' | 'loss' | 'amber' | 'violet' | 'neutral';

/** How each decision status reads. */
export const DECISION_STATUS: Record<DecisionStatus, { label: string; tone: Tone }> = {
  proposed: { label: 'Proposed', tone: 'violet' },
  awaiting_approval: { label: 'Needs approval', tone: 'amber' },
  approved: { label: 'Approved', tone: 'gain' },
  rejected: { label: 'Declined', tone: 'neutral' },
  executing: { label: 'Executing on-chain', tone: 'amber' },
  executed: { label: 'Executed', tone: 'gain' },
  blocked: { label: 'Blocked', tone: 'loss' },
};

/** How each strategy status reads. */
export const STRATEGY_STATUS: Record<StrategyStatus, { label: string; tone: Tone }> = {
  discovered: { label: 'Discovered', tone: 'violet' },
  researching: { label: 'Researching', tone: 'violet' },
  simulating: { label: 'Simulating', tone: 'violet' },
  awaiting_approval: { label: 'Needs approval', tone: 'amber' },
  active: { label: 'Active', tone: 'gain' },
  paused: { label: 'Paused', tone: 'neutral' },
  retired: { label: 'Retired', tone: 'neutral' },
};

/** How each subagent status reads. */
export const SUBAGENT_STATUS: Record<Subagent['status'], { label: string; tone: Tone }> = {
  spawning: { label: 'Spawning', tone: 'violet' },
  working: { label: 'Working', tone: 'amber' },
  done: { label: 'Done', tone: 'gain' },
  failed: { label: 'Failed', tone: 'loss' },
};

/** Whether a ledger kind moves cash inside the treasury without changing its total. */
export function isTransfer(entry: LedgerEntry): boolean {
  return entry.kind === 'allocation' || entry.kind === 'release';
}

/** Whether a ledger entry is a fee: what the agent spent on its work or its compute, or a plan paid from the balance. */
export function isFee(entry: LedgerEntry): boolean {
  return entry.kind === 'expense' || entry.kind === 'compute' || entry.kind === 'fee';
}

/**
 * How long something took.
 *
 * @returns For example `42s`, `3m 10s`, `1h 5m`.
 */
export function duration(fromIso: string, toIso: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** How each deposit status reads. */
export const DEPOSIT_STATUS: Record<DepositStatus, { label: string; tone: Tone }> = {
  awaiting_payment: { label: 'Waiting for payment', tone: 'violet' },
  confirming: { label: 'Confirming', tone: 'amber' },
  converting: { label: 'Converting', tone: 'amber' },
  credited: { label: 'Credited', tone: 'gain' },
  expired: { label: 'Expired', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'loss' },
};

/** How each withdrawal status reads. */
export const WITHDRAWAL_STATUS: Record<Withdrawal['status'], { label: string; tone: Tone }> = {
  pending: { label: 'Queued', tone: 'violet' },
  sending: { label: 'Sending', tone: 'amber' },
  sent: { label: 'Sent', tone: 'gain' },
  failed: { label: 'Failed', tone: 'loss' },
};

/**
 * Shortens an address or a transaction hash for a label, keeping both ends to compare by eye.
 *
 * @returns For example `0x8f3a…91c2`.
 */
export function shortHash(text: string, keep = 4): string {
  const head = text.startsWith('0x') ? keep + 2 : keep;
  return text.length <= head + keep + 1 ? text : `${text.slice(0, head)}…${text.slice(-keep)}`;
}
