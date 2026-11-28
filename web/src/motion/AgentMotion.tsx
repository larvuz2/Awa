/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent's state as motion: one component the interface puts wherever it shows what the agent
 * is doing, plus the loader and the status words that go with each state.
 *
 * The mapping is the brand's: idle is the static isotype, thinking is Neural Morph, researching is
 * Pixel Ascension, executing is Intelligence Pulse, deep reasoning is Living Shader, spawning
 * subagents is Chromatic Flow, and confirmed income is the kinetic Growth Arrow. Loading anything
 * plays Horizon Rise.
 * @module
 */
import type { AgentState } from '@awa/core';
import type { CSSProperties } from 'react';
import { AwaMark, type MarkMotion } from './AwaMark.tsx';
import { KineticMark } from './KineticMark.tsx';

/** The mark motion of each state. */
export const STATE_MOTION: Record<AgentState, MarkMotion | 'growth-arrow'> = {
  idle: 'idle',
  thinking: 'neural',
  researching: 'pixel',
  executing: 'pulse',
  deep_reasoning: 'shader',
  spawning: 'chromatic',
  income: 'growth-arrow',
};

/** The word the interface shows beside the motion. */
export const STATE_LABEL: Record<AgentState, string> = {
  idle: 'Standing by',
  thinking: 'Thinking',
  researching: 'Researching',
  executing: 'Executing',
  deep_reasoning: 'Deep reasoning',
  spawning: 'Spawning specialists',
  income: 'Income confirmed',
};

/** Props of {@link AgentMotion}. */
export interface AgentMotionProps {
  state: AgentState;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * Plays the motion of an agent state.
 *
 * @returns The mark (or the growth arrow swarm), labeled with the state for assistive technology.
 */
export function AgentMotion({ state, paused, className, style }: AgentMotionProps) {
  const motion = STATE_MOTION[state];
  if (motion === 'growth-arrow') {
    return <KineticMark shape="arrow" mode="once" period={3200} paused={paused} className={className} style={style} title={STATE_LABEL[state]} />;
  }
  return <AwaMark motion={motion} paused={paused} className={className} style={style} title={STATE_LABEL[state]} />;
}

/** Props of {@link AwaLoader}. */
export interface AwaLoaderProps {
  label?: string;
  className?: string;
}

/**
 * The loading indicator: Horizon Rise with an optional caption.
 *
 * @returns A status region screen readers announce.
 */
export function AwaLoader({ label = 'Loading', className }: AwaLoaderProps) {
  return (
    <div role="status" className={`flex flex-col items-center gap-3 ${className ?? ''}`}>
      <AwaMark motion="horizon" className="w-24" />
      <span className="text-xs tracking-[0.2em] uppercase opacity-60">{label}</span>
    </div>
  );
}
