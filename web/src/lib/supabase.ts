/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Sign-in, through Supabase Auth, for a build that names a Supabase project.
 *
 * The client is created once and loaded on demand, so a demo build (no `VITE_SUPABASE_URL`)
 * downloads none of it. Sessions persist in the browser and refresh themselves; a magic link or a
 * Google sign-in returns to `/app/`, where the PKCE code in the address is exchanged for a
 * session as the client starts. The access token is what the control plane reads as `Bearer`.
 * @module
 */
import type { Session, SupabaseClient } from '@supabase/supabase-js';

/** Whether this build signs users in. */
export function authConfigured(): boolean {
  return Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
}

let client: Promise<SupabaseClient> | null = null;

/**
 * The Supabase client.
 *
 * @throws When the build names no Supabase project; check {@link authConfigured} first.
 */
export function supabase(): Promise<SupabaseClient> {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Promise.reject(new Error('Sign-in is not configured on this build.'));
  client ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' } }),
  );
  return client;
}

/** Where sign-in returns the browser: the app's own address. */
function returnUrl(): string {
  return `${window.location.origin}/app/`;
}

/**
 * Emails the user a sign-in link.
 *
 * @throws With Supabase's message when the email is refused or rate-limited.
 */
export async function sendMagicLink(email: string): Promise<void> {
  const sb = await supabase();
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: returnUrl() } });
  if (error) throw new Error(error.message);
}

/** Sends the browser to Google's sign-in, which comes back to the app. */
export async function signInWithGoogle(): Promise<void> {
  const sb = await supabase();
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: returnUrl() } });
  if (error) throw new Error(error.message);
}

/** Ends the session on this device. */
export async function signOut(): Promise<void> {
  const sb = await supabase();
  await sb.auth.signOut();
}

/**
 * The current access token, refreshed by the client when it is near expiry.
 *
 * @returns The token, or `null` when nobody is signed in or sign-in is not configured.
 */
export async function accessToken(): Promise<string | null> {
  if (!authConfigured()) return null;
  const sb = await supabase();
  const { data } = await sb.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Follows the session: called at once with the current one and on every sign-in or sign-out.
 *
 * @returns Stops following.
 */
export async function onSession(listener: (session: Session | null) => void): Promise<() => void> {
  const sb = await supabase();
  const { data } = await sb.auth.getSession();
  listener(data.session);
  const { data: sub } = sb.auth.onAuthStateChange((_event, session) => listener(session));
  return () => sub.subscription.unsubscribe();
}
