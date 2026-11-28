/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The principal agent on the Claude Agent SDK: one `query()` per turn, resumed on the user's session.
 *
 * The SDK runs Claude Code's agent loop in a child process it starts (`claude`, from its platform
 * package). This module is everything between that loop and the engine. What the loop is given:
 *
 * - **AWA's tools, in process.** Core's {@link TOOLS} are served as an SDK MCP server named `awa`
 *   (`createSdkMcpServer`, one `tool(name, description, input.shape, handler)` each). A handler only
 *   calls `ctx.call`, so the engine validates the input, writes the tool row, and runs the tool;
 *   anything that would move capital becomes a decision the risk engine evaluates. The SDK's
 *   `tool_use` id reaches the engine as the row's id, matched from the `PreToolUse` hook that the
 *   SDK runs before each call (by tool and input), so the row the interface shows and the call the
 *   transcript records are one.
 * - **Four built-ins and nothing else.** `tools` is `Agent` (subagents), `WebSearch`, `WebFetch`,
 *   and `Read`. There is no shell, no file writing or editing: `Bash`, `Write`, `Edit`, and
 *   `NotebookEdit` are also disallowed by name, settings from disk are not loaded
 *   (`settingSources: []`), and MCP servers come only from here (`strictMcpConfig`). The
 *   `PreToolUse` hook refuses a `Read` outside the agent folder (the path made canonical first) and a
 *   `WebFetch` of an address that is not a public web address, since the fetch runs on this machine
 *   (a metadata service or a private neighbor must not be reachable by a page that names it). No
 *   tool is pre-allowed by name: every call reaches the permission callback, which allows these
 *   four and AWA's tools and denies anything else.
 * - **The specialists** of `agent/specialists/*.md` as the SDK's `agents`, each with only the tools
 *   its file names (see `specialists.ts`).
 * - **A clean child environment.** The SDK replaces the child's environment with `env` when given
 *   one, so the child gets the Anthropic key, `PATH`, a private `HOME` and config directory, the
 *   switches that keep it from loading memory or making traffic other than the model's, and the
 *   few network variables `AWA_AGENT_PASS_ENV` names. The Supabase and Stripe secrets of this
 *   process never reach it. (Moody, the sister project, needed a launcher script for the same end
 *   because its SDK merges environments; this one does not.)
 * - **The user's words verbatim** (`verbatimPrompts`), after a short briefing of the workspace, so
 *   nothing they type is expanded into a file or a command of the child.
 * - **A budget.** Each turn may spend at most `AWA_TURN_BUDGET_CENTS` and never more than the
 *   month's compute budget has left (`maxBudgetUsd`); with nothing left the turn does not start.
 *
 * What comes back is mapped to events by {@link TurnMapper}. The session id of each turn is kept in
 * the store and resumed on the next, so the agent remembers the conversation across turns,
 * restarts, and (with Supabase, whose store mirrors transcripts) instances. A resumed session's
 * result reports the session's cumulative cost, so a turn's cost is the difference from the total
 * kept with the session id; it is rounded up to whole cents, so the budget is never under-counted.
 * A session that cannot be resumed (its transcript is gone) is dropped and the turn retried once on
 * a new one.
 * @module
 */
