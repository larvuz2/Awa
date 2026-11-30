/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Safety and control: the product's money rules in plain words. First the path every move takes
 * (Claude proposes, the deterministic risk engine checks, you approve, the ledger records), then the
 * eight controls the owner keeps. Each claim here is one of the rules the code enforces, so the
 * section promises nothing the software does not do.
 * @module
 */
import { ArrowDownToLine, ArrowRight, BadgeCheck, Ban, Gauge, Pause, ScrollText, Shield, ShieldCheck, Sparkles, UserCheck, Wallet, type LucideIcon } from 'lucide-react';
import { SectionHeader } from '../components/SectionHeader.tsx';

const FLOW: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Sparkles, title: 'Claude proposes', body: 'The agent can suggest a move. It cannot make one.' },
  { icon: ShieldCheck, title: 'The risk engine checks', body: 'Fixed rules, no AI: the same proposal always gets the same verdict.' },
  { icon: UserCheck, title: 'You approve', body: 'Real money, and anything over your limit, waits for you.' },
  { icon: ScrollText, title: 'The ledger records', body: 'Every entry is permanent. Balances are computed from it.' },
];

const CONTROLS: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Shield, title: 'Protected reserve', body: 'A share of your money the agent can never spend.' },
  { icon: Gauge, title: 'Spending limits', body: 'Caps per strategy, per day, and on compute.' },
  { icon: UserCheck, title: 'Approvals for real money', body: 'Live money moves only after you say yes, unless you turn on YOLO mode with a stop loss.' },
  { icon: BadgeCheck, title: 'Verified, not claimed', body: 'Only amounts confirmed on-chain count as earned.' },
  { icon: Ban, title: 'Venues you allow', body: 'Turn off any venue and no move can go there.' },
  { icon: Wallet, title: 'Your own account', body: 'Your money sits in your agent’s own account on Base, never pooled. Check it on a block explorer.' },
  { icon: Pause, title: 'Pause anytime', body: 'Stop your agent whenever you want, and resume later.' },
  { icon: ArrowDownToLine, title: 'Withdraw anytime', body: 'Send it to your own address as USDC on Base, whenever you ask.' },
];

/**
 * Renders the safety section.
 *
 * @returns The `#safety` section.
 */
export function Safety() {
  return (
    <section id="safety" aria-labelledby="safety-title" className="relative overflow-hidden bg-mist py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="safety-title"
          eyebrow="Safety and control"
          title={
            <>
              Claude proposes. <br className="hidden sm:block" />
              Your rules decide.
            </>
          }
          lede="The AI never moves money on its own. Every move passes the same checks, in the same order, every time — and you can see each one."
        />

        <ol className="lp-horizon mt-14 grid overflow-hidden rounded-[28px] text-white ring-1 ring-midnight/10 md:grid-cols-4">
          {FLOW.map(({ icon: Icon, title, body }, i) => (
            <li key={title} className="relative flex flex-col gap-3 border-white/10 p-6 not-last:border-b md:not-last:border-r md:not-last:border-b-0 sm:p-7">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="grid size-10 place-items-center rounded-xl bg-white/8 text-dawn ring-1 ring-white/12">
                  <Icon className="size-[18px]" />
                </span>
                <span className="tabular text-[0.7rem] font-semibold tracking-[0.2em] text-white/40">0{i + 1}</span>
                {i < FLOW.length - 1 && <ArrowRight aria-hidden="true" className="ml-auto hidden size-4 text-white/30 md:block" />}
              </div>
              <h3 className="text-lg font-semibold tracking-[-0.02em]">{title}</h3>
              <p className="text-[0.9rem] leading-relaxed text-white/60">{body}</p>
            </li>
          ))}
        </ol>

        <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CONTROLS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3.5 rounded-2xl bg-white p-5 ring-1 ring-midnight/6">
              <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-violet/8 text-violet">
                <Icon className="size-[18px]" />
              </span>
              <span>
                <span className="block font-semibold tracking-[-0.01em] text-midnight">{title}</span>
                <span className="mt-1 block text-sm leading-snug text-midnight/55">{body}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
