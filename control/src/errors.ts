/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The one error a module throws to say what HTTP status a failure is, which the server's error
 * handler turns into `{ error }` with that status. Anything else thrown is a 500 whose message is
 * logged and not shown.
 * @module
 */

/** A failure with an HTTP status and a message safe to show the user. */
export class HttpError extends Error {
  /**
   * @param status The status to answer with.
   * @param message What the user is told.
   */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * The message of an unknown thrown value, for logs.
 *
 * @param error What was thrown.
 * @returns Its message.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
