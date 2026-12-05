// Which rows of the synced tables a committed statement touched, as the database announces it (migration 257, channel `onden_rows`).
//
// One mechanism for every way rows change: a local write, a received change bundle, a joined snapshot, a cascade and a quiet tidy-up
// write all pass through the tables' triggers, so all of them reach the listener here. Postgres sends a notification only once its
// transaction has committed, and never after a rollback.
//
// Interface: the listener feeds the realtime hub, so a reader in this process subscribes there and gets ticks of the kind "rows":
//
//   const unsubscribe = subscribeRealtime((tick) => {                              // services/realtime.ts
//     if (tick.kind !== "rows") return;
//     // { table: "<synced table>", op: "insert" | "update" | "delete", ids: [...] }  the values of the columns migration 257 names
//     // { table, op, all: true }                                                    more ids than one notification holds
//     // { table: "*", op: "update", all: true }                                     the listening connection was lost and is back
//   });
//
// A page gets the same ticks on the SSE stream, with only the ids its person may read (routes/events.ts). `ids` are what the table's
// trigger names: for content_nodes the row and its parent (a task names its note), for node_attributes the node, for block_nodes the
// note and the task.
import { listenToChannel } from "../db.js";
import { notifyRows, type RowOp } from "./realtime.js";

/** The channel migration 257's trigger notifies on. */
const ROW_CHANNEL = "onden_rows";
/** The table named when the listener's connection came back: whatever happened meanwhile was not heard. */
const ANY_TABLE = "*";

type RowChange = { kind: string; op: RowOp; ids: string[] } | { kind: string; op: RowOp; all: true };

/** The notification text as a change; null for anything else (a malformed payload is ignored, never thrown). */
function parseRowChange(text: string): RowChange | null {
  try {
    const parsed = JSON.parse(text) as { kind?: unknown; op?: unknown; ids?: unknown; all?: unknown };
    if (typeof parsed.kind !== "string" || (parsed.op !== "insert" && parsed.op !== "update" && parsed.op !== "delete")) return null;
    if (parsed.all === true) return { kind: parsed.kind, op: parsed.op, all: true };
    if (Array.isArray(parsed.ids) && parsed.ids.every((id) => typeof id === "string")) return { kind: parsed.kind, op: parsed.op, ids: parsed.ids as string[] };
  } catch { /* not a change */ }
  return null;
}

/** Feed the realtime hub (and so the SSE stream) from the row changes of this process's database (Postgres or PGlite; db.ts
 *  listenToChannel). Called once at start, after migrate(): by the server (server.ts) and by the browser app's worker. Resolves once
 *  listening, with the stop; pool.end() also stops it. If it cannot listen, pages still see changes through the "changed" tick. */
export function startRowChangeListener(): Promise<() => Promise<void>> {
  return listenToChannel(
    ROW_CHANNEL,
    (payload) => { const change = parseRowChange(payload); if (change) notifyRows(change); },
    () => notifyRows({ kind: ANY_TABLE, op: "update", all: true }),
  );
}
