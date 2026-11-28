/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the Claude Agent SDK reports during a turn, turned into AWA's events.
 *
 * The SDK streams messages from its `claude` child process (`SDKMessage` in its `sdk.d.ts`). A
 * {@link TurnMapper} reads each one and publishes, through the turn's `ctx.emit`, what the interface
 * draws:
 *
 * | SDK message | AWA event |
 * | --- | --- |
 * | `stream_event` `text_delta` of the principal | `message.delta` with the fragment |
 * | `assistant` text block not already streamed | `message.delta` with the block |
 * | `stream_event` `message_start`, a `thinking` block | `agent.state` `thinking` |
 * | thinking past {@link DEEP_THINKING_TOKENS} (`thinking_tokens`, or a long `thinking` block) | `agent.state` `deep_reasoning` |
 * | `tool_use` of `WebSearch`, `WebFetch`, `Read` | `tool.started`, and `agent.state` `researching` for the web |
 * | `tool_result` of one of those | `tool.finished` (`ok` or `error`, with a one-line result) |
 * | `tool_use` of an AWA tool that moves or commits capital | `agent.state` `executing` (the engine's `ctx.call` writes the tool row) |
 * | `tool_use` of `Agent` (the subagent tool, `Task` in older CLIs) | `subagent.updated` `spawning`, `agent.state` `spawning` |
 * | `system` `task_started`, `task_progress` | `subagent.updated` `working`, its activity line |
 * | a subagent's own `tool_use` | `subagent.updated` with the activity ("Searching the web for …") |
 * | `system` `task_notification`, `task_updated`, the `Agent` call's `tool_result` | `subagent.updated` `done` or `failed`, with its result |
 * | `assistant` with `error` set, a `result` that is an error | `error` with a message for the user |
 * | `result` | the turn's cost (`total_cost_usd`) and session id, read by the runtime |
 *
 * AWA's own tools are not mapped to tool rows here: the runtime runs them through `ctx.call`,
 * which emits `tool.started` and `tool.finished` itself, so a row is written once whatever runtime
 * thinks. The engine also closes whatever a turn leaves open, so the mapper does not have to.
 *
 * Messages are parsed with Zod for exactly the fields read, and anything else is ignored. The SDK's
 * message union grows with every release (its docs say to ignore what is not recognized), and what
 * arrives is a child process's output: a shape that does not match is skipped rather than trusted.
 * @module
 */
import path from 'node:path';
import { z } from 'zod';
import type { AgentState, AwaEventBody, Subagent, SubagentRole, ToolCall } from '@awa/core';

/** Thinking tokens past which the agent is shown as reasoning deeply rather than thinking. */
export const DEEP_THINKING_TOKENS = 2_000;

/** Characters of a thinking block that stand for the same, when only the block is reported. */
const DEEP_THINKING_CHARS = DEEP_THINKING_TOKENS * 4;

/** The SDK's subagent tool, by its current and its older name. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

/** The prefix the SDK gives a tool of AWA's in-process MCP server. */
export const AWA_TOOL_PREFIX = 'mcp__awa__';

/** AWA tools that move or commit capital, which show the agent as executing. */
const EXECUTING = /^(propose|request_approval|approve|execute|allocate|release|rebalance|retire|withdraw|transfer)/;

/** The built-in tools the agent has, how a call reads in the conversation, and what state it shows. */
const BUILT_INS: Record<string, { label: string; state: AgentState; describe: (input: Record<string, unknown>) => string }> = {
  WebSearch: { label: 'web_search', state: 'researching', describe: (i) => `Searching the web for “${clip(text(i.query), 80)}”` },
  WebFetch: { label: 'web_fetch', state: 'researching', describe: (i) => `Reading ${hostOf(text(i.url))}` },
  Read: { label: 'read', state: 'thinking', describe: (i) => `Reading ${path.basename(text(i.file_path)) || 'a file'}` },
};

// The parts of the SDK's messages the mapper reads.

const unknownObject = z.record(z.string(), z.unknown());
const textBlock = z.object({ type: z.literal('text'), text: z.string() });
const thinkingBlock = z.object({ type: z.literal('thinking'), thinking: z.string() });
const toolUseBlock = z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: unknownObject.catch({}) });
const toolResultBlock = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z.union([z.string(), z.array(z.looseObject({ type: z.string(), text: z.string().optional() }))]).optional(),
  is_error: z.boolean().optional(),
});

