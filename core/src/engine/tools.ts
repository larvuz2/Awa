/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent's tools: everything a runtime may read or do, as Zod-typed definitions.
 *
 * The Agent SDK runtime serves each as an in-process MCP tool; the scripted runtime calls them
 * through {@link TurnContext.call}. Reads are plain. Every write goes through `ops.ts`, so a tool
 * that would move capital builds a proposal the risk engine evaluates, and the money it moves is
 * written by the same {@link executeDecision} a user's approval runs. Two tools are deliberately
 * weaker than their names might suggest: `record_outcome` keeps what the agent says it earned as
 * an unverified note in the library and never touches the ledger, because only the paper market
 * and connectors confirm money; and `request_approval` can propose a change to the user's own
 * limits, which applies only when the user approves it.
 *
 * Real money is USDC in the workspace's own account on Base, and it moves only through the venues
 * the platform runs (`list_venues`). A strategy names its venue when it is registered or first
 * proposed, checked against the catalog (it must exist, be live, and serve a category the policy
 * allows); on a live treasury a strategy without one cannot be registered, and the risk engine
 * blocks any move into one. No tool reaches deposits, withdrawals, or the wallet: those are the
 * user's.
 *
 * Each tool returns a {@link ToolResult}: `text` for the model, a one-line `summary` for the
 * conversation's tool row, and `data` for a runtime that reads ids back (the scripted one does).
 * @module
 */
import { z } from 'zod';
import { allocate } from '../allocator.ts';
import { CATALOG, venueById } from '../catalog.ts';
import { formatUsd } from '../treasury.ts';
import type { LibraryItem, Strategy, Venue, WorkspaceSnapshot } from '../types.ts';
import { chartArt, reportArt, screenshotArt, type ScreenshotVariant } from './art.ts';
import type { EngineTools, ToolDef, TurnContext } from './contract.ts';
import { OPPORTUNITIES, matchScore, type Opportunity } from './opportunities.ts';
import {
  EngineError,
  decisionById,
  emit,
  policyPatchSchema,
  proposeDecision,
  putStrategy,
  registerStrategy,
  strategyById,
  trialsOf,
  type OpsEnv,
} from './ops.ts';
import { createRng, hashSeed } from './rng.ts';

/** Keeps a tool's input type while listing it with the others. */
function defineTool<S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

function envOf(engine: EngineTools, userId: string, ctx: TurnContext): OpsEnv {
  return { tools: engine, userId, id: (p) => ctx.id(p), now: () => ctx.now(), venue: engine.venueAccess?.(userId) };
}

const usd = (c: number): string => formatUsd(c);
const signed = (c: number): string => formatUsd(c, { sign: true });
const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** A strategy's realized result. */
function netOf(s: Strategy): number {
  return s.realizedRevenueCents - s.realizedExpensesCents;
}

/** The capital a policy lets strategies use: the total less the protected share. */
function deployable(s: WorkspaceSnapshot): number {
  return s.treasury.totalCents - Math.round(s.treasury.totalCents * s.policy.protectedFraction);
}

/** Verified results only, from the ledger (live entries only, once live): what the agent may call earned. */
export function verifiedPnl(s: WorkspaceSnapshot): { incomeCents: number; lossCents: number; computeCents: number; netCents: number; settlements: number } {
  let income = 0;
  let loss = 0;
  let compute = 0;
  let settlements = 0;
  const live = s.treasury.mode === 'live';
  for (const e of s.ledger) {
    if (!e.verified || (live && e.mode !== 'live')) continue;
    if (e.kind === 'income') {
      income += e.amountCents;
      settlements += 1;
    } else if (e.kind === 'loss' || e.kind === 'expense') {
      loss -= e.amountCents;
      settlements += 1;
    } else if (e.kind === 'compute') compute -= e.amountCents;
  }
  return { incomeCents: income, lossCents: loss, computeCents: compute, netCents: income - loss - compute, settlements };
}

/**
 * A venue the agent named, checked against the catalog and the user's policy.
 *
 * @returns The venue.
 * @throws {EngineError} `invalid` for a venue the catalog does not list, one not live yet, or one
 *   whose category the policy blocks.
 */
