/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent folder as the runtime reads it: the repository's own constitution and specialists, and
 * a specialist naming a tool the runtime does not offer.
 * @module
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { TOOLS } from '@awa/core';
import { loadConfig } from '../config.ts';
import { loadAgentDefinitions, parseMarkdown, roleOf } from './specialists.ts';

const awaTools = TOOLS.map((t) => t.name);

describe('the agent folder', () => {
  test('the repository’s constitution and its five specialists load with only known tools', async () => {
    const warnings: string[] = [];
    const defs = await loadAgentDefinitions(loadConfig({}).agent.dir, { awaTools, defaultModel: 'sonnet', warn: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    expect(defs.system).toContain('propose_allocation');
    expect(defs.system).not.toContain('Mozilla Public');
    expect(defs.specialists.map((s) => s.name)).toEqual(['analyst', 'builder', 'executor', 'researcher', 'risk']);
    for (const s of defs.specialists) {
      expect(s.prompt).not.toContain('<!--');
      expect(s.tools).not.toContain('Agent');
      expect(s.tools.every((t) => ['WebSearch', 'WebFetch', 'Read'].includes(t) || t.startsWith('mcp__awa__'))).toBe(true);
      expect(s.tools).not.toContain('mcp__awa__propose_allocation');
    }
  });

  test('a tool a specialist names that the runtime does not offer is dropped, not granted', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'awa-agent-'));
    try {
      await mkdir(path.join(dir, 'principal'));
      await mkdir(path.join(dir, 'specialists'));
      await writeFile(path.join(dir, 'principal', 'SYSTEM.md'), '# Be careful');
      await writeFile(path.join(dir, 'specialists', 'risk.md'), '---\nname: risk\ndescription: Says no.\ntools: get_policy, Bash, Agent\n---\nArgue against it.');
      const warnings: string[] = [];
      const defs = await loadAgentDefinitions(dir, { awaTools, defaultModel: 'haiku', warn: (m) => warnings.push(m) });
      expect(defs.specialists).toEqual([{ name: 'risk', description: 'Says no.', prompt: 'Argue against it.', model: 'haiku', tools: ['mcp__awa__get_policy'] }]);
      expect(warnings).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('frontmatter is read and the license comment is not part of the prompt', () => {
    expect(parseMarkdown('---\nname: x\nmodel: "opus"\n---\n<!-- license -->\nBody.')).toEqual({ fields: { name: 'x', model: 'opus' }, body: 'Body.' });
    expect(roleOf('analyst')).toBe('analyst');
    expect(roleOf('general-purpose')).toBe('researcher');
  });
});
