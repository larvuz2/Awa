/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Sign-in, when the build names a Supabase project, and the demo's banner when it does not.
 *
 * {@link AuthGate} follows the Supabase session: while it is being read it shows the loader, with
 * no session it shows {@link SignIn}, and with one it renders the app with the account. A build
 * without Supabase has no accounts at all, so the gate renders the app straight away with none.
 * Sign-in is a magic link by email or Google, each returning to `/app/`.
 * @module
 */
import type { Session } from '@supabase/supabase-js';
import { ArrowRight, Mail, X } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AwaLoader, AwaMark } from '../motion/index.ts';
import { authConfigured, onSession, sendMagicLink, signInWithGoogle, signOut } from '../lib/supabase.ts';
import type { Account } from './state.tsx';
import { messageOf } from './Toasts.tsx';

/** The Google "G", in its colors, since the brand mark is not an icon set's to draw. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3a7.2 7.2 0 0 1-10.7-3.8h-4v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1Z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1A7.2 7.2 0 0 1 12 4.8Z" />
    </svg>
  );
}

/**
 * Renders the sign-in screen in the brand: the mark at dawn, email for a magic link, and Google.
 *
 * @returns A full-screen form.
 */
export function SignIn() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter the email address you want to sign in with.');
      return;
    }
    setError(null);
    setState('sending');
    try {
      await sendMagicLink(email.trim());
      setState('sent');
    } catch (err) {
      setError(messageOf(err));
      setState('idle');
    }
  };

  const google = async () => {
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-surface-0 px-4">
      <div className="awa-sunrise pointer-events-none absolute -bottom-[40vh] left-1/2 size-[90vh] -translate-x-1/2 rounded-full bg-gradient-to-t from-amber/25 via-sunset/15 to-violet/10 blur-3xl" aria-hidden />
      <div className="relative w-full max-w-sm">
        <div className="flex flex-col items-center text-center">
          <AwaMark motion="horizon" className="w-20 text-mist" />
          <h1 className="mt-6 text-2xl font-semibold tracking-tight text-mist">Sign in to AWA</h1>
          <p className="mt-2 text-sm text-mist/50">Your agent has been working. See what it earned.</p>
        </div>
        <div className="mt-8 rounded-2xl border border-line bg-surface-1/90 p-5 backdrop-blur">
          {state === 'sent' ? (
            <div className="py-4 text-center" role="status">
              <div className="mx-auto grid size-11 place-items-center rounded-full bg-gain/12 text-gain">
                <Mail className="size-5" aria-hidden />
              </div>
              <p className="mt-4 text-sm font-medium text-mist">Check your inbox</p>
              <p className="mt-1 text-[13px] text-mist/50">We sent a sign-in link to {email.trim()}. It opens your agent.</p>
              <button type="button" onClick={() => setState('idle')} className="mt-4 text-[12px] text-mist/45 underline-offset-2 hover:text-mist hover:underline">
                Use another email
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void google()}
                className="flex h-11 w-full items-center justify-center gap-2.5 rounded-xl bg-mist text-sm font-medium text-midnight transition hover:bg-white"
              >
                <GoogleMark />
                Continue with Google
              </button>
              <div className="my-4 flex items-center gap-3 text-[11px] text-mist/30">
                <span className="h-px flex-1 bg-line" />
                or
                <span className="h-px flex-1 bg-line" />
              </div>
              <form onSubmit={(e) => void submit(e)} noValidate>
                <label htmlFor="awa-email" className="text-[12px] text-mist/55">
                  Email
                </label>
                <input
                  id="awa-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1.5 h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-sm text-mist outline-none placeholder:text-mist/25 focus:border-amber/50"
                />
                <button
                  type="submit"
                  disabled={state === 'sending'}
                  className="awa-gradient mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium text-white transition hover:brightness-110 disabled:opacity-60"
                >
                  {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
                  <ArrowRight className="size-4" aria-hidden />
                </button>
              </form>
            </>
          )}
          {error ? (
            <p className="mt-3 text-center text-[12px] text-loss" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <p className="mt-6 text-center text-[11px] leading-relaxed text-mist/30">New accounts start with paper money. Nothing real moves until you add funds, and big moves wait for you.</p>
      </div>
    </main>
  );
}

/**
 * Gates the app behind sign-in where sign-in is configured.
 *
 * @param children Renders the app with the signed-in account, or `null` on a build without accounts.
 * @returns The loader, the sign-in screen, or the app.
 */
export function AuthGate({ children }: { children: (account: Account | null) => ReactNode }) {
  const configured = authConfigured();
  const [session, setSession] = useState<Session | null | undefined>(configured ? undefined : null);

  useEffect(() => {
    if (!configured) return;
    let stop: (() => void) | null = null;
    let canceled = false;
    void onSession((s) => setSession(s)).then((unsubscribe) => {
      if (canceled) unsubscribe();
      else stop = unsubscribe;
    });
    return () => {
      canceled = true;
      stop?.();
    };
  }, [configured]);

  if (!configured) return <>{children(null)}</>;
  if (session === undefined) {
    return (
      <div className="grid min-h-dvh place-items-center bg-surface-0 text-mist">
        <AwaLoader label="Signing you in" />
      </div>
    );
  }
  if (!session) return <SignIn />;
  return <>{children({ email: session.user.email ?? '', signOut: () => void signOut() })}</>;
}

/**
 * Renders the demo's slim banner, which the visitor can dismiss for this browser.
 *
 * @returns A strip above the top bar, or nothing once dismissed.
 */
export function DemoBanner() {
  const [hidden, setHidden] = useState(() => {
    try {
      return window.localStorage.getItem('awa.demoBanner') === 'hidden';
    } catch {
      return false;
    }
  });
  if (hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      window.localStorage.setItem('awa.demoBanner', 'hidden');
    } catch {
      /* Storage unavailable: the banner returns on the next visit, which is harmless. */
    }
  };
  return (
    <div className="relative flex h-8 shrink-0 items-center justify-center gap-2 border-b border-line bg-gradient-to-r from-violet/15 via-sunset/10 to-amber/15 px-10 text-[12px] text-mist/70">
      <span className="size-1.5 shrink-0 rounded-full bg-amber" aria-hidden />
      <p className="truncate">
        <span className="font-medium text-mist">Demo mode</span> · simulated money · scripted agent
        <span className="hidden sm:inline"> — connect a backend to run your own</span>
      </p>
      <button type="button" onClick={dismiss} className="absolute right-2 rounded-md p-1 text-mist/45 hover:text-mist" aria-label="Dismiss the demo banner">
        <X className="size-3.5" />
      </button>
    </div>
  );
}
