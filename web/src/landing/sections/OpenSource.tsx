/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * "Built in the open": the project is MPL-2.0 on GitHub, powered by Claude, and runs locally as a
 * demo with no keys. The three facts sit on the brand board's "usage on backgrounds" trio (the
 * mark on white, on Midnight, and on the gradient), and a terminal shows the three commands that
 * start it.
 * @module
 */
import { ArrowUpRight } from 'lucide-react';
import { AwaMark } from '../../motion/index.ts';
import { GithubMark } from '../components/Brand.tsx';
import { CtaLink } from '../components/Button.tsx';
import { CONTRIBUTING_URL, GITHUB_URL, LICENSE_URL } from '../links.ts';

const STACK = ['TypeScript', 'React', 'Vite', 'Tailwind', 'Fastify', 'Claude Agent SDK', 'Supabase', 'USDC on Base'];

/**
 * Renders the open-source section.
 *
 * @returns The `#open-source` section.
 */
export function OpenSource() {
  return (
    <section id="open-source" aria-labelledby="oss-title" className="bg-white py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="lp-horizon relative overflow-hidden rounded-[32px] p-6 text-white sm:p-12 lg:p-14">
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1fr_1.05fr] lg:items-center">
            <div className="min-w-0">
              <p className="text-[0.7rem] font-semibold tracking-[0.28em] text-amber uppercase">Open source</p>
              <h2 id="oss-title" className="mt-4 text-[2.15rem] leading-[1.02] font-semibold tracking-[-0.04em] sm:text-5xl">
                Built in the open.
              </h2>
              <p className="mt-5 max-w-lg text-base leading-relaxed text-white/65 sm:text-lg">
                Every rule that guards your money is code you can read. AWA is open source under the MPL-2.0 license — audit it, run it yourself, or help build it.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <CtaLink href={GITHUB_URL} external variant="primary-dark" size="lg">
                  <GithubMark />
                  Star on GitHub
                </CtaLink>
                <CtaLink href={CONTRIBUTING_URL} external variant="secondary-dark" size="lg">
                  Contribute
                  <ArrowUpRight className="size-4" aria-hidden="true" />
                </CtaLink>
              </div>
              <p className="mt-8 text-[0.68rem] font-semibold tracking-[0.22em] text-white/40 uppercase">The stack</p>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{STACK.join(' · ')}</p>
            </div>

            <div className="min-w-0 space-y-4">
              <ul className="grid grid-cols-3 gap-2 sm:gap-3">
                <li className="flex flex-col gap-4 rounded-2xl p-3 sm:p-4 bg-white text-midnight">
                  <AwaMark className="w-10 sm:w-12 text-midnight" />
                  <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer" className="rounded text-[0.76rem] leading-snug font-semibold sm:text-[0.82rem] hover:underline focus-visible:outline-2 focus-visible:outline-violet">
                    MPL-2.0 licensed
                  </a>
                </li>
                <li className="flex flex-col gap-4 rounded-2xl p-3 sm:p-4 bg-midnight ring-1 ring-white/12">
                  <AwaMark className="w-10 sm:w-12 text-white" />
                  <span className="text-[0.76rem] leading-snug font-semibold sm:text-[0.82rem]">Powered by Claude</span>
                </li>
                <li className="awa-gradient flex flex-col gap-4 rounded-2xl p-3 sm:p-4">
                  <AwaMark className="w-10 sm:w-12 text-white" />
                  <span className="text-[0.76rem] leading-snug font-semibold sm:text-[0.82rem]">Contributions welcome</span>
                </li>
              </ul>
              <div className="overflow-hidden rounded-2xl bg-surface-0/90 ring-1 ring-white/10">
                <div className="flex items-center gap-1.5 border-b border-white/8 px-4 py-2.5" aria-hidden="true">
                  <span className="size-2.5 rounded-full bg-white/15" />
                  <span className="size-2.5 rounded-full bg-white/15" />
                  <span className="size-2.5 rounded-full bg-white/15" />
                  <span className="ml-2 font-mono text-[0.7rem] text-white/35">terminal</span>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-[0.78rem] leading-relaxed text-white/80 sm:p-5">
                  <code>
                    <span className="text-white/35">$ </span>git clone {GITHUB_URL}.git{'\n'}
                    <span className="text-white/35">$ </span>cd Awa && npx -y npm@11 install{'\n'}
                    <span className="text-white/35">$ </span>npm run dev:web{'\n'}
                    <span className="text-gain">  ✓ </span>
                    <span className="text-white/55">demo mode — the agent runs in your browser</span>
                  </code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
