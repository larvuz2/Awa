/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The geometry of the AWA mark and of the kinetic identity's target shapes.
 *
 * The mark is one stroke: three crests and two troughs, round caps and joins, 32 units wide in a
 * 344×155 box. Its two alternative paths (`MARK_HIGH_MIDDLE`, `MARK_HIGH_SIDES`) are the poses
 * Neural Morph breathes between. The kinetic shapes are polylines the mark's dots travel to: a
 * stack (accumulation), rising bars (growth), five rings (multiplication), three widening arcs
 * (compounding), and an arrow (the growth arrow played when income is confirmed).
 * @module
 */

/** The mark at rest. */
export const MARK =
  'M 24 100 Q 42 72 63 35 Q 77 12 91 36 L 112 74 Q 124 95 138 73 L 159 35 Q 173 12 187 36 L 208 74 Q 220 95 234 73 L 255 35 Q 269 12 283 36 L 320 100';

/** The middle crest raised, the outer ones lowered. */
export const MARK_HIGH_MIDDLE =
  'M 24 100 Q 42 85 63 48 Q 77 25 91 49 L 112 83 Q 124 104 138 82 L 159 22 Q 173 -1 187 23 L 208 83 Q 220 104 234 82 L 255 48 Q 269 25 283 49 L 320 100';

/** The outer crests raised, the middle one lowered. */
export const MARK_HIGH_SIDES =
  'M 24 100 Q 42 59 63 22 Q 77 -1 91 23 L 112 65 Q 124 86 138 64 L 159 48 Q 173 25 187 49 L 208 65 Q 220 86 234 64 L 255 22 Q 269 -1 283 23 L 320 100';

/** The box the mark is drawn in, with room for its stroke and Neural Morph's overshoot. */
export const MARK_VIEWBOX = '0 -20 344 155';

/** A point. */
export type Point = readonly [number, number];

/** The mark as a polyline, for the kinetic dots. */
export const MARK_POLYLINE: Point[] = [
  [35, 105],
  [76, 40],
  [124, 105],
  [172, 40],
  [220, 105],
  [268, 40],
  [309, 105],
];

/** A kinetic shape's name. */
export type KineticShape = 'stack' | 'growth' | 'multiply' | 'compound' | 'arrow';

/** Each kinetic shape as polylines, and the dot radius it settles at. */
export const KINETIC: Record<KineticShape, { lines: Point[][]; radius: number }> = {
  stack: {
    radius: 13,
    lines: [
      [
        [104, 43],
        [240, 43],
      ],
      [
        [104, 75],
        [240, 75],
      ],
      [
        [104, 107],
        [240, 107],
      ],
    ],
  },
  growth: {
    radius: 14,
    lines: [55, 113, 172, 231, 289].map((x, i): Point[] => [
      [x, 111],
      [x, 95 - i * 19],
    ]),
  },
  multiply: {
    radius: 7.5,
    lines: Array.from({ length: 5 }, (_, j) =>
      Array.from({ length: 41 }, (_, i): Point => [62 + j * 55 + 17 * Math.cos((i * Math.PI) / 20), 75 + 17 * Math.sin((i * Math.PI) / 20)]),
    ),
  },
  compound: {
    radius: 15,
    lines: [
      [
        [46, 105],
        [78, 65],
        [110, 105],
      ],
      [
        [110, 105],
        [150, 48],
        [190, 105],
      ],
      [
        [190, 105],
        [244, 25],
        [298, 105],
      ],
    ],
  },
  arrow: {
    radius: 12,
    lines: [
      [
        [40, 115],
        [112, 75],
        [164, 94],
        [280, 24],
      ],
      [
        [224, 24],
        [280, 24],
        [280, 80],
      ],
    ],
  },
};

/**
 * Samples `n` points evenly along polylines, by arc length across all of them.
 *
 * Even spacing is what lets one dot of the mark travel to the dot of the same index of any target
 * shape and the swarm stay evenly spread on the way.
 *
 * @param lines The polylines.
 * @param n How many points.
 * @returns `n` points.
 */
export function sample(lines: readonly (readonly Point[])[], n = 180): Point[] {
  const segs: { a: Point; b: Point; l: number; start: number }[] = [];
  let total = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > 0) {
        segs.push({ a, b, l, start: total });
        total += l;
      }
    }
  }
  return Array.from({ length: n }, (_, i): Point => {
    const d = ((i + 0.5) * total) / n;
    const s = segs.find((x) => d < x.start + x.l) ?? segs[segs.length - 1];
    const t = (d - s.start) / s.l;
    return [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  });
}
