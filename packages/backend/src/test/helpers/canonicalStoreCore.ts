// The check that the stored form of the merge core is a function of what is read (`storeUnit(readUnit(u))` changes nothing): canonicalStore.ts says why. Here
// alone, with nothing of the tests' nodes (distSim/realNode.ts), so a server process of a test can run it too (canonicalStoreIpc.ts).
import { q, withTransaction } from "../../db.js";
import { standAsideForImport } from "../../spine/stamps.js";
import { loadLocal } from "../../spine/stampedMerge/dbRows.js";
import { type RowSource, CARRIED_LABELS, addressOfUnit, jsonSourceOf, quote, readUnit, sourceOf, storeUnit } from "../../spine/stampedMerge/dbUnits.js";
import { type UnitAddress, DISMISSED, STAR } from "../../spine/stampedMerge/store.js";
import { placedSort } from "../../spine/stampedMerge/rules/place.js";
import { type Cell, type Unit, cellGeneration, inWinnerOrder, stampKey } from "../../spine/stampedMerge/unit.js";
import { generationOf, lifeOfRow } from "../../spine/stampedMerge/life.js";

/** What one check did: how many rows (of `total`) and units it stored again, and what changed. */
export type CanonicalReport = { rows: number; units: number; total: number; problems: string[] };

/** A snapshot of what the unit store writes on this node, table by table: rows as JSON text, sorted. */
async function snapshotOf(ws: string, tables: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  out.set("sync_stamps", (await q<{ r: string }>(`SELECT to_jsonb(t)::text AS r FROM sync_stamps t WHERE workspace_id = $1 ORDER BY 1`, [ws])).rows.map((x) => x.r));
  out.set("sync_stamp_heads", (await q<{ r: string }>(`SELECT to_jsonb(t)::text AS r FROM sync_stamp_heads t WHERE workspace_id = $1 ORDER BY 1`, [ws])).rows.map((x) => x.r));
  // the product tables whole (a unit's value is in its row's column; some tables have no workspace column of their own): only the units' writes can change them
  for (const t of tables) out.set(t, (await q<{ r: string }>(`SELECT to_jsonb(t)::text AS r FROM ${quote(t)} t ORDER BY 1`)).rows.map((x) => x.r));
  return out;
}

export type CanonicalOptions = {
  /** At most this many rows (a row's every unit) are stored again, picked evenly over all of them; every row by default. */
  maxRows?: number;
  label?: string;
};

/**
 * Reading every unit of `ws` on the node and storing it again changes no row the unit store writes: the stored form is a function of what is read. Rows held
 * here are read as the merge of single units reads them (dbUnits.ts readUnit, which puts a field's creation value on the creation) and stored as
 * storeMergedUnits stores them; rows not held here (gone with their note, deleted for good) as the row merge reads them (dbRows.ts loadLocal: values on the
 * stamp rows) and stores them (`kept`). Each row's `*` is stored first, as the row merge does. Everything is read before anything is written, and the transaction
 * is rolled back (a savepoint: also inside a transaction of the caller). Says what changed (`problems`, empty when nothing did). On the database this process
 * is on (no node of the tests is pointed at): a test's node goes through canonicalStore.ts assertCanonicalStore, a server process through canonicalStoreIpc.ts.
 */
