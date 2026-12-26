// The database form of a row's merge (spine/stampedMerge/rows.ts mergeRow) gives what the pure store gives (store.ts mergeStore) for the same writes: the same fields with the same heads, and the same
// answer to "does the row exist", for the cases of the merge tests (concurrent edits, a delete against an edit, a row made on two nodes) and for random histories.
// A row made again over a permanent delete is not compared here field by field (the database form stores a creation's values in the row, not in `*`, and the
// store keeps every life event): both keep generations since batch 3 of the permanent-delete redesign (migration 262); rows.ts's own laws over such histories are in
// stampedMergeAlgebra, and the database's results in its integration tests (stampedRowsOnRemadeNote and the others of the proposal's §6.3). No database.
import { describe, expect, it } from "vitest";
import { type ConflictRules, type Store, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, rowOf, writeField, STAR, addressKey } from "../spine/stampedMerge/store.js";
import { type Cell, type ConflictRule, type Stamp, type Unit, canonical, conflictsOf, rejectReason, stampKey } from "../spine/stampedMerge/unit.js";
import { heldOnlyByCreation, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { PROPS_SEED, fixedCase } from "./helpers/propsConfig.js";

const T0 = 1_700_000_000_000;
const row = { table: "note", row: "n" };
const st = (origin: string, seq: number, wall: number, author = origin): Stamp => ({ origin, seq, wall, counter: 0, author, device: null });

/** What a database keeps of a row, from a store: `*` as `{}` or a tombstone; each field held whole on stamp rows (`own`), or, when every head of it is a creation value
 *  saying what the winner says, nothing of its own (`creation`: the value read from the row). Which of the two is rows.ts `heldOnlyByCreation`, the rule
 *  dbUnits.ts storeUnit stores by: a model of the database written apart from it drifted from it (issue #2129). */
function peerStateOf(store: Store, rule: ConflictRule = "keep"): RowState {
  const star = store.get(addressKey({ ...row, field: STAR }));
  const creations = new Set((star ?? []).map((c) => stampKey(c.stamp)));
  const own = new Map<string, Unit>();
  const creation = new Map<string, string | null>();
  for (const f of fieldsOf(store, row.table, row.row)) {
    // a creation's value as a database holds it (rows.ts fieldsOf, dbUnits.ts readUnit): the creation's stamp, no saw, no meta (the store's copy carries the creation's)
    // a row this node holds dead: what is left of a field is the cells nothing ended (store.ts rescue), stored as they are
    const unit = (effectiveUnit(store, { ...row, field: f }, () => rule) ?? store.get(addressKey({ ...row, field: f })) ?? []).map((c): Cell => {
      if (Object.keys(c.saw).length > 0 || !creations.has(stampKey(c.stamp))) return c;
      const { meta: _meta, ...value } = c;
      return value;
    });
    if (!unit.length) continue;
    if (heldOnlyByCreation(unit, creations)) creation.set(f, unit[0]!.value as string);
    else own.set(f, unit);
  }
  return { star: star?.map((c): Cell => ({ ...c, value: c.deleted ? null : {} })), own, creation };
}
/** The same for each field's shown unit, as text. */
const shown = (units: Map<string, Unit>) => [...units].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, u]) => `${f}=${u.map((c) => `${c.stamp.origin}:${c.stamp.seq}:${canonical(c.value)}`).join("|")}`).join("\n");

function sameAs(a: Store, b: Store, label: string, rule: ConflictRule = "keep"): void {
  const rules: ConflictRules = () => rule;
  // what a database holds of each side shows what that side's store shows (nothing lost in how the database keeps it)
  for (const [name, side] of [["first", a], ["second", b]] as const) {
    const view = rowOf(side, row.table, row.row, rules), alone = mergeRow(undefined, peerStateOf(side, rule), rule);
    if ("rejected" in alone) throw new Error(`${label}: ${name} side alone rejected ${alone.rejected}`);
    expect(alone.exists, `${label}: ${name} side alone, exists`).toBe(view.exists);
    if (view.exists) expect(shown(alone.fields), `${label}: ${name} side alone, fields`).toBe(shown(view.fields));
  }
  const store = mergeStore(a, b, undefined, rules).store;
  const view = rowOf(store, row.table, row.row, rules);
  const merged = mergeRow(peerStateOf(a, rule), peerStateOf(b, rule), rule);
  if ("rejected" in merged) throw new Error(`${label}: rejected ${merged.rejected}`);
  expect(merged.exists, `${label}: exists`).toBe(view.exists);
  if (view.exists) expect(shown(merged.fields), `${label}: fields`).toBe(shown(view.fields));
  // the other order gives the same
  const other = mergeRow(peerStateOf(b, rule), peerStateOf(a, rule), rule);
  if (rule === "later-wins") for (const [f, u] of merged.fields) expect(u, `${label}: ${f} keeps one head`).toHaveLength(1);
  if ("rejected" in other) throw new Error(`${label}: rejected ${other.rejected}`);
  expect(shown(other.fields), `${label}: other order`).toBe(shown(merged.fields));
}

