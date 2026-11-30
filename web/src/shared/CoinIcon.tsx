/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The coins a user can fund their agent with, as the app and the landing page draw and word them.
 *
 * Each coin is a plain colored disc with its ticker, drawn here rather than taken from the coins'
 * own logos, which are their issuers' marks. The colors are only a way to tell five discs apart
 * at a glance. Beside the drawing sit the plain words for each coin a person who has never held
 * crypto can follow ("Digital dollars"), and which network a direct deposit of it travels on.
 * @module
 */
import type { DepositAsset } from '@awa/core';

/** How each known coin is drawn and described. */
export const COINS: Record<string, { fill: string; ink: string; plain: string; network: string }> = {
  USDC: { fill: '#2f6fe0', ink: '#ffffff', plain: 'Digital dollars', network: 'Base' },
  ETH: { fill: '#5b5fd6', ink: '#ffffff', plain: 'Ether', network: 'Base' },
  BTC: { fill: '#f2a12e', ink: '#0b0b12', plain: 'Bitcoin', network: 'Bitcoin' },
  USDT: { fill: '#1fa37a', ink: '#ffffff', plain: 'Tether dollars', network: 'Ethereum or Tron' },
  SOL: { fill: '#9a4dff', ink: '#ffffff', plain: 'Solana', network: 'Solana' },
};

/** The drawing and words of a coin the table does not know. */
const OTHER = { fill: '#3a3a4d', ink: '#f5f6f8', plain: 'Crypto', network: 'its own network' };

/**
 * How a coin is described.
 *
 * @returns Its colors, its plain name, and its network.
 */
export function coinOf(asset: DepositAsset): (typeof COINS)[string] {
  return COINS[asset] ?? OTHER;
}

/**
 * Renders a coin as a disc with its ticker.
 *
 * @returns An inline SVG, decorative (the ticker is always written beside it).
 */
export function CoinIcon({ asset, className = 'size-8' }: { asset: DepositAsset; className?: string }) {
  const c = coinOf(asset);
  const ticker = asset.slice(0, 4);
  const size = ticker.length >= 4 ? 8.6 : ticker.length === 3 ? 10.5 : 12;
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="16" r="16" fill={c.fill} />
      <circle cx="16" cy="16" r="13.2" fill="none" stroke={c.ink} strokeOpacity="0.28" strokeWidth="1" />
      <text x="16" y="16" dy="0.36em" textAnchor="middle" fill={c.ink} fontSize={size} fontWeight="700" fontFamily="'Inter Variable', ui-sans-serif, system-ui, sans-serif" letterSpacing="-0.02em">
        {ticker}
      </text>
    </svg>
  );
}