import { mkdir, realpath } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {
  createSdkMcpServer,
  query,
  tool,
  type CanUseTool,
  type HookCallback,
  type Options,
  type SyncHookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import { TurnAbortedError, formatUsd, type AgentRuntime, type ToolDef, type Turn, type TurnContext, type WorkspaceSnapshot } from '@awa/core';
import type { Config } from '../config.ts';
import { messageOf } from '../errors.ts';
import type { AgentSession, ControlStore } from '../stores/types.ts';
import { AWA_TOOL_PREFIX, TurnMapper, clip } from './mapping.ts';
import { roleOf, type AgentDefinitions } from './specialists.ts';

/** The name AWA's tools are served under; the SDK names each `mcp__awa__<tool>`. */
const SERVER = 'awa';

/** The built-ins the principal has. */
const BUILT_INS = ['Agent', 'WebSearch', 'WebFetch', 'Read'] as const;

/** Refused by name as well as left out of `tools`, so no setting or alias can bring one back. */
const DISALLOWED = ['Bash', 'Write', 'Edit', 'NotebookEdit', 'Agent(fork)'];

/** The `query()` function, as a seam a test replaces. */
export type QueryFn = (params: { prompt: string; options: Options }) => AsyncIterable<unknown>;

/** What the runtime logs. */
export interface RuntimeLog {
  info(msg: string): void;
  warn(msg: string): void;
  debug(msg: string): void;
}

/** How a {@link ClaudeAgentRuntime} is built. */
export interface ClaudeRuntimeOptions {
  agent: Config['agent'];
  anthropic: NonNullable<Config['anthropic']>;
  store: ControlStore;
  definitions: AgentDefinitions;
  tools: readonly ToolDef[];
  log: RuntimeLog;
  /** The environment of this process, from which `PATH` and the passed variables are read. */
  env?: Readonly<Record<string, string | undefined>>;
  query?: QueryFn;
}

/**
 * What a turn cost in cents, from the SDK's cumulative session cost less what the session had cost
 * before this turn.
 *
 * A turn stopped by a pause before the SDK reported its result has no measured cost, and is
 * charged nothing rather than a guess.
 *
 * @param outcome The SDK's result for the turn, if it gave one.
 * @param prior The session the turn resumed, whose earlier cost is not this turn's.
 */
function spentCents(outcome: { totalCostUsd: number; sessionId: string } | undefined, prior: AgentSession | null): number {
  if (!outcome) return 0;
  const before = prior !== null && outcome.sessionId === prior.sessionId ? prior.costUsd : 0;
  return Math.ceil(Math.max(0, outcome.totalCostUsd - before) * 100 - 1e-9);
}

/** One attempt at a turn: what the mapper saw, and whether to try again on a new session. */
interface Attempt {
  mapper: TurnMapper;
  retryFresh: boolean;
}

/** The agent on the Claude Agent SDK. */
export class ClaudeAgentRuntime implements AgentRuntime {
  readonly name = 'claude-agent-sdk';
  private readonly query: QueryFn;
  private readonly awaNames: string[];
  private prepared: Promise<void> | undefined;

  constructor(private readonly opts: ClaudeRuntimeOptions) {
    this.query = opts.query ?? ((params) => query(params));
    this.awaNames = opts.tools.map((t) => `${AWA_TOOL_PREFIX}${t.name}`);
  }

  async run(turn: Turn, ctx: TurnContext): Promise<{ costCents: number }> {
    const snapshot = ctx.snapshot();
    const leftCents = computeLeftCents(snapshot);
    if (leftCents <= 0) {
      ctx.emit({ type: 'error', message: "This month's compute budget is used up, so the agent did not run." });
      ctx.emit({
        type: 'message.delta',
        messageId: turn.messageId,
        text: `I can't think this turn: this month's compute budget (${formatUsd(computeBudgetCents(snapshot))}) is used up. Raise it in your policy or plan, and I'll pick up from here.`,
      });
      return { costCents: 0 };
    }
    await (this.prepared ??= this.prepare());
    const budgetUsd = Math.min(this.opts.agent.turnBudgetCents, leftCents) / 100;

    const prior = await this.opts.store.getAgentSession(turn.userId);
    let attempt = await this.attempt(turn, ctx, prior, budgetUsd);
    if (attempt.retryFresh) {
      this.opts.log.info(`agent: session of run ${turn.runId} could not be resumed; starting a new one`);
      await this.opts.store.setAgentSession(turn.userId, null);
      attempt = await this.attempt(turn, ctx, null, budgetUsd);
    }
    attempt.mapper.finish();

    const outcome = attempt.mapper.outcome;
    if (!outcome) return { costCents: 0 };
    const costCents = spentCents(outcome, attempt.retryFresh ? null : prior);
    await this.opts.store.setAgentSession(turn.userId, { sessionId: outcome.sessionId, costUsd: outcome.totalCostUsd });
    if (outcome.isError) this.opts.log.warn(`agent: run ${turn.runId} ended as ${outcome.subtype}: ${clip(outcome.errors.join('; '), 300)}`);
    return { costCents };
  }

  /** Runs the SDK once for a turn. */
  private async attempt(turn: Turn, ctx: TurnContext, session: AgentSession | null, budgetUsd: number): Promise<Attempt> {
    const mapper = new TurnMapper(ctx, turn.messageId, roleOf);
    const ids = new CallIds();
    const abort = new AbortController();
    const onAbort = (): void => abort.abort();
    if (ctx.signal.aborted) abort.abort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
    const options = this.options(turn, ctx, ids, abort, session, budgetUsd);
    try {
      for await (const message of this.query({ prompt: briefing(turn, ctx.snapshot(), ctx.now()), options })) {
        mapper.consume(message);
      }
    } catch (error) {
      if (ctx.signal.aborted) throw new TurnAbortedError(spentCents(mapper.outcome, session), messageOf(error));
      if (session && !mapper.progressed && mentionsSession(messageOf(error))) return { mapper, retryFresh: true };
      // The SDK throws once more after yielding an error result; the result already said what happened.
      if (!mapper.outcome) throw error;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
    const outcome = mapper.outcome;
    const retryFresh =
      session !== null && !mapper.progressed && outcome !== undefined && outcome.isError && mentionsSession(outcome.errors.join(' '));
    return { mapper, retryFresh };
  }

  /** The SDK's options for one attempt. */
  private options(
    turn: Turn,
    ctx: TurnContext,
    ids: CallIds,
    abort: AbortController,
    session: AgentSession | null,
    budgetUsd: number,
  ): Options {
    const { agent, definitions } = this.opts;
    const server = createSdkMcpServer({
      name: SERVER,
      version: '0.1.0',
      alwaysLoad: true,
      tools: this.opts.tools.map((def) =>
        tool(
          def.name,
          def.description,
          def.input.shape,
          async (args) => {
            try {
              const result = await ctx.call(def.name, args, { toolCallId: ids.take(def.name, args) });
              return { content: [{ type: 'text' as const, text: result.text }], isError: result.isError === true };
            } catch (error) {
              return { content: [{ type: 'text' as const, text: messageOf(error) }], isError: true };
            }
          },
          { annotations: { readOnlyHint: def.readOnly }, alwaysLoad: true },
        ),
      ),
    });

    const before: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const given = isObject(input.tool_input) ? input.tool_input : {};
      if (input.tool_name === 'Read') {
        const file = typeof given.file_path === 'string' ? given.file_path : '';
        if (!(await inside(file, agent.dir))) return refuse('Only the files of the agent folder can be read.');
      } else if (input.tool_name === 'WebFetch') {
        if (!fetchable(typeof given.url === 'string' ? given.url : '')) return refuse('Only public web addresses can be fetched.');
      } else if (input.tool_name.startsWith(AWA_TOOL_PREFIX)) {
        ids.announce(input.tool_name.slice(AWA_TOOL_PREFIX.length), given, input.tool_use_id);
      }
      return {};
    };

    // Every call is decided here rather than pre-allowed by name, so this is the one gate.
    const allowed = new Set<string>([...BUILT_INS, ...this.awaNames]);
    const canUseTool: CanUseTool = async (name, input) =>
      allowed.has(name) ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `${name} is not something this agent can do.` };

    return {
      model: agent.model,
      fallbackModel: agent.fallbackModel,
      effort: agent.effort,
      thinking: { type: 'adaptive' },
      systemPrompt: { type: 'custom', prompt: definitions.system, snapshot: false },
      tools: [...BUILT_INS],
      disallowedTools: DISALLOWED,
      mcpServers: { [SERVER]: server },
      strictMcpConfig: true,
      agents: Object.fromEntries(
        definitions.specialists.map((s) => [s.name, { description: s.description, prompt: s.prompt, model: s.model, tools: s.tools }]),
      ),
      permissionMode: 'default',
      canUseTool,
      hooks: { PreToolUse: [{ hooks: [before], onFailure: 'block' }] },
      settingSources: [],
      skills: [],
      cwd: agent.dir,
      env: this.childEnv(),
      maxTurns: agent.maxTurns,
      maxBudgetUsd: budgetUsd,
      includePartialMessages: true,
      verbatimPrompts: true,
      resume: session?.sessionId,
      sessionStore: this.opts.store.transcriptsFor?.(turn.userId),
      abortController: abort,
      stderr: (line) => this.opts.log.debug(`agent: ${clip(line, 400)}`),
    };
  }

  /**
   * The child's whole environment. Nothing of this process is inherited but `PATH` and the
   * variables `AWA_AGENT_PASS_ENV` names, which are network settings, never secrets.
   */
  childEnv(): Record<string, string> {
    const { agent, anthropic } = this.opts;
    const own = this.opts.env ?? process.env;
    const env: Record<string, string> = {
      ANTHROPIC_API_KEY: anthropic.apiKey,
      PATH: own.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: agent.home,
      CLAUDE_CONFIG_DIR: path.join(agent.home, '.claude'),
      TMPDIR: path.join(agent.home, 'tmp'),
      CLAUDE_AGENT_SDK_CLIENT_APP: 'awa-control/0.1.0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
      ENABLE_TOOL_SEARCH: 'false',
    };
    if (anthropic.baseUrl) env.ANTHROPIC_BASE_URL = anthropic.baseUrl;
    for (const name of agent.passEnv) {
      const value = own[name];
      if (value !== undefined && !(name in env)) env[name] = value;
    }
    return env;
  }

  /** Makes the child's private directories. */
  private async prepare(): Promise<void> {
    const { home } = this.opts.agent;
    await mkdir(path.join(home, '.claude'), { recursive: true, mode: 0o700 });
    await mkdir(path.join(home, 'tmp'), { recursive: true, mode: 0o700 });
  }
}

