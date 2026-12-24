// SQL that the local copy's modules (schema, persist, worker) all write the same
// way. One definition keeps the statements identical, and keeps the worker's
// bundle (budget: scripts/check-worker-bundle.mjs) from carrying each twice.
import type { DbRun } from "./localDbPersist";

/** `a, b` as `a=excluded.a, b=excluded.b`: the SET list of an upsert that takes the new row's values. */
export const fromNewRow = (columns: string) => columns.replace(/\w+/g, "$&=excluded.$&");

/** Insert a row of `table`, or give the row with the same `keys` the new values. Its parameters are `keys`, then `columns`, in this order.
 *  Built once per statement (a module constant), not per row. */
export const upsertSql = (table: string, keys: string, columns: string) =>
  `INSERT INTO ${table} (${keys}, ${columns}) VALUES (${`${keys}, ${columns}`.replace(/\w+/g, "?")}) ON CONFLICT(${keys}) DO UPDATE SET ${fromNewRow(columns)}`;

/** Set one `sync_state` value, replacing what is there. Journaled callers record this text with its two parameters. */
export const PUT_SYNC_STATE = upsertSql("sync_state", "key", "value");

export function putSyncState(d: DbRun, key: string, value: string): void {
  d.run(PUT_SYNC_STATE, [key, value]);
}

/** `x ${IN_JSON_LIST}`: membership in a list bound as one JSON-array parameter (`JSON.stringify(ids)`), so a
 *  query takes any number of ids with one `?`. */
export const IN_JSON_LIST = "IN (SELECT value FROM json_each(?))";