function usableVenue(s: WorkspaceSnapshot, id: string): Venue {
  const v = venueById(id);
  if (!v) throw new EngineError('invalid', `${id} is not a venue AWA runs; list_venues names them`);
  if (v.status !== 'live') throw new EngineError('invalid', `${v.name} is not live yet`);
  if (s.policy.blockedCategories.includes(String(v.category))) throw new EngineError('invalid', `${v.name} serves ${String(v.category)}, which the user's policy blocks`);
  return v;
}

/** A strategy's venue in words, for a tool's text. */
function venueNote(st: Pick<Strategy, 'venue'>): string {
  if (!st.venue) return '';
  return ` via ${venueById(st.venue)?.name ?? st.venue}`;
}

/** The edge of a strategy per cycle: `p·return − (1−p)·loss`. */
export function edgeCents(s: Pick<Strategy, 'probabilityOfSuccess' | 'expectedReturnCents' | 'maxLossCents'>): number {
  return Math.round(s.probabilityOfSuccess * s.expectedReturnCents - (1 - s.probabilityOfSuccess) * s.maxLossCents);
}

const getTreasury = defineTool({
  name: 'get_treasury',
  description: 'Read the treasury: total, available, deployed, and protected cash, realized PnL all time and today, and compute spent. Balances are derived from the verified money log.',
  input: z.object({}),
  readOnly: true,
  describe: () => 'treasury balances',
  async run(engine, userId) {
    const s = engine.snapshot(userId);
    const t = s.treasury;
    const v = verifiedPnl(s);
    const text = [
      `Mode: ${t.mode}. Total ${usd(t.totalCents)} (contributed ${usd(t.contributedCents)}).`,
      `Available ${usd(t.availableCents)}, deployed ${usd(t.deployedCents)}, protected ${usd(t.protectedCents)}.`,
      `Realized PnL ${signed(t.netPnlCents)} all time, ${signed(t.todayPnlCents)} today; compute this month ${usd(t.computeSpentCents)}.${t.feesPaidCents ? ` Plan fees paid from the balance: ${usd(t.feesPaidCents)} (not a trading result).` : ''}`,
      `Verified settlements: ${v.settlements} (income ${usd(v.incomeCents)}, losses and expenses ${usd(v.lossCents)}).`,
    ].join('\n');
    return { text, summary: `${usd(t.totalCents)} total · ${usd(t.deployedCents)} deployed · ${signed(t.netPnlCents)}`, data: { treasury: t, verified: v } };
  },
});

const statuses = ['discovered', 'researching', 'simulating', 'awaiting_approval', 'active', 'paused', 'retired'] as const;

const getPortfolio = defineTool({
  name: 'get_portfolio',
  description: 'List the strategies: status, capital allocated, realized revenue and expenses, settlements, and the stated edge. Optionally filter by status.',
  input: z.object({ status: z.enum(statuses).optional().describe('Only strategies in this status') }),
  readOnly: true,
  describe: (i) => (i.status ? `${i.status} strategies` : 'all strategies'),
  async run(engine, userId, input) {
    const all = engine.snapshot(userId).strategies;
    const list = input.status ? all.filter((s) => s.status === input.status) : all;
    const lines = list.map(
      (s) =>
        `- ${s.name} [${s.id}] ${s.status}, ${String(s.category)}${venueNote(s)}: allocated ${usd(s.allocatedCents)}, realized ${signed(netOf(s))} over ${s.trials ?? 0} settlements, edge ${signed(edgeCents(s))}/cycle (p ${pct(s.probabilityOfSuccess)})`,
    );
    const active = list.filter((s) => s.status === 'active').length;
    return {
      text: lines.length ? lines.join('\n') : 'No strategies yet.',
      summary: `${list.length} strateg${list.length === 1 ? 'y' : 'ies'}, ${active} active`,
      data: { strategies: list },
    };
  },
});

