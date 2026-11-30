/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The app's root: toasts, sign-in where configured, the client, the workspace, the two pages, and
 * the money dialogs (Add funds and Withdraw), which any view opens through `openFunds`.
 *
 * {@link Shell} makes the client for this build (`createClient`: live with a control plane, the
 * in-browser demo without one), loads the workspace through `useWorkspace`, and only then renders
 * the pages, so every view below reads a loaded snapshot. Loading plays Horizon Rise; a failed
 * first load says what failed and offers to try again. The landing page's `/app/?plan=<id>` is
 * forwarded to billing with that plan preselected, and its `/app/?mode=signin` needs nothing of
 * its own: without a session the gate already shows sign-in, and with one (or in the demo, which
 * has no accounts) the app simply opens, so the parameter is dropped from the address.
 * @module
 */
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AwaLoader, AwaMark } from '../motion/index.ts';
import { createClient, type AwaClient } from '../lib/client.ts';
import { dropParams, navigate, useRoute } from '../lib/router.ts';
import { accessToken } from '../lib/supabase.ts';
import { useWorkspace } from '../lib/useWorkspace.ts';
import { AuthGate, DemoBanner } from './Auth.tsx';
import { Billing } from './billing/Billing.tsx';
import { Funds } from './funds/Funds.tsx';
import { AppContext, type Account, type AppValue, type FundsDialog, type PanelTab } from './state.tsx';
import { ToastProvider } from './Toasts.tsx';
import { TopBar } from './TopBar.tsx';
import { Button, useMinWidth } from './ui.tsx';
import { Workspace } from './Workspace.tsx';

/**
 * Renders a full-screen message for a workspace that could not load.
 *
 * @returns The mark, what failed, and a retry button.
 */
function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-surface-0 px-6 text-center">
      <div className="max-w-sm">
        <AwaMark className="mx-auto w-16 text-mist/40" />
        <h1 className="mt-6 text-lg font-semibold text-mist">Your agent is out of reach</h1>
        <p className="mt-2 text-sm leading-relaxed text-mist/50">{message}</p>
        <Button className="mt-6" variant="secondary" onClick={onRetry}>
          <RefreshCw className="size-4" aria-hidden />
          Try again
        </Button>
      </div>
    </main>
  );
}

/**
 * Renders the signed-in app: the client, the workspace, and the page the address names.
 *
 * @returns The loader, the error, or the app.
 */
function Shell({ account }: { account: Account | null }) {
  const [client, setClient] = useState<AwaClient | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);
  const ws = useWorkspace(client);
  const { route, params } = useRoute();
  const desktop = useMinWidth(1024);
  const [tab, setTab] = useState<PanelTab | 'chat'>(() => (window.matchMedia('(min-width: 1024px)').matches ? 'earnings' : 'chat'));
  const [funds, setFunds] = useState<FundsDialog | null>(null);

  useEffect(() => {
    let canceled = false;
    createClient(accessToken).then(
      (c) => {
        if (!canceled) setClient(c);
      },
      (err: unknown) => {
        if (!canceled) setClientError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      canceled = true;
    };
  }, []);

  const plan = params.get('plan');
  const mode = params.get('mode');
  useEffect(() => {
    if (route === 'workspace' && plan) navigate('billing', `plan=${encodeURIComponent(plan)}`, true);
    else if (mode) dropParams('mode');
  }, [route, plan, mode]);

  const openTab = useCallback(
    (t: PanelTab) => {
      setTab(t);
      if (route !== 'workspace') navigate('workspace');
    },
    [route],
  );

  const value = useMemo<AppValue | null>(
    () => (client && ws.snapshot ? { ws, snapshot: ws.snapshot, client, account, openTab, openFunds: setFunds } : null),
    [client, ws, account, openTab],
  );

  if (clientError) return <LoadError message={clientError} onRetry={() => window.location.reload()} />;
  if (ws.status === 'error' && ws.error) return <LoadError message={ws.error} onRetry={ws.retry} />;
  if (!value) {
    return (
      <main className="grid min-h-dvh place-items-center bg-surface-0 text-mist">
        <AwaLoader label={client?.mode === 'demo' ? 'Waking your demo agent' : 'Waking your agent'} />
      </main>
    );
  }

  return (
    <AppContext.Provider value={value}>
      <div className="flex h-dvh flex-col overflow-hidden bg-surface-0 text-mist">
        {value.client.mode === 'demo' ? <DemoBanner /> : null}
        {route === 'billing' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <TopBar />
            <Billing />
          </div>
        ) : (
          <Workspace desktop={desktop} tab={tab} onTab={setTab} />
        )}
      </div>
      <Funds open={funds} onClose={() => setFunds(null)} />
    </AppContext.Provider>
  );
}

/**
 * Renders the app.
 *
 * @returns Toasts around the sign-in gate around the shell.
 */
export function App() {
  return (
    <ToastProvider>
      <AuthGate>{(account) => <Shell account={account} />}</AuthGate>
    </ToastProvider>
  );
}