/** The row as both nodes start: made once by another node. */
const made = (): Store => createRow(new Map(), row, st("s", 1, T0), { title: "t", body: "b" });

describe("a row's merge on a database equals the pure store's", () => {
  it("two edits of different fields, and of one field", () => {
    const base = made();
    sameAs(writeField(base, { ...row, field: "title" }, st("a", 1, T0 + 1), { value: "A" }), writeField(base, { ...row, field: "body" }, st("b", 1, T0 + 2), { value: "B" }), "different fields");
    sameAs(writeField(base, { ...row, field: "title" }, st("a", 1, T0 + 1), { value: "A" }), writeField(base, { ...row, field: "title" }, st("b", 1, T0 + 2), { value: "B" }), "one field");
  });
  it("a delete against an edit", () => {
    const base = made();
    sameAs(deleteRow(base, row, st("b", 1, T0 + 6)), writeField(base, { ...row, field: "body" }, st("a", 1, T0 + 7), { value: "late" }), "delete against an edit");
  });
  // Each shape a field can be held in (rows.ts heldOnlyByCreation), on one side and merged with another. Issue #2129: a creation value that wins beside a write
  // its maker had not seen (the store keeps both, the database stores both, the model of the database here kept only the write). The store makes that shape
  // from the row made on two nodes (one of them wrote the title over its own creation); the issue found it on a row made again over a delete, which the store
  // now keeps as another generation (file header).
  it("every shape of a field: a creation value alone, two creations, a creation that wins or loses beside a write, a write beside an equal creation value", () => {
    const base = made();
    const title = { ...row, field: "title" };
    const byB = writeField(base, title, st("b", 1, T0 + 2), { value: "b's title" });
    // D made the row and wrote its title; A made the same id later without hearing of D
    const byBOwn = writeField(createRow(new Map(), row, st("d", 1, T0 + 1), { title: "d made", body: "x" }), title, st("d", 2, T0 + 2), { value: "d's title" });
    const again = createRow(new Map(), row, st("a", 2, T0 + 4), { title: "made again", body: "x" });
    const winsBeside = mergeStore(again, byBOwn).store; // title: A's creation value wins, D's write a head beside it
    sameAs(winsBeside, base, "a creation value that wins beside a write, against the row as made");
    sameAs(winsBeside, byB, "a creation value that wins beside a write, against the write");
    sameAs(base, winsBeside, "the other side holds it");
    // C wrote later without having seen the new creation: C's write wins, the creation value a head beside it, with another value and with the same
    const byC = (value: string) => writeField(base, title, st("c", 1, T0 + 9), { value });
    sameAs(mergeStore(again, byC("c's title")).store, byB, "a creation value that loses beside a write");
    sameAs(mergeStore(again, byC("made again")).store, byB, "a write beside a creation value saying the same");
    // the same row made on two nodes (a derived id): both creations are heads of `*`, every field follows both
    const twice = (x: string, y: string) => mergeStore(createRow(new Map(), row, st("p", 1, T0 + 1), { title: x, body: "b" }), createRow(new Map(), row, st("q", 1, T0 + 2), { title: y, body: "b" })).store;
    sameAs(twice("same", "same"), byB, "two creations saying the same");
    sameAs(twice("one", "other"), byB, "two creations saying different things");
    sameAs(base, byB, "a creation value alone, against a write");
  });
  it("the histories fresh seeds found (issue #2129): a row made again whose creation value wins beside a write", () => {
    for (const seed of [1162341960, 897591849, 1769478350]) twoNodeHistoryAgrees(fixedCase(seed, "the histories fresh seeds found for issue #2129"));
  });
  it("random histories of two nodes agree with the store", () => {
    const first = PROPS_SEED;
    for (let seed = first; seed < first + 60; seed++) twoNodeHistoryAgrees(seed);
  });
  // a table that keeps only the later write (dbUnits.ts RowSource `conflicts`, unit.ts settleHeads): the database's merge and the store's settle alike
  it("later-wins: the cases above and random histories agree with the store, each field one head", () => {
    const base = made(), title = { ...row, field: "title" };
    sameAs(writeField(base, title, st("a", 1, T0 + 1), { value: "A" }), writeField(base, title, st("b", 1, T0 + 2), { value: "B" }), "one field, later wins", "later-wins");
    const twice = (x: string, y: string) => [createRow(new Map(), row, st("p", 1, T0 + 1), { title: x, body: "b" }), createRow(new Map(), row, st("q", 1, T0 + 2), { title: y, body: "b" })] as const;
    sameAs(...twice("one", "other"), "the row made on two nodes", "later-wins");
    const [p, q] = twice("one", "other");
    sameAs(writeField(p, title, st("p", 2, T0 + 9), { value: "p later" }, "person", () => "later-wins"), q, "a write over one creation against the other creation", "later-wins");
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 60; seed++) twoNodeHistoryAgrees(seed, "later-wins");
  });
});

