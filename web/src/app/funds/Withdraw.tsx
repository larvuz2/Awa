/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Withdraw: money back to the user, as digital dollars (USDC) on Base to an address they name.
 *
 * The dialog asks for an amount and an address, then shows exactly what will be sent before
 * anything moves, then follows the withdrawal's `withdrawal.updated` events from queued to sending
 * to sent, with its transaction. The most it offers is the cash outside strategies (available
 * plus protected, as the engine holds it): money a strategy is using is released first, which is
 * the agent's work, so the dialog says how much is working and offers to ask the agent for it. The
 * address is checked for Base's shape (`isBaseAddress`), which catches the costly mistake, a
 * Bitcoin or Solana address pasted in, and may not be the agent's own. Paper money cannot be
 * withdrawn, and only one withdrawal is in flight at a time; the dialog shows that one instead.
 * The engine and the control plane check all of it again; this is only so the user hears it first.
 * @module
 */
import { CATALOG, formatUsd, parseUsd, type Withdrawal } from '@awa/core';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpFromLine, CircleCheck, ExternalLink, Info, MessageSquareText, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { AwaMark } from '../../motion/index.ts';
import { CHAINS, isBaseAddress } from '../../lib/chain.ts';
import { shortHash } from '../../lib/format.ts';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button, Dialog, Money, Spinner } from '../ui.tsx';
import { CoinIcon } from '../../shared/CoinIcon.tsx';
import { Steps } from './Steps.tsx';

/** A withdrawal status's place on the list of steps. */
const STEP_OF: Record<Withdrawal['status'], number> = { pending: 0, sending: 1, sent: 3, failed: 1 };

/** The steps a withdrawal walks. */
const STEPS = [
  { label: 'Queued', detail: 'Your agent’s account is preparing the transfer. The amount is set aside so nothing else spends it.' },
  { label: 'Sending on-chain', detail: 'The USDC is on its way. Base confirms it in a few seconds.' },
  { label: 'Sent' },
];

/** Props of {@link Withdraw}. */
export interface WithdrawProps {
  onClose: () => void;
}

/**
 * Renders the Withdraw dialog.
 *
 * @returns A dialog: the form, the confirmation, or the withdrawal in flight.
 */