const assistantMessage = z.object({
  type: z.literal('assistant'),
  parent_tool_use_id: z.string().nullable().optional(),
  error: z.string().optional(),
  message: z.object({ id: z.string(), content: z.array(z.unknown()) }),
});

const userMessage = z.object({
  type: z.literal('user'),
  parent_tool_use_id: z.string().nullable().optional(),
  message: z.object({ content: z.union([z.string(), z.array(z.unknown())]) }),
});

const streamEvent = z.object({
  type: z.literal('stream_event'),
  parent_tool_use_id: z.string().nullable().optional(),
  event: z.looseObject({ type: z.string() }),
});
const messageStart = z.object({ message: z.object({ id: z.string() }) });
const blockStart = z.object({ index: z.number(), content_block: z.looseObject({ type: z.string(), name: z.string().optional() }) });
const blockDelta = z.object({ delta: z.looseObject({ type: z.string(), text: z.string().optional(), thinking: z.string().optional() }) });

const systemMessage = z.union([
  z.object({ type: z.literal('system'), subtype: z.literal('init'), session_id: z.string() }),
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_started'),
    task_id: z.string(),
    tool_use_id: z.string().optional(),
    description: z.string(),
    subagent_type: z.string().optional(),
  }),
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_progress'),
    task_id: z.string(),
    description: z.string(),
    last_tool_name: z.string().optional(),
    summary: z.string().optional(),
  }),
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_notification'),
    task_id: z.string(),
    status: z.enum(['completed', 'failed', 'stopped']),
    summary: z.string(),
  }),
  z.object({
    type: z.literal('system'),
    subtype: z.literal('task_updated'),
    task_id: z.string(),
    patch: z.object({ status: z.string().optional(), error: z.string().optional() }),
  }),
  z.object({ type: z.literal('system'), subtype: z.literal('thinking_tokens'), estimated_tokens: z.number() }),
]);

const resultMessage = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  total_cost_usd: z.number(),
  session_id: z.string(),
  stop_reason: z.string().nullable().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
});

/** What the SDK said the turn came to. */
export interface TurnOutcome {
  /** The session's cumulative cost as of this turn (see `AgentSession.costUsd`). */
  totalCostUsd: number;
  sessionId: string;
  isError: boolean;
  subtype: string;
  /** What the SDK said went wrong, for logs and for telling a failed resume apart. */
  errors: string[];
}

/** Where the mapper publishes: the turn's context, in practice. */
export interface MapperSink {
  emit(event: AwaEventBody): void;
  id(prefix: string): string;
  now(): Date;
}

/** What the user is told when a request to the model failed, by the SDK's error kind. */
const API_FAILURES: Record<string, string> = {
  rate_limit: 'The model is busy right now. I will try again on my next wake-up, or send a message to retry.',
  overloaded: 'The model is overloaded right now. Send a message to retry in a minute.',
  authentication_failed: "The agent's model is not available on this deployment right now.",
  billing_error: "The agent's model is not available on this deployment right now.",
  max_output_tokens: 'My answer ran past its length limit and was cut off.',
};

/** Turns one turn's SDK messages into AWA events. */
export class TurnMapper {
  /** The session the SDK reported, once it has. */
  sessionId: string | undefined;
  /** The turn's result, once reported. */
  outcome: TurnOutcome | undefined;
  /** Whether the principal produced any text or tool call, which a failed resume did not. */
  progressed = false;

  private state: AgentState = 'thinking';
  private wrote = false;
  private lastChar = '';
  private lastBlock = '';
  private streamBlock = '';
  private readonly streamed = new Set<string>();
  private thinkingChars = 0;
  private failed = false;
  private ending: string | undefined;
  private readonly tools = new Map<string, ToolCall>();
  private readonly subagents = new Map<string, Subagent>();
  private readonly tasks = new Map<string, string>();

  /**
   * @param sink Where events go.
   * @param messageId The agent message the turn writes into.
   * @param roleOf The role of a subagent by its type name.
   */
  constructor(
    private readonly sink: MapperSink,
    private readonly messageId: string,
    private readonly roleOf: (subagentType: string) => SubagentRole,
  ) {}

