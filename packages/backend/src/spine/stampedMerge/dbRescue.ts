// The rescue list of a row the DATABASE holds (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.5 option 1): the writes of its DEAD
// generations that their delete had not held and nobody set aside. dbRows.ts asks it for a row deleted for good (rows.ts `leftOver`) and for a note made again
// under its id (the earlier generations' writes rows.ts `earlier` names). The same judgement says what of a row that is not here is stored (`unendedOfRow`).
// It is answered by the pure core's `rescue` (store.ts), the one judgement, over the units the database holds of the row: this file only translates the database's
// form into the core's. Every cell carries its generation (migration 262), as the core's do.
//
// A delete's `meta.seen` is in the core's form (life.ts `DeleteHeld`: per unit, what its node held of the generation it ended; migration 275 writes it so, and a
// note's names the rows that hang on it as `child:` units), so it is read as it is: the list is exactly the core's.
//
// Contract:
//   rescueOfRow(table, row, star, own) → FieldCell[]   star: the row's `*` heads as stored or merged; own: its field units (JSON keys included) that are not of the
//                                                       generation it shows (rows.ts `leftOver`, `earlier`), and its `*dismissed` unit when it has one. Writes
//                                                       without a value (unit.ts `valueless`) and removals are left out: there is nothing to give back.
//                                                       Empty when the row has no dead generation.
//   unendedOfRow(table, row, star, own) → Map<field, Unit>  the same cells, valueless copies and later generations' included: what is stored of a row not here.
// Example: rescueOfRow("content_nodes", id, m.star, new Map(m.leftOver.map((x) => [x.field, x.cells])))  // [{ field: "title", cell }]

import { type Cell, type Unit } from "./unit.js";
import { type FieldCell, DISMISSED, STAR, addressKey, endedIn, rescue } from "./store.js";

/** The core's store of one row from what the database holds of it: its `*`, its `*dismissed` when it has one, and each
 *  field's cells that nothing ended (store.ts putRow normalises so: what the delete held or a person set aside is not in it). */
function storeOfRow(table: string, row: string, star: Unit, own: ReadonlyMap<string, Unit>): { store: Map<string, Unit>; fields: string[] } {
  const fields = [...own.keys()].filter((f) => f !== DISMISSED && f !== STAR).sort();
  const store = new Map<string, Unit>([[addressKey({ table, row, field: STAR }), star]]);
  const dismissals = own.get(DISMISSED);
  if (dismissals?.length) store.set(addressKey({ table, row, field: DISMISSED }), dismissals);
  // whether a write is ended reads only the row's `*` and `*dismissed`, which are in place above
  const facts: ReadonlyMap<string, Unit> = new Map(store);
  for (const f of fields) store.set(addressKey({ table, row, field: f }), own.get(f)!.filter((c) => !endedIn(facts, { table, row, field: f }, c)));
  return { store, fields };
}

/** The rescue list of a row the database holds (see the file header). */
export function rescueOfRow(table: string, row: string, star: Unit, own: ReadonlyMap<string, Unit>): FieldCell[] {
  if (!star.length) return [];
  return rescue(storeOfRow(table, row, star, own).store, table, row).filter((x) => !x.cell.valueless && !x.cell.deleted);
}

/**
 * What a node stores of the field units of a row that is not here (deleted for good): each field's cells that nothing ended, values and all, the model's `norm`
 * (permanent-delete redesign §2.11; the local clean-up of §2.8 is storing exactly this). The rescue list is these cells (`rescueOfRow`), with the writes of a later
 * generation that wait for its creation besides. A field with none is not in the map: nothing of it is stored.
 */
export function unendedOfRow(table: string, row: string, star: Unit, own: ReadonlyMap<string, Unit>): Map<string, Unit> {
  const { store, fields } = storeOfRow(table, row, star, own);
  const out = new Map<string, Unit>();
  for (const f of fields) { const cells = store.get(addressKey({ table, row, field: f }))!; if (cells.length) out.set(f, cells); }
  return out;
}
