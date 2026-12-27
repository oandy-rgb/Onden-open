// What a replaced copy of a creation's value is, said twice: SQL sync_stamp_is_replaced_copy (migration 338, over the stamp tables) and the first half of
// stampedMerge/rows.ts `copyEnded` (a `*` of the row replaced the creation). Each case is put to both. Two reasons are only in the merge: a note's delete, and a copy
// of an earlier generation whose creation the row no longer has, which it does not store (`mergeAlsoEnds`: replaced by nothing, so SQL keeps it).
// Not here: a creation that is a head beside a `*` that has seen it (the merge never holds that, its heads cover one another; SQL can while a trigger runs, and
// keeps the copy: the header of migration 338), and the body of a note, which SQL keeps and the merge never asks about this way (a note is a row of its own).
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import type { Cell } from "../spine/stampedMerge/unit.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

type More = Partial<Cell> & { origin?: string; seq?: number };
const cell = ({ origin = "b", seq = 1, ...more }: More): Cell =>
  ({ stamp: { origin, seq, wall: 1_700_000_000_000 + seq, counter: 0, author: origin, device: null }, saw: {}, deleted: false, value: {}, ...more });
/** A removal of the row that names nothing it held of a field, having seen `saw`. */
const removal = (saw: Cell["saw"], more: More = {}): Cell => cell({ origin: "a", seq: 5, saw, deleted: true, value: null, meta: { seen: {} }, ...more });
const creation = cell({});
const copy = (more: More = {}) => cell({ value: "copy", ...more });

type Case = { star: Cell[]; copy: Cell; field?: string; hung?: { gen: number; genOther?: number }; replaced: boolean; mergeAlsoEnds?: true };
const CASES: Record<string, Case> = {
  "a removal had seen the creation": { star: [removal({ b: 1 })], copy: copy(), replaced: true },
  "a removal had seen a later write of that node": { star: [removal({ b: 9 })], copy: copy(), replaced: true },
  "no `*` has seen it": { star: [removal({ x: 1 })], copy: copy(), replaced: false },
  "seen only up to an earlier write": { star: [removal({ b: 1 })], copy: copy({ seq: 2 }), replaced: false },
  "a real write": { star: [removal({ b: 1 })], copy: copy({ saw: { x: 1 } }), replaced: false },
  "a write with meta": { star: [removal({ b: 1 })], copy: copy({ meta: { quiet: true } }), replaced: false },
  "genesis": { star: [removal({ genesis: 9 })], copy: copy({ origin: "genesis", seq: 0 }), replaced: false },
  "a key of a JSON column": { star: [removal({ b: 1 })], copy: copy(), field: "settings:colour", replaced: false },
  "beside the creation, still a head, a removal that had not seen it": { star: [removal({ x: 1 }), creation], copy: copy(), replaced: false },
  "seen by a `*` of another generation": { star: [removal({ b: 1 }, { gen: 2 })], copy: copy(), hung: { gen: 2 }, replaced: false, mergeAlsoEnds: true },
  "seen by a `*` of another generation of the second note": { star: [removal({ b: 1 }, { genOther: 2 })], copy: copy({ genOther: 1 }), hung: { gen: 1, genOther: 2 }, replaced: false, mergeAlsoEnds: true },
};

/** The merge keeps the copy nowhere it can be: a field shown, what is left of a row that is gone, an earlier generation's rescue. */
const mergeEnds = ({ star, copy: c, field = "value", hung = { gen: 1 } }: Case): boolean => {
  const side: RowState = { star, own: new Map([[field, [c]]]), creation: new Map() };
  const m = mergeRow(undefined, side, "keep", hung);
  if ("rejected" in m) throw new Error(m.rejected);
  const kept = [...m.fields.values(), ...m.earlier.values(), ...m.leftOver.map((l) => l.cells)].flat();
  return !kept.some((k) => k.value === "copy");
};

const sqlSays = async ({ star, copy: c, field = "value" }: Case): Promise<boolean> => {
  const ws = randomUUID(), key = `${randomUUID()}/colour`, gens = (x: Cell) => [x.gen ?? 1, x.genOther ?? null];
  try {
    // the first `*` on the row's stamp, any other as a head beside it
    for (const [i, s] of star.entries()) await q(
      `INSERT INTO ${i ? "sync_stamp_heads" : "sync_stamps"} (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted, saw, gen, gen_other, parts)
       VALUES ($1, 'node_attributes', $2, '*', $3, $4, 1, 0, $5, $6::jsonb, $7, $8, 1)`,
      [ws, key, s.stamp.origin, s.stamp.seq, s.deleted, JSON.stringify(s.saw), ...gens(s)]);
    return (await q<{ r: boolean }>(
      `SELECT sync_stamp_is_replaced_copy($1, 'node_attributes', $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10) AS r`,
      [ws, key, field, c.stamp.origin, c.stamp.seq, JSON.stringify(c.saw), c.meta ? JSON.stringify(c.meta) : null, c.deleted, ...gens(c)])).rows[0]!.r;
  } finally {
    await q(`DELETE FROM sync_stamps WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1`, [ws]);
  }
};

describe.skipIf(!isTestDb)("a replaced copy is the same thing to SQL and to the merge", () => {
  it.each(Object.entries(CASES))("%s", async (_name, c) => {
    expect({ sql: await sqlSays(c), merge: mergeEnds(c) }).toEqual({ sql: c.replaced, merge: c.replaced || !!c.mergeAlsoEnds });
  });
});
