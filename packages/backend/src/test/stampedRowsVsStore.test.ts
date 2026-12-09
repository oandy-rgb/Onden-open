// What a row's merge on a database lists of an earlier generation (spine/stampedMerge/rows.ts mergeRow `earlier`, which dbRows.ts reports on the rescue list) is
// what the pure store keeps of it (store.ts: a write of a dead generation that no delete of its generation held stays, for the rescue list), for the case a
// comparison of what is SHOWN cannot see: B wrote a note's title while offline, A deleted the note for good without having seen it and made it again under its
// id. The write is of generation 1, the note is in generation 2: neither side shows it, both list it, until a delete that held it arrives.
// The sides here hold earlier writes as heads (the form batch 4 stores; today a database reports them and keeps none), so the judgement is compared on every input.
// stampedMergeAlgebra compares what the two SHOW; this compares the rescue, which the shown result cannot tell apart. No database.
import { describe, expect, it } from "vitest";
import { type Store, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, rescue, rowLife, rowOf, writeField, STAR, addressKey } from "../spine/stampedMerge/store.js";
import { type Cell, type Stamp, type Unit, canonical, cellGeneration, stampKey } from "../spine/stampedMerge/unit.js";
import { generationOf } from "../spine/stampedMerge/life.js";
import { heldOnlyByCreation, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { rescueOfRow } from "../spine/stampedMerge/dbRescue.js";
import { makeRng } from "./helpers/distSim/rng.js";

const T0 = 1_700_000_000_000;
const row = { table: "note", row: "n" };
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });

/** The writes of dead generations the store keeps (store.ts `rescue`): those of generations earlier than the row's, and with `dead` also those of the row's own
 *  generation when it is dead (what a database stores of a row gone for good: dbRescue.ts unendedOfRow, creation values included, issue #2538). */
function keptEarlier(store: Store, dead = false): Map<string, Cell[]> {
  const gen = generationOf(rowLife(store, row.table, row.row));
  const out = new Map<string, Cell[]>();
  for (const { field, cell } of rescue(store, row.table, row.row)) if (cellGeneration(cell) < gen || dead) (out.get(field) ?? out.set(field, []).get(field)!).push(cell);
  return out;
}

/** What a database holds of a row, from a store (as stampedRows.test.ts peerStateOf): `*` as `{}` or a tombstone, each field of the generation that counts held whole
 *  or only by its creation (rows.ts heldOnlyByCreation), and the writes of earlier generations the store keeps stored beside it as heads (dbUnits.ts storeUnit
 *  `older`): the field then keeps a stamp row, so it is held whole. `rowWide`: the deletes' `meta.seen` in the database's form, one number per origin. */
function peerStateOf(store: Store, rowWide = false): RowState {
  const star = store.get(addressKey({ ...row, field: STAR }));
  const creations = new Set((star ?? []).map((c) => stampKey(c.stamp)));
  const earlier = keptEarlier(store, true);
  const own = new Map<string, Unit>();
  const creation = new Map<string, string | null>();
  for (const f of new Set([...fieldsOf(store, row.table, row.row), ...earlier.keys()])) {
    const shown = (effectiveUnit(store, { ...row, field: f }) ?? []).map((c): Cell => {
      if (Object.keys(c.saw).length > 0 || !creations.has(stampKey(c.stamp))) return c;
      const { meta: _meta, ...value } = c;
      return value;
    });
    const older = earlier.get(f) ?? [];
    if (shown.length && !older.length && heldOnlyByCreation(shown, creations)) creation.set(f, shown[0]!.value as string);
    else if (shown.length || older.length) own.set(f, [...shown, ...older]);
  }
  const asDatabase = (c: Cell): Cell => {
    if (!c.deleted) return { ...c, value: {} };
    if (!rowWide) return { ...c, value: null };
    // one number per origin over every field it held (what migration 206 writes)
    const seen = (c.meta as { seen?: Record<string, Record<string, number>> } | undefined)?.seen ?? {};
    const wide: Record<string, number> = {};
    for (const saw of Object.values(seen)) for (const [o, n] of Object.entries(saw)) wide[o] = Math.max(wide[o] ?? -1, n);
    return { ...c, value: null, meta: { seen: wide } };
  };
  return { star: star?.map(asDatabase), own, creation };
}

const key = (field: string, c: Cell) => `${field}|${c.stamp.origin}:${c.stamp.seq}|${cellGeneration(c)}|${canonical(c.deleted ? null : c.value)}`;
const keysOf = (m: ReadonlyMap<string, readonly Cell[]>) => [...m].flatMap(([f, cells]) => cells.filter((c) => !c.deleted && !c.valueless).map((c) => key(f, c))).sort();

