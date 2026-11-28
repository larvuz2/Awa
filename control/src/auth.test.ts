/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Token verification against a stand-in for Supabase Auth: a valid token is its user, anything
 * else is nobody, and a verified token is trusted for a minute without asking again.
 * @module
 */
import { describe, expect, test } from 'vitest';
import { SupabaseAuthenticator, bearer } from './auth.ts';

/** Supabase Auth's `GET /auth/v1/user`, knowing one token. */
function authServer(): { fetch: typeof fetch; calls: () => number } {
  let calls = 0;
  const fake: typeof fetch = async (input, init) => {
    calls += 1;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const authorization = new Headers(init?.headers).get('authorization');
    if (!url.endsWith('/auth/v1/user') || authorization !== 'Bearer good-token') {
      return new Response(JSON.stringify({ code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    const user = { id: '7d2f3c1a-0000-4000-8000-000000000001', aud: 'authenticated', email: 'ada@example.com', user_metadata: { full_name: 'Ada Lovelace' }, app_metadata: {}, created_at: '2026-11-01T00:00:00Z' };
    return new Response(JSON.stringify(user), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fake, calls: () => calls };
}

describe('Supabase tokens', () => {
  test('a valid token is its user, with the name from their profile', async () => {
    const server = authServer();
    const auth = new SupabaseAuthenticator('https://project.supabase.co', 'service-role', { fetch: server.fetch });
    expect(await auth.verify('good-token')).toEqual({
      id: '7d2f3c1a-0000-4000-8000-000000000001',
      profile: { email: 'ada@example.com', name: 'Ada Lovelace' },
    });
  });

  test('a missing or rejected token is nobody', async () => {
    const server = authServer();
    const auth = new SupabaseAuthenticator('https://project.supabase.co', 'service-role', { fetch: server.fetch });
    expect(await auth.verify(undefined)).toBeNull();
    expect(await auth.verify('forged')).toBeNull();
  });

  test('a verified token is trusted for a minute, then checked again', async () => {
    const server = authServer();
    let now = 1_000_000;
    const auth = new SupabaseAuthenticator('https://project.supabase.co', 'service-role', { fetch: server.fetch, now: () => now });
    await auth.verify('good-token');
    await auth.verify('good-token');
    expect(server.calls()).toBe(1);
    now += 61_000;
    await auth.verify('good-token');
    expect(server.calls()).toBe(2);
  });

  test('only a bearer header carries a token', () => {
    expect(bearer('Bearer abc')).toBe('abc');
    expect(bearer('bearer  abc ')).toBe('abc');
    expect(bearer('Basic abc')).toBeUndefined();
    expect(bearer(undefined)).toBeUndefined();
  });
});
