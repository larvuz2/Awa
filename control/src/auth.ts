/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Who is asking: the bearer token of a request, resolved to a user.
 *
 * With Supabase configured, a token is a Supabase access token and is verified by asking Supabase
 * Auth for its user (`auth.getUser(token)`) with the service-role client: the answer gives the id
 * every query is scoped to, and the email and name a new workspace's profile starts with. The
 * answer is cached for a minute per token, so the event stream and a burst of requests cost one
 * round trip; a token revoked within that minute keeps working until the entry expires, which is
 * the same window Supabase's own access tokens are trusted for between refreshes.
 *
 * Without Supabase the control plane runs as one local user, `local`, and every request is that
 * user whatever token it carries. That is development mode only, and the startup log says so.
 * @module
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Profile } from '@awa/core';

/** The user a request is made by. */
export interface AuthUser {
  id: string;
  /** What a new workspace's profile starts with. */
  profile: Partial<Pick<Profile, 'email' | 'name'>>;
}

/** Resolves a token to a user. */
export interface Authenticator {
  /** `supabase` or `local`. */
  readonly mode: 'supabase' | 'local';
  /**
   * Resolves a bearer token.
   *
   * @param token The token, without `Bearer `; absent when the request carried none.
   * @returns The user, or `null` when the token is missing or not valid.
   */
  verify(token: string | undefined): Promise<AuthUser | null>;
}

/** The one user of a control plane without Supabase. */
export const LOCAL_USER: AuthUser = { id: 'local', profile: { email: 'you@localhost', name: 'You' } };

/** Every request is the local user. */
export class LocalAuthenticator implements Authenticator {
  readonly mode = 'local' as const;

  async verify(): Promise<AuthUser> {
    return LOCAL_USER;
  }
}

/** How long a verified token is trusted without asking Supabase again. */
const CACHE_MS = 60_000;

/** The most tokens kept in the cache; the oldest goes first. */
const CACHE_SIZE = 5_000;

/** Verifies Supabase access tokens. */
export class SupabaseAuthenticator implements Authenticator {
  readonly mode = 'supabase' as const;
  private readonly client: SupabaseClient;
  private readonly cache = new Map<string, { user: AuthUser; until: number }>();
  private readonly now: () => number;

  /**
   * @param url The project's URL.
   * @param secretKey The service-role (secret) key.
   * @param opts `now`: the clock; `fetch`: the HTTP client; both for tests.
   */
  constructor(url: string, secretKey: string, opts: { now?: () => number; fetch?: typeof fetch } = {}) {
    this.now = opts.now ?? Date.now;
    this.client = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: opts.fetch ? { fetch: opts.fetch } : undefined,
    });
  }

  async verify(token: string | undefined): Promise<AuthUser | null> {
    if (!token) return null;
    const cached = this.cache.get(token);
    if (cached && cached.until > this.now()) return cached.user;
    this.cache.delete(token);

    const { data, error } = await this.client.auth.getUser(token);
    if (error || !data.user) return null;
    const meta: Record<string, unknown> = data.user.user_metadata ?? {};
    const email = data.user.email ?? '';
    const named = [meta.full_name, meta.name].find((v): v is string => typeof v === 'string' && v.trim() !== '');
    const user: AuthUser = { id: data.user.id, profile: { email, name: named ?? email.split('@')[0] ?? '' } };

    if (this.cache.size >= CACHE_SIZE) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(token, { user, until: this.now() + CACHE_MS });
    return user;
  }
}

/**
 * Reads the bearer token from an `Authorization` header.
 *
 * @param header The header's value.
 * @returns The token, or `undefined` when the header is absent or not a bearer token.
 */
export function bearer(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}
