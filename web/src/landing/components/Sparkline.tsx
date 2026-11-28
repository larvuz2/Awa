/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A net-worth line: the series scaled into its box, stroked in the brand gradient over an amber
 * wash, with a dot on the latest value. It is drawn as one SVG path, so a new point re-renders the
 * path and nothing else.
 * @module
 */
import { useId } from 'react';

/** Props of {@link Sparkline}. */
export interface SparklineProps {
  /** The series, oldest first; at least two values. */
  values: readonly number[];
  className?: string;
  /** The accessible description of the chart; without one it is decorative. */
  label?: string;
}

const W = 320;
const H = 96;
const PAD = 6;

/**
 * Renders the series as an area chart.
 *
 * @returns An SVG that scales with its box, keeping its proportions.
 */
export function Sparkline({ values, className = '', label }: SparklineProps) {
  const id = `lp${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((v, i): [number, number] => [
    PAD + (i * (W - PAD * 2)) / Math.max(1, values.length - 1),
    PAD + (1 - (v - min) / span) * (H - PAD * 2),
  ]);
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${line} L${W - PAD} ${H} L${PAD} ${H} Z`;
  const [lx, ly] = points[points.length - 1];
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient id={`${id}s`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#7a00ff" />
          <stop offset=".55" stopColor="#ff4b6e" />
          <stop offset="1" stopColor="#ff8a00" />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ff8a00" stopOpacity=".32" />
          <stop offset="1" stopColor="#ff4b6e" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id}f)`} />
      <path d={line} fill="none" stroke={`url(#${id}s)`} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={lx} cy={ly} r="4" fill="#ffe5a6" stroke="#ff8a00" strokeWidth="2" />
    </svg>
  );
}
