/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The sticky top bar: the app icon and wordmark, the section links, and the two account actions.
 *
 * It is transparent over the hero and turns into frosted white once the page scrolls, so the hero
 * reads as one surface. Below the `md` breakpoint the links fold into a menu button that opens a
 * panel; the panel closes when a link is followed or Escape is pressed, and "Start free" stays
 * visible in the bar at every width.
 * @module
 */
import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppIcon, Wordmark } from '../components/Brand.tsx';
import { CtaLink } from '../components/Button.tsx';
import { APP_URL, SECTIONS, SIGN_IN_URL } from '../links.ts';

/**
 * Renders the site header and its navigation.
 *
 * @returns A `header` landmark holding the primary `nav`.
 */
export function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const solid = scrolled || open;
  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-[background-color,box-shadow,backdrop-filter] duration-300 ${solid ? 'bg-white/80 shadow-[0_1px_0_rgb(11_11_18/0.07)] backdrop-blur-xl backdrop-saturate-150' : 'bg-transparent'}`}
    >
      <nav aria-label="Primary" className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6 lg:px-8">
        <a href="#top" className="flex items-center gap-2.5 rounded-lg text-midnight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet" aria-label="AWA, back to top">
          <AppIcon className="size-8" />
          <span className="hidden sm:block">
            <Wordmark subline />
          </span>
          <span className="sm:hidden">
            <Wordmark />
          </span>
        </a>
        <ul className="ml-4 hidden items-center gap-1 md:flex">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                className="rounded-full px-3 py-2 text-sm font-medium text-midnight/65 transition-colors hover:text-midnight focus-visible:outline-2 focus-visible:outline-violet"
              >
                {s.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="ml-auto flex items-center gap-2">
          <a
            href={SIGN_IN_URL}
            className="hidden rounded-full px-3 py-2 text-sm font-medium text-midnight/70 transition-colors hover:text-midnight focus-visible:outline-2 focus-visible:outline-violet sm:inline-block"
          >
            Sign in
          </a>
          <CtaLink href={APP_URL}>Start free</CtaLink>
          <button
            type="button"
            className="grid size-10 place-items-center rounded-full text-midnight ring-1 ring-midnight/10 focus-visible:outline-2 focus-visible:outline-violet md:hidden"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen(!open)}
          >
            {open ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
          </button>
        </div>
      </nav>
      {open && (
        <div id="mobile-menu" className="border-t border-midnight/6 bg-white/95 px-4 pt-2 pb-5 backdrop-blur-xl md:hidden">
          <ul className="flex flex-col">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  onClick={() => setOpen(false)}
                  className="block rounded-xl px-3 py-3 text-base font-medium text-midnight focus-visible:outline-2 focus-visible:outline-violet"
                >
                  {s.label}
                </a>
              </li>
            ))}
            <li>
              <a href={SIGN_IN_URL} className="block rounded-xl px-3 py-3 text-base font-medium text-midnight/70 focus-visible:outline-2 focus-visible:outline-violet">
                Sign in
              </a>
            </li>
          </ul>
        </div>
      )}
    </header>
  );
}