/** Two nodes write one row for six rounds from `seed`, merging now and then; the database's merge must show what the store shows. */
function twoNodeHistoryAgrees(seed: number, rule: ConflictRule = "keep"): void {
  const rules: ConflictRules = () => rule;
  const rng = makeRng(seed);
  let a = made(), b = made(), clock = T0;
  const seq = { a: 0, b: 0 };
  for (let i = 0; i < 6; i++) {
    for (const who of ["a", "b"] as const) {
      const s = st(who, ++seq[who], clock += 1 + rng.int(3));
      const target = who === "a" ? a : b;
      const op = rowOf(target, "note", "n").exists || rng.chance(0.5) ? rng.int(10) : 9; // a database writes a field only of a row it holds
      const exists = rowOf(target, "note", "n").exists;
      // no permanent delete: the database does not keep generations yet (file header)
      const next = !exists ? target : op < 4 ? writeField(target, { ...row, field: "title" }, s, { value: `${who}${i}` }, "person", rules)
        : op < 8 ? writeField(target, { ...row, field: "body" }, s, { value: `${who}b${i}` }, "person", rules)
        : target;
      if (who === "a") a = next; else b = next;
    }
    if (rng.chance(0.3)) { a = mergeStore(a, b, undefined, rules).store; }
  }
  try { sameAs(a, b, `seed ${seed}`, rule); } catch (e) { if (process.env.DBG) { const j = (st: RowState) => JSON.stringify({ star: st.star, own: [...st.own], creation: [...st.creation] }); console.log('A', j(peerStateOf(a))); console.log('B', j(peerStateOf(b))); } throw e; }
}

