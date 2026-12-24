// The shadow's background work on one row. The row's `attempts` is counted before this runs, so a row that takes the process down with it is run twice
// and then given up. A database error that passes (connection lost, server shutting down, statement timeout) is thrown on: the pass stops and the row
// waits for the next one, within the same two attempts.
import { isTransientDbError } from "../../dbErrors.js";
import { log } from "../../logger.js";

const ATTEMPTS = 2;
const cancelled = (error: unknown) => (error as { code?: unknown } | null)?.code === "57014";

export async function attempted<T>(attempts: number, work: () => Promise<T>, givenUp: T, about: Record<string, unknown>): Promise<T> {
  if (attempts > ATTEMPTS) return givenUp;
  try {
    return await work();
  } catch (error) {
    if (isTransientDbError(error) || cancelled(error)) throw error;
    // the message of an unexpected error can quote the text it was working on: only its kind is logged
    log.warn("body-shadow", "a row could not be worked on", { ...about, error: error instanceof Error ? error.name : typeof error });
    return givenUp;
  }
}
