/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The scripted runtime: a mind without a model, for the in-browser demo and the tests.
 *
 * It behaves like the real agent from the outside because it acts only through the same seams:
 * it streams text in small chunks with `message.delta`, moves the agent through its states
 * (thinking, researching, spawning, deep reasoning, executing), spawns specialist subagents whose
 * `activity` lines progress while they work, and does everything that matters through real tool
 * calls ({@link TurnContext.call}), so every number it says comes from the treasury, every
 * allocation passes the risk engine, and every decision it narrates is the one the engine
 * recorded. What it says it earned is read from the verified ledger, never invented.
 *
 * A user's message is routed by intent with keyword patterns ({@link routeIntent}): earnings,
 * status, a more aggressive or a safer policy, withdrawals, pending approvals, the policy itself,
 * a discovery request (optionally focused on a theme), or anything else, which gets a short answer
 * and an offer to run a cycle. A `schedule` or `event` wake-up runs the full autonomous cycle:
 * wake, load context, reconcile, research with a scout and a risk officer in parallel, evaluate
 * with an analyst, propose, let the risk engine validate, execute, and schedule the next wake. An
 * `approval` turn confirms what the user's approval executed.
 *
 * It works through the venues the way the real agent is told to: idle cash goes to digital-dollar
 * savings first, Ether and Bitcoin only as small positions with a stated stop, and on a live
 * treasury it proposes nothing that does not run through a venue. It says so in plain words
 * ("savings", "a small Ether position"), and it narrates a live move as on its way until the chain
 * confirms the fill, because that is all the engine has recorded.
 *
 * `speed` scales every pause: 1 paces a turn like a person reading along (a cycle takes about
 * twenty seconds), 0 runs it instantly for tests. Every pause respects the turn's abort signal, so
 * pausing the agent stops it mid-sentence; the turn then throws a {@link TurnAbortedError} with what
 * it had spent.
 * @module
 */
import { venueById } from '../catalog.ts';
import { paperOnlyDetail } from '../risk.ts';
import { formatUsd } from '../treasury.ts';
import type { Decision, Strategy, SubagentRole, Subagent, WorkspaceSnapshot } from '../types.ts';
import { TurnAbortedError, type AgentRuntime, type ToolResult, type Turn, type TurnContext } from './contract.ts';
import { OPPORTUNITIES, matchScore, opportunityByName, type Opportunity } from './opportunities.ts';
import { planOf } from './ops.ts';
import { createRng, type Rng } from './rng.ts';
import { verifiedPnl } from './tools.ts';

/** How a {@link ScriptedRuntime} is built. */
export interface ScriptedRuntimeOptions {
  /** 1 paces turns realistically, 0 runs them instantly. Default 1. */
  speed?: number;
  /** Seeds the script's choices. Default 7. */
  seed?: number;
}

/** What a user's message asks for. */
export type Intent =
  | 'earnings'
  | 'status'
  | 'aggressive'
  | 'safer'
  | 'withdraw'
  | 'approvals'
  | 'policy'
  | 'discover'
  | 'other';

