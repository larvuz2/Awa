/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The few hooks the landing page's live pieces share: whether the visitor prefers reduced motion,
 * whether an element is on screen, and a number that eases to its new value.
 *
 * The live pieces (the hero's earnings card, the demo's approval flow) tick only while they are on
 * screen and never under `prefers-reduced-motion`, where they show their final state at once, so a
 * visitor who asked for stillness reads the same content without anything moving.
 * @module
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

const REDUCED = '(prefers-reduced-motion: reduce)';

/**
 * Whether the visitor prefers reduced motion, kept current if the setting changes.
 *
 * @returns `true` under `prefers-reduced-motion: reduce`.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia(REDUCED).matches);
  useEffect(() => {
    const query = window.matchMedia(REDUCED);
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

/**
 * Whether an element is at least partly on screen.
 *
 * @param ref The element to watch.
 * @param rootMargin Grows (or shrinks) the viewport the element is tested against.
 * @returns `true` while the element intersects the viewport.
 */
export function useInView(ref: RefObject<Element | null>, rootMargin = '0px'): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, rootMargin]);
  return inView;
}

/**
 * A number that eases from its last value to `target` over `ms`, for amounts that change in front
 * of the visitor.
 *
 * @param target The value to arrive at.
 * @param ms How long the ease takes; the value jumps when the visitor prefers reduced motion.
 * @returns The value to show this frame.
 */
export function useTweened(target: number, ms = 700): number {
  const reduced = useReducedMotion();
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reduced) {
      from.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    let raf = 0;
    const frame = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - (1 - t) ** 3;
      const next = origin + (target - origin) * eased;
      from.current = next;
      setValue(next);
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, reduced]);
  return value;
}
