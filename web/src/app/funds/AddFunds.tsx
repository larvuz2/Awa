/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Add funds: the app's hero action, a dialog that turns a coin into digital dollars in the agent's
 * own account.
 *
 * It has three moments. First the user picks a coin and an amount (presets, or their own, no less
 * than the catalog's `settlement.minimumDepositCents`). Then the dialog asks the client for a
 * deposit and shows how to pay it. USDC and ETH on Base go straight to the wallet's address
 * (`direct`): the address, its QR code, a copy button, and the one warning that matters, to send
 * on Base only. Every other coin, or USDC and ETH from another network, is paid through the deposit
 * provider's invoice (`invoice`): its own address and exact amount, a countdown to its expiry, and
 * its hosted payment page. Last, a live list of steps follows the deposit's `deposit.updated`
 * events from waiting to confirming, converting, and credited, with Horizon Rise playing while it
 * waits and the growth arrow when the money lands; a first deposit into paper money says the agent
 * just went live.
 *
 * The wallet is read through `ws.wallet()`, which opens it on first use and says which coins the
 * deployment takes. The words stay plain for someone who has never held crypto: "digital dollars
 * (USDC)", one network name, one warning.
 * @module
 */
import { CATALOG, formatUsd, parseUsd, type Deposit, type DepositAsset, type WalletResponse } from '@awa/core';
import { ArrowDownToLine, ArrowRight, ExternalLink, Info, RefreshCw, Timer, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AwaMark, KineticMark } from '../../motion/index.ts';
import { addressUrl, CHAINS } from '../../lib/chain.ts';
import { useApp } from '../state.tsx';
import { messageOf } from '../Toasts.tsx';
import { Button, CopyButton, Dialog, Money, Spinner, useNow } from '../ui.tsx';
import { CoinIcon, coinOf } from '../../shared/CoinIcon.tsx';
import { QrCode } from './QrCode.tsx';
import { Steps, type Step } from './Steps.tsx';

/** The amounts offered, in cents. */
const PRESETS = [5_000, 10_000, 50_000, 100_000];

/** The smallest deposit the deployment settles. */
const MINIMUM = CATALOG.settlement.minimumDepositCents;

/** A deposit status's place on the list of steps. */
const STEP_OF: Record<Deposit['status'], number> = {
  awaiting_payment: 0,
  confirming: 1,
  converting: 2,
  credited: 4,
  expired: 0,
  failed: 0,
};

/** Dollars without `.00`, for the preset buttons. */
function whole(cents: number): string {
  return formatUsd(cents).replace(/\.00$/, '');
}

/**
 * The time left on an invoice, as a countdown.
 *
 * @returns For example `29:41`, or `null` once it has run out.
 */
function countdown(expiresAt: string, now: number): string | null {
  const left = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (left <= 0) return null;
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * The steps a deposit walks, worded for its coin and how it is paid.
 *
 * @returns Four steps, the last one the credit.
 */
function stepsFor(d: Deposit): Step[] {
  const usdc = d.asset === 'USDC';
  return [
    {
      label: 'Waiting for payment',
      detail: d.method === 'direct' ? 'Send from any wallet or exchange that supports Base. It shows up here on its own.' : 'Pay the exact amount before the timer runs out. It shows up here on its own.',
    },
    {
      label: 'Confirming on-chain',
      detail: d.asset === 'BTC' ? 'Your payment is seen. Bitcoin confirms in about 10 to 30 minutes.' : 'Your payment is seen. The network confirms it, usually in under a minute.',
    },
    {
      label: 'Converting to digital dollars',
      detail: usdc ? 'Already digital dollars: settling into your agent’s account.' : `Swapping your ${d.asset} for USDC, one to the dollar, at the market rate.`,
    },
    { label: 'Credited' },
  ];
}

/**
 * Renders one line of payment detail: a label over a value with a copy button.
 *
 * @returns A block.
 */
function PayLine({ label, value, copy, mono = true, children }: { label: string; value: string; copy: string; mono?: boolean; children?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-mist/45">{label}</p>
      <div className="mt-1 flex items-start gap-2">
        <p className={`min-w-0 flex-1 text-[13px] leading-snug break-all text-mist ${mono ? 'font-mono' : 'font-semibold'}`}>{value}</p>
        <CopyButton value={value} label={copy} />
      </div>
      {children}
    </div>
  );
}

/** Props of {@link AddFunds}. */
export interface AddFundsProps {
  onClose: () => void;
}

/**
 * Renders the Add funds dialog.
 *
 * @returns A dialog: choose a coin and an amount, pay, and watch it land.
 */
export function AddFunds({ onClose }: AddFundsProps) {
  const { ws, snapshot, client, openTab } = useApp();
  const now = useNow(1000);
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [asset, setAsset] = useState<DepositAsset>('USDC');
  const [viaInvoice, setViaInvoice] = useState(false);
  const [amount, setAmount] = useState(10_000);
  const [custom, setCustom] = useState('');
  const [depositId, setDepositId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedPaper = useRef(snapshot.treasury.mode === 'paper');
  const furthest = useRef(0);

  const readWallet = ws.wallet;
  const loadWallet = useCallback(() => {
    setWalletError(null);
    readWallet().then(setWallet, (err: unknown) => setWalletError(messageOf(err)));
  }, [readWallet]);
  useEffect(loadWallet, [loadWallet]);

  const coins = CATALOG.depositAssets.filter((a) => !wallet || wallet.assets.includes(a.id));
  const directOk = CATALOG.depositAssets.find((a) => a.id === asset)?.direct === true;
  const method: Deposit['method'] = directOk && !viaInvoice ? 'direct' : 'invoice';
  const customCents = custom ? parseUsd(custom) : null;
  const cents = custom ? customCents : amount;
  const tooSmall = cents !== null && cents < MINIMUM;
  const deposit = depositId ? snapshot.deposits?.find((d) => d.id === depositId) : undefined;
  const chain = wallet ? CHAINS[wallet.wallet.chain] : CHAINS[CATALOG.settlement.chain];
  const demo = client.mode === 'demo';

  const start = async () => {
    if (!cents || tooSmall) return;
    setBusy(true);
    setError(null);
    try {
      const d = await ws.createDeposit({ asset, method, amountCents: cents });
      furthest.current = 0;
      setDepositId(d.id);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (deposit) {
    return <Paying deposit={deposit} wallet={wallet} now={now} demo={demo} wentLive={startedPaper.current && snapshot.treasury.mode === 'live'} furthest={furthest} onClose={onClose} onLog={() => {
      onClose();
      openTab('earnings');
    }} />;
  }

  const unavailable = wallet !== null && !wallet.depositsEnabled;
  return (
    <Dialog
      title="Add funds"
      subtitle={<>Send crypto. It becomes digital dollars (USDC) in your agent’s own account on {chain.name}, ready to work.</>}
      icon={<span className="awa-gradient grid size-10 place-items-center rounded-xl text-white"><ArrowDownToLine className="size-5" aria-hidden /></span>}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void start()} disabled={busy || !wallet || unavailable || !cents || tooSmall}>
            {busy ? <Spinner className="size-4" /> : null}
            {busy ? 'One moment…' : method === 'direct' ? 'Show the address' : 'Create payment'}
            {!busy ? <ArrowRight className="size-4" aria-hidden /> : null}
          </Button>
        </>
      }
    >
      {walletError ? (
        <div className="rounded-xl border border-loss/30 bg-loss/[0.06] px-3.5 py-3 text-[13px] text-mist/75" role="alert">
          <p>Your agent’s account could not be reached. {walletError}</p>
          <Button size="sm" variant="secondary" className="mt-2.5" onClick={loadWallet}>
            <RefreshCw className="size-3.5" aria-hidden />
            Try again
          </Button>
        </div>
      ) : unavailable ? (
        <p className="rounded-xl border border-line bg-surface-2 px-3.5 py-3 text-[13px] text-mist/65">Deposits are not set up on this deployment yet. Your agent keeps working with paper money in the meantime.</p>
      ) : null}

      <fieldset>
        <legend className="text-[12px] font-medium text-mist/60">Pay with</legend>
        <div className="mt-2 grid grid-cols-5 gap-1.5 sm:gap-2" role="radiogroup" aria-label="Coin">
          {coins.map((c) => {
            const on = c.id === asset;
            return (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setAsset(c.id);
                  setViaInvoice(false);
                }}
                className={`flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-1 py-2.5 ring-1 ring-inset transition ${on ? 'bg-amber/[0.08] ring-amber/55' : 'bg-surface-2 ring-line hover:ring-[#3a3a4d]'}`}
              >
                <CoinIcon asset={c.id} className="size-8" />
                <span className={`text-[12px] font-semibold ${on ? 'text-mist' : 'text-mist/75'}`}>{c.id}</span>
                <span className="hidden max-w-full truncate px-0.5 text-[10px] text-mist/40 sm:block">{coinOf(c.id).plain}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-2.5 flex items-start gap-1.5 text-[12px] leading-snug text-mist/50">
          <Info className="mt-px size-3.5 shrink-0 text-mist/35" aria-hidden />
          {method === 'direct' ? (
            <span>
              {asset === 'USDC' ? 'USDC is a digital dollar: one USDC is one US dollar.' : 'Ether is converted to digital dollars (USDC) when it arrives.'} Send it on {chain.name} straight to your agent’s address.{' '}
              <button type="button" onClick={() => setViaInvoice(true)} className="font-medium text-mist/70 underline underline-offset-2 hover:text-mist">
                Sending from another network?
              </button>
            </span>
          ) : (
            <span>
              Pay {coinOf(asset).plain} ({asset}) on {directOk ? 'any network the payment page offers' : `the ${coinOf(asset).network} network`}. It is converted to digital dollars (USDC) as soon as it arrives.
              {directOk ? (
                <>
                  {' '}
                  <button type="button" onClick={() => setViaInvoice(false)} className="font-medium text-mist/70 underline underline-offset-2 hover:text-mist">
                    Send on {chain.name} instead
                  </button>
                </>
              ) : null}
            </span>
          )}
        </p>
      </fieldset>

      <fieldset className="mt-5">
        <legend className="text-[12px] font-medium text-mist/60">{method === 'direct' ? 'How much are you adding?' : 'Amount'}</legend>
        <div className="mt-2 grid grid-cols-4 gap-2" role="radiogroup" aria-label="Amount">
          {PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={!custom && amount === c}
              onClick={() => {
                setAmount(c);
                setCustom('');
              }}
              className={`h-10 rounded-xl text-[13px] font-semibold tabular ring-1 ring-inset transition ${!custom && amount === c ? 'bg-amber/12 text-amber ring-amber/50' : 'bg-surface-2 text-mist/75 ring-line hover:ring-[#3a3a4d]'}`}
            >
              {whole(c)}
            </button>
          ))}
        </div>
        <label className={`mt-2 flex h-10 items-center rounded-xl border bg-surface-2 px-3 ${(custom && customCents === null) || tooSmall ? 'border-loss/60' : custom ? 'border-amber/50' : 'border-line'}`}>
          <span className="text-[13px] text-mist/40">$</span>
          <input
            inputMode="decimal"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="Another amount"
            aria-label="Another amount, in dollars"
            aria-invalid={(custom !== '' && customCents === null) || tooSmall}
            className="ml-1 min-w-0 flex-1 bg-transparent text-[13px] text-mist tabular outline-none placeholder:text-mist/30 focus-visible:outline-none"
          />
        </label>
        <p className={`mt-1.5 text-[11px] ${tooSmall || (custom && customCents === null) ? 'text-loss' : 'text-mist/40'}`}>
          {custom && customCents === null ? 'Enter dollars, such as 250 or 1,000.' : `At least ${whole(MINIMUM)}.`}
          {method === 'direct' && !tooSmall ? ' Whatever you send is credited, to the cent.' : ''}
        </p>
      </fieldset>

      {snapshot.treasury.mode === 'paper' ? (
        <p className="mt-5 rounded-xl border border-violet/30 bg-violet/[0.07] px-3.5 py-3 text-[12.5px] leading-relaxed text-mist/70">
          <span className="font-medium text-mist">Your first deposit takes your agent live.</span> The paper money is retired (its history stays in the money log), and from then on every number is real.
          {demo ? ' In the demo it is all simulated: nothing real moves.' : ''}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 text-[12.5px] text-loss" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

/** Props of {@link Paying}. */
interface PayingProps {
  deposit: Deposit;
  wallet: WalletResponse | null;
  now: number;
  demo: boolean;
  wentLive: boolean;
  /** The furthest step reached, so a failure is marked where it happened. */
  furthest: { current: number };
  onClose: () => void;
  onLog: () => void;
}

/**
 * Renders a deposit in flight: how to pay it while it waits, then its steps, then the credit.
 *
 * @returns The dialog's second and third moments.
 */
function Paying({ deposit: d, wallet, now, demo, wentLive, furthest, onClose, onLog }: PayingProps) {
  const step = STEP_OF[d.status];
  if (d.status !== 'expired' && d.status !== 'failed') furthest.current = Math.max(furthest.current, step);
  const credited = d.status === 'credited';
  const stopped = d.status === 'expired' || d.status === 'failed';
  const waiting = d.status === 'awaiting_payment';
  const left = d.expiresAt ? countdown(d.expiresAt, now) : null;
  const direct = d.method === 'direct';
  const address = d.payAddress ?? wallet?.wallet.address ?? '';
  const chainId = wallet?.wallet.chain ?? CATALOG.settlement.chain;
  const chain = CHAINS[chainId];

  if (credited) {
    return (
      <Dialog
        title="Funds added"
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={onLog}>
              See the money log
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <div className="flex flex-col items-center py-3 text-center">
          <KineticMark shape="arrow" mode="once" period={2600} className="w-28 text-gain" title="Funds credited" />
          <p className="mt-5 text-[13px] text-mist/55">Credited to your agent</p>
          <p className="awa-flash-gain mt-1 text-4xl font-semibold tracking-tight text-mist">
            <Money cents={d.creditedCents ?? 0} tone="none" proportional />
          </p>
          <p className="mt-1.5 text-[12px] text-mist/45">
            as digital dollars (USDC){d.asset !== 'USDC' && d.requestedCents ? `, from ${formatUsd(d.requestedCents)} of ${d.asset}` : ''}
          </p>
          {wentLive ? (
            <p className="mt-5 max-w-sm rounded-xl border border-gain/30 bg-gain/[0.07] px-3.5 py-3 text-[13px] leading-relaxed text-mist/80">
              <span className="font-semibold text-gain">Your agent is live.</span> From here every number is real money, and every move above your limits waits for you.
            </p>
          ) : null}
          <div className="mt-5 w-full max-w-sm text-left">
            <Steps steps={stepsFor(d)} current={4} />
          </div>
          {d.tx ? (
            <a href={d.tx.url} target="_blank" rel="noreferrer noopener" className="mt-4 inline-flex items-center gap-1 text-[12px] text-mist/50 hover:text-mist">
              View the transaction
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={direct ? `Send ${d.asset} on ${chain.name}` : `Pay with ${d.asset}`}
      subtitle={waiting ? (direct ? 'To your agent’s own account. It is credited as digital dollars.' : 'Converted to digital dollars (USDC) as soon as it arrives.') : 'Your payment is on its way. You can close this; you will be told when it lands.'}
      icon={<CoinIcon asset={d.asset} className="size-10" />}
      onClose={onClose}
      footer={
        <Button variant={stopped ? 'secondary' : 'ghost'} onClick={onClose}>
          {stopped ? 'Close' : waiting ? 'I’ll pay later' : 'Close'}
        </Button>
      }
    >
      {demo && waiting ? (
        <p className="mb-4 flex items-start gap-2 rounded-xl border border-violet/30 bg-violet/[0.07] px-3 py-2.5 text-[12px] leading-snug text-mist/70">
          <Info className="mt-px size-3.5 shrink-0 text-[#b88aff]" aria-hidden />
          <span>
            <span className="font-medium text-mist">Demo:</span> a made-up address on a test network. Do not send real coins to it; the payment below is simulated in a few seconds.
          </span>
        </p>
      ) : null}

      {waiting ? (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
          {address ? <QrCode value={address} label={`QR code of the ${direct ? 'agent’s' : 'payment'} address`} className="size-40 shrink-0" /> : null}
          <div className="w-full min-w-0 flex-1 space-y-3.5">
            {direct ? (
              <>
                <PayLine label={`Your agent’s address · ${d.asset} on ${chain.name}`} value={address} copy="Copy address">
                  {wallet ? (
                    <a href={addressUrl(chainId, address)} target="_blank" rel="noreferrer noopener" className="mt-1.5 inline-flex items-center gap-1 text-[11.5px] text-mist/45 hover:text-mist">
                      View on the block explorer
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  ) : null}
                </PayLine>
                <div>
                  <p className="text-[11px] text-mist/45">Send</p>
                  <p className="mt-0.5 text-[15px] font-semibold text-mist tabular">
                    {d.requestedCents ? formatUsd(d.requestedCents) : 'Any amount'} <span className="text-[12px] font-normal text-mist/50">of {d.asset}</span>
                  </p>
                  {d.payAmount && d.asset !== 'USDC' ? <p className="mt-0.5 text-[12px] text-mist/45 tabular">≈ {d.payAmount} {d.asset}</p> : null}
                </div>
              </>
            ) : (
              <>
                {d.payAmount ? <PayLine label="Send exactly" value={`${d.payAmount} ${d.asset}`} copy="Copy amount" mono={false} /> : null}
                {d.payAddress ? <PayLine label={`To this address, on ${coinOf(d.asset).network}`} value={d.payAddress} copy="Copy payment address" /> : null}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {d.expiresAt ? (
                    <span className={`inline-flex items-center gap-1.5 text-[12px] tabular ${left ? 'text-mist/60' : 'text-loss'}`}>
                      <Timer className="size-3.5" aria-hidden />
                      {left ? `Expires in ${left}` : 'Expired'}
                    </span>
                  ) : null}
                  {d.invoiceUrl ? (
                    <a href={d.invoiceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface-3 px-2.5 text-[12.5px] font-medium text-mist ring-1 ring-inset ring-line hover:bg-[#262634]">
                      Open payment page
                      <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  ) : demo ? (
                    <span className="inline-flex h-8 cursor-not-allowed items-center gap-1.5 rounded-lg bg-surface-2 px-2.5 text-[12.5px] font-medium text-mist/40 ring-1 ring-inset ring-line" title="A live account opens the provider’s payment page here">
                      Open payment page
                      <ExternalLink className="size-3.5" aria-hidden />
                    </span>
                  ) : null}
                </div>
                {d.requestedCents ? <p className="text-[12px] text-mist/45">That is {formatUsd(d.requestedCents)} at today’s rate. You are credited what the conversion settles at.</p> : null}
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2.5 text-[12.5px] text-mist/60">
          <CoinIcon asset={d.asset} className="size-5" />
          <span className="min-w-0 truncate">
            {d.payAmount && !direct ? `${d.payAmount} ${d.asset}` : d.requestedCents ? `${formatUsd(d.requestedCents)} of ${d.asset}` : d.asset} to <span className="font-mono">{address.slice(0, 10)}…{address.slice(-6)}</span>
          </span>
        </p>
      )}

      {direct && waiting ? (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber/35 bg-amber/[0.07] px-3 py-2.5 text-[12.5px] leading-snug text-amber/95">
          <TriangleAlert className="mt-px size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-semibold">Send only on {chain.name}.</span> USDC or ETH sent on another network (Ethereum, Solana, an exchange’s own) cannot be recovered.
          </span>
        </p>
      ) : null}

      <div className="mt-5 flex items-start gap-4 rounded-2xl border border-line bg-surface-0/60 p-4">
        <div className="hidden w-14 shrink-0 pt-0.5 sm:block">
          <AwaMark motion={stopped ? 'idle' : 'horizon'} className="w-14 text-mist" />
        </div>
        <div className="min-w-0 flex-1">
          <Steps steps={stepsFor(d)} current={stopped ? furthest.current : step} failed={stopped} />
          {stopped ? (
            <p className="mt-3 text-[12.5px] text-mist/60">
              {d.status === 'expired' ? 'This payment window closed before anything arrived. Nothing was charged; start a new one whenever you like.' : 'This deposit did not go through. If coins left your wallet, contact support with the reference below.'}
            </p>
          ) : null}
          <p className="mt-3 truncate text-[10.5px] text-mist/30">Reference {d.ref}</p>
        </div>
      </div>
    </Dialog>
  );
}
