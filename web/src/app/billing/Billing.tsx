/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The billing page (`/app/billing`): what the user put in against what the agent earned, the plan
 * and its compute, the plans to move between, adding funds to the agent, the billing portal, and
 * the invoices.
 *
 * It reads `BillingSnapshot` from the client and the treasury from the workspace, and reads the
 * billing snapshot again whenever the subscription or a deposit changes. A plan change and a
 * deposit go through the client: live, the answer is Stripe's address and the browser goes there;
 * in the demo, the change is applied at once and a toast says no money moved. Stripe sends the
 * browser back with `?billing=success` or `?billing=canceled`, which becomes a toast; the landing
 * page's `?plan=<id>` arrives here too and preselects that plan.
 * @module
 */
import { formatUsd, parseUsd, planById, type BillingSnapshot, type Plan, type PlanId } from '@awa/core';
import { ArrowLeft, BadgeCheck, Check, CreditCard, ExternalLink, Gauge, Landmark, Receipt, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AwaLoader } from '../../motion/index.ts';
import type { PaymentResult } from '../../lib/client.ts';
import { percent, returnOn, shortDate } from '../../lib/format.ts';
import { dropParams, navigate, useRoute } from '../../lib/router.ts';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Card, Chip, EmptyState, Money, SectionTitle } from '../ui.tsx';

