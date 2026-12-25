// The stored form of the merge core is a function of the logical state (issue #2767, PR #2766).
//
// A unit is stored as rows (dbUnits.ts storeUnit): its first head in `sync_stamps`, the others in `sync_stamp_heads`, the winner's value in its row's column (or kept
// on the stamp row when the row is not here). Every read orders the heads again (readUnit, loadLocal), so a stored form that a later rule would write differently is
// never rewritten: two nodes can hold the same heads under different rows and their digests never meet (#2766: `deleted` of a note made again on one node kept
// the stamp row of the generation it showed when it was stored). Lean proves the merge on the logical state (formal/lean, merge = norm(union)); it cannot see the
// rows. Two checks close that gap here:
//
//   assertCanonicalStore   on ONE node (canonicalStoreCore.ts; canonicalStoreIpc.ts in a server process of a test): reading every unit and storing it again (`storeUnit(readUnit(u))`) leaves every row the unit store writes as it was —
//                          the stamp rows, the heads (their order, values, `valueless`, `kept_value`, `parts`, generations) and the product rows' columns. Run in a
//                          transaction that is rolled back.
//   storedFormOf /         ACROSS nodes: the stamp rows and heads of a workspace with every column the unit store writes, in one order; two nodes that hold the
//   expectSameStoredForm   same logical state hold the same rows (formal/lean `Onden.convergence` / `Onden.partial_convergence` at the storage layer).
//
// What these checks cannot see: they store through the same storeUnit the merge uses, so a rule storeUnit itself gets wrong the same way on every node is
// invisible to them (the store is canonical and alike everywhere, only not what the core shows). One such: a `sort` with heads of two generations, where
// storeUnit's shownGenerationFirst orders the shown generation's heads by stamp again and drops the order placedSort gave (rules/place.ts). Such a rule is
// checked against the model (stampedDbVsModel), not here.
//
// Columns of the stamp tables that are NOT the stored form (left out of `storedFormOf`):
//   - `workspace_id`: the key the rows are filed under on this node, not part of a unit (every node of the tests holds the workspace under the same id, but a
//     unit is named by table, row and field).
// Every other column of `sync_stamps` and `sync_stamp_heads` is written by storeUnit from the cell alone (stamp, saw, meta, deleted, value or kept value,
// `valueless`, `parts`, `gen`, `gen_other`, the genesis `content_hash`) and must be the same on every node that holds the same state.
// Tables storeUnit touches that are not compared by `assertCanonicalStore`:
//   - `note_shown_bodies`: the body a note shows while its `body` unit holds a conflict, derived after the store from the heads (services/bodyMerge) and keyed by
//     a head; storeUnit deletes and inserts the heads, so the derived row goes with them (ON DELETE CASCADE) and is made again by the caller. It is not a unit's
//     stored form.
import { AssertionError } from "node:assert/strict";
import { q } from "../../db.js";
import { CARRIED_LABELS } from "../../spine/stampedMerge/dbUnits.js";
import { type CanonicalOptions, canonicalStoreCheck, canonicalStoreMessage } from "./canonicalStoreCore.js";
import type { ActorCtx } from "../../types.js";
import { type RealNode, onNode } from "./distSim/realNode.js";
import { outOfScopeIds } from "./stampedWorld.js";

export type StoreHolder = { node: RealNode | null; ws: string; name?: string };

const STAMP_COLUMNS = `table_name, row_key, field, origin, seq::text AS seq, hlc_wall::text AS hlc_wall, hlc_counter, author, device::text AS device, deleted, saw, meta, kept_value, parts, gen, gen_other`;
const HEAD_COLUMNS = `table_name, row_key, field, origin, seq::text AS seq, content_hash, hlc_wall::text AS hlc_wall, hlc_counter, author, device::text AS device, deleted, saw, meta, value, valueless, parts, gen, gen_other`;
const ORDER = `table_name COLLATE "C", row_key COLLATE "C", field COLLATE "C"`;

export type StoredRow = Record<string, unknown> & { table_name: string; row_key: string; field: string };
export type StoredForm = { stamps: StoredRow[]; heads: StoredRow[] };

