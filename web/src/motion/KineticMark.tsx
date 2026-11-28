/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The kinetic identity: the mark as a swarm of dots that regroups into another shape and back.
 *
 * 180 dots sit evenly along the mark; each travels to the dot of the same index on the target
 * shape ({@link KINETIC}), so the swarm never crosses itself. A cycle holds the mark, morphs out,
 * holds the shape, and morphs home; the dots lift a little on a sine wave mid-flight, which is what
 * makes it read as alive rather than tweened. The dots are moved by writing attributes in one
 * `requestAnimationFrame` loop per component, and the loop stops when the component is hidden,
 * paused, or the visitor prefers reduced motion.
 * @module
 */
import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { KINETIC, MARK_POLYLINE, sample, type KineticShape } from './marks.ts';

/** Props of {@link KineticMark}. */
export interface KineticMarkProps {
  shape: KineticShape;
  /** `loop` cycles forever; `once` morphs to the shape and stays there. */
  mode?: 'loop' | 'once';
  /** Length of one full cycle in milliseconds. */
  period?: number;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

const DOTS = 180;
const BASE = sample([MARK_POLYLINE], DOTS);
const BASE_RADIUS = 15;

/** Smoothstep easing. */
const smooth = (x: number) => x * x * (3 - 2 * x);

/**
 * The morph amount, 0 (mark) to 1 (shape), at a point of the cycle.
 *
 * @param t Phase, 0..1.
 */
function morphAt(t: number): number {
  if (t < 0.18) return 0;
  if (t < 0.42) return smooth((t - 0.18) / 0.24);
  if (t < 0.65) return 1;
  if (t < 0.9) return 1 - smooth((t - 0.65) / 0.25);
  return 0;
}

/**
 * Renders the swarm.
 *
 * @returns An inline SVG filled with `currentColor`.
 */
export function KineticMark({ shape, mode = 'loop', period = 6400, paused = false, className, style, title }: KineticMarkProps) {
  const group = useRef<SVGGElement>(null);
  const target = useMemo(() => sample(KINETIC[shape].lines, DOTS), [shape]);
  const radius = KINETIC[shape].radius;

  useEffect(() => {
    const g = group.current;
    if (!g) return;
    const dots = Array.from(g.children) as SVGCircleElement[];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const draw = (m: number) => {
      for (let j = 0; j < dots.length; j++) {
        const a = BASE[j];
        const b = target[j];
        const lift = Math.sin(Math.PI * m) * Math.sin(j * 0.065) * 7;
        dots[j].setAttribute('cx', (a[0] + (b[0] - a[0]) * m).toFixed(2));
        dots[j].setAttribute('cy', (a[1] + (b[1] - a[1]) * m + lift).toFixed(2));
        dots[j].setAttribute('r', (BASE_RADIUS + (radius - BASE_RADIUS) * m).toFixed(2));
      }
    };
    if (reduced) {
      draw(mode === 'once' ? 1 : 0);
      return;
    }
    let raf = 0;
    let start = 0;
    const frame = (now: number) => {
      if (!start) start = now;
      const elapsed = now - start;
      if (mode === 'once') {
        const m = smooth(Math.min(1, elapsed / (period * 0.3)));
        draw(m);
        if (m < 1) raf = requestAnimationFrame(frame);
        return;
      }
      draw(morphAt((elapsed / period) % 1));
      raf = requestAnimationFrame(frame);
    };
    if (paused) draw(mode === 'once' ? 1 : 0);
    else raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, radius, mode, period, paused]);

  return (
    <svg
      viewBox="0 0 344 150"
      className={className}
      style={style}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      overflow="visible"
    >
      <g ref={group} fill="currentColor">
        {BASE.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={BASE_RADIUS} />
        ))}
      </g>
    </svg>
  );
}