/** The amounts offered for adding funds, in cents. */
const PRESETS = [5_000, 10_000, 50_000, 100_000];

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
  const { client, snapshot, ws } = useApp();
  const toast = useToast();
  const { params } = useRoute();
  const [billing, setBilling] = useState<BillingSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [amount, setAmount] = useState<number>(10_000);
  const [custom, setCustom] = useState('');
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
        if (e.type === 'subscription.updated' || (e.type === 'ledger.entry' && e.entry.kind === 'deposit')) load();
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
    setBusy(`plan:${plan.id}`);
    try {
      follow(await client.checkout(plan.id), `${plan.name} plan`);
      setChosen(null);
    } catch (err) {
      toast({ tone: 'error', title: 'Could not change the plan', body: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  const customCents = custom ? parseUsd(custom) : null;
  const depositCents = custom ? customCents : amount;
  const deposit = async () => {
    if (!depositCents || depositCents < 100) {
      toast({ tone: 'error', title: 'Choose an amount', body: 'Add at least $1.00.' });
      return;
    }
    setBusy('deposit');
    try {
      follow(await client.deposit(depositCents), `${formatUsd(depositCents)} added to your agent`);
      setCustom('');
    } catch (err) {
      toast({ tone: 'error', title: 'Could not add funds', body: messageOf(err) });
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

  return (
    <div className="awa-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
        <button type="button" onClick={() => navigate('workspace')} className="inline-flex items-center gap-1.5 text-[13px] text-mist/50 hover:text-mist">
          <ArrowLeft className="size-3.5" aria-hidden />
          Back to your agent
        </button>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-mist sm:text-3xl">Billing</h1>
            <p className="mt-1 text-sm text-mist/50">Your plan, your agent's compute, and the money you give it to work with.</p>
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
                {t.mode === 'paper' ? 'Paper money, verified by the paper engine' : 'Verified by your connectors'}
              </span>
            </div>
          </div>
        </Card>

        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <SectionTitle right={<Chip tone={STATUS_TONE[sub.status]}>{STATUS_LABEL[sub.status]}</Chip>}>Your plan</SectionTitle>
            <div className="mt-3 flex items-baseline gap-2">
              <p className="text-xl font-semibold text-mist">{current.name}</p>
              <p className="text-sm text-mist/45">{current.priceMonthlyCents ? `${formatUsd(current.priceMonthlyCents)} / month` : 'Free'}</p>
            </div>
            <p className="mt-1 text-[13px] text-mist/50">
              {sub.renewsAt ? `Renews ${shortDate(sub.renewsAt)}.` : current.priceMonthlyCents ? 'No renewal scheduled.' : 'No card needed.'} {current.live ? 'Live capital allowed.' : 'Paper capital only.'}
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
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => void portal()} disabled={busy === 'portal'}>
                <ExternalLink className="size-3.5" aria-hidden />
                Manage billing
              </Button>
            </div>
          </Card>

          <Card className="p-5">
            <SectionTitle>Add funds to your agent</SectionTitle>
            <p className="mt-2 text-[13px] text-mist/50">
              More capital, more room to work. The risk policy still protects {percent(snapshot.policy.protectedFraction)} of everything, and big moves still wait for you.
            </p>
            <div className="mt-4 grid grid-cols-4 gap-2" role="radiogroup" aria-label="Amount">
              {PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={!custom && amount === c}
                  onClick={() => {
                    setAmount(c);
                    setCustom('');
                  }}
                  className={`h-10 rounded-xl text-[13px] font-semibold tabular ring-1 ring-inset transition ${
                    !custom && amount === c ? 'bg-amber/12 text-amber ring-amber/50' : 'bg-surface-2 text-mist/75 ring-line hover:ring-[#3a3a4d]'
                  }`}
                >
                  {formatUsd(c).replace('.00', '')}
                </button>
              ))}
            </div>
            <label className={`mt-2 flex h-10 items-center rounded-xl border bg-surface-2 px-3 ${custom && customCents === null ? 'border-loss/60' : custom ? 'border-amber/50' : 'border-line'}`}>
              <span className="text-[13px] text-mist/40">$</span>
              <input
                inputMode="decimal"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="Custom amount"
                aria-label="Custom amount in dollars"
                className="ml-1 min-w-0 flex-1 bg-transparent text-[13px] text-mist tabular outline-none placeholder:text-mist/30 focus-visible:outline-none"
              />
            </label>
            <Button variant="primary" size="lg" className="mt-3 w-full" onClick={() => void deposit()} disabled={busy === 'deposit' || !depositCents}>
              {busy === 'deposit' ? 'Adding…' : `Add ${depositCents ? formatUsd(depositCents) : 'funds'}`}
            </Button>
            <p className="mt-3 flex items-center justify-center gap-3 text-[12px] text-mist/40">
              <span className="flex items-center gap-1">
                <CreditCard className="size-3.5" aria-hidden />
                Card
              </span>
              <span className="flex items-center gap-1">
                <Landmark className="size-3.5" aria-hidden />
                Bank
              </span>
              <span className="flex items-center gap-1">
                <Wallet className="size-3.5" aria-hidden />
                Wallet
              </span>
              <span className="text-mist/30">· Pay with card, bank, or wallet</span>
            </p>
          </Card>
        </div>

        <section ref={plansRef} className="mt-10 scroll-mt-6" aria-label="Plans">
          <SectionTitle>Plans</SectionTitle>
          {chosen && chosen !== sub.planId ? (
            <p className="awa-arrive mt-3 rounded-xl border border-amber/30 bg-amber/[0.06] px-3.5 py-2.5 text-[13px] text-amber/90">
              You picked {planById(chosen).name}. Confirm it below{billing.checkoutEnabled ? '' : ' once checkout is set up'}.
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
                  <Button
                    className="mt-5 w-full"
                    variant={isCurrent ? 'secondary' : up || picked ? 'primary' : 'secondary'}
                    disabled={isCurrent || busy !== null || !billing.checkoutEnabled}
                    onClick={() => void checkout(p)}
                  >
                    {isCurrent ? 'Current plan' : busy === `plan:${p.id}` ? 'One moment…' : up ? `Upgrade to ${p.name}` : `Switch to ${p.name}`}
                  </Button>
                </div>
              );
            })}
          </div>
          {!billing.checkoutEnabled ? <p className="mt-3 text-[12px] text-mist/40">Checkout is not set up on this deployment yet.</p> : null}
        </section>

        <section className="mt-10" aria-label="Invoices">
          <SectionTitle>Invoices</SectionTitle>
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
              <EmptyState icon={<Receipt className="size-4" />} title="No invoices yet">
                Plan payments and deposits show up here with their receipts.
              </EmptyState>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