const getPolicy = defineTool({
  name: 'get_policy',
  description: "Read the user's risk policy: protected share, concentration limit, auto-approve limit, daily loss limit, compute budget, blocked categories, and whether YOLO mode is on with its stop loss. The agent cannot change it; it can only ask, and it can never ask for YOLO mode.",
  input: z.object({}),
  readOnly: true,
  describe: () => 'risk policy',
  async run(engine, userId) {
    const p = engine.snapshot(userId).policy;
    const text = [
      `Protected: ${pct(p.protectedFraction)} of the treasury stays untouched.`,
      `Concentration: at most ${pct(p.maxStrategyFraction)} of the treasury in one strategy.`,
      p.autopilot
        ? `YOLO mode is ON: every move that passes the risk checks executes without the user, real money included. Report each one plainly. Stop loss: if the result falls ${pct(p.stopLossFraction)} below its peak, the engine sells everything and turns YOLO mode off.`
        : `Auto-approve: moves up to ${usd(p.autoApproveLimitCents)} run without the user; larger ones, and any real money, wait for approval. YOLO mode is off.`,
      `Daily loss limit: ${usd(p.dailyLossLimitCents)}. Compute budget: ${usd(p.monthlyComputeBudgetCents)} a month.`,
      `Blocked categories: ${p.blockedCategories.length ? p.blockedCategories.join(', ') : 'none'}.`,
    ].join('\n');
    const mode = p.autopilot ? `YOLO · stop ${pct(p.stopLossFraction)}` : `auto ≤ ${usd(p.autoApproveLimitCents)}`;
    return { text, summary: `${pct(p.protectedFraction)} protected · ${pct(p.maxStrategyFraction)} cap · ${mode}`, data: { policy: p } };
  },
});

const queryMemory = defineTool({
  name: 'query_memory',
  description: 'Search what the agent has done before: decisions, the money log, strategies, library evidence, and its own past messages. Returns the best matches, newest first among equals.',
  input: z.object({
    query: z.string().min(1).max(200).describe('Words to look for'),
    limit: z.number().int().min(1).max(20).optional().describe('How many results, default 8'),
  }),
  readOnly: true,
  describe: (i) => `“${i.query}”`,
  async run(engine, userId, input) {
    const s = engine.snapshot(userId);
    const words = input.query.toLowerCase().split(/[^a-z0-9$.]+/).filter((w) => w.length > 1);
    const hits: { score: number; at: string; line: string }[] = [];
    const consider = (at: string, hay: string, line: string): void => {
      const h = hay.toLowerCase();
      const score = words.reduce((n, w) => n + (h.includes(w) ? 1 : 0), 0);
      if (score > 0) hits.push({ score, at, line });
    };
    for (const d of s.decisions) consider(d.at, `${d.title} ${d.rationale} ${d.kind} ${d.status}`, `[decision ${d.at.slice(0, 10)}] ${d.title} (${d.status})`);
    for (const e of s.ledger) consider(e.at, `${e.description} ${e.kind}`, `[ledger ${e.at.slice(0, 10)}] ${e.description} ${signed(e.amountCents)}${e.verified ? '' : ' (unverified)'}`);
    for (const st of s.strategies) consider(st.updatedAt, `${st.name} ${st.hypothesis} ${String(st.category)} ${st.status}`, `[strategy] ${st.name} (${st.status}, ${signed(netOf(st))})`);
    for (const l of s.library) consider(l.at, `${l.title} ${l.caption} ${l.tags.join(' ')}`, `[library ${l.at.slice(0, 10)}] ${l.title}: ${l.caption}`);
    for (const m of s.messages) if (m.role === 'agent' && m.done) consider(m.at, m.text, `[message ${m.at.slice(0, 10)}] ${m.text.replace(/\s+/g, ' ').slice(0, 140)}`);
    hits.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at));
    const top = hits.slice(0, input.limit ?? 8);
    return {
      text: top.length ? top.map((h) => h.line).join('\n') : `Nothing in memory matches “${input.query}”.`,
      summary: `${top.length} match${top.length === 1 ? '' : 'es'}`,
      data: { results: top.map((h) => h.line) },
    };
  },
});

