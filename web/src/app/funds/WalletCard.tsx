/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent's own account, as a card: its address on Base with a copy button and a link to the
 * block explorer, who keeps its keys, the two money actions, and every deposit and withdrawal with
 * its status and transaction.
 *
 * The wallet is read once through `ws.wallet()` where the snapshot has none yet, which opens it on
 * a deployment that has custody; one that has none says so instead of an address. The history
 * merges `deposits` and `withdrawals` from the snapshot, newest first, so it moves with the
 * `deposit.updated` and `withdrawal.updated` events like everything else.
 * @module
 */
import { formatUsd, type Deposit, type Withdrawal } from '@awa/core';
import { ArrowDownToLine, ArrowUpFromLine, ExternalLink, KeyRound, Wallet as WalletIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { addressUrl, CHAINS } from '../../lib/chain.ts';
import { DEPOSIT_STATUS, shortHash, timeAgo, WITHDRAWAL_STATUS } from '../../lib/format.ts';
import { useApp } from '../state.tsx';
import { messageOf } from '../Toasts.tsx';
import { Button, Card, Chip, CopyButton, EmptyState, SectionTitle, Spinner, useNow } from '../ui.tsx';
import { CoinIcon } from '../../shared/CoinIcon.tsx';

/** One line of the history: a deposit or a withdrawal. */
type Movement = { kind: 'in'; at: string; deposit: Deposit } | { kind: 'out'; at: string; withdrawal: Withdrawal };

/**
 * Renders one deposit or withdrawal.
 *
 * @returns A row: the coin, what moved, when, its status, and its transaction.
 */
function MovementRow({ m, now }: { m: Movement; now: number }) {
  const inbound = m.kind === 'in';
  const status = inbound ? DEPOSIT_STATUS[m.deposit.status] : WITHDRAWAL_STATUS[m.withdrawal.status];
  const moving = inbound ? ['confirming', 'converting'].includes(m.deposit.status) : ['pending', 'sending'].includes(m.withdrawal.status);
  const tx = inbound ? m.deposit.tx : m.withdrawal.tx;
  const cents = inbound ? (m.deposit.creditedCents ?? m.deposit.requestedCents) : m.withdrawal.amountCents;
  return (
    <li className="awa-arrive flex items-center gap-3 py-2.5">
      <span className="relative shrink-0">
        <CoinIcon asset={inbound ? m.deposit.asset : 'USDC'} className="size-8" />
        <span className={`absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full ring-2 ring-surface-1 ${inbound ? 'bg-dawn text-midnight' : 'bg-surface-3 text-mist'}`}>
          {inbound ? <ArrowDownToLine className="size-2.5" aria-hidden /> : <ArrowUpFromLine className="size-2.5" aria-hidden />}
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-mist/90">
          {inbound ? `Added with ${m.deposit.asset}` : `Withdrawn to ${shortHash(m.withdrawal.address)}`}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-mist/40">
          <span>{timeAgo(m.at, now)}</span>
          {tx ? (
            <>
              <span aria-hidden>·</span>
              <a href={tx.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-0.5 hover:text-mist" aria-label={`Transaction ${tx.hash} on the block explorer`}>
                {shortHash(tx.hash)}
                <ExternalLink className="size-2.5" aria-hidden />
              </a>
            </>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {cents !== undefined ? (
          <span className={`text-[13px] font-semibold tabular ${inbound && m.deposit.status === 'credited' ? 'text-gain' : 'text-mist/85'}`}>
            {inbound ? '+' : '−'}
            {formatUsd(cents)}
          </span>
        ) : null}
        <Chip tone={status.tone}>
          {moving ? <Spinner className="size-2.5" /> : null}
          {status.label}
        </Chip>
      </div>
    </li>
  );
}

/** Props of {@link WalletCard}. */
export interface WalletCardProps {
  /** Shows the deposits and withdrawals under the address. */
  history?: boolean;
  className?: string;
}

/**
 * Renders the agent's account.
 *
 * @returns A card.
 */
export function WalletCard({ history = true, className = '' }: WalletCardProps) {
  const { snapshot, ws, openFunds } = useApp();
  const now = useNow(30_000);
  const [error, setError] = useState<string | null>(null);
  const wallet = snapshot.wallet;
  const readWallet = ws.wallet;

  useEffect(() => {
    if (wallet) return;
    readWallet().catch((err: unknown) => setError(messageOf(err)));
  }, [wallet, readWallet]);

  const movements: Movement[] = [
    ...(snapshot.deposits ?? []).map((deposit): Movement => ({ kind: 'in', at: deposit.at, deposit })),
    ...(snapshot.withdrawals ?? []).map((withdrawal): Movement => ({ kind: 'out', at: withdrawal.at, withdrawal })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const chain = wallet ? CHAINS[wallet.chain] : null;

  return (
    <Card className={`p-5 ${className}`}>
      <SectionTitle right={chain ? <Chip tone={chain.test ? 'violet' : 'gain'}>{chain.test ? `${chain.name} · test network` : chain.name}</Chip> : null}>Your agent’s account</SectionTitle>
      {wallet && chain ? (
        <>
          <div className="mt-3 flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2 text-mist/70 ring-1 ring-inset ring-line">
              <WalletIcon className="size-4.5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[12.5px] leading-snug break-all text-mist">{wallet.address}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <CopyButton value={wallet.address} label="Copy your agent’s address" />
                <a href={addressUrl(wallet.chain, wallet.address)} target="_blank" rel="noreferrer noopener" className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-mist/60 ring-1 ring-inset ring-line hover:text-mist">
                  Block explorer
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              </div>
            </div>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[11.5px] leading-snug text-mist/45">
            <KeyRound className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              Its own account on {chain.name}, holding digital dollars (USDC). Keys held by {wallet.custody}. Anyone can check its balance on the explorer; only your agent, within your rules, can move it.
            </span>
          </p>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-mist/55">{error ? `Your agent’s account is not open yet. ${error}` : 'Opening your agent’s account…'}</p>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button variant="primary" onClick={() => openFunds('deposit')}>
          <ArrowDownToLine className="size-4" aria-hidden />
          Add funds
        </Button>
        <Button variant="secondary" onClick={() => openFunds('withdraw')}>
          <ArrowUpFromLine className="size-4" aria-hidden />
          Withdraw
        </Button>
      </div>
      {history ? (
        <div className="mt-5">
          <p className="text-[11px] font-medium text-mist/40">Deposits and withdrawals</p>
          {movements.length ? (
            <ul className="mt-1 divide-y divide-line/70">
              {movements.slice(0, 12).map((m) => (
                <MovementRow key={m.kind === 'in' ? m.deposit.id : m.withdrawal.id} m={m} now={now} />
              ))}
            </ul>
          ) : (
            <div className="mt-2">
              <EmptyState icon={<ArrowDownToLine className="size-4" />} title="Nothing in or out yet">
                Add Bitcoin, Ether, or digital dollars and it shows up here, from waiting to credited.
              </EmptyState>
            </div>
          )}
        </div>
      ) : null}
    </Card>
  );
}
