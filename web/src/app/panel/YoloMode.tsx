/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * YOLO mode's settings: the switch that lets the agent execute without asking, its stop loss, and
 * how close the account is to that stop.
 *
 * Turning it on is the one setting that asks twice: a dialog says plainly what changes (real money
 * moves with no approval, every risk check still applies, the agent reports each move), sets the
 * stop loss, and needs an explicit "I understand" before it saves. Turning it off takes one click.
 * Both write `autopilot` and `stopLossFraction` through `updatePolicy`, which on the server is the
 * user's route alone; the agent has no way to flip it, and the engine turns it off when a paper
 * workspace goes live, so a yes given over paper money is asked again over real money. While it is on, the card shows the drawdown
 * from the peak against the stop as a meter, read from `treasury.drawdownCents` and
 * `treasury.peakPnlCents`, so the user sees how much room is left before everything is sold.
 * @module
 */
import { stopLossCents, type RiskPolicy } from '@awa/core';
import { ShieldAlert, X, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Card, Chip, Money, Switch } from '../ui.tsx';

/** The stop-loss range offered, in whole percent. */
const STOP_MIN = 5;
const STOP_MAX = 50;

/**
 * Renders the stop-loss slider.
 *
 * @returns A labeled range input, in percent below the peak.
 */
function StopLossSlider({ value, onChange }: { value: number; onChange: (pct: number) => void }) {
  const fill = ((value - STOP_MIN) / (STOP_MAX - STOP_MIN)) * 100;
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-mist/85">Stop loss</span>
        <span className="text-[13px] font-semibold text-mist tabular">{value}% below the peak</span>
      </span>
      <span className="mt-0.5 block text-[11px] text-mist/40">If your result falls this far, everything is sold back to cash and YOLO mode turns off.</span>
      <input
        type="range"
        min={STOP_MIN}
        max={STOP_MAX}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="awa-range mt-2.5 w-full"
        style={{ ['--fill' as string]: `${fill}%` }}
        aria-label="Stop loss, percent below the peak"
      />
    </label>
  );
}

/**
 * Renders the confirmation that turns YOLO mode on.
 *
 * Escape and the backdrop cancel; focus starts on Cancel, so a stray Enter never turns it on, and
 * returns where it was when the dialog closes.
 *
 * @returns A dialog in a portal.
 */