const listVenues = defineTool({
  name: 'list_venues',
  description:
    "List the venues: the places the platform runs where capital can go (on-chain USDC savings, swaps into ETH or BTC), what each does, whether it is live, and whether the user's policy blocks it. Real money moves only through a live venue; on paper, a strategy that names one runs on the paper market's simulation of it.",
  input: z.object({}),
  readOnly: true,
  describe: () => 'venues',
  async run(engine, userId) {
    const s = engine.snapshot(userId);
    const blocked = new Set(s.policy.blockedCategories);
    const venues = CATALOG.venues.map((v) => ({ ...v, blocked: blocked.has(String(v.category)), usable: v.status === 'live' && !blocked.has(String(v.category)) }));
    const lines = venues.map(
      (v) => `- ${v.name} [${v.id}], ${v.kind}, ${v.status === 'live' ? 'live' : 'coming soon'}${v.blocked ? ', blocked by the user’s policy' : ''}: ${v.description}`,
    );
    const head =
      s.treasury.mode === 'live'
        ? `The treasury is real money: ${CATALOG.settlement.asset} in this workspace's own account on ${CATALOG.settlement.chain}. It moves only through a live venue, and every move waits for the user unless YOLO mode is on.`
        : `The treasury is paper. A strategy that names a venue runs on the paper market's simulation of it, so the same plan carries over when the user goes live.`;
    const usable = venues.filter((v) => v.usable).length;
    return {
      text: `${head}\n${lines.join('\n')}\nDeposits and withdrawals are the user's own; no tool reaches them.`,
      summary: `${usable} of ${venues.length} venues usable`,
      data: { venues, mode: s.treasury.mode },
    };
  },
});

const discoverOpportunities = defineTool({
  name: 'discover_opportunities',
  description:
    'Scan the opportunity board for candidates not already running or awaiting approval, optionally focused on a theme (for example "savings", "ether", "templates"). Each comes with its source, a suggested stake, the expected return and worst case per cycle, a probability of success, and the venue it runs through where it has one. A live treasury sees only venue candidates. Register one (with its venue) before evaluating it.',
  input: z.object({
    focus: z.string().max(120).optional().describe('A theme or category to prefer'),
    count: z.number().int().min(1).max(6).optional().describe('How many candidates, default 3'),
  }),
  readOnly: true,
  describe: (i) => (i.focus ? `focus: ${i.focus}` : 'open scan'),
  async run(engine, userId, input, ctx) {
    const s = engine.snapshot(userId);
    const taken = new Set(
      s.strategies.filter((x) => x.status === 'active' || x.status === 'awaiting_approval' || x.status === 'paused').map((x) => x.name.toLowerCase()),
    );
    const blocked = new Set(s.policy.blockedCategories);
    const live = s.treasury.mode === 'live';
    const rng = createRng(hashSeed(`${ctx.now().toISOString()}:${input.focus ?? ''}`));
    const venueOk = (o: Opportunity): boolean => {
      if (!o.venue) return !live;
      const v = venueById(o.venue);
      return v !== undefined && v.status === 'live' && !blocked.has(String(v.category));
    };
    const pool = OPPORTUNITIES.filter((o) => !taken.has(o.name.toLowerCase()) && !blocked.has(String(o.category)) && venueOk(o));
    const ranked = rng
      .sample(pool, pool.length)
      .map((o) => ({ o, score: input.focus ? matchScore(o, input.focus) : 0 }))
      .sort((a, b) => b.score - a.score)
      .map((x) => x.o)
      .slice(0, input.count ?? 3);
    const lines = ranked.map(
      (o) =>
        `- ${o.name} (${String(o.category)}${o.venue ? `, venue ${o.venue}` : ''}) from ${o.source}: stake ${usd(o.stakeCents)}, return ${usd(o.expectedReturnCents)} / worst case ${usd(o.maxLossCents)} per cycle, p ${pct(o.probabilityOfSuccess)}. ${o.hypothesis}`,
    );
    const data: { candidates: Opportunity[] } = { candidates: ranked };
    return {
      text: lines.length
        ? `${live ? 'Candidates that run through a live venue' : 'Paper board candidates'}:\n${lines.join('\n')}`
        : live
          ? 'No venue strategy is free that the policy allows.'
          : 'The board has nothing new that your policy allows.',
      summary: `${ranked.length} candidate${ranked.length === 1 ? '' : 's'}`,
      data,
    };
  },
});

