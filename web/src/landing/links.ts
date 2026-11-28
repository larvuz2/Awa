/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Where the landing page sends people: the app, a plan's sign-up, the repository, and the page's own
 * sections. Every link on the page is built from here, so a route or an anchor changes in one place.
 * @module
 */
import type { PlanId } from '@awa/core';

/** The app, where "Start free" lands: sign-up, or the in-browser demo when no backend is configured. */
export const APP_URL = '/app/';

/** Sign-in for returning users. */
export const SIGN_IN_URL = '/app/?mode=signin';

/** The open-source repository. */
export const GITHUB_URL = 'https://github.com/larvuz2/Awa';

/** The contribution guide in the repository. */
export const CONTRIBUTING_URL = `${GITHUB_URL}/blob/main/CONTRIBUTING.md`;

/** The license text in the repository. */
export const LICENSE_URL = `${GITHUB_URL}/blob/main/LICENSE`;

/**
 * The sign-up link of a plan.
 *
 * @param id The plan's id from the catalog.
 * @returns For example `/app/?plan=pro`.
 */
export function planUrl(id: PlanId): string {
  return `${APP_URL}?plan=${encodeURIComponent(id)}`;
}

/** The page's sections the navigation links to, in page order. */
export const SECTIONS = [
  { id: 'earnings', label: 'Earnings' },
  { id: 'how-it-works', label: 'How it works' },
  { id: 'safety', label: 'Safety' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'open-source', label: 'Open source' },
] as const;
