/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The top bar: the mark and wordmark on the left, the agent's live state in the middle (its motion
 * and word, shimmering while it works), and on the right what the user cares about most, the
 * treasury and today's result, beside Add funds (the app's hero action), the pause switch, billing,
 * and the account menu. While YOLO
 * mode is on, a badge says so and opens its settings, so the user never forgets the agent is not
 * asking.
 *
 * It reads `agentState`, `paused`, `treasury`, and `profile` from the snapshot, and follows
 * `ledger.entry` events so the total glows when verified income lands. On a phone it keeps the
 * mark, the motion, the total, Add funds as an icon, and the pause switch.
 * @module
 */
import { ArrowUpFromLine, CreditCard, LogOut, PanelRightOpen, Pause, Play, Plus, RotateCcw, SlidersHorizontal, WifiOff, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AgentMotion, AwaMark, STATE_LABEL } from '../motion/index.ts';
import { navigate, useRoute } from '../lib/router.ts';
import { planById } from '@awa/core';
import { useApp } from './state.tsx';
import { messageOf, useToast } from './Toasts.tsx';
import { Money } from './ui.tsx';

/**
 * Renders the account menu: who is signed in, the plan, billing, and signing out (or, in the demo,
 * starting over).
 *
 * @returns The avatar button and, when open, its menu.
 */