/**
 * The SDK `tool_use` ids of AWA tool calls, from the `PreToolUse` hook to the tool's handler.
 *
 * The hook runs before the handler and knows the call's id; the handler knows only the tool and
 * its input. Calls are matched by tool and input (parallel calls of one tool with different inputs
 * stay apart), and failing an exact match, by tool alone in the order announced.
 */
class CallIds {
  private readonly waiting = new Map<string, { key: string; id: string }[]>();

  announce(name: string, input: Record<string, unknown>, id: string): void {
    const list = this.waiting.get(name) ?? [];
    list.push({ key: stableJson(input), id });
    this.waiting.set(name, list);
  }

  take(name: string, input: unknown): string | undefined {
    const list = this.waiting.get(name);
    if (!list?.length) return undefined;
    const key = stableJson(input);
    const index = Math.max(0, list.findIndex((w) => w.key === key));
    return list.splice(index, 1)[0]?.id;
  }
}

/** JSON with object keys sorted, so equal inputs compare equal. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A hook answer that keeps a tool from running, with what the model is told. */
function refuse(reason: string): SyncHookJSONOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/** Whether an error is about a session that could not be found or resumed. */
function mentionsSession(text: string): boolean {
  return /session|conversation/i.test(text) && /not found|no conversation|could not|cannot|unable|missing|does not exist/i.test(text);
}

