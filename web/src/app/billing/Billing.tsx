/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The account page (`/app/billing`): what the user put in against what the agent earned, the
 * agent's own on-chain account with Add funds, Withdraw, and every deposit and withdrawal, the
 * plan and its compute, the plans to move between, and, where the deployment takes cards, the
 * card invoices.
 *
 * A plan is paid first from the agent's balance (`payFromBalance`): one month's price comes out of
 * the cash outside strategies as a verified expense, so a user who funded their agent in crypto
 * never needs a card. Each plan says how many months the cash covers; paper money cannot pay, so
 * a paper workspace is offered Add funds instead. Card checkout is the second path, shown only
 * where `billing.checkoutEnabled` says the deployment has Stripe: its answer is Stripe's address,
 * and Stripe sends the browser back with `?billing=success` or `?billing=canceled`, which becomes
 * a toast. The landing page's `?plan=<id>` arrives here too and preselects that plan. The billing
 * snapshot is read again whenever the subscription changes.
 * @module
 */
import { formatUsd, planById, type BillingSnapshot, type Plan, type PlanId } from '@awa/core';
import { ArrowDownToLine, ArrowLeft, BadgeCheck, Check, CreditCard, ExternalLink, Gauge, Receipt, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AwaLoader } from '../../motion/index.ts';
import type { PaymentResult } from '../../lib/client.ts';
import { percent, returnOn, shortDate } from '../../lib/format.ts';
import { dropParams, navigate, useRoute } from '../../lib/router.ts';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { WalletCard } from '../funds/WalletCard.tsx';
import { Button, Card, Chip, EmptyState, Money, SectionTitle } from '../ui.tsx';

const STATUS_TONE = { active: 'gain', trialing: 'violet', past_due: 'loss', canceled: 'neutral', none: 'neutral' } as const;
const STATUS_LABEL = { active: 'Active', trialing: 'Trial', past_due: 'Past due', canceled: 'Canceled', none: 'No plan' } as const;

/** Whether a value names a plan of the catalog. */
function isPlanId(value: string | null, plans: Plan[]): value is PlanId {
  return value !== null && plans.some((p) => p.id === value);
}

/**
 * Renders the billing page.
 *
 * @returns The page, or the loader while the billing snapshot loads.
 */