/** Both forms of a merge of `a` and `b`, either way round: the earlier writes rows.ts lists (`earlier`) are the ones the store keeps, and the fields shown agree. */
function keepsTheSame(a: Store, b: Store, label: string, rowWide = false): string[] {
  const store = mergeStore(a, b).store;
  const expected = keysOf(keptEarlier(store));
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const m = mergeRow(peerStateOf(x, rowWide), peerStateOf(y, rowWide));
    if ("rejected" in m) throw new Error(`${label}: rejected ${m.rejected}`);
    expect(keysOf(m.earlier), `${label}: what is listed of earlier generations`).toEqual(expected);
    const view = rowOf(store, row.table, row.row);
    expect(m.exists, `${label}: exists`).toBe(view.exists);
    if (!view.exists) {
      // a row gone for good: what the database lists of it (its own generation's writes and what that generation's creations gave, `leftOver`, with the earlier
      // ones) is the store's rescue. The database's row-wide `seen` can say more than was held (dbRescue.ts header): it lists no more than the store, maybe less.
      const own = new Map<string, Unit>(m.leftOver.map((x) => [x.field, x.cells] as const));
      for (const [f, cells] of m.earlier) own.set(f, [...(own.get(f) ?? []), ...cells]);
      const byField = new Map<string, Cell[]>();
      for (const x of rescueOfRow(row.table, row.row, m.star, own)) (byField.get(x.field) ?? byField.set(x.field, []).get(x.field)!).push(x.cell);
      const listed = keysOf(byField);
      const all = keysOf(keptEarlier(store, true));
      if (rowWide) expect(listed.filter((k) => !all.includes(k)), `${label}: listed of a row gone for good, row-wide`).toEqual([]);
      else expect(listed, `${label}: listed of a row gone for good`).toEqual(all);
    }
    if (view.exists) for (const [f, u] of view.fields) expect(canonical(m.fields.get(f)?.map((c) => c.value)), `${label}: ${f} shown`).toBe(canonical(u.map((c) => c.value)));
  }
  return expected;
}

describe("what a database lists of an earlier generation equals what the store keeps", () => {
  const base = () => createRow(new Map(), row, st("s", 1, T0), { title: "t", body: "b" });
  /** B edits the title offline; A deletes the note for good without having seen it, and makes it again under its id. */
  const story = () => {
    const b = writeField(base(), { ...row, field: "title" }, st("b", 1, T0 + 5), { value: "B's title, unseen" });
    const a = createRow(deleteRow(base(), row, st("a", 1, T0 + 6)), row, st("a", 2, T0 + 7), { title: "remade", body: "again" });
    return { a, b };
  };

  it("a write of generation 1 the deleter had not seen: neither shows it, both keep it, in the core's form of `seen` and in the database's", () => {
    const { a, b } = story();
    for (const rowWide of [false, true]) {
      const kept = keepsTheSame(a, b, `seen ${rowWide ? "row-wide" : "per field"}`, rowWide);
      expect(kept, "B's title is kept, of generation 1").toEqual([`title|b:1|1|"B's title, unseen"`]);
      const m = mergeRow(peerStateOf(a, rowWide), peerStateOf(b, rowWide));
      if ("rejected" in m) throw new Error(m.rejected);
      expect(m.fields.get("title")!.map((c) => c.value), "the note made again shows its own title only").toEqual(["remade"]);
    }
  });

  it("control: a delete that had seen the write ends it, in both", () => {
    const { b } = story();
    // A took B's edit before it deleted: its delete holds it
    const a = createRow(deleteRow(mergeStore(base(), b).store, row, st("a", 1, T0 + 6)), row, st("a", 2, T0 + 7), { title: "remade", body: "again" });
    for (const rowWide of [false, true]) expect(keepsTheSame(a, b, `held, ${rowWide ? "row-wide" : "per field"}`, rowWide)).toEqual([]);
  });

  it("random histories of three nodes that edit, delete for good and make again: every pair lists the same earlier writes in both forms", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const rng = makeRng(seed);
      const nodes: Store[] = [];
      for (const who of ["a", "b", "c"]) {
        let s = base(), clock = T0 + 10;
        for (let seq = 1; seq <= 4; seq++) {
          clock += 1 + rng.int(5);
          const stamp = st(who, seq, clock), op = rng.int(10);
          const alive = rowOf(s, row.table, row.row).exists;
          s = !alive ? (op < 6 ? createRow(s, row, stamp, { title: `${who}${seq}`, body: "x" }) : s)
            : op < 4 ? writeField(s, { ...row, field: "title" }, stamp, { value: `${who}t${seq}` })
            : op < 7 ? writeField(s, { ...row, field: "body" }, stamp, { value: `${who}b${seq}` })
            : deleteRow(s, row, stamp);
        }
        nodes.push(s);
      }
      for (const [x, y] of [[0, 1], [0, 2], [1, 2]] as const) {
        keepsTheSame(nodes[x]!, nodes[y]!, `seed ${seed}, ${x}+${y}`);
        keepsTheSame(nodes[x]!, nodes[y]!, `seed ${seed}, ${x}+${y}, row-wide`, true);
      }
    }
  });
});
