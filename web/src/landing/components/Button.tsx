/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The landing page's call-to-action link, in the four looks the page needs: the solid primary on a
 * light surface (Midnight) and on a dark one (white), and the quiet outline beside each. Every CTA is
 * an anchor, not a button, because each one goes somewhere: the app, a plan, a section, or GitHub.
 * @module
 */
import type { ReactNode } from 'react';

/** The look of a {@link CtaLink}. */
export type CtaVariant = 'primary' | 'secondary' | 'primary-dark' | 'secondary-dark';

/** Props of {@link CtaLink}. */
export interface CtaLinkProps {
  href: string;
  variant?: CtaVariant;
  size?: 'md' | 'lg';
  /** Opens in a new tab, for links that leave the site. */
  external?: boolean;
  className?: string;
  children: ReactNode;
}

const LOOK: Record<CtaVariant, string> = {
  primary:
    'bg-midnight text-white shadow-[0_1px_0_rgb(255_255_255/0.12)_inset,0_10px_30px_-10px_rgb(122_0_255/0.55)] hover:shadow-[0_1px_0_rgb(255_255_255/0.12)_inset,0_14px_36px_-10px_rgb(255_75_110/0.7)] focus-visible:outline-violet',
  secondary: 'bg-white text-midnight ring-1 ring-midnight/12 hover:ring-midnight/30 hover:bg-mist focus-visible:outline-violet',
  'primary-dark': 'bg-white text-midnight shadow-[0_10px_40px_-12px_rgb(255_138_0/0.7)] hover:bg-dawn focus-visible:outline-amber',
  'secondary-dark': 'bg-white/5 text-white ring-1 ring-white/15 hover:bg-white/10 hover:ring-white/30 focus-visible:outline-amber',
};

/**
 * Renders a call-to-action link.
 *
 * @returns An anchor styled as a pill button with a visible focus ring.
 */
export function CtaLink({ href, variant = 'primary', size = 'md', external = false, className = '', children }: CtaLinkProps) {
  const sizing = size === 'lg' ? 'h-12 px-6 text-[0.95rem]' : 'h-10 px-4 text-sm';
  return (
    <a
      href={href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      className={`group inline-flex items-center justify-center gap-2 rounded-full font-semibold tracking-[-0.01em] whitespace-nowrap transition-[background-color,box-shadow,color] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 ${sizing} ${LOOK[variant]} ${className}`}
    >
      {children}
    </a>
  );
}
