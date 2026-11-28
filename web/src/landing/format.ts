/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Money as the landing page's copy words it. Amounts in prose drop zero cents ("$1,000", "$29"),
 * while the product's own surfaces keep `formatUsd`'s full form; both come from integer cents.
 * @module
 */
import { CATALOG, formatUsd } from '@awa/core';

/**
 * Formats cents for prose, without `.00` on whole dollars.
 *
 * @param cents Integer US cents.
 * @returns For example `$1,000` or `$12.50`.
 */
export function proseUsd(cents: number): string {
  return formatUsd(cents).replace(/\.00$/, '');
}

/** The free plan's paper grant, worded: "$1,000". */
export const PAPER_CAPITAL = proseUsd(CATALOG.paperCapitalCents);
