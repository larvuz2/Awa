/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * How you fund it, in four steps on Midnight: send crypto, it becomes digital dollars in the agent's
 * own account on Base, the agent works, and the money comes back whenever you ask.
 *
 * The coins and the smallest deposit come from the catalog (`depositAssets`,
 * `settlement.minimumDepositCents`), so the page cannot promise a coin the app does not take. The
 * visuals are the app's own pieces in miniature: the coin discs, the mark executing, the growth
 * arrow of money that landed.
 * @module
 */
import { CATALOG } from '@awa/core';
import { ArrowRight, BadgeCheck, ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { AwaMark, KineticMark } from '../../motion/index.ts';
import { CoinIcon } from '../../shared/CoinIcon.tsx';
import { SectionHeader } from '../components/SectionHeader.tsx';
import { PAPER_CAPITAL, proseUsd } from '../format.ts';

/** The coins the catalog takes, as a sentence: "Bitcoin, Ether, USD Coin, Tether, and Solana". */
const COIN_NAMES = (() => {
  const names = CATALOG.depositAssets.map((a) => a.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}` : names.join('');
})();

/** One step of funding. */
interface Step {
  title: string;
  body: string;
  visual: ReactNode;
}

const STEPS: Step[] = [
  {
    title: 'Send crypto',
    body: `${COIN_NAMES}, from any wallet or exchange. Scan a code or copy an address. From ${proseUsd(CATALOG.settlement.minimumDepositCents)}.`,
    visual: (
      <div className="flex flex-col items-center gap-4">
        <span className="flex gap-1.5">
          {CATALOG.depositAssets.map((a, i) => (
            <span key={a.id} className="lp-float rounded-full" style={{ animationDelay: `${i * -1.1}s` }}>
              <CoinIcon asset={a.id} className="size-10" />
            </span>
          ))}
        </span>
        <span className="rounded-full bg-white/8 px-2.5 py-1 font-mono text-[0.68rem] text-white/70 ring-1 ring-white/10">0x8f3a…91c2</span>
      </div>
    ),
  },
  {
    title: 'It becomes digital dollars',
    body: 'Converted to USDC, a digital dollar worth exactly $1, in your agent’s own account on Base. Anyone can look it up on a block explorer.',
    visual: (
      <div className="flex flex-col items-center gap-4">
        <div className="flex items-center gap-3">
          <CoinIcon asset="BTC" className="size-11" />
          <ArrowRight className="size-5 text-white/40" aria-hidden="true" />
          <CoinIcon asset="USDC" className="size-14" />
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/8 px-2.5 py-1 text-[0.68rem] text-white/75 ring-1 ring-white/10">
          Your agent’s account · Base
          <ExternalLink className="size-3 text-white/45" aria-hidden="true" />
        </span>
      </div>
    ),
  },
  {
    title: 'Your agent works',
    body: 'It puts the money in digital-dollar savings and trades Ether and Bitcoin when it sees an edge. Every move is checked against your limits and logged.',
    visual: (
      <div className="flex flex-col items-center gap-3.5">
        <AwaMark motion="pulse" className="w-[44%] text-white" />
        <div className="flex flex-wrap justify-center gap-1.5">
          {['USDC savings', 'ETH swap', 'BTC swap'].map((c) => (
            <span key={c} className="rounded-full bg-white/8 px-2 py-0.5 text-[0.66rem] text-white/80 ring-1 ring-white/10">
              {c}
            </span>
          ))}
        </div>
      </div>
    ),
  },
  {
    title: 'Withdraw any time',
    body: 'Money comes back as USDC on Base to the address you choose, usually within a minute. No bank to wait on, no forms.',
    visual: (
      <div className="flex w-full flex-col items-center gap-3">
        <KineticMark shape="arrow" period={6000} className="w-[52%] text-gain" />
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gain/12 px-2.5 py-1 text-[0.7rem] font-semibold text-gain ring-1 ring-gain/25">
          <BadgeCheck className="size-3.5" aria-hidden="true" />
          Sent 250.00 USDC
        </span>
      </div>
    ),
  },
];

/**
 * Renders the funding steps.
 *
 * @returns The `#funding` section.
 */
export function Funding() {
  return (
    <section id="funding" aria-labelledby="funding-title" className="lp-horizon-top relative isolate overflow-hidden bg-midnight py-24 text-white sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="funding-title"
          tone="dark"
          eyebrow="How you fund it"
          title={
            <>
              Send crypto. <span className="awa-gradient-text">Watch it work.</span>
            </>
          }
          lede="No bank to link, no broker, no forms. Your money sits in your agent’s own account on Base, where you can check it any time, and comes back whenever you ask."
        />
        <ol className="mt-16 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {STEPS.map((step, i) => (
            <li key={step.title} className="flex flex-col rounded-[26px] bg-white/[0.03] p-3 ring-1 ring-white/8">
              <div aria-hidden="true" className="grid h-44 place-items-center overflow-hidden rounded-[20px] bg-[radial-gradient(80%_90%_at_50%_115%,rgb(255_138_0/0.2),rgb(122_0_255/0.08)_55%,transparent_80%)] ring-1 ring-white/6">
                {step.visual}
              </div>
              <div className="flex flex-1 flex-col px-3 pt-5 pb-4">
                <p className="tabular text-[0.7rem] font-semibold tracking-[0.24em] text-amber">STEP {String(i + 1).padStart(2, '0')}</p>
                <h3 className="mt-2 text-[1.2rem] leading-snug font-semibold tracking-[-0.025em] text-balance">{step.title}</h3>
                <p className="mt-2 text-[0.92rem] leading-relaxed text-white/60">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="mx-auto mt-10 max-w-2xl text-center text-sm leading-relaxed text-white/50">
          New here? Your agent starts with {PAPER_CAPITAL} of paper money, so you can watch it work first. Your first deposit takes it live.
        </p>
      </div>
    </section>
  );
}