// Review of PR #1853, rounds 6 and 7: a side that does not hold the row (only its stamps: a row that went with its note) has no values. The same write seen with a value on
// one side and without on the other is not "the same stamp with other content", and the copy with the value is kept (round 7, point 4). A cell without a value is a stamp,
// never a value (round 7, point 3): the stamps merge as always (so both nodes end with the same), and what the column shows is the winner among the cells with a value.
describe("a copy of a write without its value (unit.ts `valueless`: a mark of the cell, kept and sent as such; review of PR #1853, round 8)", () => {
  const c = st("A", 1, T0 - 10), s0 = st("B", 2, T0 - 5), s = st("A", 3, T0);
  const star: Cell[] = [{ stamp: c, saw: {}, deleted: false, value: {} }];
  type X = { stamp: Stamp; value: string | null; bare?: true };
  const side = (cells: X[], field = "anchor"): RowState =>
    ({ star, own: new Map([[field, cells.map((x): Cell => ({ stamp: x.stamp, saw: { A: 1 }, deleted: false, value: x.value, ...(x.bare ? { valueless: true as const } : {}) }))]]), creation: new Map() });
  const merged = (m: ReturnType<typeof mergeRow>, field = "anchor") => ("rejected" in m ? m : {
    stamps: m.fields.get(field)!.map((x) => `${x.stamp.origin}:${x.stamp.seq}:${x.valueless ? "(no value)" : String(x.value)}`),
    conflicts: conflictsOf(m.fields.get(field)!).map((x) => String(x.value)),
    events: m.events.filter((e) => e.field === field).map((e) => String(e.result.unit[0]!.value)),
  });
  it("the same write with and without its value merges, either way round, into the copy with the value", () => {
    const held = side([{ stamp: s, value: "x1" }]), bare = side([{ stamp: s, value: null, bare: true }]);
    expect(merged(mergeRow(held, bare))).toEqual({ stamps: ["A:3:x1"], conflicts: [], events: [] });
    expect(merged(mergeRow(bare, held))).toEqual({ stamps: ["A:3:x1"], conflicts: [], events: ["x1"] });
  });
  it("a write without its value stays marked through the merge, either way round: never a NULL, never a conflict to show, and no event says it was taken", () => {
    const held = side([{ stamp: s0, value: "x0" }]), bare = side([{ stamp: s, value: null, bare: true }]);
    // concurrent (neither saw the other): both stay as heads; the winner says no value, so nothing new is shown
    const want = { stamps: ["A:3:(no value)", "B:2:x0"], conflicts: ["x0"], events: [] };
    expect(merged(mergeRow(held, bare))).toEqual(want);
    expect(merged(mergeRow(bare, held))).toEqual(want);
  });
  it("only copies without values: the stamps stay, each marked, and nothing is shown", () => {
    const one = side([{ stamp: s0, value: null, bare: true }]), other = side([{ stamp: s, value: null, bare: true }]);
    expect(merged(mergeRow(one, other))).toEqual({ stamps: ["A:3:(no value)", "B:2:(no value)"], conflicts: [], events: [] });
    expect(merged(mergeRow(other, one))).toEqual({ stamps: ["A:3:(no value)", "B:2:(no value)"], conflicts: [], events: [] });
  });
  it("the same write with two different values is still refused, and a NULL is a value", () => {
    expect(mergeRow(side([{ stamp: s, value: "x1" }]), side([{ stamp: s, value: "x2" }]))).toEqual({ rejected: "same-stamp-different-content", unit: "anchor" });
    expect(mergeRow(side([{ stamp: s, value: "x1" }]), side([{ stamp: s, value: null }]))).toEqual({ rejected: "same-stamp-different-content", unit: "anchor" });
  });
  it("a mark on a tombstone, on a value or on a field's tombstone is not the format", () => {
    expect(rejectReason({ stamp: s, saw: { A: 1 }, deleted: true, value: null, valueless: true })).toBe("malformed");
    expect(rejectReason({ stamp: s, saw: { A: 1 }, deleted: false, value: "x", valueless: true })).toBe("malformed");
    expect(mergeRow(undefined, { star, own: new Map([["anchor", [{ stamp: s, saw: { A: 1 }, deleted: true, value: null }]]]), creation: new Map() })).toEqual({ rejected: "malformed", unit: "anchor" });
  });
});

describe("a column that names another row (migration 265: no foreign key empties it, so one write says one id on every node)", () => {
  const c = st("A", 1, T0 - 10), s = st("A", 3, T0), t = st("B", 4, T0 + 5);
  const star: Cell[] = [{ stamp: c, saw: {}, deleted: false, value: {} }];
  const side = (field: string, cells: Array<{ stamp: Stamp; value: string | null }>): RowState =>
    ({ star, own: new Map([[field, cells.map((x): Cell => ({ stamp: x.stamp, saw: { A: 1 }, deleted: false, value: x.value }))]]), creation: new Map() });
  const shown = (m: ReturnType<typeof mergeRow>, field: string) => ("rejected" in m ? m : m.fields.get(field)!.map((x) => `${x.stamp.origin}:${x.stamp.seq}:${String(x.value)}`));
  it("one write held with its id and with NULL is two contents under one stamp: refused, as for any unit (nothing empties a column without a write)", () => {
    expect(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: s, value: null }]))).toEqual({ rejected: "same-stamp-different-content", unit: "task" });
    expect(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: s, value: "U" }]))).toEqual({ rejected: "same-stamp-different-content", unit: "task" });
  });
  it("a NULL that is a write of its own (another stamp) is a write like any other: the later wins", () => {
    expect((shown(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: t, value: null }])), "task") as string[])[0]).toBe("B:4:null");
  });
});