const PATTERNS: [Intent, RegExp][] = [
  ['withdraw', /\b(withdraw|cash ?out|pay ?out|take (my )?money out|send (me )?(the )?money)\b/i],
  ['aggressive', /\b(aggressive|more risk|riskier|bigger bets?|go faster|bolder|higher returns?)\b/i],
  ['safer', /\b(safer|less risk|conservative|careful|cautious|reduce (the )?risk|lower (the )?risk|too risky)\b/i],
  ['discover', /\b(find|discover|look(ing)? for|opportunit\w*|ideas?|run (a )?(discovery )?cycle|scan)\b/i],
  ['earnings', /\b(how much|earn(ed|ing|ings)?|made|make|profit|p&l|pnl|returns?|income|gains?|money|results?)\b/i],
  ['approvals', /\b(approv\w*|pending|waiting (on|for) me)\b/i],
  ['status', /\b(working on|status|doing|update|progress|portfolio|strategies|what are you|what's happening|whats happening|subagents?)\b/i],
  ['policy', /\b(polic(y|ies)|limits?|risk rules?|protected|reserve)\b/i],
  ['discover', /\b(research|search|start|explore|new|go)\b/i],
];

/**
 * Routes a message to an intent by keywords, first match wins.
 *
 * Withdrawal and policy direction come first because "make it safer" or "withdraw my profit"
 * also mention money; an explicit search ("find ways to make money") comes before earnings, and
 * earnings before status because "how much did you make on what you're working on" asks for
 * numbers. A message naming a theme on the board ("Notion templates") is a focused discovery.
 */
export function routeIntent(text: string): Intent {
  for (const [intent, re] of PATTERNS) if (re.test(text)) return intent;
  if (OPPORTUNITIES.some((o) => matchScore(o, text) > 0)) return 'discover';
  return 'other';
}

const usd = (c: number): string => formatUsd(c);
const signed = (c: number): string => formatUsd(c, { sign: true });
const pct = (x: number): string => `${Math.round(x * 100)}%`;
const settlements = (n: number): string => `${n} settlement${n === 1 ? '' : 's'}`;

function abortError(): Error {
  const err = new Error('The turn was aborted');
  err.name = 'AbortError';
  return err;
}

/** Waits, or rejects as soon as the signal aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Whether a value is a plain record. */
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** The `id` of `data[key]`, where a tool returned a record there. */
function idOf(data: unknown, key: string): string | undefined {
  if (!isRecord(data)) return undefined;
  const inner = data[key];
  return isRecord(inner) && typeof inner.id === 'string' ? inner.id : undefined;
}

/** A number field of a tool's data. */
function numOf(data: unknown, key: string): number {
  if (!isRecord(data)) return 0;
  const v = data[key];
  return typeof v === 'number' ? v : 0;
}

/** A string field of a tool's data. */
function strOf(data: unknown, key: string): string {
  if (!isRecord(data)) return '';
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

/** The board entries a discovery returned, matched back to the board by key. */
function candidatesOf(data: unknown): Opportunity[] {
  if (!isRecord(data) || !Array.isArray(data.candidates)) return [];
  const out: Opportunity[] = [];
  for (const c of data.candidates) {
    const key = isRecord(c) && typeof c.key === 'string' ? c.key : '';
    const o = OPPORTUNITIES.find((x) => x.key === key);
    if (o) out.push(o);
  }
  return out;
}

/** One specialist the script is running. */
interface Sub {
  activity(line: string): Promise<void>;
  done(result: string): Promise<void>;
}

/** An opportunity the analyst evaluated. */
interface Evaluated {
  o: Opportunity;
  strategy: Strategy;
  edgeCents: number;
  verdict: string;
  suggestedCents: number;
}

/**
 * One turn being performed: the pacing, the streaming, the tool calls, and the cost meter.
 *
 * Kept separate from {@link ScriptedRuntime} so that a turn's state (how much it wrote, what it
 * spent) never leaks into the next.
 */
class Performance {
  private tools = 0;
  private subagents = 0;
  private chars = 0;
  private wrote = false;
  private readonly turn: Turn;
  private readonly ctx: TurnContext;
  private readonly rng: Rng;
  private readonly speed: number;

  constructor(turn: Turn, ctx: TurnContext, rng: Rng, speed: number) {
    this.turn = turn;
    this.ctx = ctx;
    this.rng = rng;
    this.speed = speed;
  }

  /** The turn's compute, 2 to 12 cents: a base, each tool and subagent, and the text written. */
  cost(): number {
    const raw = 2 + this.tools * 0.4 + this.subagents * 1.4 + this.chars / 900;
    return Math.max(2, Math.min(12, Math.round(raw)));
  }

  snap(): WorkspaceSnapshot {
    return this.ctx.snapshot();
  }

  now(): Date {
    return this.ctx.now();
  }

  async pause(lo: number, hi: number): Promise<void> {
    await sleep(this.rng.range(lo, hi) * this.speed, this.ctx.signal);
  }

  state(state: 'thinking' | 'researching' | 'executing' | 'deep_reasoning' | 'spawning'): void {
    this.ctx.emit({ type: 'agent.state', state, paused: false });
  }

  /** Streams a paragraph in chunks of one to three words, separated from what came before. */
  async say(text: string): Promise<void> {
    const body = (this.wrote ? '\n\n' : '') + text;
    this.wrote = true;
    const tokens = body.match(/\s*\S+/g) ?? [body];
    let i = 0;
    while (i < tokens.length) {
      const n = this.rng.int(1, 3);
      const chunk = tokens.slice(i, i + n).join('');
      i += n;
      if (this.ctx.signal.aborted) throw abortError();
      this.ctx.emit({ type: 'message.delta', messageId: this.turn.messageId, text: chunk });
      this.chars += chunk.length;
      await sleep(this.rng.range(14, 38) * this.speed, this.ctx.signal);
    }
  }

  /** Calls a tool after a short beat, as a person reaching for it would. */
  async call(name: string, input: Record<string, unknown> = {}): Promise<ToolResult> {
    await this.pause(180, 520);
    this.tools += 1;
    const r = await this.ctx.call(name, input);
    await this.pause(120, 360);
    return r;
  }

  /** Spawns a specialist; its updates go to the panel and the turn's message. */
  async spawn(name: string, role: SubagentRole, task: string): Promise<Sub> {
    this.subagents += 1;
    const startedAt = this.ctx.now().toISOString();
    let current: Subagent = { id: this.ctx.id('sub'), name, role, task, status: 'spawning', activity: 'Starting', startedAt, costCents: 0 };
    const publish = (patch: Partial<Subagent>): void => {
      current = { ...current, ...patch };
      this.ctx.emit({ type: 'subagent.updated', messageId: this.turn.messageId, subagent: current });
    };
    publish({});
    await this.pause(250, 550);
    publish({ status: 'working', activity: task });
    return {
      activity: async (line) => {
        await this.pause(450, 950);
        publish({ status: 'working', activity: line, costCents: current.costCents + this.rng.int(0, 1) });
      },
      done: async (result) => {
        await this.pause(300, 700);
        publish({ status: 'done', activity: 'Done', result, endedAt: this.ctx.now().toISOString(), costCents: Math.max(1, current.costCents) });
      },
    };
  }
}

/** The scripted mind. */
export class ScriptedRuntime implements AgentRuntime {
  readonly name = 'scripted';
  private readonly speed: number;
  private readonly rng: Rng;

  constructor(opts: ScriptedRuntimeOptions = {}) {
    this.speed = Math.max(0, opts.speed ?? 1);
    this.rng = createRng(opts.seed ?? 7);
  }

  async run(turn: Turn, ctx: TurnContext): Promise<{ costCents: number }> {
    const p = new Performance(turn, ctx, this.rng, this.speed);
    try {
      if (turn.reason === 'schedule' || turn.reason === 'event') {
        await this.cycle(p, turn.reason === 'event' ? 'event' : 'schedule');
      } else if (turn.reason === 'approval') {
        await this.afterApproval(p, turn.prompt);
      } else {
        await this.answer(p, turn.prompt);
      }
    } catch (err) {
      if (ctx.signal.aborted) throw new TurnAbortedError(p.cost());
      throw err;
    }
    return { costCents: p.cost() };
  }

  /** Answers a user's message by intent. */
  private async answer(p: Performance, text: string): Promise<void> {
    p.state('thinking');
    await p.pause(250, 600);
    switch (routeIntent(text)) {
      case 'earnings':
        return this.earnings(p);
      case 'status':
        return this.status(p);
      case 'aggressive':
        return this.adjust(p, 'aggressive');
      case 'safer':
        return this.adjust(p, 'safer');
      case 'withdraw':
        return this.withdraw(p);
      case 'approvals':
        return this.approvals(p);
      case 'policy':
        return this.policy(p);
      case 'discover':
        return this.cycle(p, 'message', text);
      case 'other':
        return this.other(p, text);
    }
  }

  /** "How much did we make": the verified result, with its parts and its sources. */
  private async earnings(p: Performance): Promise<void> {
    await p.call('get_treasury');
    const s = p.snap();
    const t = s.treasury;
    const v = verifiedPnl(s);
    if (v.settlements === 0) {
      await p.say(
        `Nothing verified yet. The treasury is ${usd(t.totalCents)}${t.deployedCents > 0 ? `, with ${usd(t.deployedCents)} deployed and waiting for its first settlements` : ''}. ` +
          `I only count money the paper market or a venue on-chain has confirmed, so you'll see the first numbers in the money log as positions settle.`,
      );
      if (t.deployedCents === 0) await p.say(`Want me to run a discovery cycle and put some of the ${usd(t.availableCents)} available to work?`);
      return;
    }
    const ret = t.contributedCents > 0 ? t.netPnlCents / t.contributedCents : 0;
    await p.say(
      `**${signed(t.netPnlCents)}** so far (${ret >= 0 ? '+' : ''}${(ret * 100).toFixed(1)}% on ${usd(t.contributedCents)}), and the treasury stands at **${usd(t.totalCents)}**. Today: ${signed(t.todayPnlCents)}.`,
    );
    await p.say(
      `That's all verified: ${v.settlements} settlements ${t.mode === 'live' ? 'confirmed on-chain' : 'from the paper market'}, ${usd(v.incomeCents)} of income against ${usd(v.lossCents)} of losses and costs, and ${usd(v.computeCents)} of my own compute.`,
    );
    const ranked = s.strategies
      .filter((x) => (x.trials ?? 0) > 0)
      .map((x) => ({ x, net: x.realizedRevenueCents - x.realizedExpensesCents }))
      .sort((a, b) => b.net - a.net);
    if (ranked.length > 0) {
      const lines = ranked.slice(0, 4).map(({ x, net }) => `- ${x.name}: ${signed(net)} over ${settlements(x.trials ?? 0)}${x.status === 'active' ? '' : ` (${x.status})`}`);
      await p.say(`By strategy:\n${lines.join('\n')}`);
    }
    const claims = s.library.filter((l) => l.tags.includes('unverified')).length;
    if (claims > 0) await p.say(`I also have ${claims} unverified note${claims === 1 ? '' : 's'} in the library; none of that is counted above.`);
    if (t.mode === 'paper') await p.say(`These are paper results: they show whether the strategies work before any real money is involved.`);
  }

  /** "What are you working on": the book, the specialists, what waits for the user, the next wake. */
  private async status(p: Performance): Promise<void> {
    await p.call('get_portfolio');
    const s = p.snap();
    const active = s.strategies.filter((x) => x.status === 'active');
    const researching = s.strategies.filter((x) => ['discovered', 'researching', 'simulating'].includes(x.status));
    const pending = s.decisions.filter((d) => d.status === 'awaiting_approval');
    const moving = s.decisions.filter((d) => d.status === 'executing');
    if (active.length === 0 && researching.length === 0 && moving.length === 0) {
      await p.say(`Nothing running yet: ${usd(s.treasury.availableCents)} is available and ${usd(s.treasury.protectedCents)} protected. I'll start a discovery cycle now.`);
      return this.cycle(p, 'message');
    }
    if (active.length > 0) {
      const lines = active.map(
        (x) => `- **${x.name}**: ${usd(x.allocatedCents)} deployed, ${x.trials ? `${signed(x.realizedRevenueCents - x.realizedExpensesCents)} realized over ${settlements(x.trials)}` : 'no settlements yet'}`,
      );
      await p.say(`Running ${active.length} strateg${active.length === 1 ? 'y' : 'ies'} with ${usd(s.treasury.deployedCents)} deployed:\n${lines.join('\n')}`);
    }
    if (moving.length > 0) {
      await p.say(`On its way on-chain: ${moving.map((d) => `“${d.title}”`).join(', ')}. It shows in the money log once the chain confirms it.`);
    }
    if (researching.length > 0) await p.say(`In research: ${researching.map((x) => x.name).join(', ')}.`);
    const recent = s.subagents.slice(-3).reverse();
    if (recent.length > 0) {
      const brief = (x: string): string => (x.length > 90 ? `${x.slice(0, 89)}…` : x);
      await p.say(`Recent specialists: ${recent.map((a) => `${a.name} (${a.status === 'done' ? brief(a.result ?? 'done') : a.status})`).join('; ')}.`);
    }
    if (pending.length > 0) {
      await p.say(`Waiting on you: ${pending.map((d) => `“${d.title}”`).join(', ')}. Approve or reject in Decisions; nothing moves until you do.`);
    }
    const nowIso = p.now().toISOString();
    const next = s.decisions
      .filter((d) => d.kind === 'research' && d.status === 'approved' && (d.scheduledFor ?? '') > nowIso)
      .map((d) => d.scheduledFor ?? '')
      .sort()[0];
    if (next) await p.say(`Next scheduled cycle: ${next.slice(0, 10)} ${next.slice(11, 16)} UTC.`);
  }

  /** "Be more aggressive" or "be safer": a policy change the user approves, never one the agent makes. */
  private async adjust(p: Performance, direction: 'aggressive' | 'safer'): Promise<void> {
    await p.call('get_policy');
    const pol = p.snap().policy;
    p.state('deep_reasoning');
    await p.pause(400, 900);
    const round = (x: number): number => Math.round(x * 100) / 100;
    const aggressive = direction === 'aggressive';
    const maxStrategyFraction = round(aggressive ? Math.min(0.35, pol.maxStrategyFraction + 0.05) : Math.max(0.05, pol.maxStrategyFraction - 0.05));
    const protectedFraction = round(aggressive ? Math.max(0.25, pol.protectedFraction - 0.05) : Math.min(0.8, pol.protectedFraction + 0.1));
    const autoApproveLimitCents = aggressive ? Math.min(15_000, pol.autoApproveLimitCents + 2_500) : Math.max(1_000, pol.autoApproveLimitCents - 2_500);
    const dailyLossLimitCents = aggressive ? pol.dailyLossLimitCents : Math.max(1_000, Math.round(pol.dailyLossLimitCents * 0.6));
    const patch = { maxStrategyFraction, protectedFraction, autoApproveLimitCents, dailyLossLimitCents };
    const changes = [
      `concentration ${pct(pol.maxStrategyFraction)} → ${pct(maxStrategyFraction)}`,
      `protected reserve ${pct(pol.protectedFraction)} → ${pct(protectedFraction)}`,
      `auto-approve ${usd(pol.autoApproveLimitCents)} → ${usd(autoApproveLimitCents)}`,
      ...(aggressive ? [] : [`daily loss limit ${usd(pol.dailyLossLimitCents)} → ${usd(dailyLossLimitCents)}`]),
    ];
    if (direction === 'aggressive') {
      await p.say(
        `I can't loosen your limits myself, and I wouldn't go far: the edge in these strategies is real but small, so bigger positions mostly mean bigger swings. A measured step: ${changes.join(', ')}.`,
      );
      await p.say(`That lets each strategy hold more and frees more of the treasury, while the daily loss limit (${usd(pol.dailyLossLimitCents)}) still stops a bad day.`);
    } else {
      await p.say(`Good call to ask. Here's a tighter setup: ${changes.join(', ')}. Smaller positions, more cash protected, and you approve more of my moves.`);
    }
    p.state('executing');
    await p.call('request_approval', {
      kind: 'rebalance',
      title: direction === 'aggressive' ? 'Loosen risk limits one step' : 'Tighten risk limits',
      rationale: `Proposed policy: ${changes.join('; ')}. Applies only if you approve.`,
      confidence: 0.75,
      policyPatch: patch,
    });
    await p.say(`It's in Decisions now. Approve it and the new limits apply to my next proposal; reject it and nothing changes.`);
  }

  /** "Withdraw": money leaves only through billing, by the user's hand. */
  private async withdraw(p: Performance): Promise<void> {
    await p.call('get_treasury');
    const t = p.snap().treasury;
    if (t.mode === 'paper') {
      await p.say(
        `There's nothing to withdraw yet: this treasury is paper capital, simulated money that proves the strategies first. Of the ${usd(t.totalCents)}, ${signed(t.netPnlCents)} is verified paper result.`,
      );
      await p.say(
        `Once you fund me with a real deposit (USDC, ETH, BTC, and more, all settled to digital dollars in my own account on Base), the treasury goes live, and you can withdraw USDC to your own address from your wallet. You start withdrawals, not me: I can't send money out of the treasury.`,
      );
      return;
    }
    const outside = t.totalCents - t.deployedCents - (t.heldCents ?? 0);
    await p.say(
      `You can withdraw up to ${usd(Math.max(0, outside))} as USDC to your own address from your wallet; I can't send money out myself. ${usd(t.deployedCents)} is in venues: if you want more out, tell me which positions to sell and I'll propose it.`,
    );
  }

  /** "What's waiting for me": the decisions that need the user. */
  private async approvals(p: Performance): Promise<void> {
    const pending = p.snap().decisions.filter((d) => d.status === 'awaiting_approval');
    if (pending.length === 0) {
      await p.say(`Nothing is waiting for you. Everything I've executed was within your ${usd(p.snap().policy.autoApproveLimitCents)} auto-approve limit and passed every risk check.`);
      return;
    }
    const lines = pending.map((d) => `- **${d.title}**${d.amountCents ? ` (${usd(d.amountCents)})` : ''}: ${d.rationale}`);
    await p.say(`${pending.length} decision${pending.length === 1 ? '' : 's'} need${pending.length === 1 ? 's' : ''} you:\n${lines.join('\n')}`);
    await p.say(`Each shows the risk engine's checks in Decisions. Approving re-runs them against the treasury as it is then.`);
  }

  /** "What are my limits". */
  private async policy(p: Performance): Promise<void> {
    const r = await p.call('get_policy');
    await p.say(`Your limits, which the risk engine enforces on everything I propose:\n${r.text.split('\n').map((l) => `- ${l}`).join('\n')}`);
    await p.say(`Ask me to be "safer" or "more aggressive" and I'll propose a change for you to approve.`);
  }

  /** Anything else: a short, useful answer and an offer. */
  private async other(p: Performance, text: string): Promise<void> {
    const s = p.snap();
    const t = s.treasury;
    const greeting = /^\s*(hi|hello|hey|yo|good (morning|afternoon|evening))\b/i.test(text);
    const active = s.strategies.filter((x) => x.status === 'active').length;
    await p.say(
      `${greeting ? 'Hi! ' : ''}Here's where things stand: ${usd(t.totalCents)} in the treasury (${signed(t.netPnlCents)} verified), ${active} active strateg${active === 1 ? 'y' : 'ies'}, ${usd(t.availableCents)} available to deploy.`,
    );
    await p.say(
      `I can run a discovery cycle right now: research opportunities, size them against your policy, and execute the small ones. Say "find opportunities", or name a theme like "digital-dollar savings", "Ether", "Notion templates", or "freelance work".`,
    );
  }

  /** After the user approves a decision: confirm what moved. */
  private async afterApproval(p: Performance, prompt: string): Promise<void> {
    const s = p.snap();
    const id = /\bdec_[A-Za-z0-9]+/.exec(prompt)?.[0];
    const d: Decision | undefined = s.decisions.find((x) => x.id === id) ?? s.decisions.find((x) => x.status === 'executed');
    if (!d) {
      await p.say(`Thanks for the approval. I'll pick it up on my next cycle.`);
      return;
    }
    const st = d.strategyId ? s.strategies.find((x) => x.id === d.strategyId) : undefined;
    if (d.policyPatch) {
      await p.say(`Thanks. Your new limits are in force; I'll size my next proposals against them.`);
      return;
    }
    const where = st && s.treasury.mode === 'live' ? `its venue marks it on every check` : 'the paper market starts settling it on the next ticks';
    await p.say(
      `Thanks, done: **${d.title}**.${st ? ` ${usd(st.allocatedCents)} is now deployed in ${st.name}; ${where}.` : ''}${d.maxLossCents ? ` The worst case stays bounded at ${usd(d.maxLossCents)}.` : ''}`,
    );
    const o = st ? opportunityByName(st.name) : undefined;
    if (o?.maker && d.status === 'executed') {
      p.state('executing');
      const sub = await p.spawn(o.maker.name, o.maker.role, `Set up ${o.name}`);
      for (const step of o.maker.steps) await sub.activity(step);
      await sub.done(`${o.name} is live in paper mode`);
    }
    await p.call('schedule_task', { title: `Check first settlements of ${st?.name ?? d.title}`, inMinutes: 120, rationale: 'Confirm the position behaves as modeled.' });
  }

  /**
   * The autonomous cycle: wake, load context, reconcile, research, evaluate, propose, validate,
   * execute, and schedule the next wake.
   *
   * @param why `schedule`/`event` for a wake-up, `message` for a cycle the user asked for.
   * @param focus The user's words, to prefer matching opportunities.
   */
  private async cycle(p: Performance, why: 'schedule' | 'event' | 'message', focus?: string): Promise<void> {
    p.state('thinking');
    if (why === 'message') {
      await p.say(focus && routeIntent(focus) === 'discover' && OPPORTUNITIES.some((o) => matchScore(o, focus) > 0)
        ? `On it. I'll focus the search on what you asked for and size anything I find against your limits.`
        : `On it. Running a discovery cycle: research, sizing, and the risk checks.`);
    } else {
      await p.say(why === 'event' ? `**Woken by an event.** Loading context.` : `**Scheduled cycle.** Waking up and loading context.`);
    }
    await p.call('get_treasury');
    await p.call('get_portfolio', { status: 'active' });
    await p.call('get_policy');

    let s = p.snap();
    const t = s.treasury;
    const active = s.strategies.filter((x) => x.status === 'active');
    await p.say(
      `Treasury ${usd(t.totalCents)} (${signed(t.netPnlCents)} verified, ${signed(t.todayPnlCents)} today). ${
        active.length ? `${active.length} active strateg${active.length === 1 ? 'y holds' : 'ies hold'} ${usd(t.deployedCents)}` : 'Nothing deployed yet'
      }; ${usd(t.availableCents)} available, ${usd(t.protectedCents)} protected.`,
    );

    // Reconcile: the best and the worst of the book, and a retirement where a strategy is failing.
    const settled = active.filter((x) => (x.trials ?? 0) > 0).map((x) => ({ x, net: x.realizedRevenueCents - x.realizedExpensesCents }));
    if (settled.length > 0) {
      settled.sort((a, b) => b.net - a.net);
      const best = settled[0];
      const worst = settled[settled.length - 1];
      await p.say(
        best.net > 0
          ? `Reconciling: best is ${best.x.name} at ${signed(best.net)}${settled.length > 1 && worst.net < best.net ? `; weakest is ${worst.x.name} at ${signed(worst.net)}` : ''}.`
          : `Reconciling: early days, nothing is ahead yet (${settled.map((e) => `${e.x.name} ${signed(e.net)}`).join(', ')}).`,
      );
      if (worst.net < 0 && -worst.net >= worst.x.maxLossCents * 0.6 && (worst.x.trials ?? 0) >= 4) {
        await p.say(`${worst.x.name} has used most of its loss budget. I'd rather retire it than wait for the stop.`);
        await p.call('request_approval', {
          kind: 'retire',
          title: `Retire ${worst.x.name}`,
          rationale: `${signed(worst.net)} after ${worst.x.trials ?? 0} settlements against a ${usd(worst.x.maxLossCents)} worst case; releasing ${usd(worst.x.allocatedCents)} back to available cash.`,
          strategyId: worst.x.id,
          confidence: 0.7,
        });
      }
    }
    const pending = s.decisions.filter((d) => d.status === 'awaiting_approval');
    if (pending.length > 0) await p.say(`Still waiting on your approval: ${pending.map((d) => `“${d.title}”`).join(', ')}.`);

    const plan = planOf(s);
    if (s.treasury.mode === 'live' && !plan.live) {
      const line = paperOnlyDetail(plan);
      if (!s.messages.some((m) => m.role === 'agent' && m.text.includes(line))) {
        await p.say(`${line}. Your ${usd(t.totalCents)} waits in cash, untouched, until you do; you can pay for a plan from the balance.`);
      } else {
        await p.say(`Your money stays in cash: the ${plan.name} plan runs paper money only, so I'm not proposing anything.`);
      }
      return this.sleepUntilNext(p);
    }

    s = p.snap();
    const cap = Math.floor(s.treasury.totalCents * s.policy.maxStrategyFraction);
    const room = Math.min(cap, s.treasury.availableCents);
    const dailyLeft = s.policy.dailyLossLimitCents + Math.min(0, s.treasury.todayPnlCents);
    const waiting = s.decisions.filter((d) => d.status === 'awaiting_approval' && d.kind === 'allocate').length;
    if (dailyLeft < 500) {
      await p.say(`Today's losses are close to your daily limit, so I'm not opening or researching anything new until tomorrow.`);
      return this.sleepUntilNext(p);
    }
    const hold =
      waiting >= 2
        ? `With ${waiting} allocations waiting on you, I won't stack more on top.`
        : room < 1_000
          ? `Only ${usd(s.treasury.availableCents)} is free beyond the protected reserve, so nothing new fits right now.`
          : active.length >= 6
            ? `The book is full at ${active.length} strategies; I'd rather compound what works than spread thinner.`
            : undefined;
    if (hold) await p.say(`${hold} I'll still research, so the next good idea is ready when there's room.`);

    // Idle cash earns its keep first: with no savings position, the scan looks for one.
    const saving = s.strategies.some((x) => x.venue && venueById(x.venue)?.kind === 'yield' && ['active', 'awaiting_approval'].includes(x.status));
    const savingsOpen = venueById('usdc-yield')?.status === 'live' && !s.policy.blockedCategories.includes('yield');
    let scan = focus;
    if (!scan && !hold && !saving && savingsOpen && s.treasury.availableCents >= 10_000) {
      scan = 'idle cash savings';
      await p.say(`${usd(s.treasury.availableCents)} is sitting idle. Before anything riskier, I'll see about parking part of it in digital-dollar savings.`);
    }

    // Research: a scout and a risk officer in parallel.
    p.state('researching');
    await p.say(`Researching new opportunities.`);
    const found = await p.call('discover_opportunities', { focus: scan?.slice(0, 120), count: 3 });
    const candidates = candidatesOf(found.data);
    if (candidates.length === 0) {
      await p.say(`The board has nothing new your policy allows. I'll check again next cycle.`);
      return this.sleepUntilNext(p);
    }
    p.state('spawning');
    const lead = candidates[0];
    const scout = await p.spawn('Market Scout', 'researcher', `Scan ${lead.source} and ${candidates.length - 1} more sources`);
    const risk = await p.spawn('Risk Officer', 'risk', 'Check room under your limits');
    await Promise.all([
      (async () => {
        for (const line of lead.scouting) await scout.activity(line);
        await p.call('save_to_library', {
          kind: 'screenshot',
          title: lead.evidence.title,
          caption: `${lead.source}: ${lead.evidence.lines[0] ?? lead.hypothesis}`,
          tags: [String(lead.category), 'research', lead.key],
          art: { variant: lead.evidence.variant, host: lead.evidence.host, figure: lead.evidence.figure, lines: lead.evidence.lines },
        });
        await scout.done(`Best lead: ${lead.name}. ${lead.hypothesis}`);
      })(),
      (async () => {
        await risk.activity(`Policy: ${pct(s.policy.protectedFraction)} protected, ${pct(s.policy.maxStrategyFraction)} cap, auto-approve ≤ ${usd(s.policy.autoApproveLimitCents)}`);
        await risk.activity(`Concentration across ${active.length} active strateg${active.length === 1 ? 'y' : 'ies'}: largest ${usd(Math.max(0, ...active.map((x) => x.allocatedCents)))}`);
        await risk.activity(`Today ${signed(s.treasury.todayPnlCents)} against a ${usd(s.policy.dailyLossLimitCents)} daily limit`);
        await risk.done(`Room for up to ${usd(room)} in one position; worst case must stay under ${usd(dailyLeft)} today`);
      })(),
    ]);

    // Evaluate: the analyst registers and scores the top two.
    p.state('deep_reasoning');
    const analyst = await p.spawn('Pricing Analyst', 'analyst', `Score ${candidates.slice(0, 2).map((c) => c.name).join(' and ')}`);
    const scored: Evaluated[] = [];
    for (const o of candidates.slice(0, 2)) {
      await analyst.activity(`Modeling ${o.name}: p ${pct(o.probabilityOfSuccess)}, ${usd(o.expectedReturnCents)} up, ${usd(o.maxLossCents)} worst case`);
      const reg = await p.call('register_opportunity', {
        name: o.name,
        ...(o.venue ? { venue: o.venue } : {}),
        category: String(o.category),
        hypothesis: o.hypothesis,
        expectedReturnCents: o.expectedReturnCents,
        maxLossCents: o.maxLossCents,
        probabilityOfSuccess: o.probabilityOfSuccess,
      });
      const id = idOf(reg.data, 'strategy');
      if (!id) continue;
      const ev = await p.call('evaluate_opportunity', { strategyId: id });
      const strategy = p.snap().strategies.find((x) => x.id === id);
      if (!strategy) continue;
      scored.push({ o, strategy, edgeCents: numOf(ev.data, 'edgeCents'), verdict: strOf(ev.data, 'verdict'), suggestedCents: numOf(ev.data, 'suggestedCents') });
    }
    scored.sort((a, b) => b.edgeCents / Math.max(1, b.o.maxLossCents) - a.edgeCents / Math.max(1, a.o.maxLossCents));
    await analyst.done(
      scored.length ? scored.map((e) => `${e.o.name}: ${signed(e.edgeCents)}/cycle (${e.verdict})`).join('; ') : 'Nothing scored',
    );
    const reasons = scored.map(
      (e) =>
        `- **${e.o.name}**: ${pct(e.o.probabilityOfSuccess)} × ${usd(e.o.expectedReturnCents)} − ${pct(1 - e.o.probabilityOfSuccess)} × ${usd(e.o.maxLossCents)} = ${signed(e.edgeCents)} per cycle, ${e.verdict}`,
    );
    if (reasons.length) await p.say(`Ranking by edge per dollar at risk:\n${reasons.join('\n')}`);
    const go = scored.filter((e) => e.verdict === 'positive');
    for (const e of scored.filter((x) => x.verdict !== 'positive')) {
      await p.say(`Passing on ${e.o.name}: the edge is ${e.verdict === 'thin' ? 'too thin for the risk' : 'negative'}.`);
    }
    if (go.length === 0) {
      await p.say(`Nothing cleared the bar this time, so I'm keeping the cash. Not every cycle should end in a trade.`);
      return this.sleepUntilNext(p);
    }

    // Propose, let the risk engine validate, execute; or, with the book on hold, compound or queue.
    p.state('executing');
    if (hold) {
      const compounded = waiting < 2 && room >= 1_000 && (await this.compound(p));
      if (!compounded) await p.say(`Queued ${go.map((e) => e.o.name).join(' and ')} for when capital frees up.`);
    } else {
      const parking = scan !== focus;
      const picks = go.slice(0, parking || this.rng.chance(0.35) ? 2 : 1);
      for (const e of picks) await this.place(p, e);
    }

    if (this.rng.chance(0.4) && p.snap().equity.length > 2) {
      const s2 = p.snap();
      const first = s2.equity[0].totalCents;
      const last = s2.equity[s2.equity.length - 1].totalCents;
      await p.call('save_to_library', {
        kind: 'chart',
        title: 'Treasury, verified',
        caption: `Net worth over ${s2.equity.length} points: ${signed(last - first)} since the start.`,
        tags: ['treasury', 'report'],
        art: { figure: signed(last - first), points: s2.equity.slice(-60).map((x) => x.totalCents) },
      });
    }
    await this.sleepUntilNext(p);
  }

  /**
   * Proposes one allocation and narrates the risk engine's verdict.
   *
   * Sometimes the first ask is the scout's full-size number, which the risk engine blocks; the
   * script then resizes to the board's stake, which is how the safety shows in a transcript.
   */
  private async place(p: Performance, e: Evaluated): Promise<void> {
    const s = p.snap();
    const cap = Math.floor(s.treasury.totalCents * s.policy.maxStrategyFraction);
    const room = Math.min(cap - e.strategy.allocatedCents, s.treasury.availableCents);
    let amount = Math.min(e.o.stakeCents, room);
    amount = Math.floor(amount / 100) * 100;
    if (amount < 500) {
      await p.say(`${e.o.name} would need ${usd(e.o.stakeCents)}, more than the ${usd(Math.max(0, room))} of room left, so it waits for capital.`);
      return;
    }
    const scalable = ['markets', 'commerce', 'prediction', 'yield'].includes(String(e.o.category));
    if (scalable && this.rng.chance(0.3)) {
      const big = Math.ceil((cap * this.rng.range(1.2, 1.6)) / 100) * 100;
      const bigLoss = Math.round((e.o.maxLossCents * big) / Math.max(1, e.o.stakeCents));
      await p.say(`The scout sized ${e.o.name} at ${usd(big)} to make the most of it. Sending that to the risk engine as is.`);
      const r = await p.call('propose_allocation', {
        strategyId: e.strategy.id,
        amountCents: big,
        maxLossCents: bigLoss,
        rationale: `Full-size entry on ${e.o.name}: ${e.o.hypothesis}`,
        confidence: e.o.probabilityOfSuccess,
      });
      const d = this.decisionFrom(p, r);
      const failed = d?.checks.filter((c) => !c.passed) ?? [];
      if (d?.status === 'blocked') {
        await p.say(`Blocked, as it should be: ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}. Resizing to ${usd(amount)}.`);
      } else if (d) {
        await p.say(`That passed every check but waits for you. I'll also offer the smaller size.`);
      }
    }
    const r = await p.call('propose_allocation', {
      strategyId: e.strategy.id,
      amountCents: amount,
      maxLossCents: Math.min(e.o.maxLossCents, amount),
      rationale: `${e.o.hypothesis} Edge ${signed(e.edgeCents)} per cycle; worst case bounded by ${e.o.stop}.`,
      confidence: e.o.probabilityOfSuccess,
    });
    const d = this.decisionFrom(p, r);
    if (!d) return;
    const venue = e.o.venue ? venueById(e.o.venue) : undefined;
    if (d.status === 'executing') {
      await p.say(
        `**On its way:** ${usd(amount)} into ${venue?.name ?? e.o.name}${d.autopilot ? ' in YOLO mode, without asking,' : ''} after all ${d.checks.length} risk checks passed. It counts once the chain confirms the fill. Worst case ${usd(Math.min(e.o.maxLossCents, amount))}: ${e.o.stop}.`,
      );
      return;
    }
    if (d.status === 'executed') {
      await p.say(
        d.autopilot
          ? `**Executed in YOLO mode:** ${usd(amount)} into ${e.o.name}, without asking, after all ${d.checks.length} risk checks passed, the stop loss among them. Worst case ${usd(Math.min(e.o.maxLossCents, amount))}: ${e.o.stop}.`
          : `**Executed:** ${usd(amount)} into ${e.o.name}, auto-approved under your ${usd(s.policy.autoApproveLimitCents)} limit after all ${d.checks.length} risk checks passed. Worst case ${usd(Math.min(e.o.maxLossCents, amount))}: ${e.o.stop}.`,
      );
      if (e.o.maker) {
        const sub = await p.spawn(e.o.maker.name, e.o.maker.role, `Set up ${e.o.name}`);
        for (const step of e.o.maker.steps) await sub.activity(step);
        await sub.done(`${e.o.name} is live in paper mode`);
      }
    } else if (d.status === 'awaiting_approval') {
      await p.say(
        s.treasury.mode === 'live'
          ? `**Needs your approval:** ${usd(amount)} of real money into ${venue?.name ?? e.o.name}. Every risk check passed; it's in Decisions with the details, and nothing moves until you say yes.`
          : `**Needs your approval:** ${usd(amount)} into ${e.o.name} is above your ${usd(s.policy.autoApproveLimitCents)} auto-approve limit. Every risk check passed; it's in Decisions with the details.`,
      );
    } else {
      const failed = d.checks.filter((c) => !c.passed);
      await p.say(`**Blocked:** ${e.o.name} failed ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}. Nothing moved.`);
    }
  }

  /**
   * Adds to the best performer of a full book, when it has proven itself and has room under the
   * concentration cap: compounding what works rather than opening something new.
   *
   * @returns Whether it proposed anything.
   */
  private async compound(p: Performance): Promise<boolean> {
    const s = p.snap();
    const cap = Math.floor(s.treasury.totalCents * s.policy.maxStrategyFraction);
    const best = s.strategies
      .filter((x) => x.status === 'active' && (x.trials ?? 0) >= 2 && x.realizedRevenueCents > x.realizedExpensesCents)
      .map((x) => ({ x, yieldPerDollar: (x.realizedRevenueCents - x.realizedExpensesCents) / Math.max(1, x.allocatedCents) }))
      .sort((a, b) => b.yieldPerDollar - a.yieldPerDollar)[0];
    if (!best) return false;
    const room = Math.min(cap - best.x.allocatedCents, s.treasury.availableCents);
    const amount = Math.floor(Math.min(room, this.rng.int(15, 45) * 100) / 500) * 500;
    if (amount < 500) return false;
    const net = best.x.realizedRevenueCents - best.x.realizedExpensesCents;
    await p.say(`Compounding instead: ${best.x.name} has returned ${signed(net)} on ${usd(best.x.allocatedCents)} over ${settlements(best.x.trials ?? 0)}, the best per dollar in the book.`);
    const r = await p.call('propose_allocation', {
      strategyId: best.x.id,
      amountCents: amount,
      title: `Compound: add ${usd(amount)} to ${best.x.name}`,
      rationale: `Best realized return per dollar in the book (${signed(net)} on ${usd(best.x.allocatedCents)}). Adding stays under the ${pct(s.policy.maxStrategyFraction)} concentration cap.`,
      maxLossCents: Math.min(amount, Math.round((best.x.maxLossCents * amount) / Math.max(1, best.x.baseCents ?? best.x.allocatedCents))),
      expectedReturnCents: Math.round((best.x.expectedReturnCents * amount) / Math.max(1, best.x.baseCents ?? best.x.allocatedCents)),
      confidence: best.x.probabilityOfSuccess,
    });
    const d = this.decisionFrom(p, r);
    if (d?.status === 'executing') await p.say(`**On its way:** ${usd(amount)} more into ${best.x.name}; it counts once the chain confirms it.`);
    else if (d?.status === 'executed') await p.say(`**Executed:** ${usd(amount)} more into ${best.x.name}, within your auto-approve limit.`);
    else if (d?.status === 'awaiting_approval') await p.say(`**Needs your approval:** adding ${usd(amount)} to ${best.x.name}.`);
    else if (d) await p.say(`**Blocked:** ${d.checks.filter((c) => !c.passed).map((c) => c.name).join(', ')}. Nothing moved.`);
    return true;
  }

  private decisionFrom(p: Performance, r: ToolResult): Decision | undefined {
    const id = idOf(r.data, 'decision');
    return id ? p.snap().decisions.find((d) => d.id === id) : undefined;
  }

  /** Schedules the next wake by plan and says when. */
  private async sleepUntilNext(p: Performance): Promise<void> {
    const plan = p.snap().subscription.planId;
    const minutes = plan === 'max' ? 30 : plan === 'pro' ? 60 : 1440;
    const r = await p.call('schedule_task', {
      title: 'Next cycle: reconcile settlements and look for new opportunities',
      inMinutes: minutes,
      rationale: `${plan === 'free' ? 'Daily' : plan === 'pro' ? 'Hourly' : 'Frequent'} wake-ups on the ${plan} plan.`,
    });
    const at = strOf(r.data, 'scheduledFor');
    const when = at ? ` until ${minutes >= 720 ? 'tomorrow, ' : ''}${at.slice(11, 16)} UTC` : '';
    await p.say(`Sleeping${when}. Verified results land in the money log as positions settle.`);
  }
}