export async function canonicalStoreCheck(ws: string, options: CanonicalOptions = {}): Promise<CanonicalReport> {
  // every (label, row) with a stamp row or a head, filed by the source its rows are in
  const keys = (await q<{ l: string; k: string }>(
    `SELECT table_name AS l, row_key AS k FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[])
     UNION SELECT table_name, row_key FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[])`, [ws, CARRIED_LABELS])).rows;
  const bySource = new Map<RowSource, Set<string>>();
  for (const { l, k } of keys) {
    const src = sourceOf(jsonSourceOf(l)?.of ?? l);
    (bySource.get(src) ?? bySource.set(src, new Set()).get(src)!).add(k);
  }
  let all = [...bySource].flatMap(([src, rows]) => [...rows].sort().map((row) => ({ src, row })));
  const total = all.length;
  if (options.maxRows !== undefined && all.length > options.maxRows) {
    const step = all.length / options.maxRows;
    all = Array.from({ length: options.maxRows }, (_, i) => all[Math.floor(i * step)]!);
  }
  let result = { rows: all.length, units: 0 };
  const problems: string[] = [];
  // in a savepoint rolled back at the end: alone, or inside a transaction of the caller's (a test that plants a stored form and checks it)
  await withTransaction(async () => {
    await q(`SAVEPOINT canonical_store`);
    try {
      await standAsideForImport(ws, "merge");
      // what each unit reads as, before anything is written
      type Planned = { a: UnitAddress; unit: Unit; kept: boolean; creation?: ReadonlySet<string> };
      const plan: Planned[] = [];
      for (const src of new Set(all.map((x) => x.src))) {
        const rows = all.filter((x) => x.src === src).map((x) => x.row);
        for (let i = 0; i < rows.length; i += 400) {
          for (const [row, local] of await loadLocal(ws, src, rows.slice(i, i + 400))) {
            const star = await readUnit(ws, { table: src.label, row, field: STAR });
            const creation = new Set((star ?? []).map((c) => stampKey(c.stamp)));
            const rowUnits: Planned[] = [];
            if (star) rowUnits.push({ a: { table: src.label, row, field: STAR }, unit: star, kept: false });
            for (const [name, cells] of local.state?.own ?? []) {
              if (name === DISMISSED) { rowUnits.push({ a: { table: src.label, row, field: DISMISSED }, unit: inWinnerOrder(cells), kept: false }); continue; }
              const a = addressOfUnit(src, row, name);
              if (local.exists) {
                const unit = await readUnit(ws, a);
                if (unit) rowUnits.push({ a, unit, kept: false });
              } else if (cells.length) rowUnits.push({ a, unit: cells, kept: true, creation });
            }
            // the order key shown is the one tied to the parent that won (rules/place.ts placedSort, a rule over two units the row merge applies, rows.ts
            // mergeRow): a unit read alone is in winner order only. The parent that won may have no stamp of its own: it follows the row's creation(s) of
            // the generation shown (two nodes made the same id), read as readUnit reads such a field where the row is here; where it is not, the creations'
            // stamps alone (placedSort reads stamps, not values)
            const unitOf = (f: string) => rowUnits.find((x) => x.a.table === src.label && x.a.field === f);
            const sort = unitOf("sort");
            if (sort && Object.hasOwn(src.fields, "parent")) {
              const shown = generationOf(lifeOfRow(star ?? []));
              const parent = unitOf("parent")?.unit
                ?? (local.exists ? await readUnit(ws, { table: src.label, row, field: "parent" })
                  : (star ?? []).filter((c) => !c.deleted && cellGeneration(c) === shown).map((c): Cell => ({ stamp: c.stamp, saw: {}, deleted: false, value: null, gen: cellGeneration(c) })));
              if (parent?.length) sort.unit = placedSort(parent, sort.unit);
            }
            plan.push(...rowUnits);
          }
        }
      }
      // every stamp row and head of the rows looked at is in the plan: a reading that leaves a unit out would make this check quietly smaller
      {
        const planned = new Set(plan.map((x) => `${x.a.table}\u0000${x.a.row}\u0000${x.a.field}`));
        const looked = new Set(all.map((x) => `${x.src.table}\u0000${x.row}`));
        const held = (await q<{ l: string; k: string; f: string }>(
          `SELECT table_name AS l, row_key AS k, field AS f FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[])
           UNION SELECT table_name, row_key, field FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[])`, [ws, CARRIED_LABELS])).rows;
        const left = held.filter((h) => looked.has(`${sourceOf(jsonSourceOf(h.l)?.of ?? h.l).table}\u0000${h.k}`) && !planned.has(`${h.l}\u0000${h.k}\u0000${h.f}`));
        if (left.length) problems.push(`units with stored rows the check did not read (${left.length}): ${left.slice(0, 5).map((h) => `${h.l}/${h.k}/${h.f}`).join(", ")}`);
      }
      const before = await snapshotOf(ws, [...new Set(all.map((x) => x.src.table))]);
      for (const { a, unit, kept, creation } of plan) await storeUnit(ws, a, unit, creation, false, kept);
      // the stamp counts filled at COMMIT (migration 260 sync_stamp_parts_fill) are filled now, so they are compared too
      await q(`SET CONSTRAINTS ALL IMMEDIATE`);
      const after = await snapshotOf(ws, [...before.keys()].filter((t) => t !== "sync_stamps" && t !== "sync_stamp_heads"));
      for (const [t, rows] of before) {
        const now = after.get(t) ?? [];
        const was = new Set(rows), is = new Set(now);
        const gone = rows.filter((r) => !is.has(r)), made = now.filter((r) => !was.has(r));
        if (gone.length || made.length) problems.push(`${t}: ${gone.length} row(s) changed or went, ${made.length} changed or new\n      before: ${gone.slice(0, 3).join("\n              ")}\n      after:  ${made.slice(0, 3).join("\n              ")}`);
      }
      result = { rows: all.length, units: plan.length };
    } finally {
      await q(`ROLLBACK TO SAVEPOINT canonical_store`);
      await q(`RELEASE SAVEPOINT canonical_store`);
    }
  });
  return { ...result, total, problems };
}

/** The report as one error message (empty problems: none). */
export const canonicalStoreMessage = (r: CanonicalReport, who: string, label = ""): string =>
  `${label} ${who}: storing every unit again as it reads (storeUnit(readUnit(u)), ${r.units} units of ${r.rows} of ${r.total} rows) changed the database — `
  + `a stored form no read would write:\n  ${r.problems.join("\n  ")}`;
