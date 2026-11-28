/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The principal agent's constitution and its specialists, read from the repository's `agent/`
 * folder: `principal/SYSTEM.md` is the system prompt, and each `specialists/*.md` is one subagent.
 *
 * A specialist's file is Markdown with a frontmatter of `name`, `description`, `model`, and
 * `tools` (a comma-separated list), the same shape Claude Code's own agent files have, and its body
 * is the subagent's prompt. A tool is named as the agent knows it: a built-in (`WebSearch`,
 * `WebFetch`, `Read`) as it is, and an AWA tool by its own name (`get_treasury`), which this maps to
 * the name the SDK serves it under (`mcp__awa__get_treasury`). A tool the specialist names that the
 * runtime does not offer is dropped with a warning, so a typo narrows a specialist rather than
 * widening it, and the `Agent` tool is never given to a specialist: only the principal delegates.
 *
 * HTML comments (the license header) are removed from every prompt.
 * @module
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SubagentRole } from '@awa/core';
import { AWA_TOOL_PREFIX } from './mapping.ts';

/** One specialist, ready for the SDK's `agents` option. */
export interface Specialist {
  name: string;
  description: string;
  prompt: string;
  /** An alias (`sonnet`) or a model id. */
  model: string;
  /** Tool names as the SDK knows them. */
  tools: string[];
}

/** The principal and its specialists. */
export interface AgentDefinitions {
  system: string;
  specialists: Specialist[];
}

/** The built-in tools a specialist may be given. */
const SPECIALIST_BUILT_INS = new Set(['WebSearch', 'WebFetch', 'Read']);

/** The roles a subagent's name maps to; any other name is a researcher. */
const ROLES: ReadonlySet<string> = new Set<SubagentRole>(['researcher', 'analyst', 'executor', 'risk', 'builder']);

/**
 * The role of a subagent by its type name.
 *
 * @param name The SDK's `subagent_type`.
 * @returns The role, `researcher` for a name that is not one.
 */
export function roleOf(name: string): SubagentRole {
  switch (name) {
    case 'analyst':
    case 'executor':
    case 'risk':
    case 'builder':
    case 'researcher':
      return name;
    default:
      return 'researcher';
  }
}

/**
 * Splits a Markdown file into its frontmatter fields and its body.
 *
 * @param source The file.
 * @returns The fields (`key: value` lines) and the body without HTML comments.
 */
export function parseMarkdown(source: string): { fields: Record<string, string>; body: string } {
  const text = source.replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const fields: Record<string, string> = {};
  if (match?.[1]) {
    for (const line of match[1].split('\n')) {
      const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (kv?.[1]) fields[kv[1]] = (kv[2] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  const body = (match ? (match[2] ?? '') : text).replace(/<!--[\s\S]*?-->/g, '').trim();
  return { fields, body };
}

/**
 * Reads the agent folder.
 *
 * @param dir The `agent/` folder.
 * @param opts `awaTools`: the AWA tool names the runtime serves; `defaultModel`: a specialist's
 *   model where its file names none; `warn`: told of anything dropped.
 * @returns The definitions.
 * @throws When `principal/SYSTEM.md` cannot be read: an agent without its constitution must not run.
 */
export async function loadAgentDefinitions(
  dir: string,
  opts: { awaTools: readonly string[]; defaultModel: string; warn: (msg: string) => void },
): Promise<AgentDefinitions> {
  const system = parseMarkdown(await readFile(path.join(dir, 'principal', 'SYSTEM.md'), 'utf8')).body;
  const known = new Set(opts.awaTools);
  const folder = path.join(dir, 'specialists');
  let files: string[] = [];
  try {
    files = (await readdir(folder)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    opts.warn(`agent: no specialists folder at ${folder}; the principal works alone`);
  }
  const specialists: Specialist[] = [];
  for (const file of files) {
    const { fields, body } = parseMarkdown(await readFile(path.join(folder, file), 'utf8'));
    const name = fields.name || path.basename(file, '.md');
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !fields.description || !body) {
      opts.warn(`agent: ${file} needs a lowercase name, a description, and a prompt; skipped`);
      continue;
    }
    if (!ROLES.has(name)) opts.warn(`agent: specialist ${name} is not one of AWA's roles; it shows as a researcher`);
    const tools: string[] = [];
    for (const raw of (fields.tools ?? '').split(',').map((t) => t.trim()).filter(Boolean)) {
      if (SPECIALIST_BUILT_INS.has(raw)) tools.push(raw);
      else if (known.has(raw)) tools.push(`${AWA_TOOL_PREFIX}${raw}`);
      else opts.warn(`agent: specialist ${name} names tool ${raw}, which the runtime does not offer; dropped`);
    }
    specialists.push({ name, description: fields.description, prompt: body, model: fields.model || opts.defaultModel, tools });
  }
  return { system, specialists };
}
