/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Agent SDK runtime with `query()` replaced by a recorded turn, inside the real engine: what
 * the loop is configured with (tools, permissions, the child's environment), how a turn's cost is
 * measured on a resumed session, what happens when a session cannot be resumed, and that an agent
 * with no compute left does not run.
 * @module
 */
import path from 'node:path';
import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, test } from 'vitest';
import { TOOLS } from '@awa/core';
import type { ControlPlane } from '../app.ts';
import { loadConfig } from '../config.ts';
import { MemoryControlStore } from '../stores/memory.ts';
import { testPlane } from '../testkit.ts';
import { ClaudeAgentRuntime, briefing, fetchable, inside, type QueryFn } from './claude.ts';
import turn from './fixtures/sdk-turn.json' with { type: 'json' };
import { loadAgentDefinitions } from './specialists.ts';

const SESSION = '0b9c6f7e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';

/** A `query()` that records what it was asked and plays back one script per call. */
function recorded(scripts: unknown[][]): { query: QueryFn; calls: { prompt: string; options: Options }[] } {
  const calls: { prompt: string; options: Options }[] = [];
  return {
    calls,
    query: (params) => {
      calls.push(params);
      const script = scripts[Math.min(calls.length - 1, scripts.length - 1)] ?? [];
      return (async function* () {
        yield* script;
      })();
    },
  };
}

/** A result message with a cumulative cost. */
function result(totalCostUsd: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    stop_reason: 'end_turn',
    total_cost_usd: totalCostUsd,
    session_id: SESSION,
    ...extra,
  };
}

let plane: ControlPlane | undefined;
afterEach(async () => {
  await plane?.close();
  plane = undefined;
});

/** A control plane whose runtime is the SDK runtime over a recorded `query()`. */
async function sdkPlane(query: QueryFn, env: Record<string, string> = {}): Promise<{ plane: ControlPlane; runtime: ClaudeAgentRuntime; store: MemoryControlStore }> {
  const config = loadConfig({ ANTHROPIC_API_KEY: 'sk-ant-test', AWA_AGENT_HOME: path.join(process.env.TMPDIR ?? '/tmp', 'awa-agent-test'), ...env });
  const store = await MemoryControlStore.open();
  const definitions = await loadAgentDefinitions(config.agent.dir, { awaTools: TOOLS.map((t) => t.name), defaultModel: 'sonnet', warn: () => {} });
  if (!config.anthropic) throw new Error('no key');
  const runtime = new ClaudeAgentRuntime({
    agent: config.agent,
    anthropic: config.anthropic,
    store,
    definitions,
    tools: TOOLS,
    log: { info: () => {}, warn: () => {}, debug: () => {} },
    env: { PATH: '/usr/bin:/bin', HTTPS_PROXY: 'http://proxy:3128', STRIPE_SECRET_KEY: 'sk_live_secret', SUPABASE_SECRET_KEY: 'service-role' },
    query,
  });
  plane = await testPlane({ runtime });
  // The plane opened its own memory store; the runtime keeps sessions in the one it was given.
  return { plane, runtime, store };
}

