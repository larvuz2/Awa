/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The net-worth curve: one series as an area chart, its line running the brand's gradient from
 * violet to amber over a faint wash.
 *
 * It is drawn as inline SVG sized to its box by a `ResizeObserver`, on a time scale (the engine
 * writes a point whenever the treasury changes, so points are irregular). One series needs no
 * legend: the panel's heading names it. Gridlines are three recessive hairlines at clean values,
 * the latest value carries an end dot ringed in the surface color, and a crosshair snaps to the
 * nearest point under the pointer or the arrow keys, with a readout that leads with the value. A
 * long history is thinned to at most {@link MAX_POINTS} evenly spaced points, always keeping the
 * first and the last, so the path stays cheap while the curve keeps its shape.
 * @module
 */
import { formatUsd, type EquityPoint } from '@awa/core';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { shortDate, shortDateTime } from '../../lib/format.ts';

/** The most points the path is drawn with. */
const MAX_POINTS = 240;

/** Thins a series to at most `max` points, keeping both ends. */
function thin(points: EquityPoint[], max: number): EquityPoint[] {
  if (points.length <= max) return points;
  const out: EquityPoint[] = [];
  const step = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

/**
 * Clean tick values over a range.
 *
 * @returns About `count` values on a 1, 2, or 5 step.
 */
function niceTicks(min: number, max: number, count: number): number[] {
  const span = Math.max(1, max - min);
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) ticks.push(v);
  return ticks;
}

/** Props of {@link EquityChart}. */
export interface EquityChartProps {
  points: EquityPoint[];
  height?: number;
}

/**
 * Renders the net-worth curve.
 *
 * @returns The chart, or a quiet line when there are fewer than two points.
 */
export function EquityChart({ points, height = 168 }: EquityChartProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = useMemo(() => thin(points, MAX_POINTS), [points]);

  const geometry = useMemo(() => {
    if (data.length < 2) return null;
    const pad = { top: 12, right: 46, bottom: 22, left: 2 };
    const t0 = Date.parse(data[0].at);
    const t1 = Date.parse(data[data.length - 1].at);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of data) {
      lo = Math.min(lo, p.totalCents);
      hi = Math.max(hi, p.totalCents);
    }
    const margin = Math.max((hi - lo) * 0.12, 500);
    lo -= margin;
    hi += margin;
    const iw = width - pad.left - pad.right;
    const ih = height - pad.top - pad.bottom;
    const x = (t: number) => pad.left + (t1 === t0 ? iw : ((t - t0) / (t1 - t0)) * iw);
    const y = (v: number) => pad.top + ih - ((v - lo) / (hi - lo)) * ih;
    const xy = data.map((p) => [x(Date.parse(p.at)), y(p.totalCents)] as const);
    const line = xy.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const area = `${line}L${xy[xy.length - 1][0].toFixed(1)},${pad.top + ih}L${xy[0][0].toFixed(1)},${pad.top + ih}Z`;
    const ticks = niceTicks(lo, hi, 3).map((v) => ({ v, y: y(v) }));
    return { pad, iw, ih, xy, line, area, ticks };
  }, [data, width, height]);

  if (!geometry) {
    return (
      <div ref={box} className="grid place-items-center rounded-xl border border-dashed border-line text-xs text-mist/40" style={{ height }}>
        The curve starts with your agent's first move.
      </div>
    );
  }

  const { pad, xy, line, area, ticks } = geometry;
  const last = xy[xy.length - 1];

  const pick = (clientX: number) => {
    const el = box.current;
    if (!el) return;
    const left = el.getBoundingClientRect().left;
    const px = clientX - left;
    let best = 0;
    for (let i = 1; i < xy.length; i++) if (Math.abs(xy[i][0] - px) < Math.abs(xy[best][0] - px)) best = i;
    setHover(best);
  };

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setHover((h) => {
      const from = h ?? xy.length - 1;
      return Math.max(0, Math.min(xy.length - 1, from + (e.key === 'ArrowLeft' ? -1 : 1)));
    });
  };

  const active = hover !== null ? data[hover] : null;
  const activeXY = hover !== null ? xy[hover] : null;
  const first = data[0];
  const change = data[data.length - 1].totalCents - first.totalCents;
  const tipLeft = activeXY ? Math.min(Math.max(activeXY[0], 64), width - 64) : 0;

  return (
    <div ref={box} className="relative select-none" style={{ height }}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label={`Net worth from ${formatUsd(first.totalCents)} on ${shortDate(first.at)} to ${formatUsd(data[data.length - 1].totalCents)}, ${change >= 0 ? 'up' : 'down'} ${formatUsd(Math.abs(change))}. Use the arrow keys to read points.`}
        onPointerMove={(e: PointerEvent<SVGSVGElement>) => pick(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
        className="block overflow-visible outline-none"
      >
        <defs>
          <linearGradient id={`${id}l`} gradientUnits="userSpaceOnUse" x1={pad.left} y1="0" x2={width - pad.right} y2="0">
            <stop offset="0" stopColor="#7a00ff" />
            <stop offset="0.55" stopColor="#ff4b6e" />
            <stop offset="1" stopColor="#ff8a00" />
          </linearGradient>
          <linearGradient id={`${id}a`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ff6a3d" stopOpacity="0.16" />
            <stop offset="1" stopColor="#7a00ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t.v}>
            <line x1={pad.left} x2={width - pad.right} y1={t.y} y2={t.y} stroke="#1e1e2a" strokeWidth={1} />
            <text x={width - pad.right + 8} y={t.y} dy="0.32em" className="fill-mist/35 text-[10px] tabular">
              {formatUsd(t.v, { compact: true }).replace(/\.00$/, '')}
            </text>
          </g>
        ))}
        <path d={area} fill={`url(#${id}a)`} />
        <path d={line} pathLength={1} fill="none" stroke={`url(#${id}l)`} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="awa-draw" />
        <text x={pad.left} y={height - 6} className="fill-mist/35 text-[10px]">
          {shortDate(first.at)}
        </text>
        <text x={width - pad.right} y={height - 6} textAnchor="end" className="fill-mist/35 text-[10px]">
          Now
        </text>
        {activeXY ? <line x1={activeXY[0]} x2={activeXY[0]} y1={pad.top - 4} y2={height - pad.bottom} stroke="#3a3a4d" strokeWidth={1} /> : null}
        <circle cx={last[0]} cy={last[1]} r={9} fill="#ff8a00" opacity={0.18} />
        <circle cx={last[0]} cy={last[1]} r={4} fill="#ff8a00" stroke="#0f0f17" strokeWidth={2} />
        {activeXY ? <circle cx={activeXY[0]} cy={activeXY[1]} r={4.5} fill="#f5f6f8" stroke="#0f0f17" strokeWidth={2} /> : null}
      </svg>
      {active && activeXY ? (
        <div
          className="pointer-events-none absolute top-0 -translate-x-1/2 -translate-y-[calc(100%+6px)] rounded-lg border border-line bg-surface-2/95 px-2.5 py-1.5 text-center shadow-xl backdrop-blur"
          style={{ left: tipLeft }}
        >
          <p className="text-[13px] font-semibold text-mist tabular">{formatUsd(active.totalCents)}</p>
          <p className="text-[10px] whitespace-nowrap text-mist/45">{shortDateTime(active.at)}</p>
        </div>
      ) : null}
    </div>
  );
}
