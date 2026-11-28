/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The catalog (`catalog.json` at the repository root): the brand, the plans and their prices, and
 * the connectors, read by the site, the control plane, and the demo alike.
 *
 * It is the one place to change a price or add a connector. Stripe prices are matched to plans by
 * the plan id in the price's `lookup_key` (`awa_pro_monthly`), so a price changed here is changed in
 * Stripe by creating a new price with the same lookup key.
 * @module
 */
import raw from '../../catalog.json' with { type: 'json' };
import type { Connector, ConnectorCategory, Plan, PlanId } from './types.ts';

/** The catalog, typed. */
export const CATALOG = raw as unknown as {
  brand: string;
  expansion: string;
  tagline: string;
  idea: string;
  paperCapitalCents: number;
  colors: Record<'midnight' | 'violet' | 'sunset' | 'amber' | 'dawn' | 'mist', string>;
  plans: Plan[];
  connectors: (Omit<Connector, 'status' | 'connectedAt'> & { category: ConnectorCategory })[];
};

/**
 * Finds a plan.
 *
 * @param id The plan's id.
 * @returns The plan; an unknown id falls back to the free plan.
 */
export function planById(id: PlanId | string): Plan {
  return CATALOG.plans.find((p) => p.id === id) ?? CATALOG.plans[0];
}

/**
 * The Stripe price lookup key of a paid plan.
 *
 * @param id The plan's id.
 * @returns For example `awa_pro_monthly`.
 */
export function priceLookupKey(id: PlanId): string {
  return `awa_${id}_monthly`;
}

/**
 * The connectors as a new account sees them: all available, none connected.
 *
 * @returns One {@link Connector} per catalog entry.
 */
export function defaultConnectors(): Connector[] {
  return CATALOG.connectors.map((c) => ({ ...c, status: 'available' as const }));
}