const registerOpportunity = defineTool({
  name: 'register_opportunity',
  description:
    'Record an opportunity as a strategy in research. Returns the existing strategy when one of the same name is live. Figures are per cycle, in integer cents. `venue` names where its capital goes (see list_venues), and sets its category to the venue’s; a live treasury requires one.',
  input: z.object({
    name: z.string().min(3).max(80),
    venue: z.string().min(1).max(40).optional().describe('A live venue id from list_venues, for example usdc-yield'),
    category: z.string().min(2).max(40).describe('markets, prediction, digital_products, services, yield, commerce, software, research, or a new one'),
    hypothesis: z.string().min(5).max(400),
    expectedReturnCents: z.number().int().min(0).max(10_000_000),
    maxLossCents: z.number().int().min(0).max(10_000_000),
    probabilityOfSuccess: z.number().min(0).max(1),
  }),
  readOnly: false,
  describe: (i) => i.name,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    const s = engine.snapshot(userId);
    const venue = input.venue ? usableVenue(s, input.venue) : undefined;
    if (!venue && s.treasury.mode === 'live') {
      throw new EngineError('invalid', 'The treasury is real money, which moves only through a venue: name one from list_venues');
    }
    const found = registerStrategy(env, { ...input, category: venue ? venue.category : input.category, venue: venue?.id, status: 'researching' });
    const { created } = found;
    let strategy = found.strategy;
    if (!created && venue && !strategy.venue && strategy.allocatedCents === 0 && strategy.status !== 'active') {
      strategy = putStrategy(env, { ...strategy, venue: venue.id, category: venue.category });
    }
    return {
      text: `${created ? 'Registered' : 'Already tracking'} ${strategy.name} [${strategy.id}]${venueNote(strategy)}, status ${strategy.status}.`,
      summary: created ? `registered ${strategy.id}` : `already tracked (${strategy.status})`,
      data: { strategy, created },
    };
  },
});

const evaluateOpportunity = defineTool({
  name: 'evaluate_opportunity',
  description:
    "Score a strategy with the allocator: its edge per cycle, the allocator's target given the rest of the portfolio, the concentration cap, and a suggested stake. A thin or negative edge means do not allocate.",
  input: z.object({ strategyId: z.string().min(1) }),
  readOnly: false,
  describe: (i) => i.strategyId,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    const st = strategyById(env, input.strategyId);
    const s = engine.snapshot(userId);
    const book = s.strategies.filter((x) => x.status === 'active' || x.id === st.id);
    const targets = allocate(book, deployable(s), s.treasury.totalCents, s.policy, trialsOf(s));
    const target = targets.find((x) => x.strategyId === st.id);
    const ev = edgeCents(st);
    const cap = Math.floor(s.treasury.totalCents * s.policy.maxStrategyFraction);
    const verdict = ev <= 0 ? 'negative' : ev < st.maxLossCents * 0.05 ? 'thin' : 'positive';
    const room = Math.max(0, Math.min(cap - st.allocatedCents, s.treasury.availableCents));
    const suggestedCents = verdict === 'positive' ? Math.max(0, Math.min(room, target?.targetCents ?? 0)) : 0;
    if (st.status === 'discovered' || st.status === 'researching') putStrategy(env, { ...st, status: 'simulating' });
    const text = [
      `${st.name}: edge ${signed(ev)} per cycle (p ${pct(st.probabilityOfSuccess)} × ${usd(st.expectedReturnCents)} − ${pct(1 - st.probabilityOfSuccess)} × ${usd(st.maxLossCents)}). Verdict: ${verdict}.`,
      `Allocator target ${usd(target?.targetCents ?? 0)} (score ${(target?.score ?? 0).toFixed(3)}); concentration cap ${usd(cap)}; available ${usd(s.treasury.availableCents)}.`,
      `Suggested stake: ${usd(suggestedCents)}.`,
    ].join('\n');
    return {
      text,
      summary: `edge ${signed(ev)}/cycle · ${verdict} · target ${usd(target?.targetCents ?? 0)}`,
      data: { edgeCents: ev, verdict, targetCents: target?.targetCents ?? 0, capCents: cap, suggestedCents, score: target?.score ?? 0 },
    };
  },
});

