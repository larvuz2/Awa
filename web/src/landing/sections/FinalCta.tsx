/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The closing call to action on Midnight: the mark rising over the horizon glow, one line, and the
 * two actions that matter most.
 * @module
 */
import { ArrowRight } from 'lucide-react';
import { AwaMark } from '../../motion/index.ts';
import { GithubMark, SunriseGlow } from '../components/Brand.tsx';
import { CtaLink } from '../components/Button.tsx';
import { PAPER_CAPITAL } from '../format.ts';
import { APP_URL, GITHUB_URL } from '../links.ts';

/**
 * Renders the final call to action.
 *
 * @returns A section on the horizon background.
 */
export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="lp-horizon relative isolate overflow-hidden px-4 pt-24 pb-28 text-center text-white sm:pt-32 sm:pb-36">
      <div className="relative mx-auto w-56 sm:w-72">
        <SunriseGlow className="inset-x-[2%] top-[30%] h-[95%]" />
        <AwaMark motion="horizon" className="relative w-full text-white" />
      </div>
      <h2 id="cta-title" className="mx-auto mt-12 max-w-3xl text-[2.4rem] leading-[1] font-semibold tracking-[-0.045em] text-balance sm:text-6xl">
        Your agent is ready when you are.
      </h2>
      <p className="mx-auto mt-5 max-w-xl text-lg leading-relaxed text-white/65">
        Give it {PAPER_CAPITAL} in paper money and a goal tonight. See what it did by morning. Fund it with crypto when you’re ready.
      </p>
      <div className="mt-9 flex flex-wrap justify-center gap-3">
        <CtaLink href={APP_URL} variant="primary-dark" size="lg">
          Start free
          <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        </CtaLink>
        <CtaLink href={GITHUB_URL} external variant="secondary-dark" size="lg">
          <GithubMark />
          Star on GitHub
        </CtaLink>
      </div>
      <p className="mt-6 text-sm text-white/45">No bank, no forms · Paper mode first · Withdraw any time</p>
    </section>
  );
}