  /**
   * Reads one message of the SDK.
   *
   * @param message Anything the SDK's stream yielded.
   */
  consume(message: unknown): void {
    const kind = unknownObject.safeParse(message);
    if (!kind.success) return;
    switch (kind.data.type) {
      case 'stream_event': {
        const m = streamEvent.safeParse(message);
        if (m.success && !m.data.parent_tool_use_id) this.stream(m.data.event);
        return;
      }
      case 'assistant': {
        const m = assistantMessage.safeParse(message);
        if (m.success) this.assistant(m.data);
        return;
      }
      case 'user': {
        const m = userMessage.safeParse(message);
        if (m.success && !m.data.parent_tool_use_id) this.results(m.data.message.content);
        return;
      }
      case 'system': {
        const m = systemMessage.safeParse(message);
        if (m.success) this.system(m.data);
        return;
      }
      case 'result': {
        const m = resultMessage.safeParse(message);
        if (m.success) this.result(m.data);
        return;
      }
      default:
        return;
    }
  }

  /** The principal's raw stream: text as it is written, and its state as soon as it shows. */
  private stream(event: z.infer<typeof streamEvent>['event']): void {
    switch (event.type) {
      case 'message_start': {
        const start = messageStart.safeParse(event);
        if (start.success) this.streamed.add(start.data.message.id);
        if (this.state !== 'deep_reasoning') this.setState('thinking');
        return;
      }
      case 'content_block_start': {
        const start = blockStart.safeParse(event);
        if (!start.success) return;
        const block = start.data.content_block;
        this.streamBlock = `stream:${start.data.index}:${this.streamed.size}`;
        if (block.type === 'thinking') {
          this.thinkingChars = 0;
          this.setState('thinking');
        } else if (block.type === 'tool_use' && block.name) {
          const next = stateForTool(block.name);
          if (next) this.setState(next);
        }
        return;
      }
      case 'content_block_delta': {
        const delta = blockDelta.safeParse(event);
        if (!delta.success) return;
        const d = delta.data.delta;
        if (d.type === 'text_delta' && d.text) this.write(d.text, this.streamBlock);
        else if (d.type === 'thinking_delta' && d.thinking) {
          this.thinkingChars += d.thinking.length;
          if (this.thinkingChars >= DEEP_THINKING_CHARS) this.setState('deep_reasoning');
        }
        return;
      }
      default:
        return;
    }
  }

  /** A whole assistant message: the principal's, or one of a subagent's. */
  private assistant(m: z.infer<typeof assistantMessage>): void {
    if (m.error) {
      this.fail(API_FAILURES[m.error] ?? 'The model could not be reached. Send a message to try again.');
      return;
    }
    const parent = m.parent_tool_use_id ?? null;
    const streamed = this.streamed.has(m.message.id);
    m.message.content.forEach((raw, index) => {
      const text = textBlock.safeParse(raw);
      if (text.success) {
        if (parent) this.subagentActivity(parent, firstLine(text.data.text));
        else if (!streamed) this.write(text.data.text, `${m.message.id}:${index}`);
        return;
      }
      const thinking = thinkingBlock.safeParse(raw);
      if (thinking.success) {
        if (!parent && !streamed && thinking.data.thinking.length >= DEEP_THINKING_CHARS) this.setState('deep_reasoning');
        return;
      }
      const use = toolUseBlock.safeParse(raw);
      if (use.success) {
        if (parent) this.subagentActivity(parent, describeCall(use.data.name, use.data.input));
        else this.toolUse(use.data);
      }
    });
  }

  /** A tool call of the principal. */
  private toolUse(block: z.infer<typeof toolUseBlock>): void {
    this.progressed = true;
    if (SUBAGENT_TOOLS.has(block.name)) {
      const type = text(block.input.subagent_type) || 'general';
      const subagent: Subagent = {
        id: this.sink.id('sub'),
        name: type,
        role: this.roleOf(type),
        task: clip(text(block.input.description) || firstLine(text(block.input.prompt)) || 'A task', 200),
        status: 'spawning',
        activity: 'Starting',
        startedAt: this.sink.now().toISOString(),
        costCents: 0,
      };
      this.subagents.set(block.id, subagent);
      this.setState('spawning');
      this.sink.emit({ type: 'subagent.updated', subagent });
      return;
    }
    const builtIn = BUILT_INS[block.name];
    if (builtIn) {
      const tool: ToolCall = { id: block.id, name: builtIn.label, summary: builtIn.describe(block.input), status: 'running' };
      this.tools.set(block.id, tool);
      this.setState(builtIn.state);
      this.sink.emit({ type: 'tool.started', messageId: this.messageId, tool });
      return;
    }
    const next = stateForTool(block.name);
    if (next) this.setState(next);
  }

