/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The hero: the brand's headline, the plain-words promise (fund it in crypto, watch it work), the
 * three actions, the trust line with the coins it takes, and
 * the visual that answers "what will I see?" first: the big mark with the sunrise rising beneath it,
 * and the live earnings card floating over it, with two small cards for what the agent decided and
 * whom it spawned.
 * @module
 */
import { ArrowRight, Check, Play, ShieldCheck, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { AwaMark } from '../../motion/index.ts';
import { GithubMark, SunriseGlow } from '../components/Brand.tsx';
import { CtaLink } from '../components/Button.tsx';
import { EarningsCard } from '../components/EarningsCard.tsx';
import { CoinIcon } from '../../shared/CoinIcon.tsx';
import { PAPER_CAPITAL } from '../format.ts';
import { APP_URL, GITHUB_URL } from '../links.ts';

/** The coins the trust line shows, in the order the app offers them. */
const COINS = ['BTC', 'ETH', 'USDC', 'USDT', 'SOL'];

/**
 * Renders the hero section.
 *
 * @returns The page's first section, holding its only `h1`.
 */
export function Hero() {
  return (
    <section id="top" aria-labelledby="hero-title" className="relative isolate overflow-hidden pt-28 pb-16 sm:pt-32 lg:pt-32 lg:pb-24">
      <div aria-hidden="true" className="lp-hero-wash absolute inset-0 -z-10" />
      <div aria-hidden="true" className="lp-grid absolute inset-0 -z-10 opacity-70" />

      <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-12 px-4 sm:px-6 lg:grid-cols-[1.02fr_1fr] lg:gap-10 lg:px-8">
        <div className="max-w-2xl min-w-0">
          <a
            href="#open-source"
            className="inline-flex items-center gap-2 rounded-full bg-white/80 py-1 pr-3 pl-1 text-[0.78rem] font-medium text-midnight/75 shadow-[0_1px_2px_rgb(11_11_18/0.06)] ring-1 ring-midnight/8 backdrop-blur transition-colors hover:text-midnight focus-visible:outline-2 focus-visible:outline-violet"
          >
            <span className="awa-gradient rounded-full px-2 py-0.5 text-[0.68rem] font-semibold text-white">Open source</span>
            Powered by Claude · MPL-2.0
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </a>

          <p className="mt-8 text-[0.68rem] font-semibold tracking-[0.34em] text-midnight/50 uppercase">Autonomous Wealth Agent</p>
          <h1 id="hero-title" className="mt-3 text-[2.9rem] leading-[0.95] font-semibold tracking-[-0.05em] text-balance text-midnight sm:text-6xl lg:text-[4.6rem]">
            An AI wealth company that works for you <span className="awa-gradient-text">24/7.</span>
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-pretty text-midnight/65 sm:text-xl">
            Send it Bitcoin, Ether, or digital dollars. Your own AI agent puts the money to work around the clock, inside limits you set, and shows you every dollar.
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <CtaLink href={APP_URL} size="lg">
              Start free
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </CtaLink>
            <CtaLink href="#earnings" variant="secondary" size="lg">
              <Play className="size-4 fill-current" aria-hidden="true" />
              Watch it work
            </CtaLink>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-12 items-center gap-2 rounded-full px-3 text-[0.95rem] font-semibold text-midnight/70 transition-colors hover:text-midnight focus-visible:outline-2 focus-visible:outline-violet"
            >
              <GithubMark />
              Star on GitHub
            </a>
          </div>

          <div className="mt-7 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-midnight/65">
            <span className="flex gap-1" aria-hidden="true">
              {COINS.map((c) => (
                <CoinIcon key={c} asset={c} className="size-7" />
              ))}
            </span>
            <p>
              <span className="font-semibold text-midnight">Fund with Bitcoin, Ether, or digital dollars</span>
              <span className="text-midnight/35"> · </span>
              No bank, no forms
            </p>
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-midnight/55">
            {[`Watch it work with ${PAPER_CAPITAL} in paper money first`, 'You approve real money', 'Withdraw any time'].map((t) => (
              <li key={t} className="flex items-center gap-1.5">
                <Check className="size-4 text-violet" strokeWidth={2.5} aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
        </div>

        <HeroVisual />
      </div>
    </section>
  );
}

/**
 * The hero's composition: the mark and its sunrise, the earnings card, and two floating cards.
 *
 * @returns A decorative arrangement around the (labeled) earnings card.
 */
function HeroVisual() {
  return (
    <div className="relative mx-auto w-full max-w-[34rem] lg:max-w-none">
      <div className="relative mx-auto w-[88%] lg:mr-0 lg:w-[86%]">
        <SunriseGlow className="inset-x-[6%] top-[30%] h-[85%]" />
        <AwaMark className="relative w-full text-midnight drop-shadow-[0_24px_40px_rgb(11_11_18/0.18)]" />
      </div>

      <div className="relative z-10 mx-auto -mt-[5%] w-full max-w-[23.5rem] lg:mr-0 lg:-mt-[4%]">
        <div className="lp-float">
          <EarningsCard />
        </div>
      </div>

      <FloatingCard className="top-[40%]" icon={<ShieldCheck className="size-3.5 text-violet" />} kicker="Risk engine">
        <p className="mt-1.5 text-sm leading-snug font-semibold text-midnight">Buy $64 of Ether on Base</p>
        <div className="mt-2.5 flex items-center gap-2 text-xs">
          <span className="flex gap-1">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className="grid size-4 place-items-center rounded-full bg-gain/15 text-[#139a5e]">
                <Check className="size-2.5" strokeWidth={3.5} />
              </span>
            ))}
          </span>
          <span className="font-medium text-midnight/55">5 of 5 passed</span>
        </div>
      </FloatingCard>

      <FloatingCard className="top-[68%]" icon={<Sparkles className="size-3.5 text-sunset" />} kicker="Specialist spawned">
        <div className="mt-2 flex items-center gap-2.5">
          <AwaMark motion="chromatic" className="w-9 text-midnight" />
          <div>
            <p className="text-sm font-semibold text-midnight">Market Scout</p>
            <p className="text-xs text-midnight/55">Found a 5.1% savings vault · done</p>
          </div>
        </div>
      </FloatingCard>
    </div>
  );
}

/**
 * A small frosted card beside the earnings card, shown on wide screens only.
 *
 * @returns A decorative card absolutely positioned on the composition's left edge.
 */
function FloatingCard({ className, icon, kicker, children }: { className: string; icon: ReactNode; kicker: string; children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className={`absolute left-0 z-20 hidden w-56 rounded-2xl bg-white/90 p-3.5 shadow-[0_24px_50px_-20px_rgb(11_11_18/0.35)] ring-1 ring-midnight/8 backdrop-blur-xl lg:block ${className}`}
    >
      <p className="flex items-center gap-2 text-[0.66rem] font-semibold tracking-[0.14em] text-midnight/45 uppercase">
        {icon}
        {kicker}
      </p>
      {children}
    </div>
  );
}