function ConfirmDialog({ initialPct, live, onCancel, onConfirm }: { initialPct: number; live: boolean; onCancel: () => void; onConfirm: (pct: number) => Promise<void> }) {
  const [pct, setPct] = useState(initialPct);
  const [understood, setUnderstood] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const previous = document.activeElement;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onCancel]);

  return createPortal(
    <div className="awa-fade-in fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="yolo-title"
        onClick={(e) => e.stopPropagation()}
        className="awa-pop w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface-1 shadow-2xl"
      >
        <div className="relative overflow-hidden px-5 pt-5 pb-4">
          <div className="awa-gradient pointer-events-none absolute -top-24 -right-16 size-56 rounded-full opacity-25 blur-3xl" aria-hidden />
          <div className="relative flex items-start gap-3">
            <span className="awa-gradient grid size-10 shrink-0 place-items-center rounded-xl text-white">
              <Zap className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p id="yolo-title" className="text-base font-semibold text-mist">
                Turn on YOLO mode?
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-mist/60">
                Your agent stops asking. Every move that passes the risk checks executes at once{live ? ', with real money' : ''}, and it reports each one in the chat and in Decisions.
              </p>
            </div>
            <button type="button" onClick={onCancel} aria-label="Close" className="rounded-lg p-1.5 text-mist/50 hover:bg-white/5 hover:text-mist">
              <X className="size-4" />
            </button>
          </div>
        </div>
        <div className="space-y-4 border-t border-line px-5 py-4">
          <ul className="space-y-1.5 text-[12.5px] text-mist/65">
            <li>• Every risk check still applies: protected reserve, concentration, daily loss limit.</li>
            <li>• The stop loss sells everything and turns YOLO mode off if losses run too far.</li>
            <li>• You can turn it off any time with one click; the agent can never turn it on.</li>
          </ul>
          <StopLossSlider value={pct} onChange={setPct} />
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5 ring-1 ring-inset ring-line">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5 size-4 accent-[#ff8a00]" />
            <span className="text-[12.5px] leading-snug text-mist/80">
              I understand my agent will move {live ? 'real money' : 'money'} without asking me, and that I can lose up to my stop loss before it stops.
            </span>
          </label>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          <Button autoFocus variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!understood || saving}
            onClick={() => {
              setSaving(true);
              void onConfirm(pct).finally(() => setSaving(false));
            }}
          >
            <Zap className="size-4" aria-hidden />
            {saving ? 'Turning on…' : 'Turn on YOLO mode'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Renders the YOLO mode card: the switch, and while it is on, the stop loss and the drawdown meter.
 *
 * @returns A card.
 */
export function YoloMode() {
  const { snapshot, ws } = useApp();
  const toast = useToast();
  const policy = snapshot.policy;
  const t = snapshot.treasury;
  const on = policy.autopilot;
  const live = t.mode === 'live';
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopPct, setStopPct] = useState(Math.round(policy.stopLossFraction * 100));

  useEffect(() => setStopPct(Math.round(policy.stopLossFraction * 100)), [policy.stopLossFraction]);

  const save = async (patch: Partial<RiskPolicy>, done: { title: string; body: string }) => {
    setBusy(true);
    try {
      await ws.updatePolicy(patch);
      toast({ tone: 'success', ...done });
    } catch (err) {
      toast({ tone: 'error', title: 'Not saved', body: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const limit = stopLossCents(t, policy);
  const used = limit > 0 ? Math.min(1, t.drawdownCents / limit) : 0;

  return (
    <Card className={`relative overflow-hidden p-4 ${on ? 'ring-1 ring-amber/40' : ''}`}>
      {on ? <div className="awa-gradient pointer-events-none absolute -top-20 -right-16 size-48 rounded-full opacity-20 blur-3xl" aria-hidden /> : null}
      <div className="relative flex items-start gap-3">
        <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${on ? 'awa-gradient text-white' : 'bg-surface-2 text-mist/50 ring-1 ring-inset ring-line'}`}>
          <Zap className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold text-mist">YOLO mode</p>
            {on ? <Chip tone="amber">On</Chip> : <Chip>Off</Chip>}
          </div>
          <p className="mt-0.5 text-[12px] leading-snug text-mist/50">
            Your agent executes every move that passes the risk checks without asking, {live ? 'real money included, ' : ''}and reports each one. A stop loss sells everything if losses run too far.
          </p>
        </div>
        <div className="pt-1">
          <Switch
            checked={on}
            disabled={busy}
            label={on ? 'Turn YOLO mode off' : 'Turn YOLO mode on'}
            onChange={(next) => {
              if (next) setConfirming(true);
              else void save({ autopilot: false }, { title: 'YOLO mode off', body: 'Moves above your auto-approve limit, and any real money, wait for you again.' });
            }}
          />
        </div>
      </div>

      {on ? (
        <div className="relative mt-4 space-y-4 border-t border-line pt-4">
          <div>
            <div className="flex items-baseline justify-between gap-3 text-[12px]">
              <span className="text-mist/60">Below the peak</span>
              <span className="tabular text-mist/80">
                <Money cents={-t.drawdownCents} tone={t.drawdownCents > 0 ? 'auto' : 'none'} /> of <Money cents={limit} tone="none" /> stop
              </span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)} aria-label="Drawdown toward the stop loss">
              <div className={`h-full rounded-full transition-[width] duration-500 ${used >= 0.75 ? 'bg-loss' : used >= 0.4 ? 'bg-amber' : 'bg-gain'}`} style={{ width: `${Math.max(2, used * 100)}%` }} />
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-mist/40">
              <ShieldAlert className="mr-1 inline size-3 -translate-y-px" aria-hidden />
              Peak result <Money cents={t.peakPnlCents} sign tone="none" className="text-mist/60" />. At the stop, positions go back to cash and YOLO mode turns off.
            </p>
          </div>
          <StopLossSlider value={stopPct} onChange={setStopPct} />
          {stopPct !== Math.round(policy.stopLossFraction * 100) ? (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setStopPct(Math.round(policy.stopLossFraction * 100))}>
                Reset
              </Button>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void save({ stopLossFraction: stopPct / 100 }, { title: 'Stop loss saved', body: `Everything is sold if your result falls ${stopPct}% below its peak.` })}>
                Save stop loss
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {confirming ? (
        <ConfirmDialog
          initialPct={stopPct}
          live={live}
          onCancel={() => setConfirming(false)}
          onConfirm={async (pct) => {
            await save(
              { autopilot: true, stopLossFraction: pct / 100 },
              { title: 'YOLO mode on', body: `Your agent executes without asking and reports every move. Stop loss: ${pct}% below the peak.` },
            );
            setConfirming(false);
          }}
        />
      ) : null}
    </Card>
  );
}