// A removal of a row that hangs on notes held what its `seen` names of each unit (rows.ts nowOf). Every answer the merge gives about those writes agrees: the
// fields of a row that stands, what is left of one that is gone (`leftOver`), and whether anything of the row is still there to keep (`star`).
describe("a removal of a hanging row drops what it had seen, wherever the merge asks", () => {
  const cell = (origin: string, seq: number, wall: number, more: Partial<Cell> = {}): Cell => ({ stamp: st(origin, seq, wall), saw: {}, deleted: false, value: {}, ...more });
  const removal = (saw: Cell["saw"], value: Record<string, number>): Cell => cell("a", 5, T0 + 9, { saw, deleted: true, value: null, meta: { seen: { value } } });
  const child = "child:node_attributes:n/colour:";

  // what the note's delete says it held decides (dbRows.ts holdWhatHangsOnOwnPurge): a row that was gone where the note was deleted is not in it (issue #3454)
  it.each([
    ["a delete that held the removal ends it: nothing is kept", { [`${child}*`]: { a: 5, x: 1 } }, 0],
    ["a delete made where the row was gone does not name it: the removal is kept, and nothing else", { [`${child}value`]: { a: 5, x: 2 } }, 1],
  ])("a removal of a row whose note is deleted for good: %s", (_, held, kept) => {
    const gone = removal({ x: 1 }, { x: 2 });
    const noteDelete = cell("b", 1, T0 + 10, { deleted: true, value: null, meta: { seen: held } });
    const hung = { gen: 1, deaths: { first: [noteDelete], child } };
    const value = cell("x", 2, T0 + 2, { saw: { x: 1 }, value: "old" });
    const remover: RowState = { star: [gone], own: new Map(), creation: new Map() };
    const holder: RowState = { star: [gone], own: new Map([["value", [value]]]), creation: new Map() };
    for (const [local, incoming] of [[remover, holder], [holder, remover], [holder, holder]] as const) {
      const m = mergeRow(local, incoming, "keep", hung);
      if ("rejected" in m) throw new Error(m.rejected);
      expect(m.star).toEqual(kept ? [gone] : []);
      expect(m.exists).toBe(false);
      expect(m.leftOver).toEqual([]);
    }
  });

  // the removal no longer counts as a `*` (its note's delete held it) while another node's creation stands: what it had seen of the fields stays gone
  it("a removal its note's delete ended still drops what it had seen, beside a creation that stands", () => {
    const gone = removal({ x: 1 }, { x: 2 }), apart = cell("y", 1, T0 + 2);
    const noteDelete = cell("b", 1, T0 + 10, { deleted: true, value: null, meta: { seen: { [`${child}*`]: { a: 5 } } } });
    const value = cell("x", 2, T0 + 2, { saw: { x: 1 }, value: "old" });
    const side: RowState = { star: [gone, apart], own: new Map([["value", [value]]]), creation: new Map() };
    const m = mergeRow(undefined, side, "keep", { gen: 1, deaths: { first: [noteDelete], child } });
    if ("rejected" in m) throw new Error(m.rejected);
    expect(m.exists).toBe(true);
    expect(m.fields.get("value") ?? []).toEqual([]);
  });

  it("a creation value the removal had held is not left over, one it had not held is", () => {
    const made = cell("x", 1, T0 + 1), apart = cell("y", 1, T0 + 2);
    const gone = removal({}, { x: 1 });
    for (const [creation, value, left] of [[made, "held", []], [apart, "unseen", ["unseen"]]] as const) {
      const side: RowState = { star: [gone, creation], own: new Map(), creation: new Map([["value", value]]) };
      const m = mergeRow(undefined, side, "keep", { gen: 1 });
      if ("rejected" in m) throw new Error(m.rejected);
      expect(m.exists).toBe(false);
      expect(m.leftOver.flatMap((x) => x.cells.map((c) => c.value))).toEqual(left);
    }
  });
  // the note was deleted for good and made again: the removal and the creation are of the first generation, the row shows the second
  it("of an earlier generation too: a creation value the removal had held is no rescue of it, one it had not held is", () => {
    const made = cell("x", 1, T0 + 1), again = cell("y", 1, T0 + 2, { gen: 2 }), gone = removal({}, { x: 1 }), apart = cell("z", 1, T0 + 3);
    for (const [creation, value, rescued] of [[made, "held", []], [apart, "unseen", ["unseen"]]] as const) {
      const before: RowState = { star: [gone, creation], own: new Map(), creation: new Map([["value", value]]) };
      const after: RowState = { star: [again], own: new Map(), creation: new Map([["value", "new"]]) };
      for (const [local, incoming] of [[before, after], [after, before]] as const) {
        const m = mergeRow(local, incoming, "keep", { gen: 2 });
        if ("rejected" in m) throw new Error(m.rejected);
        expect(m.fields.get("value")?.map((c) => c.value)).toEqual(["new"]);
        expect((m.earlier.get("value") ?? []).map((c) => c.value)).toEqual(rescued);
      }
    }
  });
});

