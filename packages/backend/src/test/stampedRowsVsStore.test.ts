// What a row's merge on a database lists of an earlier generation (spine/stampedMerge/rows.ts mergeRow `earlier`, which dbRows.ts reports on the rescue list) is
// what the pure store keeps of it (store.ts: a write of a dead generation that no delete of its generation held stays, for the rescue list), for the case a
// comparison of what is SHOWN cannot see: B wrote a note's title while offline, A deleted the note for good without having seen it and made it again under its
// id. The write is of generation 1, the note is in generation 2: neither side shows it, both list it, until a delete that held it arrives.
// The sides here hold earlier writes as heads (the form batch 4 stores), so the judgement is compared on every input. A delete says what it held per unit in both
// forms (migration 275: the database writes the core's `DeleteHeld`); the random histories deliver PART of what another node holds, cell by cell and in any order
// (§2.11 「送達的前提」), so a deleter can hold a later write of an origin without its earlier write of another field (issue #2212): one number per origin for the
// whole row would end that earlier write, the core does not.
// stampedMergeAlgebra compares what the two SHOW; this compares the rescue, which the shown result cannot tell apart. No database.
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { describe, expect, it } from "vitest";
import { type Store, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, pending, rescue, rowLife, rowOf, writeField, STAR, addressKey } from "../spine/stampedMerge/store.js";
import { type Cell, type Stamp, type Unit, canonical, cellGeneration, stampKey } from "../spine/stampedMerge/unit.js";
import { generationOf } from "../spine/stampedMerge/life.js";
import { heldOnlyByCreation, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { rescueOfRow, unendedOfRow } from "../spine/stampedMerge/dbRescue.js";
import { makeRng } from "./helpers/distSim/rng.js";

const T0 = 1_700_000_000_000;
const row = { table: "note", row: "n" };
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });

/** The writes of the row's dead generations the store keeps (store.ts `rescue`) that `which` picks, by field. */
function rescued(store: Store, which: (gen: number, rowGen: number) => boolean): Map<string, Cell[]> {
  const gen = generationOf(rowLife(store, row.table, row.row));
  const out = new Map<string, Cell[]>();
  for (const { field, cell } of rescue(store, row.table, row.row)) if (which(cellGeneration(cell), gen)) (out.get(field) ?? out.set(field, []).get(field)!).push(cell);
  return out;
}
/** Of generations earlier than the row's (a database lists them with a row it holds: rows.ts `earlier`). */
const keptEarlier = (store: Store) => rescued(store, (g, rowGen) => g < rowGen);
/** Of the generation the row is in when that one is dead (a database keeps them where the row is not, migration 264: rows.ts `leftOver`). */
const keptDead = (store: Store) => rowLife(store, row.table, row.row) % 2 === 0 ? rescued(store, (g, rowGen) => g === rowGen) : new Map<string, Cell[]>();

/** dbRows persists later writes beside the shown heads until their creation arrives. */
function waiting(store: Store): Map<string, Cell[]> {
  const out = new Map<string, Cell[]>();
  for (const { field, cell } of pending(store, row.table, row.row)) {
    const cells = out.get(field) ?? [];
    cells.push(cell);
    out.set(field, cells);
  }
  return out;
}

/** What a database holds of a row, from a store (as stampedRows.test.ts peerStateOf): `*` as `{}` or a tombstone (its `meta.seen` as it is: the database writes
 *  the core's form), each field of the generation that counts held whole or only by its creation (rows.ts heldOnlyByCreation), and the writes of earlier generations
 *  the store keeps stored beside it as heads (dbUnits.ts storeUnit `older`): the field then keeps a stamp row, so it is held whole. */
