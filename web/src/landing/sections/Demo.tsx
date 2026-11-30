/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * "See what it worked on": the page's centerpiece, on Midnight. The app as its users see it
 * ({@link AppMock}), framed by the horizon, and the three things it always shows: the money log,
 * every decision with its reasoning and checks, and the evidence behind each amount.
 * @module
 */
import { Camera, ListChecks, ScrollText } from 'lucide-react';
import { AppMock } from '../components/AppMock.tsx';
import { SectionHeader } from '../components/SectionHeader.tsx';

const SHOWS = [
  { icon: ScrollText, title: 'Every dollar, in and out', body: 'The money log records wins and losses alike. Only amounts confirmed on-chain count toward your net worth.' },
  { icon: ListChecks, title: 'Every decision, with its why', body: 'Each move comes with the agent’s reasoning, the risk checks it passed, and who approved it.' },
  { icon: Camera, title: 'Proof for every result', body: 'Transactions, confirmations, and reports land in your vault, each linked to the block explorer, so you can check the work yourself.' },
];

/**
 * Renders the product demo section.
 *
 * @returns The `#earnings` section.
 */
export function Demo() {
  return (
    <section id="earnings" aria-labelledby="earnings-title" className="lp-horizon-top relative isolate overflow-hidden pt-24 pb-20 text-white sm:pt-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="earnings-title"
          tone="dark"
          eyebrow="See what it worked on"
          title={
            <>
              Every task. Every decision. <br className="hidden sm:block" />
              <span className="awa-gradient-text">Every dollar.</span>
            </>
          }
          lede="Open AWA and see exactly what your agent did while you were away: the research, the specialists it brought in, the risk checks, and the money it made or lost."
        />

        <div className="relative mt-14 sm:mt-16">
          <div aria-hidden="true" className="absolute inset-x-[10%] -top-10 h-40 rounded-full bg-violet/30 blur-[90px]" />
          <div aria-hidden="true" className="absolute inset-x-[30%] -bottom-6 h-24 rounded-full bg-sunset/15 blur-[80px]" />
          <AppMock />
          <p className="relative mt-5 text-center text-xs text-white/45">An example in paper mode. Try Approve and the tabs — this is how the app works.</p>
        </div>

        <ul className="mt-16 grid gap-8 sm:grid-cols-3 sm:gap-6">
          {SHOWS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex flex-col gap-3">
              <span aria-hidden="true" className="grid size-10 place-items-center rounded-xl bg-white/6 text-amber ring-1 ring-white/10">
                <Icon className="size-[18px]" />
              </span>
              <h3 className="text-lg font-semibold tracking-[-0.02em]">{title}</h3>
              <p className="text-[0.95rem] leading-relaxed text-white/60">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