  /** Results of the principal's tool calls: close the rows and subagents they answer. */
  private results(content: string | unknown[]): void {
    if (typeof content === 'string') return;
    let any = false;
    for (const raw of content) {
      const block = toolResultBlock.safeParse(raw);
      if (!block.success) continue;
      any = true;
      const { tool_use_id: id, is_error: isError } = block.data;
      const said = resultText(block.data.content);
      const tool = this.tools.get(id);
      if (tool) {
        const done: ToolCall = { ...tool, status: isError ? 'error' : 'ok', result: clip(said, 120) || (isError ? 'failed' : 'done') };
        this.tools.delete(id);
        this.sink.emit({ type: 'tool.finished', messageId: this.messageId, tool: done });
        continue;
      }
      if (this.subagents.has(id)) this.endSubagent(id, isError ? 'failed' : 'done', said);
    }
    if (any && this.state !== 'deep_reasoning') this.setState('thinking');
  }

  /** The SDK's own notices: the session, subagent tasks, thinking progress. */
  private system(m: z.infer<typeof systemMessage>): void {
    switch (m.subtype) {
      case 'init':
        this.sessionId = m.session_id;
        return;
      case 'thinking_tokens':
        if (m.estimated_tokens >= DEEP_THINKING_TOKENS) this.setState('deep_reasoning');
        return;
      case 'task_started': {
        let subagent = m.tool_use_id ? this.subagents.get(m.tool_use_id) : undefined;
        if (!subagent) {
          const type = m.subagent_type ?? 'general';
          subagent = {
            id: this.sink.id('sub'),
            name: type,
            role: this.roleOf(type),
            task: clip(m.description, 200),
            status: 'spawning',
            activity: 'Starting',
            startedAt: this.sink.now().toISOString(),
            costCents: 0,
          };
          this.subagents.set(m.tool_use_id ?? m.task_id, subagent);
        }
        this.tasks.set(m.task_id, m.tool_use_id ?? m.task_id);
        this.updateSubagent(m.tool_use_id ?? m.task_id, { status: 'working', activity: 'Working on it' });
        return;
      }
      case 'task_progress': {
        const key = this.tasks.get(m.task_id);
        if (!key) return;
        const activity = m.summary ?? (m.last_tool_name ? describeCall(m.last_tool_name, {}) : m.description);
        this.updateSubagent(key, { status: 'working', activity: clip(activity, 160) });
        return;
      }
      case 'task_notification': {
        const key = this.tasks.get(m.task_id);
        if (key) this.endSubagent(key, m.status === 'completed' ? 'done' : 'failed', m.summary);
        return;
      }
      case 'task_updated': {
        const key = this.tasks.get(m.task_id);
        const status = m.patch.status;
        if (!key || !status) return;
        if (status === 'completed') this.endSubagent(key, 'done', '');
        else if (status === 'failed' || status === 'killed') this.endSubagent(key, 'failed', m.patch.error ?? '');
        return;
      }
    }
  }

  /** The end of the turn: what it cost, and why it stopped if it did not finish. */
  private result(m: z.infer<typeof resultMessage>): void {
    this.sessionId = m.session_id;
    this.outcome = {
      totalCostUsd: m.total_cost_usd,
      sessionId: m.session_id,
      isError: m.is_error,
      subtype: m.subtype,
      errors: [...(m.errors ?? []), ...(m.is_error && m.result ? [m.result] : [])],
    };
    if (m.subtype === 'error_max_turns') this.ending = 'I reached the step limit for one turn and stopped here. Send a message to continue.';
    else if (m.subtype === 'error_max_budget_usd') this.ending = "I reached this turn's compute budget and stopped here.";
    else if (m.stop_reason === 'refusal') this.ending = 'The model declined to continue with this. Try asking another way.';
    else if (m.is_error) this.ending = 'Something went wrong on my side, and this turn stopped. Nothing moved.';
  }