function peerStateOf(store: Store): RowState {
  const star = store.get(addressKey({ ...row, field: STAR }));
  const creations = new Set((star ?? []).map((c) => stampKey(c.stamp)));
  const earlier = keptEarlier(store), dead = keptDead(store), later = waiting(store);
  const own = new Map<string, Unit>();
  const creation = new Map<string, string | null>();
  for (const f of new Set([...fieldsOf(store, row.table, row.row), ...earlier.keys(), ...dead.keys()])) {
    const shown = (effectiveUnit(store, { ...row, field: f }) ?? []).map((c): Cell => {
      if (Object.keys(c.saw).length > 0 || !creations.has(stampKey(c.stamp))) return c;
      const { meta: _meta, ...value } = c;
      return value;
    });
    const other = [...(earlier.get(f) ?? []), ...(dead.get(f) ?? []), ...(later.get(f) ?? [])];
    if (shown.length && !other.length && heldOnlyByCreation(shown, creations)) creation.set(f, shown[0]!.value as string);
    else if (shown.length || other.length) own.set(f, [...shown, ...other]);
  }
  const asDatabase = (c: Cell): Cell => ({ ...c, value: c.deleted ? null : {} });
  return { star: star?.map(asDatabase), own, creation };
}

const key = (field: string, c: Cell) => `${field}|${c.stamp.origin}:${c.stamp.seq}|${cellGeneration(c)}|${canonical(c.deleted ? null : c.value)}`;
const keysOf = (m: ReadonlyMap<string, readonly Cell[]>) => [...m].flatMap(([f, cells]) => cells.filter((c) => !c.deleted && !c.valueless).map((c) => key(f, c))).sort();

