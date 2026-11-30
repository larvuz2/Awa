/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * How it works, in four steps, each with the motion the app plays at that step: the limits you set
 * (the policy a new account starts with, read from `@awa/core`), research (Pixel Ascension) and
 * specialists (the kinetic multiply), the proposal and its checks (Intelligence Pulse), and
 * compounding verified results (the kinetic compound).
 * @module
 */
import { DEFAULT_POLICY, formatUsd } from '@awa/core';
import { BadgeCheck, Check, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { AwaMark, KineticMark } from '../../motion/index.ts';
import { SectionHeader } from '../components/SectionHeader.tsx';
import { proseUsd } from '../format.ts';

/** A step of the flow. */
interface Step {
  title: string;
  body: string;
  visual: ReactNode;
}

const STEPS: Step[] = [
  {
    title: 'Set your goal and limits',
    body: 'Tell your agent what you want and what it may never touch. Your reserve, spending caps, and the venues it may use are rules, not suggestions.',
    visual: <LimitsVisual />,
  },
  {
    title: 'It researches and brings in help',
    body: 'Your agent reads markets, savings rates, and the open web, and spawns specialists — a researcher, an analyst, a risk reviewer — when a job needs one.',
    visual: (
      <div className="flex w-full flex-col items-center gap-4 px-5">
        <KineticMark shape="multiply" period={5600} className="w-[58%] text-white" />
        <span className="inline-flex items-center gap-2 rounded-full bg-white/8 py-1 pr-2.5 pl-2 text-[0.7rem] text-white/80 ring-1 ring-white/10">
          <AwaMark motion="pixel" className="w-7 text-white" />
          Researching · 3 specialists
        </span>
      </div>
    ),
  },
  {
    title: 'It proposes. The risk engine checks. You approve.',
    body: 'Every move is checked by fixed rules before it can happen. Real money, or anything over your limit, waits for your yes.',
    visual: <ApproveVisual />,
  },
  {
    title: 'Results compound, verified',
    body: 'Earnings count only once the chain confirms them, with a transaction anyone can check. Your agent reinvests what works, within your limits.',
    visual: (
      <div className="relative flex w-full flex-col items-center gap-3">
        <KineticMark shape="compound" period={6000} className="w-[62%] text-white" />
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gain/12 px-2.5 py-1 text-[0.72rem] font-semibold text-gain ring-1 ring-gain/25">
          <BadgeCheck className="size-3.5" aria-hidden="true" />
          +$14.00 verified
        </span>
      </div>
    ),
  },
];

/**
 * Renders the four steps.
 *
 * @returns The `#how-it-works` section.
 */
export function HowItWorks() {
  return (
    <section id="how-it-works" aria-labelledby="how-title" className="relative bg-white py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="how-title"
          eyebrow="How it works"
          title="You set the rules. It does the work."
          lede="Four steps, running around the clock. You can watch every one of them, or just check the result in the morning."
        />
        <ol className="mt-16 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {STEPS.map((step, i) => (
            <li key={step.title} className="group flex flex-col rounded-[26px] bg-mist/70 p-3 ring-1 ring-midnight/6 transition-shadow hover:shadow-[0_30px_60px_-30px_rgb(11_11_18/0.35)]">
              <div aria-hidden="true" className="lp-horizon grid h-48 place-items-center overflow-hidden rounded-[20px]">
                {step.visual}
              </div>
              <div className="flex flex-1 flex-col px-3 pt-5 pb-4">
                <p className="tabular text-[0.7rem] font-semibold tracking-[0.24em] text-violet">STEP {String(i + 1).padStart(2, '0')}</p>
                <h3 className="mt-2 text-[1.2rem] leading-snug font-semibold tracking-[-0.025em] text-balance text-midnight">{step.title}</h3>
                <p className="mt-2 text-[0.92rem] leading-relaxed text-midnight/60">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * The limits a new account starts with, as a small settings panel.
 *
 * @returns A decorative panel.
 */
function LimitsVisual() {
  const rows: [string, string, number][] = [
    ['Protected reserve', `${Math.round(DEFAULT_POLICY.protectedFraction * 100)}%`, DEFAULT_POLICY.protectedFraction],
    ['Auto-approve up to', proseUsd(DEFAULT_POLICY.autoApproveLimitCents), 0.25],
    ['Daily loss limit', proseUsd(DEFAULT_POLICY.dailyLossLimitCents), 0.25],
  ];
  return (
    <div className="w-[82%] space-y-3 rounded-2xl bg-midnight/70 p-4 ring-1 ring-white/10 backdrop-blur">
      {rows.map(([label, value, fill]) => (
        <div key={label}>
          <div className="flex justify-between text-[0.7rem]">
            <span className="text-white/60">{label}</span>
            <span className="tabular font-semibold text-white">{value}</span>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-white/10">
            <div className="awa-gradient h-full rounded-full" style={{ width: `${fill * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Intelligence Pulse over a passed check list and the owner's approval.
 *
 * @returns A decorative arrangement.
 */
function ApproveVisual() {
  return (
    <div className="flex w-full flex-col items-center gap-3 px-5">
      <AwaMark motion="pulse" className="w-[46%] text-white" />
      <div className="flex flex-wrap justify-center gap-1.5">
        {['Reserve', 'Limit', 'Budget'].map((c) => (
          <span key={c} className="inline-flex items-center gap-1 rounded-full bg-white/8 px-2 py-0.5 text-[0.66rem] text-white/80 ring-1 ring-white/10">
            <Check className="size-3 text-gain" strokeWidth={3} />
            {c}
          </span>
        ))}
        <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[0.66rem] font-semibold text-midnight">
          <ShieldCheck className="size-3" />
          Approve {formatUsd(6_400)}
        </span>
      </div>
    </div>
  );
}
