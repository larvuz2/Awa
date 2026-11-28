/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the agent's tools as a runtime calls them.
 * @module
 */
import { expect, test } from 'vitest';
import type { AgentRuntime, ToolResult, Turn, TurnContext } from './contract.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import { TOOLS, findTool } from './tools.ts';

/** Runs a list of tool calls in one turn and keeps the results. */
async function calls(list: [string, unknown][], engine?: Engine): Promise<{ engine: Engine; results: ToolResult[] }> {
  const results: ToolResult[] = [];
  const runtime: AgentRuntime = {
    name: 'calls',
    async run(_turn: Turn, ctx: TurnContext) {
      for (const [name, input] of list) results.push(await ctx.call(name, input));
      return { costCents: 0 };
    },
  };
  const e = engine ?? new Engine({ store: new MemoryStore(), runtime, clock: () => new Date('2026-11-28T09:00:00Z') });
  await e.runTurn('u', 'event', 'test', runtime);
  return { engine: e, results };
}

test('every tool has a unique name, a description, and is found by name', () => {
  const names = TOOLS.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
  for (const t of TOOLS) {
    expect(t.description.length).toBeGreaterThan(20);
    expect(findTool(t.name)).toBe(t);
  }
  expect(findTool('spawn_subagent')).toBeUndefined();
});

test('the read tools report the treasury, portfolio, policy, and compute budget', async () => {
  const { results } = await calls([
    ['get_treasury', {}],
    ['get_portfolio', {}],
    ['get_policy', {}],
    ['get_compute_budget', {}],
  ]);
  expect(results[0].text).toContain('$1,000.00');
  expect(results[1].text).toBe('No strategies yet.');
  expect(results[2].text).toContain('40%');
  expect(results[3].summary).toContain('$3.00');
});

test('discovery, registration, and evaluation build a strategy the allocator scores', async () => {
  const { engine, results } = await calls([['discover_opportunities', { focus: 'notion templates', count: 2 }]]);
  expect(results[0].text).toContain('Notion budget planner template');
  const reg = await calls(
    [['register_opportunity', { name: 'Notion budget planner template', category: 'digital_products', hypothesis: 'Sells.', expectedReturnCents: 5_500, maxLossCents: 2_400, probabilityOfSuccess: 0.62 }]],
    engine,
  );
  const id = engine.snapshot('u').strategies[0].id;
  expect(reg.results[0].summary).toContain('registered');
  const again = await calls([['register_opportunity', { name: 'notion budget planner template', category: 'digital_products', hypothesis: 'Sells.', expectedReturnCents: 1, maxLossCents: 1, probabilityOfSuccess: 0.5 }]], engine);
  expect(again.results[0].summary).toContain('already tracked');
  const ev = await calls([['evaluate_opportunity', { strategyId: id }]], engine);
  expect(ev.results[0].summary).toMatch(/edge \+\$24\.98\/cycle · positive/);
  expect(engine.snapshot('u').strategies[0].status).toBe('simulating');
});

test('memory search finds past decisions and ledger lines', async () => {
  const { engine } = await calls([['schedule_task', { title: 'Check the keyboard listings', inMinutes: 60, rationale: 'Follow up.' }]]);
  const { results } = await calls([['query_memory', { query: 'keyboard' }]], engine);
  expect(results[0].text).toContain('Check the keyboard listings');
  const none = await calls([['query_memory', { query: 'zzzz' }]], engine);
  expect(none.results[0].text).toContain('Nothing in memory');
});

test('library items get generated art when no url is given, and refuse other schemes', async () => {
  const { engine, results } = await calls([
    ['save_to_library', { kind: 'screenshot', title: 'Listing', caption: 'A listing', art: { variant: 'market', host: 'x.example', figure: '71¢' } }],
    ['save_to_library', { kind: 'chart', title: 'Treasury', caption: 'Equity' }],
    ['save_to_library', { kind: 'report', title: 'Week', caption: 'Summary', art: { lines: ['Net: +$12.00'] } }],
  ]);
  expect(results.every((r) => !r.isError)).toBe(true);
  expect(engine.snapshot('u').library.map((l) => l.url.slice(0, 19))).toEqual(Array(3).fill('data:image/svg+xml;'));
  await calls([['save_to_library', { kind: 'document', title: 'Bad', caption: 'Bad', url: 'javascript:alert(1)' }]], engine);
  expect(engine.snapshot('u').library).toHaveLength(3);
  expect(engine.snapshot('u').messages.at(-1)?.tools[0]).toMatchObject({ name: 'save_to_library', status: 'error' });
});

test('a tool error comes back as an error result the agent can read, not a crash', async () => {
  const { results } = await calls([['evaluate_opportunity', { strategyId: 'missing' }]]);
  expect(results[0].isError).toBe(true);
  expect(results[0].text).toContain('No strategy');
});

test('request_approval needs kind, title, and rationale for a new decision', async () => {
  const { results } = await calls([['request_approval', { title: 'Something' }]]);
  expect(results[0].isError).toBe(true);
});