// A copy of a creation's value (no `saw`, no `meta`) is nobody's value once a `*` of its generation has seen that creation and the creation is no head any more
// (rows.ts `copyEnded`, the rule of SQL sync_stamp_is_replaced_copy), also while the row is not shown: a removal that had not held the copy has still seen the
// creation. The same when the delete of the row's note held the creation: it names the creation, not the copy (the copies were cleared, migration 338). Left beside it, the copy would travel without its creation and the whole bundle be refused.
describe("a copy of a replaced creation ends on a hanging row, shown or not", () => {
  const cell = (origin: string, seq: number, wall: number, more: Partial<Cell> = {}): Cell => ({ stamp: st(origin, seq, wall), saw: {}, deleted: false, value: {}, ...more });
  const removal = (saw: Cell["saw"]): Cell => cell("a", 5, T0 + 9, { saw, deleted: true, value: null, meta: { seen: {} } });
  const made = cell("b", 1, T0 + 1), copy = cell("b", 1, T0 + 1, { value: "from b" });
  const holder = (star: Cell[], value: Cell): RowState => ({ star, own: new Map([["value", [value]]]), creation: new Map() });
  const leftAfter = (x: RowState, y: RowState) => {
    const m = mergeRow(x, y, "keep", { gen: 1 });
    if ("rejected" in m) throw new Error(m.rejected);
    return m.leftOver.flatMap((l) => l.cells.map((c) => c.value));
  };
  const bothWays = (x: RowState, y: RowState) => [leftAfter(x, y), leftAfter(y, x)];
  const bare = (star: Cell[]): RowState => ({ star, own: new Map(), creation: new Map() });

  it("the removal had seen the creation and its `seen` names nothing of the copy: the copy is gone, either way round", () => {
    expect(bothWays(bare([removal({ b: 1 })]), holder([made], copy))).toEqual([[], []]);
  });
  // the note was deleted for good by a node that held the creation and no copy, then made again (generation 2): the copy another node still holds ends with its
  // creation, not kept as the dead generation's rescue beside the creation the delete held
  it("the note's delete held the creation and names nothing of the copy: the copy is gone, not the note's rescue", () => {
    const child = "child:node_attributes:n/colour:";
    const noteDelete = cell("c", 9, T0 + 10, { deleted: true, value: null, meta: { seen: { [`${child}*`]: { b: 1 } } } });
    const hung = { gen: 2, deaths: { first: [noteDelete], child } };
    for (const [local, incoming] of [[bare([made]), holder([made], copy)], [holder([made], copy), bare([made])], [undefined, holder([made], copy)]] as const) {
      const m = mergeRow(local, incoming, "keep", hung);
      if ("rejected" in m) throw new Error(m.rejected);
      expect([...m.earlier.values()].flat().map((c) => c.value)).toEqual([]);
      expect(m.leftOver.flatMap((l) => l.cells.map((c) => c.value))).toEqual([]);
    }
    // a delete whose `seen` does not name the creation (it held none of this row) ends neither: the copy stays, the note's rescue
    const unseen = { gen: 2, deaths: { first: [cell("c", 9, T0 + 10, { deleted: true, value: null, meta: { seen: {} } })], child } };
    for (const [local, incoming] of [[bare([made]), holder([made], copy)], [holder([made], copy), bare([made])], [undefined, holder([made], copy)]] as const) {
      const m = mergeRow(local, incoming, "keep", unseen);
      if ("rejected" in m) throw new Error(m.rejected);
      expect([...m.earlier.values()].flat().map((c) => c.value)).toEqual(["from b"]);
    }
    // a real write the delete had not held stays the note's rescue
    const written = cell("b", 2, T0 + 2, { saw: { b: 1 }, value: "written" });
    const m = mergeRow(undefined, holder([made], written), "keep", hung);
    if ("rejected" in m) throw new Error(m.rejected);
    expect([...m.earlier.values()].flat().map((c) => c.value)).toEqual(["written"]);
  });
  it("kept: a copy whose creation no `*` has seen, one of a creation the removal had not seen, and a real write", () => {
    // the creation has not arrived: nothing covers the copy
    expect(bothWays(bare([removal({})]), holder([removal({})], copy))).toEqual([["from b"], ["from b"]]);
    // concurrent with the removal: the creation is still a head
    expect(bothWays(bare([removal({ x: 1 })]), holder([made], copy))).toEqual([["from b"], ["from b"]]);
    const written = cell("b", 1, T0 + 1, { saw: { x: 1 }, value: "written" });
    expect(bothWays(bare([removal({ b: 1 })]), holder([made], written))).toEqual([["written"], ["written"]]);
  });
});

