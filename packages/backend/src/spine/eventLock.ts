/** The per-workspace lock that orders domain_events ids by commit. /api/sync
 *  acknowledges the last id it scanned, so an id committed after a higher one
 *  would be skipped forever. The one definition of the key: db.ts event() and
 *  spine/eventTransaction.ts lockEventAppend() (used by mutate.ts) both take it.
 *  Writers acquire it before changing state. This file imports no module that
 *  reaches db.ts (config, logger and statusError are leaves), so db.ts can use it without an
 *  import cycle (and tests that mock db.js keep the real lockEventAppend, which
 *  only needs the mocked q). */
import { config } from "../config.js";
import { CodedStatusError } from "../statusError.js";
import { log } from "../logger.js";
import { unitHolds, unitNowHolds } from "./txHooks.js";

export const EVENT_APPEND_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";
export const eventAppendLockKey = (workspaceId: string): string => `event-append:${workspaceId}`;

/** The writer waited longer than the lock-wait limit for another write on the
 *  same workspace. Nothing was written; the same request can be sent again.
 *  httpError.ts answers 503 `workspace_busy` with Retry-After. */
export class WorkspaceBusyError extends CodedStatusError {
  constructor(readonly retryAfterSeconds: number) {
    super(503, "workspace_busy", "Another change to this workspace is still being saved");
  }
}

/** How long a write waits for the workspace lock before giving up (0 = no limit of its own,
 *  only statement_timeout applies). Read per call: tests and operators change the env. */
const lockWaitMs = (): number => config.int("ONDEN_WRITE_LOCK_WAIT_MS", 5_000);

/** Take the workspace lock with its own, shorter wait limit. The limit covers only this
 *  one statement: it is put back before the next one, so later statements and row locks
 *  (FOR UPDATE) keep the connection's normal limits. A timeout (55P03) that comes from
 *  THIS statement becomes WorkspaceBusyError; statement_timeout (57014) is not touched.
 *  `run` is the caller's transaction-bound query function (db.ts q).
 *  A transaction that already holds the lock sends nothing: writers and event() each take it, so one write of thousands of
 *  attributes would ask for it thousands of times. */
export async function acquireEventAppendLock(
  run: (text: string, params: unknown[]) => Promise<unknown>,
  workspaceId: string,
): Promise<void> {
  const key = eventAppendLockKey(workspaceId);
  if (unitHolds(key)) return;
  const waitMs = lockWaitMs();
  const lock = () => run(EVENT_APPEND_LOCK_SQL, [key]);
  if (waitMs <= 0) { await lock(); unitNowHolds(key); return; }
  await run("SELECT set_config('lock_timeout', $1, true)", [`${waitMs}ms`]);
  const started = Date.now();
  try {
    await lock();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "55P03") {
      log.warn("write-lock", "gave up waiting for the workspace write lock", { workspaceId, waitedMs: Date.now() - started });
      throw new WorkspaceBusyError(Math.max(1, Math.ceil(waitMs / 1000)));
    }
    throw err;
  }
  // Back to the connection's own limit (not a remembered value): nothing else sets lock_timeout.
  await run("SET LOCAL lock_timeout TO DEFAULT", []);
  unitNowHolds(key);
}

/** How often whenWorkspaceIsFree tries: each try waits the whole lock-wait limit, so about five minutes. */
const PATIENT_TRIES = 60;

/** `work`, done again for as long as another write keeps the workspace busy (WorkspaceBusyError: nothing of `work` was
 *  written). For background work that nobody sends again, such as the steps of a restore; a request handler lets the
 *  refusal through, so that its caller is told to retry. `work` is one transaction that takes the lock before it changes
 *  anything, in the database or in memory.
 *  @example await whenWorkspaceIsFree(() => withEventTransaction(workspaceId, purgeOne)); */
export async function whenWorkspaceIsFree<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await work(); }
    catch (error) { if (!(error instanceof WorkspaceBusyError) || tries >= PATIENT_TRIES) throw error; }
  }
}
