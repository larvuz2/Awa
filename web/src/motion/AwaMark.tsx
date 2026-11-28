/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The AWA mark and its motion identity, as one SVG component.
 *
 * Each motion fills the mark's stroke differently and stays inside its silhouette (the colored
 * layers are masked by the stroke), so the mark reads the same in every state:
 *
 * | Motion | What moves | Plays when |
 * | --- | --- | --- |
 * | `idle` | nothing: the static isotype | the agent sleeps |
 * | `horizon` | a dawn gradient rising through the stroke | loading |
 * | `neural` | the crests breathing between two poses, a glow running along | thinking |
 * | `pixel` | a field of colored pixels ascending | researching |
 * | `chromatic` | the brand spectrum flowing diagonally | spawning subagents |
 * | `pulse` | a bright comet travelling the stroke | executing |
 * | `shader` | two soft lights drifting inside | deep reasoning |
 *
 * The ink of the stroke is `currentColor`, so the mark is dark on a light surface and light on a
 * dark one with no prop. Animations are SVG SMIL and CSS, so they cost no script per frame, and they
 * stop under `prefers-reduced-motion` (the mark then shows its first frame).
 * @module
 */
import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { MARK, MARK_HIGH_MIDDLE, MARK_HIGH_SIDES, MARK_VIEWBOX } from './marks.ts';

/** A motion of the mark. */
export type MarkMotion = 'idle' | 'horizon' | 'neural' | 'pixel' | 'chromatic' | 'pulse' | 'shader';

/** Props of {@link AwaMark}. */
export interface AwaMarkProps {
  /** Which motion plays; `idle` by default. */
  motion?: MarkMotion;
  /** Playback rate: 2 is twice as fast. */
  speed?: number;
  /** Freezes the animation where it is. */
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
  /** An accessible name; without one the mark is decorative. */
  title?: string;
}

/** The pixel palette of `pixel`, violet to dawn. */
const PIXELS = ['#6d21ff', '#a52aff', '#ff3d78', '#ff8500', '#ffcf72'];

/**
 * The mark's stroke.
 *
 * @param stroke Paint for the stroke.
 * @param children Animation elements.
 */
function Stroke({ stroke, width = 32, children, dash }: { stroke: string; width?: number; children?: ReactNode; dash?: string }) {
  return (
    <path
      d={MARK}
      fill="none"
      stroke={stroke}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dash}
    >
      {children}
    </path>
  );
}

/**
 * Renders the mark with a motion.
 *
 * @returns An inline SVG that scales to its box (set a width or height with `className`).
 */
