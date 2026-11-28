/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What the agent can do, as the brand's product icon set: Invest, Predict, Work, Build, Discover,
 * Allocate, Protect, and Grow, each with one plain line. The tiles use the app icon's look (white
 * glyph on a dark tile that takes the brand gradient on hover).
 * @module
 */
import { BarChart, Box, Briefcase, Crosshair, Layers, RefreshCw, Shield, Sparkles, type LucideIcon } from 'lucide-react';
import { SectionHeader } from '../components/SectionHeader.tsx';

const CAPABILITIES: { icon: LucideIcon; name: string; body: string }[] = [
  { icon: BarChart, name: 'Invest', body: 'Builds simple, diversified positions and keeps them balanced.' },
  { icon: Box, name: 'Predict', body: 'Prices real-world events and takes small positions where legal.' },
  { icon: Briefcase, name: 'Work', body: 'Finds paid tasks it can deliver, then delivers them.' },
  { icon: Layers, name: 'Build', body: 'Makes templates, guides, tools, and sites people pay for.' },
  { icon: Crosshair, name: 'Discover', body: 'Spots demand that nobody is serving well yet.' },
  { icon: RefreshCw, name: 'Allocate', body: 'Moves money toward what works and away from what doesn’t.' },
  { icon: Shield, name: 'Protect', body: 'Keeps your reserve untouched and every loss capped.' },
  { icon: Sparkles, name: 'Grow', body: 'Reinvests verified earnings so they can compound.' },
];

/**
 * Renders the capabilities grid.
 *
 * @returns A section of eight capability tiles.
 */
export function Capabilities() {
  return (
    <section aria-labelledby="capabilities-title" className="bg-white py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="capabilities-title"
          eyebrow="What it can do"
          title="Eight ways your agent puts money to work."
          lede="It picks the mix that fits your goal and your limits, and changes course when the results say so."
        />
        <ul className="mt-14 grid grid-cols-2 gap-px overflow-hidden rounded-[26px] bg-midnight/8 ring-1 ring-midnight/8 sm:grid-cols-2 lg:grid-cols-4">
          {CAPABILITIES.map(({ icon: Icon, name, body }) => (
            <li key={name} className="group flex flex-col gap-4 bg-white p-4 transition-colors hover:bg-mist/60 sm:p-7">
              <span
                aria-hidden="true"
                className="relative grid size-11 place-items-center sm:size-12 overflow-hidden rounded-[14px] bg-midnight text-white shadow-[0_10px_24px_-12px_rgb(11_11_18/0.7)]"
              >
                <span className="awa-gradient absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
                <Icon className="relative size-5" strokeWidth={2.1} />
              </span>
              <h3 className="text-lg font-semibold tracking-[-0.02em] text-midnight">{name}</h3>
              <p className="-mt-2 text-[0.84rem] leading-relaxed text-midnight/60 sm:text-[0.92rem]">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
