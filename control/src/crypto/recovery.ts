/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Settles the venue calls a restart cut off, before the scheduler's first tick.
 *
 * A live entry or sale is a decision `executing` (or a position that should be cash) while the
 * chain fills it; a process that stopped in between lost the venue's answer, and the engine keeps
 * the amount held until it is told what happened (`executingDecisions`, `pendingExits`). For each,
 * the same gateway call is made again. Every venue call carries an idempotency key derived from its
 * decision (an entry) or its strategy's last change (a sale), so CDP answers a call it already
 * accepted with that operation, and the fill is read from that operation's own transaction: nothing
 * is sent twice. A call CDP never received is sent now, which is what the user approved and the
 * engine has held the money for all along. The outcome goes back through `settleEntry` or
 * `settleExit`, so the ledger is written exactly as the first answer would have written it.
 *
 * An entry older than {@link MAX_REDRIVE_MS} is not sent again: CDP keeps idempotency keys for a
 * limited time, so a key that old might no longer match what was sent. It is settled as blocked,
 * which releases the hold, and logged for the operator to compare with the account on-chain. A
 * call whose confirmation still does not come stays as it is, for the next start.
 * @module
 */
import type { EngineApi, VenueGateway } from '@awa/core';
import { messageOf } from '../errors.ts';
import { UnconfirmedError } from './custody.ts';

/** How old an entry may be and still be sent again under its idempotency key. */
export const MAX_REDRIVE_MS = 12 * 60 * 60_000;

/** What recovery did. */
export interface RecoveryResult {
  entries: number;
  exits: number;
  /** Calls left as they were (unconfirmed again, or refused by the engine). */
  left: number;
}

/**
 * Settles every user's cut-off venue calls.
 *
 * @param users Every user with a workspace.
 * @param now The time of the start.
 */
export async function recoverVenueCalls(
  engine: Pick<EngineApi, 'workspace' | 'executingDecisions' | 'settleEntry' | 'pendingExits' | 'settleExit'>,
  gateway: VenueGateway,
  users: readonly string[],
  log: { info(msg: string): void; warn(msg: string): void; error(msg: string): void },
  now: Date = new Date(),
): Promise<RecoveryResult> {
  const result: RecoveryResult = { entries: 0, exits: 0, left: 0 };
  for (const userId of users) {
    try {
      const s = await engine.workspace(userId);
      if (s.treasury.mode !== 'live') continue;
      for (const d of await engine.executingDecisions(userId)) {
        const st = s.strategies.find((x) => x.id === d.strategyId);
        try {
          if (!st?.venue) {
            await engine.settleEntry(userId, d.id, { error: 'the strategy names no venue' });
          } else if (d.kind === 'retire') {
            const fill = await gateway.exit({ userId, strategyId: st.id, venue: st.venue, amountCents: null, reason: d.title });
            await engine.settleEntry(userId, d.id, { fill });
          } else if (now.getTime() - Date.parse(d.at) > MAX_REDRIVE_MS) {
            log.error('recovery: an entry cut off by a restart is too old to send again; it is blocked and the account should be checked');
            await engine.settleEntry(userId, d.id, { error: 'the venue’s answer was lost in a restart; check the account before trying again' });
          } else {
            const fill = await gateway.enter({ userId, strategyId: st.id, venue: st.venue, amountCents: d.amountCents ?? 0, decisionId: d.id });
            await engine.settleEntry(userId, d.id, { fill });
          }
          result.entries += 1;
        } catch (error) {
          if (error instanceof UnconfirmedError) {
            result.left += 1;
            log.warn('recovery: a cut-off entry is still unconfirmed; it stays executing');
            continue;
          }
          try {
            await engine.settleEntry(userId, d.id, { error: messageOf(error) });
            result.entries += 1;
          } catch (refused) {
            result.left += 1;
            log.warn(`recovery: a cut-off entry could not be settled: ${messageOf(refused)}`);
          }
        }
      }
      for (const st of await engine.pendingExits(userId)) {
        if (!st.venue) continue;
        try {
          const fill = await gateway.exit({ userId, strategyId: st.id, venue: st.venue, amountCents: null, reason: 'a sale cut off by a restart' });
          await engine.settleExit(userId, st.id, { fill });
          result.exits += 1;
        } catch (error) {
          if (error instanceof UnconfirmedError) {
            result.left += 1;
            continue;
          }
          try {
            await engine.settleExit(userId, st.id, { error: messageOf(error) });
            result.exits += 1;
          } catch (refused) {
            result.left += 1;
            log.warn(`recovery: a cut-off sale could not be settled: ${messageOf(refused)}`);
          }
        }
      }
    } catch (error) {
      log.warn(`recovery: a workspace's venue calls could not be checked: ${messageOf(error)}`);
    }
  }
  if (result.entries + result.exits + result.left > 0) {
    log.info(`recovery: ${result.entries} entries and ${result.exits} sales settled after a restart, ${result.left} left`);
  }
  return result;
}
