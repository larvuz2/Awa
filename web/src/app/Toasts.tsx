/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Toasts: short notices that something happened (a deposit applied, a decision approved, an
 * action that failed), stacked in a corner and gone after a few seconds.
 *
 * A provider holds the stack; {@link useToast} gives any view a function to add one. The region is
 * `aria-live="polite"`, so a screen reader announces each notice without interrupting.
 * @module
 */
import { CircleCheck, Info, TriangleExclamationPoint, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

/** One notice. */
export interface ToastInput {
  tone?: 'success' | 'error' | 'info';
  title: string;
  body?: string;
  /** Milliseconds on screen; errors stay a little longer by default. */
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

const ToastContext = createContext<(toast: ToastInput) => void>(() => {});

/**
 * Adds a toast.
 *
 * @returns A function that shows one notice.
 */
export function useToast(): (toast: ToastInput) => void {
  return useContext(ToastContext);
}

/**
 * Says what went wrong in an action, for a toast.
 *
 * @returns The error's message, or a generic line.
 */
export function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';
}

const ICON = {
  success: <CircleCheck className="size-4 text-gain" aria-hidden />,
  error: <TriangleExclamationPoint className="size-4 text-loss" aria-hidden />,
  info: <Info className="size-4 text-amber" aria-hidden />,
};

/**
 * Holds the toasts and renders them above everything, bottom right on a desktop and above the tab
 * bar on a phone.
 *
 * @returns The children, followed by the toast region.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);

  const push = useCallback(
    (toast: ToastInput) => {
      const id = next.current++;
      setItems((list) => [...list.slice(-3), { ...toast, id }]);
      setTimeout(() => dismiss(id), toast.duration ?? (toast.tone === 'error' ? 6500 : 4200));
    },
    [dismiss],
  );

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] z-[70] flex flex-col items-center gap-2 px-4 lg:inset-x-auto lg:right-5 lg:bottom-5 lg:items-end"
      >
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className="awa-pop pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line bg-surface-2/95 px-3.5 py-3 shadow-[0_18px_50px_-12px_rgb(0_0_0/0.7)] backdrop-blur"
          >
            <span className="mt-0.5">{ICON[t.tone ?? 'info']}</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-mist">{t.title}</p>
              {t.body ? <p className="mt-0.5 text-xs leading-relaxed text-mist/55">{t.body}</p> : null}
            </div>
            <button type="button" onClick={() => dismiss(t.id)} className="-m-1 rounded-md p-1 text-mist/40 hover:text-mist" aria-label="Dismiss">
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