const proposeAllocation = defineTool({
  name: 'propose_allocation',
  description:
    'Propose moving capital into a strategy. The risk engine checks it deterministically: a failed check blocks it, a move above the auto-approve limit (or any real money) waits for the user, and the rest execute. On a live treasury it executes through the strategy’s venue: the decision is `executing` until the chain confirms the fill, and only the fill is written to the money log. Amounts are integer cents.',
  input: z.object({
    strategyId: z.string().min(1),
    venue: z.string().min(1).max(40).optional().describe('The venue, for a strategy that has none yet'),
    amountCents: z.number().int().min(1).max(100_000_000),
    rationale: z.string().min(5).max(600),
    title: z.string().min(3).max(120).optional(),
    confidence: z.number().min(0).max(1).optional(),
    maxLossCents: z.number().int().min(0).optional().describe('The worst case of this move, by its stop; the strategy’s by default'),
    expectedReturnCents: z.number().int().min(0).optional(),
  }),
  readOnly: false,
  describe: (i) => `${usd(i.amountCents)} → ${i.strategyId}`,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    let st = strategyById(env, input.strategyId);
    if (input.venue) {
      const venue = usableVenue(engine.snapshot(userId), input.venue);
      if (st.venue && st.venue !== venue.id) throw new EngineError('invalid', `${st.name} runs${venueNote(st)}; a strategy has one venue`);
      if (!st.venue) {
        if (st.allocatedCents > 0) throw new EngineError('invalid', `${st.name} already holds capital; register a new strategy for ${venue.name}`);
        st = putStrategy(env, { ...st, venue: venue.id, category: venue.category });
      }
    }
    const d = proposeDecision(env, {
      kind: 'allocate',
      title: input.title ?? `Allocate ${usd(input.amountCents)} to ${st.name}`,
      rationale: input.rationale,
      strategyId: st.id,
      amountCents: input.amountCents,
      expectedReturnCents: input.expectedReturnCents ?? st.expectedReturnCents,
      maxLossCents: input.maxLossCents ?? Math.min(st.maxLossCents, input.amountCents),
      confidence: input.confidence ?? st.probabilityOfSuccess,
      messageId: ctx.messageId,
    });
    const failed = d.checks.filter((c) => !c.passed);
    const live = engine.snapshot(userId).treasury.mode === 'live';
    const text =
      d.status === 'executed'
        ? `Executed: ${usd(input.amountCents)} allocated to ${st.name}. Decision ${d.id}.`
        : d.status === 'executing'
          ? `Sent to${venueNote(st)}: ${usd(input.amountCents)} is held for it until the chain confirms the fill; the money log records what actually filled. Decision ${d.id}.`
          : d.status === 'awaiting_approval'
            ? `Waiting for the user's approval (${live ? 'real money always waits for the user' : 'above the auto-approve limit'}). Decision ${d.id}.`
            : `Blocked by the risk engine: ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}. Decision ${d.id}.`;
    const summary =
      d.status === 'executed'
        ? 'approved and executed'
        : d.status === 'executing'
          ? 'executing on-chain'
          : d.status === 'awaiting_approval'
            ? 'awaiting your approval'
            : `blocked: ${failed.map((c) => c.name).join(', ')}`;
    return { text, summary, data: { decision: d } };
  },
});

const requestApproval = defineTool({
  name: 'request_approval',
  description:
    "Put a decision to the user. Pass `decisionId` to escalate an existing one, or describe a new one; `policyPatch` proposes a change to the user's own limits, which applies only if they approve.",
  input: z.object({
    decisionId: z.string().optional(),
    kind: z.enum(['allocate', 'execute', 'research', 'retire', 'integrate', 'rebalance']).optional(),
    title: z.string().min(3).max(120).optional(),
    rationale: z.string().min(5).max(800).optional(),
    strategyId: z.string().optional(),
    amountCents: z.number().int().min(0).optional(),
    confidence: z.number().min(0).max(1).optional(),
    policyPatch: policyPatchSchema.optional(),
  }),
  readOnly: false,
  describe: (i) => i.title ?? i.decisionId ?? 'decision',
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    if (input.decisionId) {
      const d = decisionById(env, input.decisionId);
      if (d.status !== 'approved' && d.status !== 'proposed') throw new EngineError('conflict', `Decision ${d.id} is ${d.status}`);
      const next = { ...d, status: 'awaiting_approval' as const, requiresApproval: true };
      emit(env, { type: 'decision.updated', messageId: ctx.messageId, decision: next });
      return { text: `Decision ${d.id} now waits for the user.`, summary: 'sent for approval', data: { decision: next } };
    }
    if (!input.kind || !input.title || !input.rationale) throw new EngineError('invalid', 'A new decision needs kind, title, and rationale');
    const st = input.strategyId ? strategyById(env, input.strategyId) : undefined;
    const d = proposeDecision(env, {
      kind: input.kind,
      title: input.title,
      rationale: input.rationale,
      strategyId: st?.id,
      amountCents: input.amountCents,
      expectedReturnCents: st && input.amountCents ? st.expectedReturnCents : undefined,
      maxLossCents: st && input.amountCents ? Math.min(st.maxLossCents, input.amountCents) : undefined,
      confidence: input.confidence ?? 0.7,
      requireApproval: true,
      policyPatch: input.policyPatch,
      messageId: ctx.messageId,
    });
    const failed = d.checks.filter((c) => !c.passed);
    return {
      text: d.status === 'blocked' ? `Blocked before it reached the user: ${failed.map((c) => c.name).join(', ')}. Decision ${d.id}.` : `Waiting for the user. Decision ${d.id}.`,
      summary: d.status === 'blocked' ? `blocked: ${failed.map((c) => c.name).join(', ')}` : 'awaiting your approval',
      data: { decision: d },
    };
  },
});

