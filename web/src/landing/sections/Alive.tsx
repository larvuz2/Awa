/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * "Your agent, alive": the motion identity as the app uses it. Each state the agent can be in has
 * its own motion of the mark, and the app plays it wherever it shows what the agent is doing, so a
 * glance tells you whether it is thinking, researching, or executing. The labels are the app's own
 * (`STATE_LABEL`). Income confirmed loops its growth arrow here, where the app plays it once.
 * @module
 */
import type { AgentState } from '@awa/core';
import { AgentMotion, KineticMark, STATE_LABEL } from '../../motion/index.ts';
import { SectionHeader } from '../components/SectionHeader.tsx';

const STATES: { state: AgentState; body: string }[] = [
  { state: 'thinking', body: 'Weighing what to do next.' },
  { state: 'researching', body: 'Reading markets, listings, and sources.' },
  { state: 'executing', body: 'Carrying out a step that passed its checks.' },
  { state: 'deep_reasoning', body: 'Working through a harder call before it proposes.' },
  { state: 'spawning', body: 'Handing a task to a specialist.' },
  { state: 'income', body: 'A payout landed and was verified.' },
];

/**
 * Renders the motion states strip.
 *
 * @returns A section of six state cards on Midnight.
 */
export function Alive() {
  return (
    <section aria-labelledby="alive-title" className="relative bg-midnight pt-8 pb-24 text-white sm:pb-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-[28px] bg-white/[0.03] p-6 ring-1 ring-white/8 sm:p-10">
          <SectionHeader
            id="alive-title"
            tone="dark"
            align="left"
            eyebrow="Your agent, alive"
            title="Always know what it’s doing."
            lede="The mark moves with your agent. Each state has its own motion, so one glance at the app tells you where things stand."
          />
          <ul className="mt-10 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-6">
            {STATES.map(({ state, body }) => (
              <li key={state} className="flex flex-col rounded-2xl bg-surface-1 p-4 ring-1 ring-line">
                <div className="grid h-20 place-items-center rounded-xl bg-[radial-gradient(70%_80%_at_50%_110%,rgb(255_138_0/0.18),transparent_70%)]">
                  {state === 'income' ? (
                    <KineticMark shape="arrow" period={5200} className="w-[72%] text-white" title={STATE_LABEL.income} />
                  ) : (
                    <AgentMotion state={state} className="w-[72%] text-white" />
                  )}
                </div>
                <h3 className="mt-4 text-[0.92rem] font-semibold">{STATE_LABEL[state]}</h3>
                <p className="mt-1 text-[0.8rem] leading-snug text-white/50">{body}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
