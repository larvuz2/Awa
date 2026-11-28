/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Seeded history: a believable past for the demo, made by actually living it.
 *
 * Nothing here writes a record by hand. {@link seedHistory} pins the engine's clock to a morning
 * `days` ago and replays each day: a scheduled cycle run by an instant {@link ScriptedRuntime}
 * (real tool calls, real risk checks, real subagents and evidence), the user approving most of
 * what waits for them a couple of hours later and turning down a loosening of their limits, a
 * question or two from the user on some afternoons, and the paper market settling twice a
 * day at the replay's pace (fewer, larger steps than a live demo). So the money log, the equity
 * curve, the decisions, and the library are exactly what the engine would have produced, and the
 * earnings they add up to are as honest as the paper market: positive on average because the
 * strategies have an edge, with losses where the dice fell that way.
 *
 * It only seeds a workspace with no history of its own: calling it again, or for a user who has
 * done anything, returns the snapshot unchanged. A workspace that was opened but never touched is
 * rebuilt at the start of the replay ({@link Engine.restart}), so even the paper grant and the
 * welcome are dated before the history that follows them.
 * @module
 */
import { deriveTreasury, formatUsd } from '../treasury.ts';
import type { Profile, WorkspaceSnapshot } from '../types.ts';
import { reportArt } from './art.ts';
import type { Engine } from './engine.ts';
import type { MarketOptions } from './market.ts';
import { createRng, hashSeed } from './rng.ts';
import { ScriptedRuntime } from './scripted-runtime.ts';
import { verifiedPnl } from './tools.ts';

/** How {@link seedHistory} replays. */
export interface SeedOptions {
  /** The profile a new workspace starts with. */
  profile?: Partial<Profile>;
  /** Seeds the replay's script. Default: from the user id. */
  seed?: number;
}

/** The replay's market pace: about one settlement per strategy a day. */
const REPLAY_PACE: MarketOptions = { settleChance: 0.45, cycle: 8 };

/** Questions the user asks on some afternoons, by day. */
const QUESTIONS: Record<number, string> = {
  2: 'How much have we made so far?',
  4: 'What are you working on right now?',
};

const HOUR = 3_600_000;

/** Whether a workspace has anything beyond what a new account starts with. */
function hasHistory(s: WorkspaceSnapshot): boolean {
  return s.strategies.length > 0 || s.ledger.length > 1 || s.messages.length > 1;
}

/**
 * Fast-forwards a week (or `days`) of believable history into a new workspace.
 *
 * @param engine The engine; its own runtime is not used, so a slow one costs nothing here.
 * @param userId The user to seed.
 * @param days How many days back the replay starts.
 * @returns The snapshot afterwards.
 */
export async function seedHistory(engine: Engine, userId: string, days = 7, opts: SeedOptions = {}): Promise<WorkspaceSnapshot> {
  const now = engine.now();
  const known = await engine.store.load(userId);
  if (known && hasHistory(known)) return engine.workspace(userId);
  const span = Math.max(1, Math.min(60, Math.round(days)));
  const day0 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - span * 24 * HOUR;
  const seed = opts.seed ?? hashSeed(`seed:${userId}`);
  const rng = createRng(seed);
  const runtime = new ScriptedRuntime({ speed: 0, seed });
  const at = (d: number, h: number): Date => new Date(day0 + d * 24 * HOUR + h * HOUR + rng.int(0, 40) * 60_000);

  try {
    engine.setTime(at(0, 7));
    const first = await engine.workspace(userId, opts.profile);
    if (hasHistory(first)) return first;
    if ((first.seq ?? 0) === 0) await engine.restart(userId);

    for (let d = 0; d < span; d++) {
      engine.setTime(at(d, 8));
      await engine.runTurn(userId, 'schedule', 'Scheduled wake-up: run the daily cycle.', runtime);

      engine.setTime(at(d, 10));
      for (const dec of engine.snapshot(userId).decisions.filter((x) => x.status === 'awaiting_approval')) {
        if (dec.policyPatch) await engine.reject(userId, dec.id);
        else await engine.approve(userId, dec.id);
      }

      engine.setTime(at(d, 11));
      engine.tickNow(userId, REPLAY_PACE);

      const question = QUESTIONS[d];
      if (question && d < span - 1) {
        engine.setTime(at(d, 13));
        engine.emit(userId, {
          type: 'message.created',
          message: { id: engine.id('msg'), at: engine.now().toISOString(), role: 'user', text: question, tools: [], subagentIds: [], decisionIds: [], done: true },
        });
        await engine.runTurn(userId, 'message', question, runtime);
      }

      engine.setTime(at(d, 20));
      engine.tickNow(userId, REPLAY_PACE);
    }

    const s = engine.snapshot(userId);
    const v = verifiedPnl(s);
    const best = s.strategies
      .map((x) => ({ x, net: x.realizedRevenueCents - x.realizedExpensesCents }))
      .sort((a, b) => b.net - a.net)[0];
    engine.setTime(new Date(Math.max(now.getTime() - 2 * HOUR, day0 + span * 24 * HOUR)));
    engine.emit(userId, {
      type: 'library.added',
      item: {
        id: engine.id('lib'),
        at: engine.now().toISOString(),
        kind: 'report',
        title: `The last ${span} days, verified`,
        caption: `${formatUsd(s.treasury.netPnlCents, { sign: true })} realized over ${v.settlements} paper-market settlements, after ${formatUsd(v.computeCents)} of compute.`,
        url: reportArt({
          title: `The last ${span} days`,
          subtitle: 'Paper market, verified settlements only',
          rows: [
            ['Net result', formatUsd(s.treasury.netPnlCents, { sign: true })],
            ['Income', formatUsd(v.incomeCents)],
            ['Losses and costs', formatUsd(-v.lossCents)],
            ['Agent compute', formatUsd(-v.computeCents)],
            ['Best strategy', best ? best.x.name : 'none yet'],
          ],
          stamp: 'VERIFIED',
        }),
        tags: ['report', 'weekly', 'verified'],
      },
    });
  } finally {
    engine.setTime(undefined);
  }

  const s = engine.snapshot(userId);
  const treasury = deriveTreasury(s.ledger, s.policy, s.treasury.mode, engine.now());
  engine.emit(userId, { type: 'treasury.updated', treasury, point: { at: engine.now().toISOString(), totalCents: treasury.totalCents } });
  await engine.idle(userId);
  return engine.snapshot(userId);
}
