/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * One queue per user for everything that sends from their account.
 *
 * A smart account's operations carry a nonce, and two sent at once from one account race for it:
 * one is refused, or, worse, both read the same balance and the second overdraws. So every move of
 * a user's money (a venue's entry or exit, a withdrawal, the conversion of ETH received) runs
 * through {@link UserLocks.run} with the same instance, one after another per user. Different
 * users never wait on each other. A failed task releases the queue like a finished one.
 * @module
 */

/** Serializes tasks per user. */
export class UserLocks {
  private readonly tails = new Map<string, Promise<unknown>>();

  /**
   * Runs `task` once every earlier task of the user has settled.
   *
   * @returns What the task returns; rejects with what it throws.
   */
  run<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const before = this.tails.get(userId) ?? Promise.resolve();
    const result = before.then(task, task);
    const tail = result.catch(() => undefined);
    this.tails.set(userId, tail);
    void tail.then(() => {
      if (this.tails.get(userId) === tail) this.tails.delete(userId);
    });
    return result;
  }
}