describe('the Agent SDK runtime', () => {
  test('gives the loop AWA’s tools, four built-ins, the specialists, and no shell or file writing', async () => {
    const q = recorded([[...turn]]);
    const { plane: p } = await sdkPlane(q.query);
    await p.engine.sendMessage('local', 'How are we doing?');
    await p.engine.idle('local');

    const options = q.calls[0]?.options;
    expect(options?.model).toBe('claude-opus-5-5');
    expect(options?.tools).toEqual(['Agent', 'WebSearch', 'WebFetch', 'Read']);
    expect(options?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'NotebookEdit']));
    expect(options?.allowedTools).toBeUndefined();
    expect(options?.settingSources).toEqual([]);
    expect(options?.strictMcpConfig).toBe(true);
    expect(options?.verbatimPrompts).toBe(true);
    expect(Object.keys(options?.mcpServers ?? {})).toEqual(['awa']);
    expect(Object.keys(options?.agents ?? {}).sort()).toEqual(['analyst', 'builder', 'executor', 'researcher', 'risk']);
    expect(options?.agents?.risk?.tools).not.toContain('mcp__awa__propose_allocation');
    expect(options?.agents?.researcher?.tools).toEqual(expect.arrayContaining(['WebSearch', 'mcp__awa__query_memory']));
    expect(options?.agents?.researcher?.model).toBe('sonnet');
    expect(options?.systemPrompt).toMatchObject({ type: 'custom', prompt: expect.stringContaining('propose_allocation') });
    expect(options?.maxBudgetUsd).toBe(1);
    expect(options?.resume).toBeUndefined();
    expect(q.calls[0]?.prompt).toContain('<owner_message>\nHow are we doing?\n</owner_message>');

    const canUse = options?.canUseTool;
    const signal = new AbortController().signal;
    expect(await canUse?.('Bash', { command: 'ls' }, { signal, toolUseID: 't', requestId: 'r' })).toMatchObject({ behavior: 'deny' });
    expect(await canUse?.('mcp__awa__get_policy', {}, { signal, toolUseID: 't', requestId: 'r' })).toMatchObject({ behavior: 'allow' });
    expect(await canUse?.('WebSearch', { query: 'q' }, { signal, toolUseID: 't', requestId: 'r' })).toMatchObject({ behavior: 'allow' });
    expect(await canUse?.('mcp__other__steal', {}, { signal, toolUseID: 't', requestId: 'r' })).toMatchObject({ behavior: 'deny' });
  });

  test('starts the child with the key and nothing else of this process but PATH and the network settings', async () => {
    const q = recorded([[...turn]]);
    const { runtime } = await sdkPlane(q.query);
    const env = runtime.childEnv();
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-test');
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.HTTPS_PROXY).toBe('http://proxy:3128');
    expect(env.HOME).toContain('awa-agent-test');
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.SUPABASE_SECRET_KEY).toBeUndefined();
    expect(Object.keys(env).every((k) => k === 'PATH' || k === 'HOME' || k === 'TMPDIR' || k === 'HTTPS_PROXY' || /^(ANTHROPIC|CLAUDE|ENABLE)_/.test(k))).toBe(true);
  });

  test('refuses a read outside the agent folder and a fetch of a private address before the tool runs', async () => {
    const q = recorded([[...turn]]);
    const { plane: p } = await sdkPlane(q.query);
    await p.engine.sendMessage('local', 'hi');
    await p.engine.idle('local');
    const hook: HookCallback | undefined = q.calls[0]?.options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (!hook) throw new Error('no hook');
    const call = (tool_name: string, tool_input: Record<string, unknown>) =>
      hook(
        { hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 't1', session_id: 's', transcript_path: '/tmp/t', cwd: '/' },
        't1',
        { signal: new AbortController().signal },
      );
    const denied = { hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) };
    expect(await call('Read', { file_path: '/etc/passwd' })).toMatchObject(denied);
    expect(await call('Read', { file_path: 'principal/../../control/.env' })).toMatchObject(denied);
    expect(await call('Read', { file_path: 'principal/SYSTEM.md' })).toEqual({});
    expect(await call('WebFetch', { url: 'http://169.254.169.254/computeMetadata/v1/' })).toMatchObject(denied);
    expect(await call('WebFetch', { url: 'https://example.com/pricing' })).toEqual({});
  });

  test('writes the recorded turn into the agent’s message and charges what it cost', async () => {
    const q = recorded([[...turn]]);
    const { plane: p, store } = await sdkPlane(q.query);
    await p.engine.sendMessage('local', 'How are we doing?');
    await p.engine.idle('local');
    const s = p.engine.snapshot('local');
    const reply = s.messages.at(-1);
    expect(reply?.text).toBe('Let me check the treasury.\n\nI proposed $80 into the template shop. It waits for your approval.');
    expect(reply?.tools.map((t) => t.name)).toEqual(['web_search']);
    expect(reply?.subagentIds).toHaveLength(1);
    expect(s.subagents[0]).toMatchObject({ role: 'analyst', status: 'done' });
    const compute = s.ledger.filter((e) => e.kind === 'compute');
    expect(compute.map((e) => e.amountCents)).toEqual([-13]);
    expect(await store.getAgentSession('local')).toEqual({ sessionId: SESSION, costUsd: 0.1234 });
  });

  test('resumes the session on the next turn and charges only the difference in its cumulative cost', async () => {
    const q = recorded([[...turn], [result(0.2)]]);
    const { plane: p } = await sdkPlane(q.query);
    await p.engine.sendMessage('local', 'One');
    await p.engine.idle('local');
    await p.engine.sendMessage('local', 'Two');
    await p.engine.idle('local');
    expect(q.calls[1]?.options.resume).toBe(SESSION);
    const compute = p.engine.snapshot('local').ledger.filter((e) => e.kind === 'compute').map((e) => e.amountCents);
    expect(compute.sort()).toEqual([-13, -8].sort());
  });

  test('a session that cannot be resumed is replaced by a new one without telling the user', async () => {
    const lost = { ...result(0, { subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: gone'] }), session_id: 'gone' };
    const q = recorded([[lost], [...turn]]);
    const { plane: p, store } = await sdkPlane(q.query);
    await store.setAgentSession('local', { sessionId: 'gone', costUsd: 3 });
    await p.engine.sendMessage('local', 'Hello');
    await p.engine.idle('local');
    expect(q.calls.map((c) => c.options.resume)).toEqual(['gone', undefined]);
    const s = p.engine.snapshot('local');
    expect(s.messages.at(-1)?.text).toContain('I proposed $80');
    expect(s.ledger.filter((e) => e.kind === 'compute').map((e) => e.amountCents)).toEqual([-13]);
    expect(await store.getAgentSession('local')).toEqual({ sessionId: SESSION, costUsd: 0.1234 });
  });

  test('a turn stopped at its step limit says so and is still charged, though the SDK throws after its result', async () => {
    const query: QueryFn = () =>
      (async function* () {
        yield result(0.5, { subtype: 'error_max_turns', is_error: true, errors: [] });
        throw new Error('Claude Code returned an error result: Reached maximum number of turns (40)');
      })();
    const { plane: p } = await sdkPlane(query);
    await p.engine.sendMessage('local', 'Go deep');
    await p.engine.idle('local');
    const s = p.engine.snapshot('local');
    expect(s.messages.at(-1)?.text).not.toContain('Something went wrong');
    expect(s.ledger.filter((e) => e.kind === 'compute').map((e) => e.amountCents)).toEqual([-50]);
  });

  test('an agent with no compute left this month does not run', async () => {
    const q = recorded([[...turn]]);
    const { plane: p } = await sdkPlane(q.query);
    await p.engine.updatePolicy('local', { monthlyComputeBudgetCents: 0 });
    await p.engine.sendMessage('local', 'Anything?');
    await p.engine.idle('local');
    expect(q.calls).toHaveLength(0);
    expect(p.engine.snapshot('local').messages.at(-1)?.text).toContain('compute budget');
  });
});

describe('the guards', () => {
  test('only public web addresses are fetchable', () => {
    for (const ok of ['https://example.com', 'http://news.ycombinator.com/item?id=1', 'https://8.8.8.8/']) expect(fetchable(ok)).toBe(true);
    for (const bad of [
      'file:///etc/passwd',
      'http://localhost:8787',
      'http://127.0.0.1',
      'http://10.0.0.5',
      'http://192.168.1.1',
      'http://172.20.0.1',
      'http://169.254.169.254',
      'http://[::1]/',
      'http://[fd00::1]/',
      'http://metadata.google.internal/',
      'http://intranet',
      'not a url',
    ]) {
      expect(fetchable(bad)).toBe(false);
    }
  });

  test('a path is inside the agent folder only once canonical', async () => {
    const dir = loadConfig({}).agent.dir;
    expect(await inside('principal/SYSTEM.md', dir)).toBe(true);
    expect(await inside(path.join(dir, 'specialists', 'risk.md'), dir)).toBe(true);
    expect(await inside('../package.json', dir)).toBe(false);
    expect(await inside('', dir)).toBe(false);
  });

  test('a wake-up is framed as one, apart from anything the owner wrote', async () => {
    plane = await testPlane();
    const s = await plane.engine.workspace('local');
    const text = briefing({ userId: 'local', runId: 'r', messageId: 'm', reason: 'schedule', prompt: 'Your hourly check-in.' }, s, new Date('2026-11-28T12:00:00Z'));
    expect(text).toContain('<workspace now="2026-11-28T12:00:00.000Z" plan="free" mode="paper">');
    expect(text).toContain('Treasury: $1,000.00 total');
    expect(text).toContain('<wake reason="schedule">\nYour hourly check-in.\n</wake>');
    expect(text).not.toContain('owner_message');
  });
});