const recordOutcome = defineTool({
  name: 'record_outcome',
  description:
    'Note a result the agent observed but no connector has confirmed (a sale it saw, a payout it expects). It is kept in the library as an unverified claim and never changes the treasury: only the paper market, the venues’ confirmed fills, and connectors write verified money.',
  input: z.object({
    note: z.string().min(3).max(400),
    amountCents: z.number().int().min(-100_000_000).max(100_000_000).describe('Signed: positive for income the agent believes happened'),
    strategyId: z.string().optional(),
  }),
  readOnly: false,
  describe: (i) => `${signed(i.amountCents)} claimed`,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    const st = input.strategyId ? strategyById(env, input.strategyId) : undefined;
    const item: LibraryItem = {
      id: ctx.id('lib'),
      at: ctx.now().toISOString(),
      kind: 'report',
      title: `Unverified: ${st ? st.name : 'reported outcome'}`,
      caption: `${input.note} The agent reported ${signed(input.amountCents)}; it does not count until a connector confirms it.`,
      url: reportArt({
        title: st ? st.name : 'Reported outcome',
        subtitle: 'Agent claim, not in the treasury',
        rows: [
          ['Claimed', signed(input.amountCents)],
          ['Confirmed', '$0.00'],
          ['Source', 'agent observation'],
        ],
        stamp: 'UNVERIFIED',
      }),
      tags: ['unverified', 'agent-claim', ...(st ? [String(st.category)] : [])],
      runId: ctx.runId,
    };
    emit(env, { type: 'library.added', item });
    return {
      text: `Noted as unverified (${signed(input.amountCents)}); the treasury is unchanged. Library item ${item.id}.`,
      summary: 'kept as an unverified note',
      data: { item },
    };
  },
});

const saveToLibrary = defineTool({
  name: 'save_to_library',
  description:
    'Keep evidence in the library: a screenshot of a page acted on, a report, a chart, or a document. Pass `url` for a real capture (https or a data: image); without one, a card is drawn from `art`.',
  input: z.object({
    kind: z.enum(['screenshot', 'report', 'chart', 'document']),
    title: z.string().min(2).max(120),
    caption: z.string().min(2).max(400),
    url: z
      .string()
      .max(2_000_000)
      .refine((u) => u.startsWith('https://') || u.startsWith('data:image/'), 'must be https or a data: image')
      .optional(),
    tags: z.array(z.string().min(1).max(40)).max(8).optional(),
    decisionId: z.string().optional(),
    art: z
      .object({
        variant: z.enum(['page', 'listing', 'storefront', 'market', 'dashboard']).optional(),
        host: z.string().max(80).optional(),
        figure: z.string().max(24).optional(),
        lines: z.array(z.string().max(80)).max(5).optional(),
        points: z.array(z.number()).max(120).optional(),
      })
      .optional()
      .describe('What to draw when there is no url'),
  }),
  readOnly: false,
  describe: (i) => `${i.kind}: ${i.title}`,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    const art = input.art ?? {};
    const lines = art.lines ?? [];
    let url = input.url;
    if (!url) {
      if (input.kind === 'screenshot') {
        const variant: ScreenshotVariant = art.variant ?? 'page';
        url = screenshotArt({ variant, title: input.title, host: art.host ?? 'research.awa', figure: art.figure, lines, points: art.points });
      } else if (input.kind === 'chart') {
        const eq = engine.snapshot(userId).equity.map((p) => p.totalCents);
        url = chartArt({ title: input.title, points: art.points?.length ? art.points : eq, figure: art.figure, subtitle: input.caption });
      } else {
        const rows = lines.map((l): [string, string] => {
          const at = l.lastIndexOf(':');
          return at > 0 ? [l.slice(0, at).trim(), l.slice(at + 1).trim()] : [l, ''];
        });
        url = reportArt({ title: input.title, subtitle: input.caption, rows, stamp: input.kind === 'report' ? 'VERIFIED' : undefined });
      }
    }
    const item: LibraryItem = {
      id: ctx.id('lib'),
      at: ctx.now().toISOString(),
      kind: input.kind,
      title: input.title,
      caption: input.caption,
      url,
      tags: input.tags ?? [],
      runId: ctx.runId,
      decisionId: input.decisionId,
    };
    emit(env, { type: 'library.added', item });
    return { text: `Saved ${input.kind} “${input.title}” as ${item.id}.`, summary: `saved ${item.id}`, data: { item } };
  },
});

