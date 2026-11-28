/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The SDK-to-AWA mapping, on a recorded-shape turn (`fixtures/sdk-turn.json`: streamed thinking and
 * text, an AWA tool, a web search, an analyst subagent, a proposal, and the result) and on the ways
 * a turn can fail.
 * @module
 */
import { describe, expect, test } from 'vitest';
import type { AwaEventBody, Subagent } from '@awa/core';
import turn from './fixtures/sdk-turn.json' with { type: 'json' };
import { TurnMapper, type MapperSink } from './mapping.ts';
import { roleOf } from './specialists.ts';

/** A sink that keeps every event. */
function sink(): MapperSink & { events: AwaEventBody[] } {
  let n = 0;
  const events: AwaEventBody[] = [];
  return {
    events,
    emit: (e) => events.push(e),
    id: (prefix) => `${prefix}_${++n}`,
    now: () => new Date('2026-11-28T12:00:00Z'),
  };
}

function run(messages: readonly unknown[]): { mapper: TurnMapper; events: AwaEventBody[] } {
  const s = sink();
  const mapper = new TurnMapper(s, 'msg_agent', roleOf);
  for (const m of messages) mapper.consume(m);
  mapper.finish();
  return { mapper, events: s.events };
}

describe('a recorded turn', () => {
  const { mapper, events } = run(turn);

  test('streams the principal’s text once, with a paragraph between blocks', () => {
    const text = events.flatMap((e) => (e.type === 'message.delta' ? [e.text] : [])).join('');
    expect(text).toBe('Let me check the treasury.\n\nI proposed $80 into the template shop. It waits for your approval.');
    expect(events.filter((e) => e.type === 'message.delta').every((e) => e.type === 'message.delta' && e.messageId === 'msg_agent')).toBe(true);
  });

  test('shows a tool row for the web search and none for AWA’s tools, which the engine writes', () => {
    const rows = events.flatMap((e) => (e.type === 'tool.started' || e.type === 'tool.finished' ? [e] : []));
    expect(rows).toEqual([
      { type: 'tool.started', messageId: 'msg_agent', tool: { id: 'toolu_02', name: 'web_search', summary: 'Searching the web for “notion template marketplace demand 2026”', status: 'running' } },
      {
        type: 'tool.finished',
        messageId: 'msg_agent',
        tool: expect.objectContaining({ id: 'toolu_02', status: 'ok', result: expect.stringContaining('Web search results') }),
      },
    ]);
  });

  test('follows the analyst from spawning to done, with its activity and result', () => {
    const updates = events.flatMap((e) => (e.type === 'subagent.updated' ? [e.subagent] : []));
    expect(updates.map((s) => [s.status, s.activity])).toEqual([
      ['spawning', 'Starting'],
      ['working', 'Working on it'],
      ['working', 'Using get portfolio'],
      ['working', 'Reading'],
      ['done', 'Done'],
    ]);
    const last: Subagent | undefined = updates.at(-1);
    expect(last).toMatchObject({ id: 'sub_1', name: 'analyst', role: 'analyst', task: 'Size the template shop', result: 'Expected value +$12 per cycle at an $80 stake.' });
    expect(new Set(updates.map((s) => s.id)).size).toBe(1);
  });

  test('moves the agent through its states', () => {
    const states = events.flatMap((e) => (e.type === 'agent.state' ? [e.state] : []));
    expect(states).toEqual(['researching', 'thinking', 'spawning', 'thinking', 'deep_reasoning', 'executing', 'thinking']);
  });

  test('reads the session and the cumulative cost from the result', () => {
    expect(mapper.outcome).toEqual({
      totalCostUsd: 0.1234,
      sessionId: '0b9c6f7e-1d2a-4c3b-9e8f-7a6b5c4d3e2f',
      isError: false,
      subtype: 'success',
      errors: [],
    });
    expect(mapper.progressed).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });
});

describe('a turn that does not finish', () => {
  const base = { session_id: 's', uuid: 'u', duration_ms: 1, duration_api_ms: 1, num_turns: 1, usage: {}, modelUsage: {}, permission_denials: [] };

  test('a request the model could not answer says why', () => {
    const { events } = run([
      { type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { id: 'm', content: [{ type: 'text', text: 'API Error: 429' }] } },
      { ...base, type: 'result', subtype: 'success', is_error: true, result: 'API Error: 429', stop_reason: null, total_cost_usd: 0 },
    ]);
    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', message: expect.stringContaining('busy') }]);
    expect(events.some((e) => e.type === 'message.delta')).toBe(false);
  });

  test('a turn stopped at its step limit or its budget says which', () => {
    const turns = run([{ ...base, type: 'result', subtype: 'error_max_turns', is_error: true, stop_reason: null, total_cost_usd: 0.5, errors: [] }]);
    expect(turns.events).toEqual([{ type: 'error', message: expect.stringContaining('step limit') }]);
    const budget = run([{ ...base, type: 'result', subtype: 'error_max_budget_usd', is_error: true, stop_reason: null, total_cost_usd: 1, errors: [] }]);
    expect(budget.events).toEqual([{ type: 'error', message: expect.stringContaining('compute budget') }]);
  });

  test('a refusal is reported as one', () => {
    const { events } = run([{ ...base, type: 'result', subtype: 'success', is_error: false, result: '', stop_reason: 'refusal', total_cost_usd: 0.01 }]);
    expect(events).toEqual([{ type: 'error', message: expect.stringContaining('declined') }]);
  });

  test('messages of unknown shape or type are ignored', () => {
    const { events, mapper } = run([null, 42, { type: 'rate_limit_event' }, { type: 'assistant', message: 'nope' }, { type: 'system', subtype: 'hook_started' }]);
    expect(events).toEqual([]);
    expect(mapper.outcome).toBeUndefined();
  });

  test('text from an assistant message that was not streamed is written whole', () => {
    const { events } = run([
      { type: 'assistant', parent_tool_use_id: null, message: { id: 'a', content: [{ type: 'text', text: 'One.' }] } },
      { type: 'assistant', parent_tool_use_id: null, message: { id: 'b', content: [{ type: 'text', text: 'Two.' }] } },
    ]);
    expect(events).toEqual([
      { type: 'message.delta', messageId: 'msg_agent', text: 'One.' },
      { type: 'message.delta', messageId: 'msg_agent', text: '\n\nTwo.' },
    ]);
  });

  test('a subagent that fails is marked failed, once', () => {
    const { events } = run([
      { type: 'assistant', parent_tool_use_id: null, message: { id: 'a', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Check risk', prompt: 'p', subagent_type: 'risk' } }] } },
      { type: 'system', subtype: 'task_started', task_id: 'k1', tool_use_id: 't1', description: 'Check risk', subagent_type: 'risk' },
      { type: 'system', subtype: 'task_updated', task_id: 'k1', patch: { status: 'failed', error: 'boom' } },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'boom' }] } },
    ]);
    const updates = events.flatMap((e) => (e.type === 'subagent.updated' ? [e.subagent] : []));
    expect(updates.map((s) => s.status)).toEqual(['spawning', 'working', 'failed']);
    expect(updates.at(-1)).toMatchObject({ role: 'risk', result: 'boom', activity: 'Stopped' });
  });
});
