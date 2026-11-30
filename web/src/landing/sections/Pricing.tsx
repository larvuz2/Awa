/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Pricing, read from the catalog (`CATALOG.plans`), the one place a price or a plan changes. Each
 * card shows the monthly price, the share of realized profit the plan keeps, whether it runs paper
 * or real money, and the plan's features, and links to that plan's sign-up. The highlighted plan is
 * the one the catalog marks. Paid plans are paid from the agent's own balance, so the page says so
 * on each card and under them: nobody needs a card or a bank to upgrade.
 * @module
 */
import { CATALOG, type Plan } from '@awa/core';
import { ArrowRight, Check, RotateCcw, Wallet } from 'lucide-react';
import { CtaLink } from '../components/Button.tsx';
import { SectionHeader } from '../components/SectionHeader.tsx';
import { proseUsd } from '../format.ts';
import { planUrl } from '../links.ts';

/** What each plan's button says. */
const ACTION: Record<Plan['id'], string> = { free: 'Start free', pro: 'Start with Pro', max: 'Choose Max' };

/**
 * Renders the pricing section.
 *
 * @returns The `#pricing` section with one card per catalog plan.
 */
export function Pricing() {
  return (
    <section id="pricing" aria-labelledby="pricing-title" className="relative overflow-hidden bg-mist py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          id="pricing-title"
          eyebrow="Pricing"
          title="Start free. Upgrade when it earns your trust."
          lede="Every plan includes the money log, the decision history, and the evidence vault. Paid plans add real money, more compute, and more specialists, paid from your agent’s own balance."
        />
        <ul className="mt-14 grid items-stretch gap-5 lg:grid-cols-3">
          {CATALOG.plans.map((plan) => (
            <li key={plan.id}>
              <PlanCard plan={plan} />
            </li>
          ))}
        </ul>
        <ul className="mt-10 flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-sm text-midnight/60">
          <li className="flex items-center gap-2">
            <RotateCcw className="size-4 text-violet" aria-hidden="true" />
            Cancel anytime
          </li>
          <li className="flex items-center gap-2">
            <Wallet className="size-4 text-violet" aria-hidden="true" />
            Pay from your agent’s balance
          </li>
          <li className="flex items-center gap-2">
            <Check className="size-4 text-violet" aria-hidden="true" />
            No fee on losses
          </li>
        </ul>
      </div>
    </section>
  );
}

/**
 * One plan.
 *
 * @returns A card, dark and gradient-edged when the plan is highlighted.
 */
function PlanCard({ plan }: { plan: Plan }) {
  const featured = plan.highlighted === true;
  const fee = plan.performanceFee > 0 ? `+ ${Math.round(plan.performanceFee * 100)}% of realized net profit` : 'No share of your earnings';
  return (
    <article
      aria-labelledby={`plan-${plan.id}`}
      className={`relative flex h-full flex-col rounded-[26px] p-7 sm:p-8 ${
        featured ? 'lp-gradient-ring lp-horizon text-white shadow-[0_40px_80px_-30px_rgb(122_0_255/0.5)]' : 'bg-white text-midnight ring-1 ring-midnight/8'
      }`}
    >
      <div className="flex items-center justify-between">
        <h3 id={`plan-${plan.id}`} className="text-lg font-semibold tracking-[-0.02em]">
          {plan.name}
        </h3>
        {featured && <span className="awa-gradient rounded-full px-2.5 py-1 text-[0.68rem] font-semibold tracking-wide text-white">Recommended</span>}
        {!plan.live && <span className="rounded-full bg-dawn/60 px-2.5 py-1 text-[0.68rem] font-semibold tracking-wide text-midnight">Paper money</span>}
      </div>
      <p className={`mt-2 min-h-[2.75rem] text-[0.92rem] leading-snug ${featured ? 'text-white/65' : 'text-midnight/60'}`}>{plan.tagline}</p>
      <p className="mt-6 flex items-baseline gap-1.5">
        <span className="tabular text-5xl font-semibold tracking-[-0.05em]">{proseUsd(plan.priceMonthlyCents)}</span>
        <span className={featured ? 'text-white/55' : 'text-midnight/50'}>/ month</span>
      </p>
      <p className={`mt-1.5 text-[0.82rem] ${featured ? 'text-dawn/85' : 'text-midnight/50'}`}>{fee}</p>
      <p className={`mt-1 flex items-center gap-1.5 text-[0.82rem] ${featured ? 'text-white/55' : 'text-midnight/45'}`}>
        <Wallet className="size-3.5" aria-hidden="true" />
        {plan.priceMonthlyCents > 0 ? 'Paid from your agent’s balance' : 'Nothing to pay'}
      </p>
      <CtaLink href={planUrl(plan.id)} variant={featured ? 'primary-dark' : plan.id === 'free' ? 'primary' : 'secondary'} size="lg" className="mt-7 w-full">
        {ACTION[plan.id]}
        <ArrowRight className="size-4" aria-hidden="true" />
      </CtaLink>
      <ul className={`mt-8 space-y-3 border-t pt-7 text-[0.92rem] ${featured ? 'border-white/10 text-white/80' : 'border-midnight/8 text-midnight/70'}`}>
        {plan.features.map((f) => (
          <li key={f} className="flex items-start gap-2.5">
            <Check className={`mt-0.5 size-4 shrink-0 ${featured ? 'text-amber' : 'text-violet'}`} strokeWidth={2.5} aria-hidden="true" />
            {f}
          </li>
        ))}
      </ul>
    </article>
  );
}