const scheduleTask = defineTool({
  name: 'schedule_task',
  description:
    'Ask to be woken later for a task (check a position, follow up a listing). Recorded as a research decision with its time; the scheduler wakes the agent then. A pending task with the same title is moved rather than duplicated.',
  input: z.object({
    title: z.string().min(3).max(120),
    inMinutes: z.number().int().min(5).max(43_200),
    rationale: z.string().min(3).max(400),
  }),
  readOnly: false,
  describe: (i) => `${i.title} in ${i.inMinutes >= 120 ? `${Math.round(i.inMinutes / 60)}h` : `${i.inMinutes}m`}`,
  async run(engine, userId, input, ctx) {
    const env = envOf(engine, userId, ctx);
    const at = new Date(ctx.now().getTime() + input.inMinutes * 60_000).toISOString();
    const same = engine
      .snapshot(userId)
      .decisions.find((x) => x.kind === 'research' && x.status === 'approved' && x.scheduledFor && x.title === input.title);
    if (same) {
      const moved = { ...same, rationale: input.rationale, scheduledFor: at };
      emit(env, { type: 'decision.updated', messageId: ctx.messageId, decision: moved });
      return { text: `Rescheduled to ${at}. Decision ${same.id}.`, summary: `moved to ${at.slice(11, 16)} UTC`, data: { decision: moved, scheduledFor: at } };
    }
    const d = proposeDecision(env, {
      kind: 'research',
      title: input.title,
      rationale: input.rationale,
      confidence: 1,
      defer: true,
      scheduledFor: at,
      messageId: ctx.messageId,
    });
    return { text: `Scheduled for ${at}. Decision ${d.id}.`, summary: `wake at ${at.slice(11, 16)} UTC`, data: { decision: d, scheduledFor: at } };
  },
});

const getComputeBudget = defineTool({
  name: 'get_compute_budget',
  description: "Read the agent's compute budget: spent this month against the plan's allowance and the policy's limit.",
  input: z.object({}),
  readOnly: true,
  describe: () => 'compute budget',
  async run(engine, userId) {
    const s = engine.snapshot(userId);
    const spent = s.treasury.computeSpentCents;
    const budget = Math.min(s.subscription.computeBudgetCents, s.policy.monthlyComputeBudgetCents);
    const left = Math.max(0, budget - spent);
    return {
      text: `Compute this month: ${usd(spent)} of ${usd(budget)} (${s.subscription.planId} plan allows ${usd(s.subscription.computeBudgetCents)}, policy ${usd(s.policy.monthlyComputeBudgetCents)}). Left: ${usd(left)}.`,
      summary: `${usd(spent)} of ${usd(budget)} used`,
      data: { spentCents: spent, budgetCents: budget, leftCents: left },
    };
  },
});

/** Every tool, in the order a model sees them. */
export const TOOLS: ToolDef[] = [
  getTreasury,
  getPortfolio,
  getPolicy,
  listVenues,
  queryMemory,
  discoverOpportunities,
  registerOpportunity,
  evaluateOpportunity,
  proposeAllocation,
  requestApproval,
  recordOutcome,
  saveToLibrary,
  scheduleTask,
  getComputeBudget,
];

/**
 * Finds a tool by name.
 *
 * @returns The tool, or `undefined` for a name no tool has.
 */
export function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}