/** Both forms of a merge of `a` and `b`, either way round: the earlier writes rows.ts lists (`earlier`) are the ones the store keeps, and the fields shown agree. */
function keepsTheSame(a: Store, b: Store, label: string): string[] {
  const store = mergeStore(a, b).store;
  const expected = keysOf(keptEarlier(store));
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const m = mergeRow(peerStateOf(x), peerStateOf(y));
    if ("rejected" in m) throw new Error(`${label}: rejected ${m.rejected}`);
    expect(keysOf(m.earlier), `${label}: what is listed of earlier generations`).toEqual(expected);
    const view = rowOf(store, row.table, row.row);
    // what the database stores of a row that is not here: the merge's cells less what the row's deletes and set-asides end (dbRescue.ts unendedOfRow, as dbRows.ts)
    const stored = unendedOfRow(row.table, row.row, m.star, new Map(m.leftOver.map((x) => [x.field, x.cells])));
    const future = keysOf(waiting(store));
    if (view.exists) expect(keysOf(m.pending), `${label}: waiting for creation`).toEqual(future);
    else expect(keysOf(stored), `${label}: dead and waiting writes`).toEqual([...keysOf(keptDead(store)), ...future].sort());
    expect(m.exists, `${label}: exists`).toBe(view.exists);
    if (!view.exists) {
      // a row gone for good: what the database lists of it (its own generation's writes and what that generation's creations gave, `leftOver`, with the earlier
      // ones) is the store's rescue, creation values included (issue #2538)
      const own = new Map<string, Unit>(m.leftOver.map((x) => [x.field, x.cells] as const));
      for (const [f, cells] of m.earlier) own.set(f, [...(own.get(f) ?? []), ...cells]);
      const byField = new Map<string, Cell[]>();
      for (const x of rescueOfRow(row.table, row.row, m.star, own)) (byField.get(x.field) ?? byField.set(x.field, []).get(x.field)!).push(x.cell);
      expect(keysOf(byField), `${label}: listed of a row gone for good`).toEqual(keysOf(rescued(store, () => true)));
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

  it("a write of generation 1 the deleter had not seen: neither shows it, both keep it", () => {
    const { a, b } = story();
    const kept = keepsTheSame(a, b, "seen per unit");
    expect(kept, "B's title is kept, of generation 1").toEqual([`title|b:1|1|"B's title, unseen"`]);
    const m = mergeRow(peerStateOf(a), peerStateOf(b));
    if ("rejected" in m) throw new Error(m.rejected);
    expect(m.fields.get("title")!.map((c) => c.value), "the note made again shows its own title only").toEqual(["remade"]);
  });

  it("control: a delete that had seen the write ends it, in both", () => {
    const { b } = story();
    // A took B's edit before it deleted: its delete holds it
    const a = createRow(deleteRow(mergeStore(base(), b).store, row, st("a", 1, T0 + 6)), row, st("a", 2, T0 + 7), { title: "remade", body: "again" });
    expect(keepsTheSame(a, b, "held")).toEqual([]);
  });

  it("partial delivery (issue #2212): the deleter took B's later title edit but not B's earlier body edit; the body edit is listed, the title edit is not", () => {
    const b = writeField(writeField(base(), { ...row, field: "body" }, st("b", 1, T0 + 5), { value: "B's body" }), { ...row, field: "title" }, st("b", 2, T0 + 6), { value: "B's title" });
    // A takes only B's title unit, then deletes and makes the note again
    const titleOnly: Store = new Map([...b].filter(([k]) => k === addressKey({ ...row, field: "title" })));
    const a = createRow(deleteRow(mergeStore(base(), titleOnly).store, row, st("a", 1, T0 + 7)), row, st("a", 2, T0 + 8), { title: "remade", body: "again" });
    expect(keepsTheSame(a, b, "partial"), "B's body edit, which A's delete had not held").toEqual([`body|b:1|1|"B's body"`]);
  });

  it("keeps a body delivered before its generation's creation until that creation arrives (seed 1933135337)", () => {
    const remade = createRow(deleteRow(base(), row, st("b", 1, T0 + 1)), row, st("b", 2, T0 + 2), { title: "new", body: "x" });
    const edited = writeField(remade, { ...row, field: "body" }, st("a", 3, T0 + 3), { value: "ab3" });
    const body = addressKey({ ...row, field: "body" });
    const partial = mergeStore(base(), new Map([[body, edited.get(body)!]])).store;
    expect(rowOf(partial, row.table, row.row).fields.get("body")?.map((c) => c.value)).toEqual(["b"]);
    expect(peerStateOf(partial).own.get("body")?.some((c) => c.value === "ab3")).toBe(true);
    keepsTheSame(remade, partial, "creation catches up");
  });

  it("random histories of three nodes that edit, delete for good and make again, and take part of each other's writes in any order: every pair lists the same earlier writes", () => {
    let partialDeletes = 0;
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 200; seed++) {
      const rng = makeRng(seed);
      const who = ["a", "b", "c"] as const;
      const nodes: Store[] = [base(), base(), base()];
      const seqs = [0, 0, 0];
      let clock = T0 + 10;
      for (let step = 0; step < 12; step++) {
        const n = rng.int(3);
        clock += 1 + rng.int(5);
        if (rng.int(3) === 0) {
          // part of another node's writes: each cell on its own, any of them (a bundle in segments, a cut, a page of a snapshot)
          const from = nodes[(n + 1 + rng.int(2)) % 3]!;
          const part = new Map<string, Unit>();
          for (const [k, u] of from) { const cells = u.filter(() => rng.int(2) === 0); if (cells.length) part.set(k, cells); }
          nodes[n] = mergeStore(nodes[n]!, part).store;
          continue;
        }
        const s = nodes[n]!, stamp = st(who[n]!, ++seqs[n]!, clock), op = rng.int(10);
        const alive = rowOf(s, row.table, row.row).exists;
        if (alive && op >= 7 && [...s.keys()].some((k) => k !== addressKey({ ...row, field: STAR }))) partialDeletes++;
        nodes[n] = !alive ? (op < 6 ? createRow(s, row, stamp, { title: `${who[n]}${seqs[n]}`, body: "x" }) : s)
          : op < 4 ? writeField(s, { ...row, field: "title" }, stamp, { value: `${who[n]}t${seqs[n]}` })
          : op < 7 ? writeField(s, { ...row, field: "body" }, stamp, { value: `${who[n]}b${seqs[n]}` })
          : deleteRow(s, row, stamp);
      }
      for (const [x, y] of [[0, 1], [0, 2], [1, 2]] as const) keepsTheSame(nodes[x]!, nodes[y]!, `seed ${seed}, ${x}+${y}`);
    }
    expect(partialDeletes, "deletes made over writes taken from another node").toBeGreaterThan(50);
  });
});
