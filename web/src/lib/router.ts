/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The app's routes, by pathname, with `history.pushState`.
 *
 * The app has two pages, the workspace (`/app/`) and billing (`/app/billing`), so a router library
 * would be all weight: a route is the pathname, {@link navigate} pushes a new one and announces it,
 * and {@link useRoute} re-renders on that announcement and on the browser's back and forward. The
 * host answers every path under `/app/` with the app's page (Netlify's rewrite in production, the
 * Vite server's in development), so a reload of `/app/billing` lands here too.
 * @module
 */
import { useSyncExternalStore } from 'react';

/** A page of the app. */
export type Route = 'workspace' | 'billing';

const CHANGE = 'awa:navigate';

/** The route a pathname shows. */
export function routeOf(pathname: string): Route {
  return /^\/app\/billing\/?$/.test(pathname) ? 'billing' : 'workspace';
}

/** The pathname of a route. */
export function pathOf(route: Route): string {
  return route === 'billing' ? '/app/billing' : '/app/';
}

/**
 * Goes to a route.
 *
 * @param route The page.
 * @param search Query parameters to carry, such as `plan=pro`.
 * @param replace Replace the current history entry instead of adding one.
 */
export function navigate(route: Route, search = '', replace = false): void {
  const url = `${pathOf(route)}${search ? `?${search.replace(/^\?/, '')}` : ''}`;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new Event(CHANGE));
  if (!replace) window.scrollTo(0, 0);
}

/** Drops query parameters from the address without a new history entry. */
export function dropParams(...names: string[]): void {
  const url = new URL(window.location.href);
  for (const n of names) url.searchParams.delete(n);
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

const snapshot = () => `${window.location.pathname}${window.location.search}`;

/**
 * The current route and its query, re-rendering on every change.
 *
 * @returns The route and the address's query parameters.
 */
export function useRoute(): { route: Route; params: URLSearchParams } {
  const href = useSyncExternalStore(subscribe, snapshot);
  const url = new URL(href, window.location.origin);
  return { route: routeOf(url.pathname), params: url.searchParams };
}
