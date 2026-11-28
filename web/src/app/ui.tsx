/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The app's small building blocks: money, chips, buttons, cards, switches, empty states, and the
 * ticking clock relative times read from.
 *
 * Every amount on screen goes through {@link Money}, so a gain is always green, a loss always
 * sunset, and a transfer inside the treasury always neutral, wherever it appears.
 * @module
 */
import { formatUsd, type Cents } from '@awa/core';
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Tone } from '../lib/format.ts';

/** Text and fill classes of each tone. */
export const TONE_CLASS: Record<Tone, string> = {
  gain: 'text-gain bg-gain/10 ring-gain/25',
  loss: 'text-loss bg-loss/10 ring-loss/25',
  amber: 'text-amber bg-amber/10 ring-amber/30',
  violet: 'text-[#b88aff] bg-violet/15 ring-violet/35',
  neutral: 'text-mist/60 bg-white/5 ring-white/10',
};

/** Props of {@link Money}. */
export interface MoneyProps {
  cents: Cents;
  /** Always show + or −. */
  sign?: boolean;
  /** Color by sign (`auto`), or keep the surrounding ink (`none`). */
  tone?: 'auto' | 'none';
  compact?: boolean;
  /** Proportional figures for a large standalone number; tabular (the default) for columns. */
  proportional?: boolean;
  className?: string;
}

/**
 * Renders an amount of money, green when it adds and sunset when it takes.
 *
 * @returns A `span` with tabular figures.
 */
export function Money({ cents, sign = false, tone = 'auto', compact, proportional = false, className = '' }: MoneyProps) {
  const color = tone === 'none' || cents === 0 ? '' : cents > 0 ? 'text-gain' : 'text-loss';
  return <span className={`${proportional ? '' : 'tabular'} ${color} ${className}`}>{formatUsd(cents, { sign, compact })}</span>;
}

/**
 * Renders a small rounded label in a tone.
 *
 * @returns A `span`.
 */
export function Chip({ tone = 'neutral', children, className = '' }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ring-1 ring-inset ${TONE_CLASS[tone]} ${className}`}>
      {children}
    </span>
  );
}

/** Props of {@link Button}. */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
}

const VARIANT: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'awa-gradient text-white shadow-[0_6px_24px_-8px_rgb(255_75_110/0.6)] hover:brightness-110',
  secondary: 'bg-surface-3 text-mist ring-1 ring-inset ring-line hover:bg-[#262634]',
  ghost: 'text-mist/70 hover:text-mist hover:bg-white/5',
  danger: 'text-loss ring-1 ring-inset ring-loss/30 hover:bg-loss/10',
};

const SIZE: Record<NonNullable<ButtonProps['size']>, string> = {
  sm: 'h-7 px-2.5 text-xs gap-1.5 rounded-lg',
  md: 'h-9 px-3.5 text-sm gap-2 rounded-xl',
  lg: 'h-11 px-5 text-sm gap-2 rounded-xl',
};

/**
 * Renders a button in the app's style.
 *
 * @returns A `button`, `type="button"` unless told otherwise.
 */
export function Button({ variant = 'secondary', size = 'md', className = '', type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition disabled:pointer-events-none disabled:opacity-45 ${VARIANT[variant]} ${SIZE[size]} ${className}`}
      {...rest}
    />
  );
}

/**
 * Renders a raised card with a hairline border.
 *
 * @returns A `div`.
 */
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-line bg-surface-1 ${className}`}>{children}</div>;
}

/**
 * Renders a section's heading: a small uppercase label, with an optional control on the right.
 *
 * @returns A `div` holding an `h3`.
 */
export function SectionTitle({ children, right, className = '' }: { children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <h3 className="text-[11px] font-semibold tracking-[0.14em] text-mist/45 uppercase">{children}</h3>
      {right}
    </div>
  );
}

/**
 * Renders what a list shows when it has nothing yet.
 *
 * @returns A centered block with an icon, a title, and a line of explanation.
 */
export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-full bg-surface-2 text-mist/50">{icon}</div>
      <p className="text-sm font-medium text-mist/80">{title}</p>
      {children ? <p className="max-w-xs text-xs leading-relaxed text-mist/45">{children}</p> : null}
    </div>
  );
}

/** Props of {@link Switch}. */
export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
}

/**
 * Renders an on/off switch.
 *
 * @returns A `button` with `role="switch"`.
 */
export function Switch({ checked, onChange, disabled, label }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-40 ${checked ? 'bg-gain/80' : 'bg-surface-3 ring-1 ring-inset ring-line'}`}
    >
      <span className={`inline-block size-3.5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[18px]' : 'translate-x-[3px]'}`} />
    </button>
  );
}

/**
 * Renders a count badge on a tab.
 *
 * @param pulse Breathe a few times, for news the user has not seen.
 * @returns A `span`, or nothing for zero.
 */
export function Badge({ count, pulse, tone = 'loss' }: { count: number; pulse?: boolean; tone?: 'loss' | 'amber' | 'violet' }) {
  if (count <= 0) return null;
  const bg = tone === 'loss' ? 'bg-sunset text-white' : tone === 'amber' ? 'bg-amber text-midnight' : 'bg-violet text-white';
  return (
    <span className={`inline-grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] leading-none font-semibold tabular ${bg} ${pulse ? 'awa-badge-pulse' : ''}`}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

/**
 * The present, refreshed on an interval, so relative times ("4m ago") stay true.
 *
 * @param every Milliseconds between refreshes.
 */
export function useNow(every = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/**
 * Whether the viewport is at least a width, following resizes.
 *
 * @param px The breakpoint in CSS pixels.
 */
export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}
