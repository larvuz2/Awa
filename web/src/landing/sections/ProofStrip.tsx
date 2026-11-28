/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The strip under the hero: the brand's four attributes (Drive, Intelligence, Control, Growth),
 * each stated as something the product does rather than a number it cannot back. No testimonials
 * and no revenue figures: the page claims only what the software does.
 * @module
 */
import { BarChart3, Layers, Shield, Zap, type LucideIcon } from 'lucide-react';

/** One attribute and what it means in the product. */
interface Attribute {
  name: string;
  icon: LucideIcon;
  claim: string;
  detail: string;
}

const ATTRIBUTES: Attribute[] = [
  { name: 'Drive', icon: Zap, claim: 'Works 24/7', detail: 'It wakes on schedule, does the work, and reports back.' },
  { name: 'Intelligence', icon: Layers, claim: 'Claude, plus specialists', detail: 'It hires researchers, analysts, and builders as it needs them.' },
  { name: 'Control', icon: Shield, claim: 'You approve real money', detail: 'Your limits are enforced by code, not by a promise.' },
  { name: 'Growth', icon: BarChart3, claim: 'Every dollar logged', detail: 'Wins and losses, verified, in one money log.' },
];

/**
 * Renders the attributes strip.
 *
 * @returns A section with a visually hidden heading and four attribute tiles.
 */
export function ProofStrip() {
  return (
    <section aria-labelledby="proof-title" className="border-y border-midnight/6 bg-mist/60">
      <h2 id="proof-title" className="sr-only">
        What AWA is built on
      </h2>
      <ul className="mx-auto grid max-w-7xl grid-cols-1 gap-x-6 gap-y-6 sm:grid-cols-2 sm:gap-y-8 px-4 py-10 sm:px-6 lg:grid-cols-4 lg:px-8 lg:py-12">
        {ATTRIBUTES.map(({ name, icon: Icon, claim, detail }) => (
          <li key={name} className="flex items-start gap-4">
            <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-midnight text-white shadow-[0_8px_20px_-10px_rgb(11_11_18/0.6)]">
              <Icon className="size-[18px]" strokeWidth={2.2} />
            </span>
            <span>
              <span className="block text-[0.64rem] font-semibold tracking-[0.26em] text-violet uppercase">{name}</span>
              <span className="mt-1 block text-[1.02rem] leading-snug font-semibold tracking-[-0.02em] text-midnight">{claim}</span>
              <span className="mt-1 block text-sm leading-snug text-midnight/55">{detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