// Every `*` of a hanging row was ended by its note's delete while a write of it is left (rows.ts `mergeRow`, `carriers`): the `*` kept to carry that write are those
// of the nodes the write itself names (its own stamp, or its `saw`), whichever of them a node holds, so every node keeps the same ones.
describe("an ended row a left write keeps: the `*` it was made over, not every `*` held", () => {
  const cell = (origin: string, seq: number, wall: number, more: Partial<Cell> = {}): Cell => ({ stamp: st(origin, seq, wall), saw: {}, deleted: false, value: {}, ...more });
  const child = "child:node_attributes:n/colour:";
  const byA = cell("a", 1, T0 + 1), byB = cell("b", 1, T0 + 2), byZ = cell("z", 1, T0 + 3);
  const all = [byA, byB, byZ];
  // the note's delete held every creation and nothing of `value`
  const hung = { gen: 1, deaths: { first: [cell("d", 9, T0 + 10, { deleted: true, value: null, meta: { seen: { [`${child}*`]: { a: 1, b: 1, z: 1 } } } })], child } };
  const keptStar = (own: Map<string, Cell[]>, star: Cell[] = all) => {
    const m = mergeRow(undefined, { star, own, creation: new Map() }, "keep", hung);
    if ("rejected" in m) throw new Error(m.rejected);
    return m.star.map((c) => stampKey(c.stamp)).sort();
  };
  const keys = (...cs: Cell[]) => cs.map((c) => stampKey(c.stamp)).sort();

  it("a write that saw one creation keeps that one", () => {
    expect(keptStar(new Map([["value", [cell("c", 1, T0 + 4, { saw: { b: 1 }, value: "by c" })]]]))).toEqual(keys(byB));
  });
  it("two writes each over another creation keep both, and not the third", () => {
    const overA = cell("c", 1, T0 + 4, { saw: { a: 1 }, value: "over a" }), overB = cell("e", 1, T0 + 5, { saw: { b: 1 }, value: "over b" });
    expect(keptStar(new Map([["value", [overA, overB]]]))).toEqual(keys(byA, byB));
  });
  // a creation's copy of a field ends with its creation (rows.ts copyEnded); a key of a JSON column does not, so it is one left under the creation's stamp
  it("a write under a creation's own stamp keeps that creation", () => {
    expect(keptStar(new Map([["value:k", [cell("b", 1, T0 + 2, { saw: {}, value: "from b" })]]]))).toEqual(keys(byB));
  });
  it("a write that names none of them (a JSON key's first write: an empty `saw`) keeps every one", () => {
    expect(keptStar(new Map([["value:k", [cell("c", 1, T0 + 4, { saw: {}, meta: {}, value: "first" })]]]))).toEqual(keys(...all));
  });
  it("a set-aside is no write of the row: with nothing else left, nothing is kept", () => {
    const aside = cell("c", 2, T0 + 6, { saw: {}, value: null, meta: { items: [{ gen: 1, field: `${child}value`, saw: { c: 1 } }] } });
    expect(keptStar(new Map([["*dismissed", [aside]]]))).toEqual([]);
  });
});