export function AwaMark({ motion = 'idle', speed = 1, paused = false, className, style, title }: AwaMarkProps) {
  const id = `awa${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const ref = useRef<SVGSVGElement>(null);
  const dur = (seconds: number) => `${seconds / Math.max(0.05, speed)}s`;

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (paused || reduced) svg.pauseAnimations();
    else svg.unpauseAnimations();
  }, [paused, motion]);

  const mask = (
    <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="0" y="-20" width="344" height="155">
      <Stroke stroke="white" />
    </mask>
  );

  let defs: ReactNode = null;
  let body: ReactNode;
  switch (motion) {
    case 'idle':
      body = <Stroke stroke="currentColor" />;
      break;
    case 'horizon':
      defs = (
        <linearGradient id={id} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#ff8a00" />
          <stop offset=".28" stopColor="#ffda8b" />
          <stop offset=".48" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" />
          <animateTransform attributeName="gradientTransform" type="translate" values="0 .65;0 -.75;0 .65" dur={dur(3.8)} repeatCount="indefinite" />
        </linearGradient>
      );
      body = <Stroke stroke={`url(#${id})`} />;
      break;
    case 'neural':
      defs = (
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="-344" y1="0" x2="0" y2="0">
          <stop offset="0" stopColor="currentColor" />
          <stop offset=".5" stopColor="#ff8200" />
          <stop offset="1" stopColor="currentColor" />
          <animateTransform attributeName="gradientTransform" type="translate" values="0 0;688 0" dur={dur(2.4)} repeatCount="indefinite" />
        </linearGradient>
      );
      body = (
        <path d={MARK} fill="none" stroke={`url(#${id})`} strokeWidth={32} strokeLinecap="round" strokeLinejoin="round">
          <animate attributeName="d" values={`${MARK};${MARK_HIGH_MIDDLE};${MARK_HIGH_SIDES};${MARK}`} dur={dur(4.8)} repeatCount="indefinite" calcMode="spline" keySplines=".45 0 .55 1;.45 0 .55 1;.45 0 .55 1" />
        </path>
      );
      break;
    case 'pixel': {
      const rects: ReactNode[] = [];
      for (let y = 0; y < 9; y++) {
        for (let x = 0; x < 23; x++) {
          rects.push(
            <rect
              key={`${x}-${y}`}
              className="awa-pixel"
              x={x * 15}
              y={y * 15 - 15}
              width={13}
              height={13}
              rx={2}
              fill={PIXELS[(x + y) % PIXELS.length]}
              style={{ animationDelay: `${-(8 - y) * 0.23 - x * 0.025}s`, animationDuration: dur(2.8), animationPlayState: paused ? 'paused' : undefined }}
            />,
          );
        }
      }
      body = (
        <>
          <Stroke stroke="currentColor" />
          <g mask={`url(#${id}m)`}>{rects}</g>
        </>
      );
      break;
    }
    case 'chromatic':
      defs = (
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1" spreadMethod="reflect">
          <stop stopColor="#35108b" />
          <stop offset=".3" stopColor="#7a00ff" />
          <stop offset=".65" stopColor="#ff3b70" />
          <stop offset="1" stopColor="#ffb22e" />
          <animateTransform attributeName="gradientTransform" type="translate" values="-1 0;1 0;-1 0" dur={dur(5)} repeatCount="indefinite" />
        </linearGradient>
      );
      body = <Stroke stroke={`url(#${id})`} />;
      break;
    case 'pulse':
      body = (
        <>
          <Stroke stroke="currentColor" />
          <g mask={`url(#${id}m)`}>
            <Stroke stroke="#ff8a00" width={34} dash="55 500">
              <animate attributeName="stroke-dashoffset" values="60;-495" dur={dur(2.8)} repeatCount="indefinite" />
            </Stroke>
            <Stroke stroke="#ffe1a0" width={8} dash="22 533">
              <animate attributeName="stroke-dashoffset" values="44;-511" dur={dur(2.8)} repeatCount="indefinite" />
            </Stroke>
          </g>
        </>
      );
      break;
    case 'shader':
      defs = (
        <>
          <radialGradient id={`${id}a`}>
            <stop stopColor="#fff1ba" />
            <stop offset=".35" stopColor="#ff8a00" />
            <stop offset="1" stopColor="#ff3b70" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${id}b`}>
            <stop stopColor="#aa77ff" />
            <stop offset="1" stopColor="#6200ff" stopOpacity="0" />
          </radialGradient>
        </>
      );
      body = (
        <>
          <Stroke stroke="currentColor" />
          <g mask={`url(#${id}m)`}>
            <ellipse cx="170" cy="120" rx="135" ry="100" fill={`url(#${id}a)`}>
              <animate attributeName="cy" values="130;25;130" dur={dur(5.5)} repeatCount="indefinite" />
              <animate attributeName="cx" values="60;280;60" dur={dur(5.5)} repeatCount="indefinite" />
            </ellipse>
            <ellipse cx="280" cy="35" rx="120" ry="95" fill={`url(#${id}b)`}>
              <animate attributeName="cx" values="280;40;280" dur={dur(5.5)} repeatCount="indefinite" />
            </ellipse>
          </g>
        </>
      );
      break;
  }

  return (
    <svg
      ref={ref}
      viewBox={MARK_VIEWBOX}
      className={className}
      style={style}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      overflow="visible"
    >
      <defs>
        {mask}
        {defs}
      </defs>
      {body}
    </svg>
  );
}
