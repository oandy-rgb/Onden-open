// Assumption A6 of the own-node transport (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.11, §4.1): every table a snapshot carries is carried by
// change bundles too, or is declared derived. A table a joiner takes from a snapshot and no bundle carries afterwards differs on the two nodes in silence from the
// first write after the join (§4.2 item 15), so the centre refuses to admit a device, and to hand it a snapshot, while this does not hold:
//
//   await assertTablesCarried();   // services/peerAdmission.ts, before the owner's confirmation admits a node and before a device's snapshot
//
// Two halves, both needed:
//   - in code: each table a snapshot carries (spine/syncClasses.json `snapshot`) is a table of stampedMerge/dbUnits.ts UNIT_SOURCES, or its class in spine/syncClasses.json is `derived`
//     (every node works it out itself; the class's note says why).
//   - in this database: each label a bundle carries has its stamp trigger installed. A centre whose migration did not run, or whose trigger was dropped, writes rows
//     no stamp names, so no bundle carries them.
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { CodedStatusError } from "../statusError.js";
import { CARRIED_LABELS, UNIT_SOURCES } from "./stampedMerge/index.js";
import classes from "./syncClasses.json" with { type: "json" };

type ClassOf = Readonly<Record<string, { class: string; snapshot?: string }>>;
/** The tables a snapshot carries, as the classification says (`snapshot` other than `no`): the list spine/snapshotTables.json describes, kept equal to it by
 *  syncClasses.integration.test.ts. Read from the classification so this check reads no table list of the snapshot itself. */
const SNAPSHOT_TABLES = Object.entries(classes as ClassOf).filter(([, e]) => e.snapshot && e.snapshot !== "no").map(([t]) => t);
/** The lists A6 compares; each defaults to the product's own (a test passes its own for a negative control). */
type Lists = { snapshotTables?: readonly string[]; carried?: readonly string[]; classOf?: ClassOf; labels?: readonly string[] };

/** A6 does not hold: `tables` a snapshot carries that no bundle carries and that are not derived, `labels` a bundle carries that have no stamp trigger here. */
class TablesNotCarried extends CodedStatusError {
  constructor(readonly tables: string[], readonly labels: string[]) {
    super(409, "peer_assumption_tables", `a snapshot carries what no change bundle does: ${[...tables, ...labels.map((l) => `${l} (no stamp trigger here)`)].join(", ")}`);
  }
}

/** The labels of `labels` for which this database has no stamp trigger on a row's creation (a row trigger on INSERT, as migration 202's genesis pass reads them:
 *  without it a new row has no stamp and no bundle names it). The JSON labels are made by their own trigger, named by its first argument. */
async function unwiredLabels(labels: readonly string[]): Promise<string[]> {
  const made = new Set((await sql<{ label: string }>`
    SELECT DISTINCT split_part(encode(t.tgargs, 'escape'), '\\000', 1) AS label FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE NOT t.tgisinternal AND (t.tgtype & 5) = 5 AND p.proname IN ('sync_stamp_trigger', 'sync_stamp_json_trigger')
    UNION SELECT 'node_attributes' FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal AND (t.tgtype & 5) = 5 AND p.proname = 'sync_stamp_attribute_trigger'`.execute(db)).rows.map((r) => r.label));
  return labels.filter((l) => !made.has(l)).sort();
}

/** A6: refuse (409 `peer_assumption_tables`; the error's `tables` and `labels` name what is missing, sorted) unless every table a snapshot carries is carried by
 *  bundles or derived, and every carried label is stamped here. Reads the database's catalogue only. */
export async function assertTablesCarried(lists: Lists = {}): Promise<void> {
  const carried = lists.carried ?? UNIT_SOURCES.map((s) => s.table);
  const classOf = lists.classOf ?? (classes as ClassOf);
  const tables = (lists.snapshotTables ?? SNAPSHOT_TABLES).filter((t) => !carried.includes(t) && classOf[t]?.class !== "derived").sort();
  const labels = await unwiredLabels(lists.labels ?? CARRIED_LABELS);
  if (tables.length || labels.length) throw new TablesNotCarried(tables, labels);
}
