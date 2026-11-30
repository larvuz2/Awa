/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Where the agent works: the venues the platform runs for every account, read from the catalog
 * (`CATALOG.venues`), so the page lists exactly what the app's Settings lets a user allow or turn
 * off, with each one's own description and whether it runs today or is coming.
 *
 * Under them, what the agent does across the venues, as the brand's product icons on dark tiles:
 * the same verbs as before (protect, allocate, grow), now said of digital dollars.
 * @module
 */
import { CATALOG, type Venue } from '@awa/core';
import { PiggyBank, RefreshCw, Shield, Sparkles, Target, type LucideIcon } from 'lucide-react';
import { CoinIcon } from '../../shared/CoinIcon.tsx';
import { SectionHeader } from '../components/SectionHeader.tsx';

/** The glyph of each kind of venue that does not trade a coin of its own. */
const KIND_ICON: Partial<Record<Venue['kind'], LucideIcon>> = { yield: PiggyBank, prediction: Target };

/** What the agent does across the venues. */
const VERBS: { icon: LucideIcon; name: string; body: string }[] = [
  { icon: Shield, name: 'Protect', body: 'Keeps your reserve in digital dollars, untouched, and caps every loss.' },
  { icon: RefreshCw, name: 'Allocate', body: 'Moves money toward what works and back to savings when it stops.' },
  { icon: Sparkles, name: 'Grow', body: 'Reinvests verified results, within your limits, so they compound.' },
];

/**
 * A venue's picture: the coin it trades, or its kind's glyph on a dark tile.
 *
 * @returns A decorative element.
 */
function VenueMark({ venue }: { venue: Venue }) {
  const coin = venue.kind === 'swap' && venue.id.startsWith('swap-') ? venue.id.slice(5).toUpperCase() : null;
  if (coin) return <CoinIcon asset={coin} className="size-12" />;
  const Icon = KIND_ICON[venue.kind] ?? Target;
  return (
    <span className="relative grid size-12 place-items-center overflow-hidden rounded-[14px] bg-midnight text-white shadow-[0_10px_24px_-12px_rgb(11_11_18/0.7)]">
      <span className="awa-gradient absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
      <Icon className="relative size-5" strokeWidth={2.1} />
    </span>
  );
}

/**
 * Renders the venues.
 *
 * @returns The `#venues` section.
 */
export function Venues() {
  return (
    <section id="venues" aria-labelledby="venues-title" className="bg-white py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="venues-title"
          eyebrow="Where your agent works"
          title="Run by AWA. Nothing for you to connect."
          lede="Your agent puts money to work only in these places, which AWA runs for every account. Turn any of them off in Settings and the risk engine refuses every move there."
        />
        <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CATALOG.venues.map((v) => (
            <li key={v.id} className="group flex flex-col gap-4 rounded-[24px] bg-mist/70 p-6 ring-1 ring-midnight/6 transition-shadow hover:shadow-[0_30px_60px_-30px_rgb(11_11_18/0.35)]">
              <div className="flex items-start justify-between gap-3">
                <span aria-hidden="true">
                  <VenueMark venue={v} />
                </span>
                {v.status === 'live' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-gain/12 px-2.5 py-1 text-[0.68rem] font-semibold text-[#139a5e] ring-1 ring-gain/25">
                    <span className="lp-live-dot size-1.5 rounded-full bg-gain" aria-hidden="true" />
                    Live
                  </span>
                ) : (
                  <span className="rounded-full bg-midnight/6 px-2.5 py-1 text-[0.68rem] font-semibold text-midnight/55">Coming soon</span>
                )}
              </div>
              <h3 className="text-lg font-semibold tracking-[-0.02em] text-midnight">{v.name}</h3>
              <p className="-mt-2 text-[0.92rem] leading-relaxed text-midnight/60">{v.description}</p>
            </li>
          ))}
        </ul>
        <ul className="mt-5 grid gap-px overflow-hidden rounded-[24px] bg-midnight/8 ring-1 ring-midnight/8 sm:grid-cols-3">
          {VERBS.map(({ icon: Icon, name, body }) => (
            <li key={name} className="flex items-start gap-4 bg-white p-6">
              <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-violet/8 text-violet">
                <Icon className="size-[18px]" />
              </span>
              <span>
                <span className="block font-semibold tracking-[-0.01em] text-midnight">{name}</span>
                <span className="mt-1 block text-sm leading-snug text-midnight/55">{body}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