export function Withdraw({ onClose }: WithdrawProps) {
  const { ws, snapshot, client, openFunds } = useApp();
  const toast = useToast();
  const t = snapshot.treasury;
  const [amount, setAmount] = useState('');
  const [address, setAddress] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startedId, setStartedId] = useState<string | null>(null);
  const chainId = snapshot.wallet?.chain ?? CATALOG.settlement.chain;
  const chain = CHAINS[chainId];
  const max = Math.max(0, t.availableCents + t.protectedCents);
  const inFlight = snapshot.withdrawals?.find((w) => (startedId ? w.id === startedId : w.status === 'pending' || w.status === 'sending'));

  if (inFlight) return <Sending withdrawal={inFlight} onClose={onClose} />;

  if (t.mode === 'paper') {
    return (
      <Dialog
        title="Withdraw"
        icon={<span className="grid size-10 place-items-center rounded-xl bg-surface-3 text-mist/70 ring-1 ring-inset ring-line"><ArrowUpFromLine className="size-5" aria-hidden /></span>}
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button variant="primary" onClick={() => openFunds('deposit')}>
              <ArrowDownToLine className="size-4" aria-hidden />
              Add funds
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-mist/65">
          Your agent is working with paper money, which is simulated, so there is nothing to withdraw yet. Add funds to go live; real money can be withdrawn to your own address any time, as digital dollars (USDC) on {chain.name}.
        </p>
      </Dialog>
    );
  }

  const cents = amount ? parseUsd(amount) : null;
  const trimmed = address.trim();
  const own = snapshot.wallet !== undefined && trimmed.toLowerCase() === snapshot.wallet.address.toLowerCase();
  const addressOk = isBaseAddress(trimmed) && !own;
  const amountOk = cents !== null && cents > 0 && cents <= max;
  const amountHint = amount && cents === null ? 'Enter dollars, such as 250 or 1,000.' : cents !== null && cents > max ? `At most ${formatUsd(max)} is cash right now.` : null;
  const addressHint = !trimmed ? null : own ? 'That is your agent’s own address. Enter yours.' : !isBaseAddress(trimmed) ? `That is not a ${chain.name} address: it starts with 0x and has 42 characters.` : null;

  const ask = async () => {
    try {
      await ws.sendMessage(`Please release ${formatUsd(t.deployedCents)} from your strategies back to cash, so I can withdraw it.`);
      toast({ tone: 'info', title: 'Asked your agent', body: 'It releases what it can within your rules and tells you in the chat. The cash then shows up here.' });
      onClose();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not ask your agent', body: messageOf(err) });
    }
  };

  const send = async () => {
    if (!amountOk || !addressOk || cents === null) return;
    setBusy(true);
    setError(null);
    try {
      const w = await ws.createWithdrawal({ amountCents: cents, address: trimmed, chain: chainId });
      setStartedId(w.id);
    } catch (err) {
      setError(messageOf(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  if (confirming && cents !== null) {
    return (
      <Dialog
        title="Confirm the withdrawal"
        subtitle="Check the address: a transfer on-chain cannot be reversed."
        icon={<CoinIcon asset="USDC" className="size-10" />}
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
              <ArrowLeft className="size-4" aria-hidden />
              Back
            </Button>
            <Button variant="primary" onClick={() => void send()} disabled={busy}>
              {busy ? <Spinner className="size-4" /> : <ArrowUpFromLine className="size-4" aria-hidden />}
              {busy ? 'Sending…' : `Send ${formatUsd(cents)}`}
            </Button>
          </>
        }
      >
        <dl className="divide-y divide-line/70 rounded-xl border border-line bg-surface-2">
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-3">
            <dt className="text-[12px] text-mist/50">You receive</dt>
            <dd className="text-right">
              <span className="text-lg font-semibold text-mist tabular">{(cents / 100).toFixed(2)} USDC</span>
              <span className="block text-[11px] text-mist/45">{formatUsd(cents)} in digital dollars</span>
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-3">
            <dt className="shrink-0 text-[12px] text-mist/50">To</dt>
            <dd className="min-w-0 text-right font-mono text-[12.5px] break-all text-mist">{trimmed}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-3">
            <dt className="text-[12px] text-mist/50">Network</dt>
            <dd className="text-[13px] text-mist">USDC on {chain.name}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 px-3.5 py-3">
            <dt className="text-[12px] text-mist/50">Left with your agent</dt>
            <dd className="text-[13px] text-mist/80">
              <Money cents={t.totalCents - cents} tone="none" />
            </dd>
          </div>
        </dl>
        <p className="mt-3 flex items-start gap-2 text-[12px] leading-snug text-mist/50">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-amber" aria-hidden />
          Make sure the address can receive USDC on {chain.name}. An exchange account usually can; check that it lists Base.
          {client.mode === 'demo' ? ' In the demo nothing is sent.' : ''}
        </p>
        {error ? (
          <p className="mt-3 text-[12.5px] text-loss" role="alert">
            {error}
          </p>
        ) : null}
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Withdraw"
      subtitle={<>Sent as digital dollars (USDC) on {chain.name} to an address you choose.</>}
      icon={<span className="grid size-10 place-items-center rounded-xl bg-surface-3 text-mist/80 ring-1 ring-inset ring-line"><ArrowUpFromLine className="size-5" aria-hidden /></span>}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => setConfirming(true)} disabled={!amountOk || !addressOk}>
            Review
            <ArrowRight className="size-4" aria-hidden />
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-surface-2 px-3 py-2.5">
          <p className="text-[11px] text-mist/45">Ready to withdraw</p>
          <p className="mt-1 text-[17px] font-semibold text-mist">
            <Money cents={max} tone="none" />
          </p>
        </div>
        <div className="rounded-xl bg-surface-2 px-3 py-2.5">
          <p className="text-[11px] text-mist/45">Working in strategies</p>
          <p className="mt-1 text-[17px] font-semibold text-mist/70">
            <Money cents={t.deployedCents} tone="none" />
          </p>
        </div>
      </div>
      {t.deployedCents > 0 ? (
        <div className="mt-2 flex items-start gap-2 rounded-xl border border-line px-3 py-2.5 text-[12px] leading-snug text-mist/55">
          <Info className="mt-px size-3.5 shrink-0 text-mist/40" aria-hidden />
          <span className="min-w-0 flex-1">
            Money in strategies is released to cash first. Ask your agent and it unwinds what it can within your rules.{' '}
            <button type="button" onClick={() => void ask()} className="inline-flex items-center gap-1 font-medium text-mist/80 underline underline-offset-2 hover:text-mist">
              <MessageSquareText className="size-3" aria-hidden />
              Ask my agent
            </button>
          </span>
        </div>
      ) : null}

      <label className="mt-5 block">
        <span className="text-[12px] font-medium text-mist/60">Amount</span>
        <span className={`mt-2 flex h-11 items-center rounded-xl border bg-surface-2 px-3 ${amountHint ? 'border-loss/60' : 'border-line focus-within:border-amber/50'}`}>
          <span className="text-[14px] text-mist/40">$</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            aria-invalid={amountHint !== null}
            className="ml-1 min-w-0 flex-1 bg-transparent text-[14px] text-mist tabular outline-none placeholder:text-mist/25 focus-visible:outline-none"
          />
          <button type="button" onClick={() => setAmount((max / 100).toFixed(2))} className="rounded-md bg-surface-3 px-2 py-1 text-[11px] font-semibold text-mist/70 ring-1 ring-inset ring-line hover:text-mist" disabled={max <= 0}>
            Max
          </button>
        </span>
        {amountHint ? <span className="mt-1.5 block text-[11px] text-loss">{amountHint}</span> : null}
      </label>

      <label className="mt-4 block">
        <span className="text-[12px] font-medium text-mist/60">Your address on {chain.name}</span>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="0x…"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={addressHint !== null}
          className={`mt-2 h-11 w-full rounded-xl border bg-surface-2 px-3 font-mono text-[13px] text-mist outline-none placeholder:text-mist/25 ${addressHint ? 'border-loss/60' : addressOk ? 'border-gain/45' : 'border-line focus:border-amber/50'}`}
        />
        <span className={`mt-1.5 block text-[11px] ${addressHint ? 'text-loss' : 'text-mist/40'}`}>{addressHint ?? 'A wallet or an exchange account that receives USDC on Base.'}</span>
      </label>

      <p className="mt-4 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2.5 text-[12px] text-mist/60">
        <CoinIcon asset="USDC" className="size-5" />
        <span>
          Network: <span className="font-medium text-mist/85">USDC on {chain.name}</span>
          {chain.test ? ' (test network)' : ''}
        </span>
      </p>
    </Dialog>
  );
}

/**
 * Renders a withdrawal in flight, or the one just sent.
 *
 * @returns A dialog of its steps and, once sent, its transaction.
 */
function Sending({ withdrawal: w, onClose }: { withdrawal: Withdrawal; onClose: () => void }) {
  const sent = w.status === 'sent';
  const failed = w.status === 'failed';
  const chain = CHAINS[w.chain];
  return (
    <Dialog
      title={sent ? 'Withdrawal sent' : failed ? 'Withdrawal did not go through' : 'Withdrawal on its way'}
      subtitle={`${formatUsd(w.amountCents)} as USDC on ${chain.name} to ${shortHash(w.address, 6)}`}
      icon={<CoinIcon asset="USDC" className="size-10" />}
      onClose={onClose}
      footer={
        <Button variant={sent ? 'primary' : 'secondary'} onClick={onClose}>
          {sent || failed ? 'Done' : 'Close'}
        </Button>
      }
    >
      <div className="flex items-start gap-4">
        <div className="hidden w-16 shrink-0 pt-0.5 sm:block">
          {sent ? (
            <span className="awa-pop grid size-14 place-items-center rounded-2xl bg-gain/12 text-gain ring-1 ring-inset ring-gain/30">
              <CircleCheck className="size-7" aria-label="Sent" />
            </span>
          ) : (
            <AwaMark motion={failed ? 'idle' : 'pulse'} className="w-14 text-mist" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <Steps steps={STEPS} current={STEP_OF[w.status]} failed={failed} />
          {failed ? <p className="mt-3 text-[12.5px] text-mist/60">{w.error ?? 'Custody could not send it.'} The amount is back in your agent’s cash; nothing left the account.</p> : null}
          {w.tx ? (
            <a href={w.tx.url} target="_blank" rel="noreferrer noopener" className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-surface-3 px-2.5 py-1.5 text-[12px] font-medium text-mist ring-1 ring-inset ring-line hover:bg-[#262634]">
              Transaction {shortHash(w.tx.hash, 6)}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