/** The stamp rows and heads of the carried labels of `ws` on the node (every column the unit store writes, `workspace_id` left out), in one order. Must not run
 *  inside `onNode` of another node. `without`: ids whose rows are left out (a row key naming one: what a bundle to the owner withholds, stampedWorld.ts
 *  outOfScopeIds, as `expectSame` leaves them out). `rows`: only the rows of these (label, row key) pairs. */
export function storedFormOf(p: StoreHolder, without: ReadonlySet<string> = new Set(), rows?: ReadonlySet<string>): Promise<StoredForm> {
  return onNode(p.node, async () => {
    const pick = (r: StoredRow) => (!rows || rows.has(`${r.table_name}\u0000${r.row_key}`)) && !r.row_key.split("/").some((part) => without.has(part));
    const stamps = (await q<StoredRow>(`SELECT ${STAMP_COLUMNS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[]) ORDER BY ${ORDER}`, [p.ws, CARRIED_LABELS])).rows.filter(pick);
    const heads = (await q<StoredRow>(`SELECT ${HEAD_COLUMNS} FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[])
      ORDER BY ${ORDER}, origin COLLATE "C", seq, content_hash COLLATE "C"`, [p.ws, CARRIED_LABELS])).rows.filter(pick);
    return { stamps, heads };
  });
}

/** The first rows two stored forms differ in, by unit (empty when they are the same). */
export function storedFormDifferences(a: StoredForm, b: StoredForm, limit = 4): string[] {
  const out: string[] = [];
  const unitOf = (r: StoredRow) => `${r.table_name}/${r.row_key}/${r.field}`;
  for (const part of ["stamps", "heads"] as const) {
    const group = (rows: StoredRow[]) => {
      const m = new Map<string, string[]>();
      for (const r of rows) (m.get(unitOf(r)) ?? m.set(unitOf(r), []).get(unitOf(r))!).push(JSON.stringify(r));
      return m;
    };
    const ga = group(a[part]), gb = group(b[part]);
    for (const u of [...new Set([...ga.keys(), ...gb.keys()])].sort()) {
      const x = ga.get(u) ?? [], y = gb.get(u) ?? [];
      if (x.join("\n") === y.join("\n")) continue;
      out.push(`${part === "stamps" ? "sync_stamps" : "sync_stamp_heads"} of ${u}:\n      ${x.join("\n      ") || "(none)"}\n    vs\n      ${y.join("\n      ") || "(none)"}`);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Two nodes that hold the same logical state hold the same stamp rows and heads (`storedFormOf`), optionally only of `rows`; the rows either node's owner scope
 *  leaves out are not compared (they never travel). */
export async function expectSameStoredForm(a: StoreHolder & { owner: ActorCtx }, b: StoreHolder & { owner: ActorCtx }, label = "", rows?: ReadonlySet<string>): Promise<void> {
  const without = new Set([...await outOfScopeIds(a.node, a), ...await outOfScopeIds(b.node, b)]);
  const diff = storedFormDifferences(await storedFormOf(a, without, rows), await storedFormOf(b, without, rows));
  if (diff.length) throw new AssertionError({ message: `${label} ${a.name ?? "a"} and ${b.name ?? "b"} hold the same state under different stored rows (the stored form is not a function of the state):\n    ${diff.join("\n    ")}` });
}

export type { CanonicalOptions } from "./canonicalStoreCore.js";

/** `canonicalStoreCheck` (canonicalStoreCore.ts) on the node; throws naming what changed. */
export async function assertCanonicalStore(p: StoreHolder, options: CanonicalOptions = {}): Promise<{ rows: number; units: number }> {
  return onNode(p.node, async () => {
    const r = await canonicalStoreCheck(p.ws, options);
    if (r.problems.length) throw new AssertionError({ message: canonicalStoreMessage(r, p.name ?? "node", options.label) });
    return { rows: r.rows, units: r.units };
  });
}

/** Every peer at once (the ending of a test). */
export async function assertCanonicalStores(peers: readonly StoreHolder[], options: CanonicalOptions = {}): Promise<void> {
  for (const p of peers) await assertCanonicalStore(p, options);
}