  /**
   * Ends the turn: says why it stopped, when the result said it did not finish and nothing else
   * said so already.
   *
   * Kept apart from reading the result so that a runtime can retry an attempt that failed before
   * it began (a session that could not be resumed) without telling the user about it.
   */
  finish(): void {
    if (this.ending && !this.failed) this.fail(this.ending);
    this.ending = undefined;
  }

  /** Writes text into the turn's message, with a paragraph break between blocks. */
  private write(fragment: string, block: string): void {
    if (!fragment) return;
    this.progressed = true;
    let out = fragment;
    if (block !== this.lastBlock && this.wrote && this.lastChar !== '\n') out = `\n\n${fragment.replace(/^\n+/, '')}`;
    this.lastBlock = block;
    this.wrote = true;
    this.lastChar = out.slice(-1);
    this.sink.emit({ type: 'message.delta', messageId: this.messageId, text: out });
  }

  private fail(message: string): void {
    this.failed = true;
    this.sink.emit({ type: 'error', message });
  }

  private setState(state: AgentState): void {
    if (state === this.state) return;
    this.state = state;
    this.sink.emit({ type: 'agent.state', state, paused: false });
  }

  private subagentActivity(parentToolUseId: string, activity: string): void {
    if (!activity) return;
    this.updateSubagent(parentToolUseId, { status: 'working', activity: clip(activity, 160) });
  }

  /** Changes a subagent that has not ended yet, and publishes it. */
  private updateSubagent(key: string, patch: Partial<Subagent>): void {
    const current = this.subagents.get(key);
    if (!current || current.status === 'done' || current.status === 'failed') return;
    const next = { ...current, ...patch };
    this.subagents.set(key, next);
    this.sink.emit({ type: 'subagent.updated', subagent: next });
  }

  /** Ends a subagent once; a later report may only fill in a result it lacked. */
  private endSubagent(key: string, status: 'done' | 'failed', said: string): void {
    const current = this.subagents.get(key);
    if (!current) return;
    const result = clip(said.trim(), 2_000) || undefined;
    if (current.status === 'done' || current.status === 'failed') {
      if (current.result || !result) return;
      const next = { ...current, result };
      this.subagents.set(key, next);
      this.sink.emit({ type: 'subagent.updated', subagent: next });
      return;
    }
    const next: Subagent = {
      ...current,
      status,
      activity: status === 'done' ? 'Done' : 'Stopped',
      endedAt: this.sink.now().toISOString(),
      result,
    };
    this.subagents.set(key, next);
    this.sink.emit({ type: 'subagent.updated', subagent: next });
  }
}

/** The state a tool call shows, or `undefined` to leave the state as it is. */
function stateForTool(name: string): AgentState | undefined {
  if (SUBAGENT_TOOLS.has(name)) return 'spawning';
  const builtIn = BUILT_INS[name];
  if (builtIn) return builtIn.state;
  if (name.startsWith(AWA_TOOL_PREFIX) && EXECUTING.test(name.slice(AWA_TOOL_PREFIX.length))) return 'executing';
  return undefined;
}

/** One line of what a call does, for a subagent's activity. */
export function describeCall(name: string, input: Record<string, unknown>): string {
  const builtIn = BUILT_INS[name];
  if (builtIn) return Object.keys(input).length > 0 ? builtIn.describe(input) : builtIn.label === 'web_search' ? 'Searching the web' : 'Reading';
  const awa = name.startsWith(AWA_TOOL_PREFIX) ? name.slice(AWA_TOOL_PREFIX.length) : name;
  return `Using ${awa.replace(/_/g, ' ')}`;
}

/** The text of a tool result's content. */
function resultText(content: z.infer<typeof toolResultBlock>['content']): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content
    .map((part) => (part.type === 'text' && part.text ? part.text : ''))
    .filter(Boolean)
    .join(' ');
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function firstLine(value: string): string {
  return value.trim().split('\n')[0]?.trim() ?? '';
}

/** One line of at most `n` characters. */
export function clip(value: string, n: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return clip(url, 60) || 'a page';
  }
}