export function Billing() {
  const { client, snapshot, ws, openFunds } = useApp();
  const toast = useToast();
  const { params } = useRoute();
  const [billing, setBilling] = useState<BillingSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [chosen, setChosen] = useState<PlanId | null>(null);
  const plansRef = useRef<HTMLElement>(null);
  const t = snapshot.treasury;

  const load = useCallback(() => {
    client.billing().then(
      (b) => {
        setBilling(b);
        setError(null);
      },
      (err: unknown) => setError(messageOf(err)),
    );
  }, [client]);

  useEffect(() => load(), [load]);
  useEffect(
    () =>
      ws.onEvent((e) => {
        if (e.type === 'subscription.updated') load();
      }),
    [ws, load],
  );

  const result = params.get('billing');
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!result || announced.current === result) return;
    announced.current = result;
    if (result === 'success') toast({ tone: 'success', title: 'Payment complete', body: 'Thank you. Your account updates in a moment.' });
    else if (result === 'canceled') toast({ tone: 'info', title: 'Checkout canceled', body: 'Nothing was charged.' });
    dropParams('billing');
  }, [result, toast]);

  const planParam = params.get('plan');
  useEffect(() => {
    if (!billing || !isPlanId(planParam, billing.plans)) return;
    setChosen(planParam);
    dropParams('plan');
    requestAnimationFrame(() => plansRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [billing, planParam]);

  /** Follows a payment action's result: to Stripe, or a toast for a change applied here. */
  const follow = (res: PaymentResult, fallback: string) => {
    if ('url' in res) {
      window.location.assign(res.url);
      return;
    }
    toast({ tone: 'success', title: fallback, body: res.message });
    load();
  };

  const checkout = async (plan: Plan) => {
    setBusy(`card:${plan.id}`);
    try {
      follow(await client.checkout(plan.id), `${plan.name} plan`);
      setChosen(null);
    } catch (err) {
      toast({ tone: 'error', title: 'Could not change the plan', body: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  const payFromBalance = async (plan: Plan) => {
    setBusy(`balance:${plan.id}`);
    try {
      await ws.payFromBalance(plan.id);
      setChosen(null);
      toast({ tone: 'success', title: `You’re on ${plan.name}`, body: `${formatUsd(plan.priceMonthlyCents)} paid from your agent’s balance. It shows in the money log.` });
      load();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not pay from the balance', body: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  const portal = async () => {
    setBusy('portal');
    try {
      const res = await client.portal();
      if ('url' in res) window.location.assign(res.url);
      else toast({ tone: 'info', title: 'Billing portal', body: res.message });
    } catch (err) {
      toast({ tone: 'error', title: 'Could not open the portal', body: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  if (!billing) {
    return (
      <div className="grid flex-1 place-items-center">
        {error ? (
          <div className="text-center">
            <p className="text-sm text-mist/70">{error}</p>
            <Button className="mt-4" onClick={load}>
              Try again
            </Button>
          </div>
        ) : (
          <AwaLoader label="Loading billing" className="text-mist" />
        )}
      </div>
    );
  }

  const sub = billing.subscription;
  const current = planById(sub.planId);
  const usage = sub.computeBudgetCents > 0 ? Math.min(1, sub.computeUsedCents / sub.computeBudgetCents) : 0;
  const ret = returnOn(t.netPnlCents, t.contributedCents);
  const earnedShare = t.totalCents > 0 ? Math.max(0, t.netPnlCents) / Math.max(t.totalCents, 1) : 0;
  const live = t.mode === 'live';
  const cash = live ? Math.max(0, t.availableCents + t.protectedCents) : 0;

  return (
    <div className="awa-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
        <button type="button" onClick={() => navigate('workspace')} className="inline-flex items-center gap-1.5 text-[13px] text-mist/50 hover:text-mist">
          <ArrowLeft className="size-3.5" aria-hidden />
          Back to your agent
        </button>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-mist sm:text-3xl">Your account</h1>
            <p className="mt-1 text-sm text-mist/50">Your agent’s money, its own on-chain account, and your plan.</p>
          </div>
          {client.mode === 'demo' ? <Chip tone="violet">Demo · nothing is charged</Chip> : null}
        </div>

        <Card className="relative mt-6 overflow-hidden p-5 sm:p-6">
          <div className="awa-sunrise pointer-events-none absolute -right-24 -bottom-40 size-96 rounded-full bg-gradient-to-tr from-violet/25 via-sunset/15 to-amber/20 blur-3xl" aria-hidden />
          <div className="relative grid gap-5 sm:grid-cols-3">
            <div>
              <p className="text-[12px] text-mist/45">You put in</p>
              <p className="mt-1 text-2xl font-semibold text-mist">
                <Money cents={t.contributedCents} tone="none" proportional />
              </p>
            </div>
            <div>
              <p className="text-[12px] text-mist/45">Your agent earned</p>
              <p className="mt-1 flex items-baseline gap-2 text-2xl font-semibold">
                <Money cents={t.netPnlCents} sign proportional />
                <span className={`text-sm font-medium ${ret >= 0 ? 'text-gain/70' : 'text-loss/70'}`}>
                  {ret >= 0 ? '+' : ''}
                  {percent(ret, 1)}
                </span>
              </p>
            </div>
            <div>
              <p className="text-[12px] text-mist/45">Worth now</p>
              <p className="mt-1 text-2xl font-semibold text-mist">
                <Money cents={t.totalCents} tone="none" proportional />
              </p>
            </div>
          </div>
          <div className="relative mt-5">
            <div className="flex h-2 gap-[2px] overflow-hidden rounded-full bg-surface-3" aria-hidden>
              <div className="h-full rounded-l-full bg-mist/40" style={{ width: `${(1 - earnedShare) * 100}%` }} />
              {earnedShare > 0 ? <div className="h-full rounded-r-full bg-gain" style={{ width: `${earnedShare * 100}%` }} /> : null}
            </div>
            <div className="mt-2 flex items-center gap-4 text-[11px] text-mist/45">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-mist/40" aria-hidden />
                What you put in
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-gain" aria-hidden />
                What the agent added
              </span>
              <span className="ml-auto hidden items-center gap-1 sm:flex">
                <BadgeCheck className="size-3.5 text-gain/80" aria-hidden />
                {t.mode === 'paper' ? 'Paper money, verified by the paper engine' : 'Real money, verified on-chain'}
              </span>
            </div>
          </div>
        </Card>

        <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
          <WalletCard />

          <Card className="p-5">
            <SectionTitle right={<Chip tone={STATUS_TONE[sub.status]}>{STATUS_LABEL[sub.status]}</Chip>}>Your plan</SectionTitle>
            <div className="mt-3 flex items-baseline gap-2">
              <p className="text-xl font-semibold text-mist">{current.name}</p>
              <p className="text-sm text-mist/45">{current.priceMonthlyCents ? `${formatUsd(current.priceMonthlyCents)} / month` : 'Free'}</p>
            </div>
            <p className="mt-1 text-[13px] text-mist/50">
              {sub.renewsAt ? `Paid through ${shortDate(sub.renewsAt)}.` : current.priceMonthlyCents ? 'No renewal scheduled.' : 'Nothing to pay.'} {current.live ? 'Real money allowed.' : live ? '' : 'Paper money only.'}
            </p>
            <div className="mt-5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="flex items-center gap-1.5 text-mist/60">
                  <Gauge className="size-3.5" aria-hidden />
                  Agent compute this month
                </span>
                <span className="text-mist/80 tabular">
                  {formatUsd(sub.computeUsedCents)} <span className="text-mist/40">of {formatUsd(sub.computeBudgetCents)}</span>
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usage * 100)} aria-label="Compute used">
                <div className={`h-full rounded-full ${usage >= 0.9 ? 'bg-sunset' : usage >= 0.7 ? 'bg-amber' : 'awa-gradient'}`} style={{ width: `${Math.max(usage * 100, 1.5)}%` }} />
              </div>
              <p className="mt-1.5 text-[11px] text-mist/35">
                {usage >= 0.9 ? 'Almost used up: scheduled wake-ups pause at the budget. Upgrade for more.' : 'Scheduled wake-ups pause at the budget; your messages still get answers.'}
              </p>
            </div>
            <div className="mt-5 rounded-xl bg-surface-2 px-3.5 py-3">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-mist/75">
                <Wallet className="size-3.5 text-mist/45" aria-hidden />
                Paid from your agent’s balance
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-mist/50">
                {live
                  ? `Plans come out of the cash your agent holds outside strategies: ${formatUsd(cash)} right now. No card needed.`
                  : 'Plans are paid from real money in your agent’s account, so no card is needed. Add funds and your agent goes live.'}
              </p>
            </div>
            {billing.checkoutEnabled ? (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => void portal()} disabled={busy === 'portal'}>
                  <ExternalLink className="size-3.5" aria-hidden />
                  Manage card billing
                </Button>
              </div>
            ) : null}
          </Card>
        </div>

        <section ref={plansRef} className="mt-10 scroll-mt-6" aria-label="Plans">
          <SectionTitle>Plans</SectionTitle>
          {chosen && chosen !== sub.planId ? (
            <p className="awa-arrive mt-3 rounded-xl border border-amber/30 bg-amber/[0.06] px-3.5 py-2.5 text-[13px] text-amber/90">
              You picked {planById(chosen).name}. {live ? 'Confirm it below.' : 'Add funds to pay for it from your agent’s balance.'}
            </p>
          ) : null}
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {billing.plans.map((p) => {
              const isCurrent = p.id === sub.planId;
              const up = p.priceMonthlyCents > current.priceMonthlyCents;
              const picked = chosen === p.id && !isCurrent;
              return (
                <div
                  key={p.id}
                  className={`relative flex flex-col rounded-2xl border bg-surface-1 p-5 transition ${
                    picked ? 'border-amber/60 shadow-[0_0_0_3px_rgb(255_138_0/0.12)]' : p.highlighted ? 'border-violet/40' : 'border-line'
                  }`}
                >
                  {p.highlighted ? <span className="awa-gradient absolute -top-2.5 left-5 rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white uppercase">Most popular</span> : null}
                  <div className="flex items-center justify-between">
                    <p className="text-base font-semibold text-mist">{p.name}</p>
                    {isCurrent ? <Chip tone="gain">Current</Chip> : null}
                  </div>
                  <p className="mt-2 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight text-mist">{p.priceMonthlyCents ? formatUsd(p.priceMonthlyCents).replace('.00', '') : '$0'}</span>
                    <span className="text-[13px] text-mist/40">/ month</span>
                  </p>
                  <p className="mt-2 text-[13px] leading-snug text-mist/55">{p.tagline}</p>
                  <ul className="mt-4 flex-1 space-y-2">
                    {p.features.map((f) => (
                      <li key={f} className="flex items-start gap-2 text-[13px] text-mist/75">
                        <Check className="mt-0.5 size-3.5 shrink-0 text-gain" aria-hidden />
                        {f}
                      </li>
                    ))}
                    {p.performanceFee > 0 ? (
                      <li className="flex items-start gap-2 text-[13px] text-mist/50">
                        <Check className="mt-0.5 size-3.5 shrink-0 text-mist/30" aria-hidden />
                        {percent(p.performanceFee)} of realized net profit
                      </li>
                    ) : null}
                  </ul>
                  <PlanActions
                    plan={p}
                    isCurrent={isCurrent}
                    up={up}
                    picked={picked}
                    live={live}
                    cash={cash}
                    busy={busy}
                    card={billing.checkoutEnabled}
                    onBalance={() => void payFromBalance(p)}
                    onCard={() => void checkout(p)}
                    onFund={() => openFunds('deposit')}
                  />
                </div>
              );
            })}
          </div>
        </section>

        {billing.checkoutEnabled || billing.invoices.length ? (
        <section className="mt-10" aria-label="Card invoices">
          <SectionTitle>Card invoices</SectionTitle>
          {billing.invoices.length ? (
            <Card className="mt-3 overflow-hidden">
              <div className="awa-scroll overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-[13px]">
                  <thead className="border-b border-line text-[11px] text-mist/40">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Date</th>
                      <th className="px-4 py-2.5 font-medium">Description</th>
                      <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/70">
                    {billing.invoices.map((inv) => (
                      <tr key={inv.id} className="awa-arrive">
                        <td className="px-4 py-3 whitespace-nowrap text-mist/60">{shortDate(inv.at)}</td>
                        <td className="px-4 py-3 text-mist/85">{inv.description}</td>
                        <td className="px-4 py-3 text-right text-mist tabular">{formatUsd(inv.amountCents)}</td>
                        <td className="px-4 py-3">
                          <Chip tone={inv.status === 'paid' ? 'gain' : inv.status === 'open' ? 'amber' : 'neutral'}>{inv.status === 'paid' ? 'Paid' : inv.status === 'open' ? 'Open' : inv.status === 'void' ? 'Void' : 'Refunded'}</Chip>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {inv.url ? (
                            <a href={inv.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[12px] text-mist/50 hover:text-mist">
                              Receipt
                              <ExternalLink className="size-3" aria-hidden />
                            </a>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : (
            <div className="mt-3">
              <EmptyState icon={<Receipt className="size-4" />} title="No card invoices yet">
                Plans paid by card show up here with their receipts. Plans paid from the balance are in the money log.
              </EmptyState>
            </div>
          )}
        </section>
        ) : null}
      </div>
    </div>
  );
}

/** Props of {@link PlanActions}. */
interface PlanActionsProps {
  plan: Plan;
  isCurrent: boolean;
  up: boolean;
  picked: boolean;
  live: boolean;
  /** Cash outside strategies, in cents; zero for paper money. */
  cash: number;
  busy: string | null;
  /** Whether the deployment takes cards. */
  card: boolean;
  onBalance: () => void;
  onCard: () => void;
  onFund: () => void;
}

/**
 * Renders a plan card's actions: pay from the balance first, by card second where the deployment
 * takes cards, and what the balance covers.
 *
 * @returns The buttons and a line under them.
 */
function PlanActions({ plan, isCurrent, up, picked, live, cash, busy, card, onBalance, onCard, onFund }: PlanActionsProps) {
  const price = plan.priceMonthlyCents;
  const label = up ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`;
  if (isCurrent) {
    return (
      <Button className="mt-5 w-full" variant="secondary" disabled>
        Current plan
      </Button>
    );
  }
  if (price === 0) {
    if (card) {
      return (
        <Button className="mt-5 w-full" variant="secondary" disabled={busy !== null} onClick={onCard}>
          {busy === `card:${plan.id}` ? 'One moment…' : label}
        </Button>
      );
    }
    return (
      <div className="mt-5 space-y-2">
        <Button className="w-full" variant="secondary" disabled>
          {plan.name} when your month ends
        </Button>
        <p className="text-center text-[11px] text-mist/40">Plans paid from the balance are paid a month at a time.</p>
      </div>
    );
  }
  const months = Math.floor(cash / price);
  const covered = live && months >= 1;
  return (
    <div className="mt-5 space-y-2">
      {covered ? (
        <Button className="w-full" variant={up || picked ? 'primary' : 'secondary'} disabled={busy !== null} onClick={onBalance}>
          <Wallet className="size-4" aria-hidden />
          {busy === `balance:${plan.id}` ? 'Paying…' : `Pay ${formatUsd(price).replace(/\.00$/, '')} from balance`}
        </Button>
      ) : (
        <Button className="w-full" variant={up || picked ? 'primary' : 'secondary'} onClick={onFund}>
          <ArrowDownToLine className="size-4" aria-hidden />
          Add funds to {up ? 'upgrade' : 'switch'}
        </Button>
      )}
      {card ? (
        <Button className="w-full" variant="ghost" size="sm" disabled={busy !== null} onClick={onCard}>
          <CreditCard className="size-3.5" aria-hidden />
          {busy === `card:${plan.id}` ? 'One moment…' : 'Pay by card instead'}
        </Button>
      ) : null}
      <p className="text-center text-[11px] text-mist/40">
        {covered
          ? `Your balance covers ${months > 12 ? 'over a year' : months === 1 ? 'one month' : `${months} months`} of ${plan.name}.`
          : live
            ? `Your cash outside strategies is ${formatUsd(cash)}; ${plan.name} needs ${formatUsd(price)}.`
            : 'Paid from real money in your agent’s balance.'}
      </p>
    </div>
  );
}
