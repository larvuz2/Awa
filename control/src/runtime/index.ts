/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Picks what thinks: the Claude Agent SDK when `ANTHROPIC_API_KEY` is set, else core's scripted
 * runtime, which plays a believable agent with the real tools and no model, so the whole product
 * runs with no keys at all.
 *
 * A third runtime is planned and not built: one on Claude Managed Agents, where Anthropic hosts the
 * agent loop and its sandbox and the control plane would only create sessions and answer AWA's
 * tools as custom tools. It would implement the same {@link AgentRuntime}; the README says how.
 * @module
 */
import { ScriptedRuntime, TOOLS, type AgentRuntime } from '@awa/core';
import type { Config } from '../config.ts';
import type { ControlStore } from '../stores/types.ts';
import { ClaudeAgentRuntime, type RuntimeLog } from './claude.ts';
import { loadAgentDefinitions } from './specialists.ts';

export { ClaudeAgentRuntime } from './claude.ts';
export { TurnMapper } from './mapping.ts';

/**
 * Builds the configured runtime.
 *
 * @param config The configuration.
 * @param store The store, which keeps the agent's sessions.
 * @param log Where the runtime logs.
 * @returns The runtime.
 * @throws When the Agent SDK runtime is configured but the agent folder has no constitution.
 */
export async function createRuntime(config: Config, store: ControlStore, log: RuntimeLog): Promise<AgentRuntime> {
  if (!config.anthropic) return new ScriptedRuntime();
  const definitions = await loadAgentDefinitions(config.agent.dir, {
    awaTools: TOOLS.map((t) => t.name),
    defaultModel: config.agent.subagentModel,
    warn: (msg) => log.warn(msg),
  });
  return new ClaudeAgentRuntime({ agent: config.agent, anthropic: config.anthropic, store, definitions, tools: TOOLS, log });
}
