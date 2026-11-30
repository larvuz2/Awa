/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * What every view of a loaded app reads: the workspace (snapshot, actions, events), the client,
 * the signed-in account, and the shell's own navigation: between panel tabs, and into the two
 * money dialogs, adding funds and withdrawing, which any view may open.
 *
 * One context carries it, provided once the snapshot is loaded, so a view never has to handle a
 * missing workspace; {@link useApp} throws outside it, which is a wiring mistake rather than a
 * state to draw.
 * @module
 */
import type { WorkspaceSnapshot } from '@awa/core';
import { createContext, useContext } from 'react';
import type { AwaClient } from '../lib/client.ts';
import type { WorkspaceValue } from '../lib/useWorkspace.ts';

/** A tab of the right panel (and of the phone's tab bar, which adds the chat). */
export type PanelTab = 'earnings' | 'decisions' | 'agents' | 'library' | 'settings';

/** A money dialog the shell can open. */
export type FundsDialog = 'deposit' | 'withdraw';

/** The signed-in account, when the build signs users in. */
export interface Account {
  email: string;
  signOut: () => void;
}

/** What {@link useApp} returns. */
export interface AppValue {
  ws: WorkspaceValue;
  snapshot: WorkspaceSnapshot;
  client: AwaClient;
  account: Account | null;
  /** Shows a panel tab (on a phone, switches to it). */
  openTab: (tab: PanelTab) => void;
  /** Opens Add funds or Withdraw over whatever is on screen. */
  openFunds: (dialog: FundsDialog) => void;
}

export const AppContext = createContext<AppValue | null>(null);

/**
 * The loaded app.
 *
 * @throws Outside the app's provider.
 */
export function useApp(): AppValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp is used outside the app.');
  return value;
}
