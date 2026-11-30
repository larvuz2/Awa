/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * A QR code of an address, for a phone's wallet to scan.
 *
 * `uqr` encodes the text into a grid of modules (MIT, no dependencies, a few kilobytes); this
 * draws the dark modules as one SVG path on a white tile, since scanners read dark on light far
 * more reliably than the app's dark chrome would allow. Medium error correction keeps a long
 * Bitcoin or Solana address small enough to scan from a screen.
 * @module
 */
import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * Renders a QR code.
 *
 * @param value The text to encode, an address.
 * @param label What the code is, for assistive technology.
 * @returns An SVG on a white rounded tile.
 */
export function QrCode({ value, label, className = 'size-40' }: { value: string; label: string; className?: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 2 });
    const parts: string[] = [];
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) parts.push(`M${x} ${y}h1v1h-1z`);
      }),
    );
    return { size: qr.size, path: parts.join('') };
  }, [value]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className={`rounded-xl bg-white p-1 ${className}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} fill="#0b0b12" />
    </svg>
  );
}
