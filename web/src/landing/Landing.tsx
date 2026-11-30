/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The landing page, section by section, ordered for the question a visitor asks first: what will
 * my agent earn and what does it work on? So the hero's live earnings card and the app itself come
 * before how it works, then how you fund it (crypto in, digital dollars in the agent's own account,
 * withdraw any time), the safety rules, where the agent works, pricing, the open-source project,
 * the questions, and the closing call to action.
 * @module
 */
import { Alive } from './sections/Alive.tsx';
import { Demo } from './sections/Demo.tsx';
import { Faq } from './sections/Faq.tsx';
import { FinalCta } from './sections/FinalCta.tsx';
import { Funding } from './sections/Funding.tsx';
import { Footer } from './sections/Footer.tsx';
import { Hero } from './sections/Hero.tsx';
import { HowItWorks } from './sections/HowItWorks.tsx';
import { Nav } from './sections/Nav.tsx';
import { OpenSource } from './sections/OpenSource.tsx';
import { Pricing } from './sections/Pricing.tsx';
import { ProofStrip } from './sections/ProofStrip.tsx';
import { Safety } from './sections/Safety.tsx';
import { Venues } from './sections/Venues.tsx';

/**
 * Renders the whole landing page.
 *
 * @returns The skip link, the header, the `main` landmark with every section, and the footer.
 */
export function Landing() {
  return (
    <>
      <a
        href="#main"
        className="sr-only z-[60] rounded-full bg-midnight text-sm font-semibold text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <Nav />
      <main id="main">
        <Hero />
        <ProofStrip />
        <Demo />
        <Alive />
        <HowItWorks />
        <Funding />
        <Safety />
        <Venues />
        <Pricing />
        <OpenSource />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
