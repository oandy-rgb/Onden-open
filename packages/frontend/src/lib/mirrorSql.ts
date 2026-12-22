// SQL that the local copy's modules (schema, persist, worker) all write the same
// way. One definition keeps the statements identical, and keeps the worker's
// bundle (budget: scripts/check-worker-bundle.mjs) from carrying each twice.
import type { DbRun } from "./localDbPersist";

/** Set one `sync_state` value, replacing what is there. Journaled callers record this text with its two parameters. */
export const PUT_SYNC_STATE = "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value";

export function putSyncState(d: DbRun, key: string, value: string): void {
  d.run(PUT_SYNC_STATE, [key, value]);
}

/** `x ${IN_JSON_LIST}`: membership in a list bound as one JSON-array parameter (`JSON.stringify(ids)`), so a
 *  query takes any number of ids with one `?`. */
export const IN_JSON_LIST = "IN (SELECT value FROM json_each(?))";
