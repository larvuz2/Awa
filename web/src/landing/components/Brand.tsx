/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The brand's lockups as the landing page uses them: the app icon (the white mark on the
 * violet-to-amber gradient tile), the wordmark with its wide-tracked subline, the sunrise glow that
 * rises from beneath the mark, and the GitHub mark for repository links (lucide ships no brand
 * logos, so it is drawn here).
 * @module
 */
import type { CSSProperties } from 'react';
import { AwaMark, type MarkMotion } from '../../motion/index.ts';

/** Props of {@link AppIcon}. */
export interface AppIconProps {
  className?: string;
  /** The motion of the mark inside the tile. */
  motion?: MarkMotion;
}

/**
 * Renders the app icon: a rounded square with the brand gradient and the mark in white.
 *
 * @returns A decorative tile; size it with `className` (it keeps its square shape).
 */
export function AppIcon({ className = 'size-9', motion = 'idle' }: AppIconProps) {
  return (
    <span
      aria-hidden="true"
      className={`awa-gradient relative inline-grid aspect-square shrink-0 place-items-center overflow-hidden rounded-[28%] text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_6px_18px_-6px_rgb(122_0_255/0.6)] ${className}`}
    >
      <AwaMark motion={motion} className="w-[68%] translate-y-[4%]" />
    </span>
  );
}

/** Props of {@link Wordmark}. */
export interface WordmarkProps {
  /** Shows the "Autonomous Wealth Agent" subline under the name. */
  subline?: boolean;
  className?: string;
}

/**
 * Renders the wordmark: "AWA™" in tight bold type, optionally over the wide-tracked subline.
 *
 * @returns Inline text that takes its color from the surrounding text.
 */
export function Wordmark({ subline = false, className = '' }: WordmarkProps) {
  return (
    <span className={`inline-flex flex-col leading-none ${className}`}>
      <span className="text-[1.15rem] font-bold tracking-[-0.04em]">
        AWA<sup className="ml-px align-super text-[0.5em] font-medium tracking-normal">™</sup>
      </span>
      {subline && <span className="mt-1 text-[0.5rem] font-semibold tracking-[0.32em] uppercase opacity-60">Autonomous Wealth Agent</span>}
    </span>
  );
}

/** Props of {@link SunriseGlow}. */
export interface SunriseGlowProps {
  className?: string;
  style?: CSSProperties;
}

/**
 * Renders the sunrise: a dawn-to-amber-to-sunset glow that breathes slowly (`awa-sunrise`).
 *
 * Placed behind the mark, low, so the light appears to rise from beneath its troughs.
 *
 * @returns A decorative, absolutely positioned layer; position and size it with `className`.
 */
export function SunriseGlow({ className = '', style }: SunriseGlowProps) {
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute ${className}`} style={style}>
      <div className="awa-sunrise lp-sunrise size-full" />
    </div>
  );
}

/**
 * Renders the GitHub mark.
 *
 * @returns A decorative SVG in `currentColor`.
 */
export function GithubMark({ className = 'size-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className} fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}
