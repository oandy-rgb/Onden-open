import { createContextSlot } from "../requestContext.js";
import { uuidV5 } from "../utils.js";
import { inTransaction, q, withTransaction } from "../db.js";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { afterRollback } from "./txHooks.js";
import { noteReplayedPosition, setClaimPositionRecorder } from "./eventPosition.js";

/** The key belongs to a committed operation. The HTTP boundary preserves the
 *  existing 200 {deduped:true} acknowledgement; this is not a second result. */
export class IdempotentReplay extends Error {
  constructor(public readonly key: string) {
    super("idempotent_replay");
    this.name = "IdempotentReplay";
  }
}

// A key stands for the WHOLE request. A request may write more than once (one note at a time, one tag level at a time);
// those writes share one claim, which commits with the transaction of the first. So they are all held in one transaction
// (withEventTransaction around the operation; a savepoint for each item that may be refused on its own). Committed one by
// one, the first would spend the key, and the retry of a request that failed half way would be answered as done with the
// rest never carried out. A fresh request has a fresh holder and must prove its key was not committed by an earlier one.
type IdempotencyStore = { key: string; claimed: boolean };
const idempotency = createContextSlot<IdempotencyStore>();

export function withIdempotencyKey<T>(key: string, fn: () => T): T {
  return idempotency.run({ key, claimed: false }, fn);
}

// Whom a key belongs to is decided here:
//   • a request's Idempotency-Key is that request's alone. The HTTP boundary (app.ts) spends it when the request answers 2xx;
//   • work that goes on after its request answered (a job) is an operation of its own and holds its own key, named by what it
//     does (withOperationKey). On the request's key it would be a replay of the request that started it.
const OPERATION_KEY_NAMESPACE = "6f1c0d6a-4b1e-4f0a-9d55-2f7a0c3e8b21";

/** Run `fn`, a job's work, under the key of operation `operation` on `id`: the same pair gives the same key, so the work
 *  commits once however often it is started, and no write in `fn` touches the key of the request that started it.
 *  A pair that has committed cannot be used again (its key is kept 30 days, then pruned): `id` names one run of the work, such
 *  as an upload, never a thing the work is done to again and again (a note's id would make the second run a replay).
 *    withOperationKey("backup.restore", uploadId, () => restore()) */
export function withOperationKey<T>(operation: string, id: string, fn: () => T): T {
  return withIdempotencyKey(uuidV5(OPERATION_KEY_NAMESPACE, `${operation}:${id}`), fn);
}

/** Share the request claim with a transactional operation. The callback must
 *  encompass its transaction/savepoint, and call `claim()` inside that unit:
 *
 *    withIdempotencyClaim(ws, claim => withEventTransaction(ws, async () => {
 *      await claim();
 *      return apply();
 *    }));
 *
 *  The transaction/savepoint that acquires a claim owns its invalidation.
 *  Even after this wrapper returns, an enclosing rollback clears that cached
 *  claim. A failed child cannot clear a claim acquired before its savepoint.
 *  A caught exception without SQL rollback does not release a persisted claim.
 *  Domain failures must throw before the transaction completes.
 *
 *  An explicit key overrides the HTTP key; no key is a no-op. Calls sharing an
 *  ambient holder must be sequential. A lost COMMIT response invalidates the
 *  cached claim too; a retry asks the database whether it actually committed.
 */
export async function withIdempotencyClaim<T>(
  workspaceId: string,
  run: (claim: () => Promise<void>) => Promise<T>,
  explicitKey?: string,
): Promise<T> {
  const store = idempotency.getStore();
  const key = explicitKey ?? store?.key;
  const requestStore = store?.key === key ? store : undefined;

  const claim = async (): Promise<void> => {
    if (!key || requestStore?.claimed) return;
    if (!inTransaction()) throw new Error("idempotency claim requires a transaction");
    // The existing PK serializes concurrent requests. A loser waits for the
    // first transaction: COMMIT means replay; ROLLBACK makes its INSERT succeed.
    // q() binds this claim to the same transaction as the guarded state/event.
    const result = await q<{ key: string }>(
      `INSERT INTO idempotency_keys (key, workspace_id) VALUES ($1, $2)
       ON CONFLICT (key) DO NOTHING RETURNING key`,
      [key, workspaceId],
    );
    if (result.rowCount === 0) {
      // The first write committed (this INSERT waited for it): answer with ITS position, read now that it is visible.
      noteReplayedPosition((await committedIdempotencyKey(workspaceId, key))?.position ?? null);
      throw new IdempotentReplay(key);
    }
    if (requestStore) {
      requestStore.claimed = true;
      afterRollback(() => { requestStore.claimed = false; });
    }
  };

  return run(claim);
}

/** Spend the request's key without writing anything: for an operation that turned out to be a no-op (removing what was not
 *  there, setting a field to the value it has). Without it the key stays free, and a retry after a lost reply would run
 *  against newer state and undo someone else's change. Inside a transaction the claim commits or rolls back with it; outside
 *  one it gets its own. Already claimed by this request's write, or no key: nothing to do.
 *  `key`: the request's key, for a caller that runs after the request's work (the HTTP boundary). By then a job the request
 *  started may hold its own key, and on the browser app's host (a context stack) that one is the current key. */
export function spendIdempotencyKey(workspaceId: string, key?: string): Promise<void> {
  return withIdempotencyClaim(workspaceId, (claim) => (inTransaction() ? claim() : withTransaction(claim)), key);
}

/** The request's claimed key keeps the last event its write inserted, in the same transaction (migration 212). A claim
 *  made with an explicit key (not the request's) is not the request's answer, so it keeps none. */
setClaimPositionRecorder(async (eventId) => {
  const store = idempotency.getStore();
  if (!store?.claimed || !inTransaction()) return;
  await db.updateTable("idempotency_keys")
    .set({ event_position: sql<string>`GREATEST(COALESCE(event_position, 0), ${eventId}::bigint)` })
    .where("key", "=", store.key).execute();
});

/** Has this workspace already COMMITTED a write under `key`? Read-only, for the HTTP boundary: a retry
 *  after a lost reply is acknowledged before any route state check (note still exists? already live?)
 *  can refuse it. A first request still in flight has not committed its claim, so it is not visible here
 *  and falls through to the in-transaction claim above, which stays the source of truth. A key that
 *  belongs to another workspace is indistinguishable from an unknown one. `position` is the event its write committed
 *  at (null: none, or a key from before migration 212); the replay answers with it. */
export async function committedIdempotencyKey(workspaceId: string, key: string): Promise<{ position: string | null } | null> {
  const row = await db.selectFrom("idempotency_keys").select("event_position")
    .where("key", "=", key).where("workspace_id", "=", workspaceId).executeTakeFirst();
  return row === undefined ? null : { position: row.event_position === null ? null : String(row.event_position) };
}
