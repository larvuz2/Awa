/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The heading block every section opens with: a wide-tracked eyebrow, the headline, and a one- or
 * two-sentence lede, on a light or a dark surface.
 * @module
 */
import type { ReactNode } from 'react';

/** Props of {@link SectionHeader}. */
export interface SectionHeaderProps {
  /** The id of the heading, for the section's `aria-labelledby`. */
  id: string;
  eyebrow: string;
  title: ReactNode;
  lede?: ReactNode;
  /** The surface the block sits on. */
  tone?: 'light' | 'dark';
  align?: 'center' | 'left';
}

/**
 * Renders a section's eyebrow, `h2`, and lede.
 *
 * @returns The heading block, centered by default.
 */
export function SectionHeader({ id, eyebrow, title, lede, tone = 'light', align = 'center' }: SectionHeaderProps) {
  const dark = tone === 'dark';
  return (
    <div className={align === 'center' ? 'mx-auto max-w-3xl text-center' : 'max-w-2xl'}>
      <p className={`text-[0.7rem] font-semibold tracking-[0.28em] uppercase ${dark ? 'text-amber' : 'text-violet'}`}>{eyebrow}</p>
      <h2 id={id} className={`mt-4 text-[2.15rem] leading-[1.02] font-semibold tracking-[-0.04em] text-balance sm:text-5xl ${dark ? 'text-white' : 'text-midnight'}`}>
        {title}
      </h2>
      {lede && <p className={`mt-5 text-base leading-relaxed text-pretty sm:text-lg ${dark ? 'text-white/65' : 'text-midnight/60'}`}>{lede}</p>}
    </div>
  );
}
