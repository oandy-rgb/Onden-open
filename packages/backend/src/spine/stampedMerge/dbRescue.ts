// The rescue list of a row the DATABASE holds as deleted for good (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.5 option 1): the writes
// to it that its delete had not held and nobody set aside. It is answered by the pure core's `rescue` (store.ts), the one judgement, over the units the
// database holds of the row: this file only translates the database's form into the core's.
//
// Two things of the database's form differ from the core's until batch 3 of the proposal (the database carries generations then, and this file goes):
//   - no cell carries a generation: every cell is generation 1 (unit.ts `cellGeneration`), and the row is dead because its `*` winner is a delete;
//   - a delete's `meta.seen` (migration 206's trigger) is ONE number per origin for the whole row, not per field (life.ts `DeleteHeld`). It is read as that number
//     for every field. That can say more than the deleter held (issue #2212: a later write of an origin held, an earlier one of another field not), so a write
//     can be missing from the list; it never puts a write the deleter held on the list.
//
// Contract:
//   rescueOfGoneRow(table, row, star, own) → FieldCell[]   star: the row's `*` heads as stored or merged; own: its field units (JSON keys included), and its
//                                                           `*dismissed` unit when it has one. Writes without a value (unit.ts `valueless`) are left out: there
//                                                           is nothing to give back. Empty when the row is alive.
// Example: rescueOfGoneRow("content_nodes", id, m.star, new Map(m.leftOver.map((x) => [x.field, x.cells])))  // [{ field: "title", cell }]

import { type Cell, type Unit } from "./unit.js";
import { type FieldCell, DISMISSED, STAR, addressKey, endedIn, rescue } from "./store.js";

/** A delete's row-wide `meta.seen` (origin → number) as the core's per-field form, for `fields`. A `seen` already in the per-field form is kept as it is. */
function perField(c: Cell, fields: readonly string[]): Cell {
  const seen = (c.meta as { seen?: unknown } | undefined)?.seen;
  if (!c.deleted || seen === null || typeof seen !== "object" || Array.isArray(seen)) return c;
  const rowWide = Object.entries(seen).filter((e): e is [string, number] => typeof e[1] === "number");
  if (rowWide.length === 0) return c;
  const saw = Object.fromEntries(rowWide);
  return { ...c, meta: { ...(c.meta as object), seen: Object.fromEntries(fields.map((f) => [f, saw])) } };
}

/** The rescue list of a row the database holds as gone (see the file header). */
export function rescueOfGoneRow(table: string, row: string, star: Unit, own: ReadonlyMap<string, Unit>): FieldCell[] {
  if (!star.length || !star[0]!.deleted) return [];
  const fields = [...own.keys()].filter((f) => f !== DISMISSED && f !== STAR).sort();
  const store = new Map<string, Unit>([[addressKey({ table, row, field: STAR }), star.map((c) => perField(c, fields))]]);
  const dismissals = own.get(DISMISSED);
  if (dismissals?.length) store.set(addressKey({ table, row, field: DISMISSED }), dismissals);
  // the core's store is normalised (store.ts putRow): what the delete held or a person set aside is not in it. Whether a write is ended reads only the row's `*`
  // and `*dismissed`, which are in place above
  const facts: ReadonlyMap<string, Unit> = new Map(store);
  for (const f of fields) store.set(addressKey({ table, row, field: f }), own.get(f)!.filter((c) => !endedIn(facts, { table, row, field: f }, c)));
  return rescue(store, table, row).filter((x) => !x.cell.valueless && !x.cell.deleted);
}