function AccountMenu() {
  const { snapshot, account, client, openTab, openFunds } = useApp();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const name = snapshot.profile.name || account?.email || snapshot.profile.email || 'You';
  const initial = name.trim().charAt(0).toUpperCase() || 'A';

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className="awa-gradient grid size-8 place-items-center rounded-full text-[13px] font-semibold text-white ring-2 ring-surface-0"
      >
        {initial}
      </button>
      {open ? (
        <div role="menu" className="awa-pop absolute top-10 right-0 z-50 w-60 overflow-hidden rounded-xl border border-line bg-surface-2 shadow-2xl">
          <div className="border-b border-line px-3.5 py-3">
            <p className="truncate text-sm font-medium text-mist">{name}</p>
            <p className="truncate text-[12px] text-mist/45">{account?.email ?? (snapshot.profile.email || 'Demo account')}</p>
            <p className="mt-1.5 text-[11px] text-mist/40">{planById(snapshot.subscription.planId).name} plan</p>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate('billing');
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-mist/80 hover:bg-white/5"
          >
            <CreditCard className="size-4 text-mist/45" aria-hidden />
            Account and plan
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              openFunds('withdraw');
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-mist/80 hover:bg-white/5"
          >
            <ArrowUpFromLine className="size-4 text-mist/45" aria-hidden />
            Withdraw
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate('workspace');
              openTab('settings');
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-mist/80 hover:bg-white/5"
          >
            <SlidersHorizontal className="size-4 text-mist/45" aria-hidden />
            Settings and YOLO mode
          </button>
          {account ? (
            <button type="button" role="menuitem" onClick={account.signOut} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-mist/80 hover:bg-white/5">
              <LogOut className="size-4 text-mist/45" aria-hidden />
              Sign out
            </button>
          ) : null}
          {client.mode === 'demo' ? (
            <button type="button" role="menuitem" onClick={() => window.location.reload()} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] text-mist/80 hover:bg-white/5">
              <RotateCcw className="size-4 text-mist/45" aria-hidden />
              Restart the demo
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Props of {@link TopBar}. */
export interface TopBarProps {
  /** Shown when the right panel is hidden, to bring it back. */
  onShowPanel?: () => void;
}

/**
 * Renders the top bar.
 *
 * @returns A `header`.
 */
export function TopBar({ onShowPanel }: TopBarProps) {
  const { snapshot, ws, openTab, openFunds } = useApp();
  const toast = useToast();
  const { route } = useRoute();
  const [flash, setFlash] = useState(0);
  const t = snapshot.treasury;
  const state = snapshot.agentState;
  const busy = state !== 'idle' && !snapshot.paused;

  useEffect(
    () =>
      ws.onEvent((e) => {
        if (e.type === 'ledger.entry' && e.entry.kind === 'income' && e.entry.amountCents > 0) setFlash((n) => n + 1);
      }),
    [ws],
  );

  const toggle = async () => {
    try {
      await ws.setPaused(!snapshot.paused);
      toast({ tone: 'info', title: snapshot.paused ? 'Agent resumed' : 'Agent paused', body: snapshot.paused ? 'It picks up where it left off.' : 'It finishes nothing new until you resume. Deployed capital keeps settling.' });
    } catch (err) {
      toast({ tone: 'error', title: 'Could not change the agent', body: messageOf(err) });
    }
  };

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface-0/85 px-3 backdrop-blur-xl sm:px-4">
      <button type="button" onClick={() => navigate('workspace')} className="flex shrink-0 items-center gap-2.5 rounded-lg pr-1" aria-label="AWA, back to your agent">
        <AwaMark className="w-8 text-mist" />
        <span className="hidden text-[15px] font-semibold tracking-[0.18em] text-mist sm:inline">AWA</span>
      </button>

      <div className="flex min-w-0 flex-1 justify-center">
        <div className="flex min-w-0 items-center gap-2.5 rounded-full border border-line bg-surface-1/80 py-1 pr-3.5 pl-2" role="status" aria-live="polite">
          <AgentMotion state={snapshot.paused ? 'idle' : state} paused={snapshot.paused} className="w-7 shrink-0 text-mist" />
          <span className={`truncate text-[13px] font-medium ${busy ? 'awa-shimmer-text text-mist' : 'text-mist/60'}`}>
            {snapshot.paused ? 'Paused' : STATE_LABEL[state]}
          </span>
          {ws.connection === 'reconnecting' ? (
            <span className="flex items-center gap-1 text-[11px] text-amber" title="Reconnecting to your agent">
              <WifiOff className="size-3" aria-hidden />
              <span className="hidden sm:inline">Reconnecting</span>
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {snapshot.policy.autopilot ? (
          <button
            type="button"
            onClick={() => {
              navigate('workspace');
              openTab('settings');
            }}
            className="awa-gradient inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-semibold tracking-wide text-white shadow-[0_4px_18px_-6px_rgb(255_75_110/0.7)]"
            title="YOLO mode is on: your agent executes without asking. Open settings."
            aria-label="YOLO mode is on. Open settings."
          >
            <Zap className="size-3.5" aria-hidden />
            YOLO
          </button>
        ) : null}
        <div className="hidden flex-col items-end leading-tight md:flex">
          <span key={flash} className={`text-[15px] font-semibold text-mist tabular ${flash ? 'awa-flash-gain' : ''}`}>
            <Money cents={t.totalCents} tone="none" />
          </span>
          <span className="text-[10px] text-mist/40">Net worth</span>
        </div>
        <span
          className={`hidden items-center rounded-full px-2 py-1 text-[12px] font-semibold tabular ring-1 ring-inset sm:inline-flex ${
            t.todayPnlCents > 0 ? 'bg-gain/10 text-gain ring-gain/25' : t.todayPnlCents < 0 ? 'bg-sunset/10 text-sunset ring-sunset/25' : 'bg-white/5 text-mist/60 ring-line'
          }`}
          title="Today's result"
        >
          <Money cents={t.todayPnlCents} sign tone="none" />
          <span className="ml-1 font-normal opacity-70">today</span>
        </span>
        <span className="flex flex-col items-end leading-tight md:hidden">
          <span key={flash} className={`text-[13px] font-semibold text-mist tabular ${flash ? 'awa-flash-gain' : ''}`}>
            <Money cents={t.totalCents} tone="none" compact />
          </span>
          <span className="text-[10px] font-medium sm:hidden">
            <Money cents={t.todayPnlCents} sign />
            <span className="text-mist/40"> today</span>
          </span>
        </span>
        <button
          type="button"
          onClick={() => openFunds('deposit')}
          className="awa-gradient inline-flex size-8 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold text-white shadow-[0_6px_20px_-8px_rgb(255_75_110/0.7)] transition hover:brightness-110 sm:w-auto sm:px-2.5"
          aria-label="Add funds"
          title="Add funds"
        >
          <Plus className="size-4" strokeWidth={2.5} aria-hidden />
          <span className="hidden sm:inline">Add funds</span>
        </button>
        <button
          type="button"
          onClick={() => void toggle()}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium ring-1 ring-inset transition sm:px-2.5 ${
            snapshot.paused ? 'bg-amber/12 text-amber ring-amber/30 hover:bg-amber/20' : 'text-mist/70 ring-line hover:bg-white/5 hover:text-mist'
          }`}
          aria-label={snapshot.paused ? 'Resume the agent' : 'Pause the agent'}
        >
          {snapshot.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
          <span className="hidden lg:inline">{snapshot.paused ? 'Resume' : 'Pause'}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('billing')}
          aria-current={route === 'billing' ? 'page' : undefined}
          className={`hidden h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition lg:inline-flex ${route === 'billing' ? 'bg-surface-3 text-mist' : 'text-mist/60 hover:bg-white/5 hover:text-mist'}`}
        >
          <CreditCard className="size-3.5" aria-hidden />
          Account
        </button>
        {onShowPanel ? (
          <button type="button" onClick={onShowPanel} className="hidden rounded-lg p-1.5 text-mist/50 hover:bg-white/5 hover:text-mist lg:block" aria-label="Show the panel" title="Show the panel">
            <PanelRightOpen className="size-4" />
          </button>
        ) : null}
        <AccountMenu />
      </div>
    </header>
  );
}
