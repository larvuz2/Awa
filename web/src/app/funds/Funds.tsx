/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The money dialogs' host: whichever of Add funds and Withdraw the shell has open, and the notices
 * for money that lands while neither is.
 *
 * A deposit can take minutes (Bitcoin confirms slowly) and the user is free to close the dialog
 * meanwhile, so the host follows `deposit.updated` and `withdrawal.updated` itself and says when
 * one is credited or sent, or failed, unless its dialog is on screen to say it there.
 * @module
 */
import { formatUsd } from '@awa/core';
import { useEffect, useRef } from 'react';
import type { FundsDialog } from '../state.tsx';
import { useApp } from '../state.tsx';
import { useToast } from '../Toasts.tsx';
import { AddFunds } from './AddFunds.tsx';
import { Withdraw } from './Withdraw.tsx';

/** Props of {@link Funds}. */
export interface FundsProps {
  open: FundsDialog | null;
  onClose: () => void;
}

/**
 * Renders the open money dialog, and toasts what lands while it is closed.
 *
 * @returns The dialog, or nothing.
 */
export function Funds({ open, onClose }: FundsProps) {
  const { ws } = useApp();
  const toast = useToast();
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  useEffect(
    () =>
      ws.onEvent((e) => {
        if (e.type === 'deposit.updated' && openRef.current !== 'deposit') {
          const d = e.deposit;
          if (d.status === 'credited') toast({ tone: 'success', title: `${formatUsd(d.creditedCents ?? 0)} added`, body: `Your ${d.asset} is in your agent’s account as digital dollars.` });
          else if (d.status === 'failed') toast({ tone: 'error', title: 'A deposit did not go through', body: `Reference ${d.ref}.` });
        } else if (e.type === 'withdrawal.updated' && openRef.current !== 'withdraw') {
          const w = e.withdrawal;
          if (w.status === 'sent') toast({ tone: 'success', title: `${formatUsd(w.amountCents)} sent`, body: 'The USDC is in your wallet.' });
          else if (w.status === 'failed') toast({ tone: 'error', title: 'A withdrawal did not go through', body: w.error ?? 'The amount is back in your agent’s cash.' });
        }
      }),
    [ws, toast],
  );

  if (open === 'deposit') return <AddFunds onClose={onClose} />;
  if (open === 'withdraw') return <Withdraw onClose={onClose} />;
  return null;
}
