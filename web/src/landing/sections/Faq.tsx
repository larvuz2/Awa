/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The questions people ask before they start, answered plainly and without promises of returns.
 * Each answer is a native `details` disclosure, so it opens with a keyboard and a screen reader
 * with no script. The cost answer is written from the catalog, so it cannot drift from the prices.
 * @module
 */
import { CATALOG } from '@awa/core';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { SectionHeader } from '../components/SectionHeader.tsx';
import { PAPER_CAPITAL, proseUsd } from '../format.ts';
import { GITHUB_URL } from '../links.ts';

/** The paid plans worded for the cost answer: "Pro is $29 a month plus 10% of realized net profit". */
const PAID = CATALOG.plans
  .filter((p) => p.priceMonthlyCents > 0)
  .map((p) => `${p.name} is ${proseUsd(p.priceMonthlyCents)} a month plus ${Math.round(p.performanceFee * 100)}% of realized net profit`)
  .join('; ');

const FREE = CATALOG.plans.find((p) => p.priceMonthlyCents === 0);

const QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: 'Is my money safe?',
    a: `You start with ${PAPER_CAPITAL} of simulated money, so nothing real is at risk until you choose. With real money, the AI can only propose: fixed rules check every move, your protected reserve is never spent, losses are capped per day, and real money waits for your approval. No investment is risk-free, though — you can lose money, which is why the limits are yours to set.`,
  },
  {
    q: 'Do I need any experience?',
    a: 'No. Tell your agent your goal and your limits in plain words. It explains what it wants to do and why, and you can ask it anything along the way.',
  },
  {
    q: 'What does it actually do?',
    a: 'It looks for ways to make money that fit your rules — selling digital products, taking on paid tasks, simple investing, and more — then does the work: research, building, listing, and execution. Every step shows up in your chat, your money log, and your vault.',
  },
  {
    q: 'How much can I earn?',
    a: 'We can’t promise any amount, and you should be wary of anyone who does. Results depend on markets, your limits, and luck, and some weeks will lose money. That’s why every account starts in paper mode: watch what your agent does with simulated money before you decide to trust it with real money.',
  },
  {
    q: 'Can I withdraw my money?',
    a: 'Yes. Real money in your treasury can be withdrawn to your bank whenever you ask. Paper money is simulated, so it can’t be withdrawn.',
  },
  {
    q: 'What does it cost?',
    a: `${FREE ? `${FREE.name} is free, with ${PAPER_CAPITAL} of paper money. ` : ''}${PAID}. Paid plans include agent compute each month. There is no fee on losses, and you can cancel anytime.`,
  },
  {
    q: 'Is it legal where I live?',
    a: 'It depends on where you live and what your agent does, and following your local rules is your responsibility. Your agent works only through the services you connect, under their terms, and you can block any category you don’t want it to touch. Prediction markets, for example, are used only where they are legal.',
  },
  {
    q: 'Who built it? Is it open source?',
    a: (
      <>
        AWA is an open-source project, built in the open by its contributors and powered by Claude. The code is MPL-2.0 licensed on{' '}
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-violet underline underline-offset-2">
          GitHub
        </a>
        , where anyone can read it, run it, or contribute.
      </>
    ),
  },
];

/**
 * Renders the FAQ.
 *
 * @returns A section with one disclosure per question.
 */
export function Faq() {
  return (
    <section aria-labelledby="faq-title" className="bg-white pb-24 sm:pb-32">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-12 px-4 sm:px-6 lg:grid-cols-[0.8fr_1.2fr] lg:px-8">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <SectionHeader
            id="faq-title"
            align="left"
            eyebrow="Questions"
            title="Straight answers."
            lede="If yours isn’t here, ask your agent — or open an issue on GitHub."
          />
        </div>
        <div className="divide-y divide-midnight/8 border-y border-midnight/8">
          {QUESTIONS.map(({ q, a }, i) => (
            <details key={q} open={i === 0} className="lp-faq group">
              <summary className="flex cursor-pointer items-center justify-between gap-6 rounded-lg py-5 text-left text-[1.05rem] font-semibold tracking-[-0.015em] text-midnight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet">
                {q}
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-mist text-midnight/60 transition-colors group-hover:bg-midnight group-hover:text-white">
                  <ChevronDown className="lp-faq-chevron size-4 transition-transform duration-200" />
                </span>
              </summary>
              <div className="max-w-2xl pb-6 text-[0.97rem] leading-relaxed text-midnight/65">{a}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
