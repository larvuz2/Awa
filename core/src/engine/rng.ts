/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A small seeded pseudo-random generator (mulberry32) and the draws the engine makes with it.
 *
 * The paper market, the scripted runtime, the seeded history, and the generated art all draw from
 * one of these rather than `Math.random`, so a seed reproduces a whole demo and a test asserts on
 * exact outcomes. Mulberry32 is 32 bits of state, fast, and plenty for simulation; it is not a
 * cryptographic generator and nothing here needs one.
 * @module
 */

/** A seeded source of draws. */
export interface Rng {
  /** A float in [0, 1). */
  next(): number;
  /** A float in [lo, hi). */
  range(lo: number, hi: number): number;
  /** An integer in [lo, hi], both ends included. */
  int(lo: number, hi: number): number;
  /** True with probability `p`. */
  chance(p: number): boolean;
  /** One element of a non-empty list. */
  pick<T>(list: readonly T[]): T;
  /** Up to `n` distinct elements, in a random order. */
  sample<T>(list: readonly T[], n: number): T[];
}

/**
 * Hashes text to a 32-bit seed (FNV-1a), so a user id or a title picks a stable stream.
 *
 * @param text Anything.
 * @returns An unsigned 32-bit integer.
 */
export function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Creates a generator.
 *
 * @param seed Any integer; equal seeds give equal streams.
 * @returns The generator.
 */
export function createRng(seed: number): Rng {
  let a = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => lo + Math.floor((hi - lo + 1) * next()),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    sample: (list, n) => {
      const copy = list.slice();
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy.slice(0, Math.max(0, n));
    },
  };
  return rng;
}