/**
 * Whether a path, once canonical, is inside a folder.
 *
 * @param file The path the agent asked to read; a relative one is taken from the folder.
 * @param root The folder.
 */
export async function inside(file: string, root: string): Promise<boolean> {
  if (!file) return false;
  try {
    const real = await realpath(path.resolve(root, file));
    const base = await realpath(root);
    return real === base || real.startsWith(base + path.sep);
  } catch {
    return false;
  }
}

/**
 * Whether the agent may fetch an address: http or https, to a host that is not this machine, a
 * private network, or a name only a private network resolves.
 *
 * The check is on the address as written; a public name that resolves to a private address is
 * the fetch tool's own concern, and the deployment's egress rules are the last line.
 */
export function fetchable(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) return false;
  const kind = net.isIP(host);
  if (kind === 0) return host.includes('.');
  return isPublicAddress(host, kind);
}

/** Whether an IP address is globally routable. */
function isPublicAddress(address: string, kind: number): boolean {
  if (kind === 4) {
    const [a = 0, b = 0] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  const lower = address.toLowerCase();
  if (lower === '::' || lower === '::1') return false;
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return isPublicAddress(mapped[1], 4);
  return !/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower);
}

/** The month's compute budget: the lower of the plan's and the policy's. */
function computeBudgetCents(s: WorkspaceSnapshot): number {
  return Math.min(s.subscription.computeBudgetCents, s.policy.monthlyComputeBudgetCents);
}

/** What is left of the month's compute budget. */
export function computeLeftCents(s: WorkspaceSnapshot): number {
  return computeBudgetCents(s) - s.treasury.computeSpentCents;
}

/**
 * What a turn is asked: a short briefing of the workspace, then the owner's words or the reason
 * the agent woke, each in its own tag so that the owner's text is never read as the system's.
 */
export function briefing(turn: Turn, s: WorkspaceSnapshot, now: Date): string {
  const t = s.treasury;
  const waiting = s.decisions.filter((d) => d.status === 'awaiting_approval').slice(0, 5);
  const active = s.strategies.filter((x) => x.status === 'active').slice(0, 8);
  const p = s.policy;
  const lines = [
    `<workspace now="${now.toISOString()}" plan="${s.subscription.planId}" mode="${t.mode}">`,
    `Treasury: ${formatUsd(t.totalCents)} total; ${formatUsd(t.availableCents)} available, ${formatUsd(t.deployedCents)} deployed, ${formatUsd(t.protectedCents)} protected.`,
    `Profit and loss: ${formatUsd(t.todayPnlCents, { sign: true })} today, ${formatUsd(t.netPnlCents, { sign: true })} all time (verified).`,
    `Compute: ${formatUsd(t.computeSpentCents)} of ${formatUsd(computeBudgetCents(s))} this month.`,
    `Policy: ${Math.round(p.protectedFraction * 100)}% protected, at most ${Math.round(p.maxStrategyFraction * 100)}% per strategy, auto-approve up to ${formatUsd(p.autoApproveLimitCents)}, daily loss limit ${formatUsd(p.dailyLossLimitCents)}${p.blockedCategories.length ? `, blocked: ${p.blockedCategories.join(', ')}` : ''}.`,
    active.length
      ? `Active strategies: ${active.map((x) => `${x.name} (${x.id}, ${formatUsd(x.allocatedCents)})`).join('; ')}.`
      : 'No active strategies.',
    waiting.length
      ? `Waiting for the owner's approval: ${waiting.map((d) => `${d.title} (${d.id})`).join('; ')}.`
      : 'Nothing is waiting for approval.',
    '</workspace>',
    '',
  ];
  if (turn.reason === 'message') lines.push('<owner_message>', turn.prompt, '</owner_message>');
  else lines.push(`<wake reason="${turn.reason}">`, turn.prompt, '</wake>');
  return lines.join('\n');
}
