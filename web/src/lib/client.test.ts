/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of {@link parseEvent} for the money events: a wallet, a deposit, or a withdrawal on the
 * wire passes only with the field its reducer reads.
 * @module
 */
import { describe, expect, it } from 'vitest';
import { parseEvent } from './client.ts';

const envelope = { seq: 7, at: '2026-11-30T12:00:00.000Z' };

describe('parseEvent', () => {
  it('accepts a wallet, a deposit, and a withdrawal update that carry their records', () => {
    expect(parseEvent({ ...envelope, type: 'wallet.updated', wallet: { address: '0xabc', chain: 'base' } })?.type).toBe('wallet.updated');
    expect(parseEvent({ ...envelope, type: 'deposit.updated', deposit: { id: 'd1', status: 'confirming' } })?.type).toBe('deposit.updated');
    expect(parseEvent({ ...envelope, type: 'withdrawal.updated', withdrawal: { id: 'w1', status: 'sent' } })?.type).toBe('withdrawal.updated');
  });

  it('refuses a money event whose record is missing its id, status, or address', () => {
    expect(parseEvent({ ...envelope, type: 'wallet.updated', wallet: { chain: 'base' } })).toBeNull();
    expect(parseEvent({ ...envelope, type: 'deposit.updated', deposit: { id: 'd1' } })).toBeNull();
    expect(parseEvent({ ...envelope, type: 'withdrawal.updated', withdrawal: { status: 'sent' } })).toBeNull();
  });
});
