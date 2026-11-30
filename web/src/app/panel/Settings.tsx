/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Settings tab: YOLO mode first ({@link YoloMode}), then where the agent works, the venues the
 * platform runs for every account, each with an Allow switch, and last the risk policy, the
 * limits the risk engine holds the agent to whatever it proposes.
 *
 * There is nothing to connect. A venue's switch is the risk policy's `blockedCategories` for the
 * venue's category, written through `updatePolicy`, so the risk engine refuses any move into a
 * venue the user turned off; venues that share a category (Ether and Bitcoin are both markets)
 * share the switch, and say so. The policy is edited as a draft and saved as one patch of what
 * changed, so a slider dragged across its range sends one request, not dozens; amounts are typed
 * as dollars and converted with `parseUsd`, which refuses anything that is not money. A policy
 * changed elsewhere (the agent's "be more conservative") refreshes the draft unless the user has
 * started editing it.
 * @module
 */
import { CATALOG, formatUsd, parseUsd, type RiskPolicy, type Venue } from '@awa/core';
import { PiggyBank, ShieldCheck, Target, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { percent } from '../../lib/format.ts';
import { CoinIcon } from '../../shared/CoinIcon.tsx';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Card, Chip, SectionTitle, Switch } from '../ui.tsx';
import { YoloMode } from './YoloMode.tsx';

/** The icon of each kind of venue that is not a coin of its own. */
const KIND_ICON: Partial<Record<Venue['kind'], LucideIcon>> = { yield: PiggyBank, prediction: Target };

/** The coin a swap venue trades, read from its id (`swap-eth` trades ETH). */
function swapAsset(v: Venue): string | null {
  return v.kind === 'swap' && v.id.startsWith('swap-') ? v.id.slice(5).toUpperCase() : null;
}

/**
 * Renders a venue's icon: the coin it trades, or its kind's glyph.
 *
 * @returns A rounded tile.
 */
function VenueIcon({ venue, on }: { venue: Venue; on: boolean }) {
  const coin = swapAsset(venue);
  if (coin) return <CoinIcon asset={coin} className={`size-9 shrink-0 transition ${on ? '' : 'opacity-45 grayscale'}`} />;
  const Icon = KIND_ICON[venue.kind] ?? Target;
  return (
    <span className={`grid size-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${on ? 'bg-gain/10 text-gain ring-gain/25' : 'bg-surface-2 text-mist/45 ring-line'}`}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

/**
 * Renders one venue with its Allow switch.
 *
 * @returns A row.
 */
function VenueRow({ venue: v }: { venue: Venue }) {
  const { snapshot, ws } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const blocked = snapshot.policy.blockedCategories;
  const on = !blocked.includes(String(v.category));
  const siblings = CATALOG.venues.filter((x) => x.id !== v.id && x.category === v.category);

  const toggle = async (next: boolean) => {
    setBusy(true);
    const category = String(v.category);
    const blockedCategories = next ? blocked.filter((c) => c !== category) : [...blocked.filter((c) => c !== category), category];
    try {
      await ws.updatePolicy({ blockedCategories });
      const names = [v, ...siblings].map((x) => x.name).join(' and ');
      toast({ tone: 'success', title: next ? `${names} allowed` : `${names} turned off`, body: next ? 'Your agent may propose moves here, within your limits.' : 'The risk engine blocks any move here, whatever the agent proposes.' });
    } catch (err) {
      toast({ tone: 'error', title: `Could not change ${v.name}`, body: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex items-start gap-3 py-3">
      <VenueIcon venue={v} on={on} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate text-[13px] font-medium text-mist">{v.name}</p>
          {v.status === 'live' ? <Chip tone="gain">Live</Chip> : <Chip>Soon</Chip>}
        </div>
        <p className="mt-0.5 text-[12px] leading-snug text-mist/50">{v.description}</p>
        {siblings.length ? <p className="mt-1 text-[11px] text-mist/35">One switch with {siblings.map((x) => x.name).join(' and ')}.</p> : null}
      </div>
      <div className="pt-1">
        <Switch checked={on} onChange={(next) => void toggle(next)} disabled={busy} label={`${on ? 'Turn off' : 'Allow'} ${v.name}`} />
      </div>
    </li>
  );
}

/** The policy as the editor holds it while it is typed. */
interface Draft {
  protectedPct: number;
  maxStrategyPct: number;
  autoApprove: string;
  dailyLoss: string;
  compute: string;
}

/** The draft of a policy. */
function draftOf(p: RiskPolicy): Draft {
  const dollars = (c: number) => formatUsd(c).replace('$', '').replace(/\.00$/, '');
  return {
    protectedPct: Math.round(p.protectedFraction * 100),
    maxStrategyPct: Math.round(p.maxStrategyFraction * 100),
    autoApprove: dollars(p.autoApproveLimitCents),
    dailyLoss: dollars(p.dailyLossLimitCents),
    compute: dollars(p.monthlyComputeBudgetCents),
  };
}

/**
 * Renders a percentage slider.
 *
 * @returns A labeled range input with its value.
 */
function Slider({ label, hint, value, min, max, onChange }: { label: string; hint: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-mist/85">{label}</span>
        <span className="text-[13px] font-semibold text-mist tabular">{value}%</span>
      </span>
      <span className="mt-0.5 block text-[11px] text-mist/40">{hint}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="awa-range mt-2.5 w-full"
        style={{ ['--fill' as string]: `${fill}%` }}
      />
    </label>
  );
}

/**
 * Renders a dollar field.
 *
 * @returns A labeled text input with a `$` prefix, marked invalid when it is not money.
 */
function DollarField({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (v: string) => void }) {
  const invalid = parseUsd(value) === null;
  return (
    <label className="block">
      <span className="text-[13px] text-mist/85">{label}</span>
      <span className="mt-0.5 block text-[11px] text-mist/40">{hint}</span>
      <span className={`mt-2 flex h-9 items-center rounded-xl border bg-surface-2 px-3 ${invalid ? 'border-loss/60' : 'border-line focus-within:border-[#3a3a4d]'}`}>
        <span className="text-[13px] text-mist/40">$</span>
        <input
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid}
          className="ml-1 min-w-0 flex-1 bg-transparent text-[13px] text-mist tabular outline-none focus-visible:outline-none"
        />
      </span>
    </label>
  );
}

/**
 * Renders the risk policy editor.
 *
 * @returns A card of sliders and dollar fields with a Save button that lights up on a change.
 */
export function PolicyEditor() {
  const { snapshot, ws } = useApp();
  const toast = useToast();
  const policy = snapshot.policy;
  const [draft, setDraft] = useState<Draft>(() => draftOf(policy));
  const [saving, setSaving] = useState(false);
  const base = draftOf(policy);
  const dirty = JSON.stringify(base) !== JSON.stringify(draft);
  const editing = useRef(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    editing.current = true;
    setDraft((d) => ({ ...d, [key]: value }));
  };

  useEffect(() => {
    if (!editing.current) setDraft(draftOf(policy));
  }, [policy]);

  const save = async () => {
    const autoApprove = parseUsd(draft.autoApprove);
    const dailyLoss = parseUsd(draft.dailyLoss);
    const compute = parseUsd(draft.compute);
    if (autoApprove === null || dailyLoss === null || compute === null) {
      toast({ tone: 'error', title: 'Check the amounts', body: 'Each limit is a dollar amount, such as 25 or 1,000.50.' });
      return;
    }
    const patch: Partial<RiskPolicy> = {};
    if (draft.protectedPct !== base.protectedPct) patch.protectedFraction = draft.protectedPct / 100;
    if (draft.maxStrategyPct !== base.maxStrategyPct) patch.maxStrategyFraction = draft.maxStrategyPct / 100;
    if (autoApprove !== policy.autoApproveLimitCents) patch.autoApproveLimitCents = autoApprove;
    if (dailyLoss !== policy.dailyLossLimitCents) patch.dailyLossLimitCents = dailyLoss;
    if (compute !== policy.monthlyComputeBudgetCents) patch.monthlyComputeBudgetCents = compute;
    setSaving(true);
    try {
      await ws.updatePolicy(patch);
      editing.current = false;
      toast({ tone: 'success', title: 'Risk policy saved', body: 'The risk engine applies it to every decision from now on.' });
    } catch (err) {
      toast({ tone: 'error', title: 'Policy not saved', body: messageOf(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet/15 text-[#b88aff] ring-1 ring-inset ring-violet/30">
          <ShieldCheck className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-mist">Risk policy</p>
          <p className="mt-0.5 text-[12px] leading-snug text-mist/50">The risk engine enforces these on every move, whatever the agent proposes. No model can override them.</p>
        </div>
      </div>
      <div className="mt-5 space-y-5">
        <Slider label="Protected reserve" hint="Kept out of every strategy." value={draft.protectedPct} min={0} max={80} onChange={(v) => set('protectedPct', v)} />
        <Slider label="Most in one strategy" hint="Largest share of the treasury any one strategy may hold." value={draft.maxStrategyPct} min={5} max={100} onChange={(v) => set('maxStrategyPct', v)} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <DollarField
            label="Auto-approve up to"
            hint={policy.autopilot ? 'YOLO mode is on: nothing waits for you.' : 'Larger moves wait for you.'}
            value={draft.autoApprove}
            onChange={(v) => set('autoApprove', v)}
          />
          <DollarField label="Daily loss limit" hint="Everything pauses past it." value={draft.dailyLoss} onChange={(v) => set('dailyLoss', v)} />
          <DollarField label="Monthly compute budget" hint="What the agent may spend thinking." value={draft.compute} onChange={(v) => set('compute', v)} />
        </div>
      </div>
      <div className="mt-5 flex items-center justify-end gap-2 border-t border-line pt-4">
        <p className="mr-auto text-[11px] text-mist/35">
          {percent(policy.protectedFraction)} protected · {policy.autopilot ? 'YOLO mode' : `${formatUsd(policy.autoApproveLimitCents)} auto-approve`}
        </p>
        {dirty ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              editing.current = false;
              setDraft(base);
            }}
          >
            Reset
          </Button>
        ) : null}
        <Button size="sm" variant={dirty ? 'primary' : 'secondary'} disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save policy'}
        </Button>
      </div>
    </Card>
  );
}

/**
 * Renders the Settings tab.
 *
 * @returns YOLO mode, the venues, then the risk policy.
 */
export function Settings() {
  const { snapshot } = useApp();
  const live = snapshot.treasury.mode === 'live';
  return (
    <div className="space-y-6">
      <section aria-label="YOLO mode">
        <YoloMode />
      </section>
      <section aria-labelledby="venues-title">
        <SectionTitle>
          <span id="venues-title">Where your agent works</span>
        </SectionTitle>
        <p className="mt-2 text-[12.5px] leading-relaxed text-mist/50">
          AWA runs these for every account, so there is nothing to connect. Your money stays in your agent’s own account and moves only into what you allow, within your limits.
          {live ? '' : ' With paper money, the agent practices on a simulated market first.'}
        </p>
        <ul className="mt-1 divide-y divide-line/70">
          {CATALOG.venues.map((v) => (
            <VenueRow key={v.id} venue={v} />
          ))}
        </ul>
      </section>
      <section aria-label="Risk policy">
        <PolicyEditor />
      </section>
    </div>
  );
}
