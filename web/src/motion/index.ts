/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * AWA's motion identity: the mark and its motions ({@link AwaMark}), the kinetic swarm
 * ({@link KineticMark}), and the agent-state mapping ({@link AgentMotion}, {@link AwaLoader}).
 * Its keyframes live in `motion.css`, imported by `styles.css`.
 * @module
 */
export { AwaMark, type AwaMarkProps, type MarkMotion } from './AwaMark.tsx';
export { KineticMark, type KineticMarkProps } from './KineticMark.tsx';
export { AgentMotion, AwaLoader, STATE_LABEL, STATE_MOTION, type AgentMotionProps } from './AgentMotion.tsx';
export { KINETIC, MARK, type KineticShape } from './marks.ts';
