/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The footer: the wordmark and brand idea, the link columns, and the disclaimer every page about
 * money owes its readers.
 * @module
 */
import { CATALOG } from '@awa/core';
import { AppIcon, GithubMark, Wordmark } from '../components/Brand.tsx';
import { APP_URL, CONTRIBUTING_URL, GITHUB_URL, LICENSE_URL, SECTIONS, SIGN_IN_URL } from '../links.ts';

const COLUMNS: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  { title: 'Product', links: [...SECTIONS.map((s) => ({ label: s.label, href: `#${s.id}` })), { label: 'Open source', href: '#open-source' }] },
  {
    title: 'Open source',
    links: [
      { label: 'GitHub', href: GITHUB_URL, external: true },
      { label: 'Contribute', href: CONTRIBUTING_URL, external: true },
      { label: 'License (MPL-2.0)', href: LICENSE_URL, external: true },
    ],
  },
  {
    title: 'Account',
    links: [
      { label: 'Start free', href: APP_URL },
      { label: 'Sign in', href: SIGN_IN_URL },
    ],
  },
];

/**
 * Renders the site footer.
 *
 * @returns A `footer` landmark.
 */
export function Footer() {
  return (
    <footer className="bg-midnight text-white">
      <div className="mx-auto max-w-7xl px-4 pt-16 pb-10 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-[1.3fr_2fr]">
          <div>
            <div className="flex items-center gap-3">
              <AppIcon className="size-10" />
              <Wordmark subline />
            </div>
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-white/55">{CATALOG.idea}</p>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center gap-2 rounded-full text-sm text-white/60 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-amber"
            >
              <GithubMark />
              larvuz2/Awa
            </a>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-3">
            {COLUMNS.map((col) => (
              <div key={col.title}>
                <h2 className="text-[0.68rem] font-semibold tracking-[0.22em] text-white/40 uppercase">{col.title}</h2>
                <ul className="mt-4 space-y-3">
                  {col.links.map((l) => (
                    <li key={l.label}>
                      <a
                        href={l.href}
                        target={l.external ? '_blank' : undefined}
                        rel={l.external ? 'noopener noreferrer' : undefined}
                        className="rounded text-sm text-white/70 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-amber"
                      >
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-14 border-t border-white/10 pt-8 text-xs leading-relaxed text-white/45">
          <p className="max-w-3xl">
            AWA is software, not a financial advisor, and nothing here is financial advice. Results are not guaranteed; you can lose money, and crypto prices can move
            fast. Digital dollars (USDC) are not a bank deposit and are not insured. Which coins you can use, and what your agent may do with them, depends on where you
            live. Paper mode uses simulated capital. Examples on this page are illustrations in paper mode, not results.
          </p>
          <p className="mt-4">© 2026 AWA contributors · AWA™ · Open source under MPL-2.0 · Powered by Claude</p>
        </div>
      </div>
    </footer>
  );
}
