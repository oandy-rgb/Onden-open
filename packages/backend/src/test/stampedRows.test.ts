// The database form of a row's merge (spine/stampedMerge/rows.ts mergeRow) gives what the pure store gives (store.ts mergeStore) for the same writes: the same fields with the same heads, and the same
// answer to "does the row exist", for the cases of the merge tests (a row made again after a delete, what the deleter had seen, concurrent edits, a delete against an edit) and for random histories.
// No database.
import { describe, expect, it } from "vitest";
import { type Store, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, rowOf, seenAtDelete, writeField, STAR, addressKey } from "../spine/stampedMerge/store.js";
import { type Cell, type Stamp, type Unit, canonical, conflictsOf, rejectReason, stampKey } from "../spine/stampedMerge/unit.js";
import { heldOnlyByCreation, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { makeRng } from "./helpers/distSim/rng.js";

const T0 = 1_700_000_000_000;
const row = { table: "note", row: "n" };
const st = (origin: string, seq: number, wall: number, author = origin): Stamp => ({ origin, seq, wall, counter: 0, author, device: null });

/** What a database keeps of a row, from a store: `*` as `{}` or a tombstone; each field held whole on stamp rows (`own`), or, when every head of it is a creation value
 *  saying what the winner says, nothing of its own (`creation`: the value read from the row). Which of the two is rows.ts `heldOnlyByCreation`, the rule
 *  dbUnits.ts storeUnit stores by: a model of the database written apart from it drifted from it (issue #2129). */
function peerStateOf(store: Store): RowState {
  const star = store.get(addressKey({ ...row, field: STAR }));
  const creations = new Set((star ?? []).map((c) => stampKey(c.stamp)));
  const own = new Map<string, Unit>();
  const creation = new Map<string, string | null>();
  for (const f of fieldsOf(store, row.table, row.row)) {
    // a creation's value as a database holds it (rows.ts fieldsOf, dbUnits.ts readUnit): the creation's stamp, no saw, no meta (the store's copy carries the creation's)
    const unit = effectiveUnit(store, { ...row, field: f })!.map((c): Cell => {
      if (Object.keys(c.saw).length > 0 || !creations.has(stampKey(c.stamp))) return c;
      const { meta: _meta, ...value } = c;
      return value;
    });
    if (heldOnlyByCreation(unit, creations)) creation.set(f, unit[0]!.value as string);
    else own.set(f, unit);
  }
  return { star: star?.map((c): Cell => ({ ...c, value: c.deleted ? null : {} })), own, creation };
}
/** The same for each field's shown unit, as text. */
const shown = (units: Map<string, Unit>) => [...units].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, u]) => `${f}=${u.map((c) => `${c.stamp.origin}:${c.stamp.seq}:${canonical(c.value)}`).join("|")}`).join("\n");

function sameAs(a: Store, b: Store, label: string): void {
  // what a database holds of each side shows what that side's store shows (nothing lost in how the database keeps it)
  for (const [name, side] of [["first", a], ["second", b]] as const) {
    const view = rowOf(side, row.table, row.row), alone = mergeRow(undefined, peerStateOf(side));
    if ("rejected" in alone) throw new Error(`${label}: ${name} side alone rejected ${alone.rejected}`);
    expect(alone.exists, `${label}: ${name} side alone, exists`).toBe(view.exists);
    if (view.exists) expect(shown(alone.fields), `${label}: ${name} side alone, fields`).toBe(shown(view.fields));
  }
  const store = mergeStore(a, b).store;
  const view = rowOf(store, row.table, row.row);
  const merged = mergeRow(peerStateOf(a), peerStateOf(b));
  if ("rejected" in merged) throw new Error(`${label}: rejected ${merged.rejected}`);
  expect(merged.exists, `${label}: exists`).toBe(view.exists);
  if (view.exists) expect(shown(merged.fields), `${label}: fields`).toBe(shown(view.fields));
  // the other order gives the same
  const other = mergeRow(peerStateOf(b), peerStateOf(a));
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
  it("a delete against an edit, and a row made again after a delete (what the deleter had seen, what it had not)", () => {
    const base = made();
    const edited = writeField(base, { ...row, field: "title" }, st("a", 1, T0 + 5), { value: "edit before the delete" });
    const purged = deleteRow(edited, row, st("b", 1, T0 + 6), seenAtDelete(edited, "note", "n"));
    const again = createRow(new Map([...purged].filter(([k]) => k.endsWith("*"))), row, st("b", 2, T0 + 9), { title: "again", body: "b2" });
    sameAs(again, edited, "made again, the edit was seen");
    const unseen = writeField(base, { ...row, field: "title" }, st("c", 1, T0 + 5), { value: "unseen" });
    sameAs(again, unseen, "made again, an edit the deleter had not seen");
    sameAs(deleteRow(base, row, st("b", 1, T0 + 6)), writeField(base, { ...row, field: "body" }, st("a", 1, T0 + 7), { value: "late" }), "delete against an edit");
  });
  // A permanent delete says what it held of each unit (deleteSeen.ts; issue #2212), and the database's form of a row reads it as the store does.
  it("made again over a delete that held a later title edit of a device and not its earlier body edit: the body edit stays", () => {
    const base = made();
    const n1 = writeField(writeField(base, { ...row, field: "body" }, st("n1", 2, T0 + 2), { value: "n1's body" }), { ...row, field: "title" }, st("n1", 3, T0 + 3), { value: "n1's title" });
    const deleter = mergeStore(base, new Map([[addressKey({ ...row, field: "title" }), n1.get(addressKey({ ...row, field: "title" }))!]])).store;
    const purged = deleteRow(deleter, row, st("b", 1, T0 + 6), seenAtDelete(deleter, "note", "n"));
    const again = createRow(new Map([...purged].filter(([k]) => k.endsWith("*"))), row, st("b", 2, T0 + 9), { title: "again", body: "b2" });
    sameAs(again, n1, "the body edit the deleter had not held");
    const merged = mergeRow(peerStateOf(n1), peerStateOf(again));
    if ("rejected" in merged) throw new Error(merged.rejected);
    expect(merged.fields.get("body")!.map((c) => c.value).sort()).toEqual(["b2", "n1's body"]);
    expect(merged.fields.get("title")!.map((c) => c.value)).toEqual(["again"]);
  });
  it("made again over a delete that held a body edit and not the creation it replaced: the replaced value does not come back", () => {
    const n1 = writeField(createRow(new Map(), row, st("n1", 1, T0), { title: "t", body: "v0" }), { ...row, field: "body" }, st("n1", 2, T0 + 2), { value: "v1" });
    const deleter: Store = new Map([[addressKey({ ...row, field: "body" }), n1.get(addressKey({ ...row, field: "body" }))!]]);
    const purged = deleteRow(deleter, row, st("n3", 3, T0 + 6), seenAtDelete(deleter, "note", "n"));
    const again = createRow(new Map([...purged].filter(([k]) => k.endsWith("*"))), row, st("n2", 4, T0 + 9), { title: "t2", body: "b2" });
    sameAs(again, n1, "the creation value the ended edit had replaced");
    const merged = mergeRow(peerStateOf(n1), peerStateOf(again));
    if ("rejected" in merged) throw new Error(merged.rejected);
    expect(merged.fields.get("body")!.map((c) => c.value)).toEqual(["b2"]);
  });
  it("made again over a delete that held another device's body edit: a node that never got that edit does not show the creation value it replaced", () => {
    const n0 = createRow(new Map(), row, st("n0", 1, T0), { title: "t", body: "v0" });
    const n1 = writeField(n0, { ...row, field: "body" }, st("n1", 2, T0 + 2), { value: "v1" });
    const deleter: Store = new Map([[addressKey({ ...row, field: "body" }), n1.get(addressKey({ ...row, field: "body" }))!]]);
    const purged = deleteRow(deleter, row, st("n3", 3, T0 + 6), seenAtDelete(deleter, "note", "n"));
    const again = createRow(new Map([...purged].filter(([k]) => k.endsWith("*"))), row, st("n2", 4, T0 + 9), { title: "t2", body: "b2" });
    sameAs(again, n0, "the node that made the row and never got the edit");
    const merged = mergeRow(peerStateOf(n0), peerStateOf(again));
    if ("rejected" in merged) throw new Error(merged.rejected);
    expect(merged.fields.get("body")!.map((c) => c.value)).toEqual(["b2"]);
  });
  // Each shape a field can be held in (rows.ts heldOnlyByCreation), on one side and merged with another. Issue #2129: a row made again whose creation value wins
  // beside a write its maker had not seen (the store keeps both, the database stores both, the model of the database here kept only the write).
  it("every shape of a field: a creation value alone, two creations, a creation that wins or loses beside a write, a write beside an equal creation value", () => {
    const base = made();
    const title = { ...row, field: "title" };
    // B wrote the title without seeing A delete the row for good and make it again
    const byB = writeField(base, title, st("b", 1, T0 + 2), { value: "b's title" });
    const deleted = deleteRow(base, row, st("a", 1, T0 + 3), seenAtDelete(base, "note", "n"));
    const again = createRow(new Map([...deleted].filter(([k]) => k.endsWith("*"))), row, st("a", 2, T0 + 4), { title: "made again", body: "x" });
    const winsBeside = mergeStore(again, byB).store; // title: A's creation value wins, B's write a head beside it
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
    for (const seed of [1162341960, 897591849, 1769478350]) twoNodeHistoryAgrees(seed);
  });
  it("random histories of two nodes agree with the store", () => {
    for (let seed = 1; seed <= 60; seed++) twoNodeHistoryAgrees(seed);
  });
});

/** Two nodes write, delete and make again one row for six rounds from `seed`, merging now and then; the database's merge must show what the store shows. */
function twoNodeHistoryAgrees(seed: number): void {
  const rng = makeRng(seed);
  let a = made(), b = made(), clock = T0;
  const seq = { a: 0, b: 0 };
  for (let i = 0; i < 6; i++) {
    for (const who of ["a", "b"] as const) {
      const s = st(who, ++seq[who], clock += 1 + rng.int(3));
      const target = who === "a" ? a : b;
      const op = rowOf(target, "note", "n").exists || rng.chance(0.5) ? rng.int(10) : 9; // a database writes a field only of a row it holds
      const exists = rowOf(target, "note", "n").exists;
      const next = !exists && op < 8 ? target : op < 4 ? writeField(target, { ...row, field: "title" }, s, { value: `${who}${i}` })
        : op < 7 ? writeField(target, { ...row, field: "body" }, s, { value: `${who}b${i}` })
        : op < 8 ? deleteRow(target, row, s, seenAtDelete(target, "note", "n"))
        : op < 9 && rowOf(target, "note", "n").exists === false ? createRow(new Map([...target].filter(([k]) => k.endsWith("*"))), row, s, { title: `${who}new${i}`, body: "x" })
        : target;
      if (who === "a") a = next; else b = next;
    }
    if (rng.chance(0.3)) { a = mergeStore(a, b).store; }
  }
  try { sameAs(a, b, `seed ${seed}`); } catch (e) { if (process.env.DBG) { const j = (st: RowState) => JSON.stringify({ star: st.star, own: [...st.own], creation: [...st.creation] }); console.log('A', j(peerStateOf(a))); console.log('B', j(peerStateOf(b))); } throw e; }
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

describe("a unit a foreign key empties (dbUnits.ts clearedOnDelete; review of PR #1853, round 9, point 1)", () => {
  const c = st("A", 1, T0 - 10), s = st("A", 3, T0), t = st("B", 4, T0 + 5);
  const star: Cell[] = [{ stamp: c, saw: {}, deleted: false, value: {} }];
  const side = (field: string, cells: Array<{ stamp: Stamp; value: string | null }>): RowState =>
    ({ star, own: new Map([[field, cells.map((x): Cell => ({ stamp: x.stamp, saw: { A: 1 }, deleted: false, value: x.value }))]]), creation: new Map() });
  const task = new Map([["task", { composite: false, columns: ["task_id"] }]]);
  const detached = new Map([["detached", { composite: true, columns: ["detached_note_id"] }]]);
  const shown = (m: ReturnType<typeof mergeRow>, field: string) => ("rejected" in m ? m : m.fields.get(field)!.map((x) => `${x.stamp.origin}:${x.stamp.seq}:${String(x.value)}`));
  it("one write held with its id and with NULL (the database emptied it): no clash, either way round, the copy with the id is kept", () => {
    const named = side("task", [{ stamp: s, value: "T" }]), emptied = side("task", [{ stamp: s, value: null }]);
    expect(shown(mergeRow(named, emptied, task), "task")).toEqual(["A:3:T"]);
    expect(shown(mergeRow(emptied, named, task), "task")).toEqual(["A:3:T"]);
    // the same in a composite: only the declared column may differ
    const a = side("detached", [{ stamp: s, value: `{"detached_tags": ["x"], "detached_note_id": "D"}` }]), b = side("detached", [{ stamp: s, value: `{"detached_tags": ["x"], "detached_note_id": null}` }]);
    expect(shown(mergeRow(a, b, detached), "detached")).toEqual([`A:3:{"detached_tags": ["x"], "detached_note_id": "D"}`]);
    expect(shown(mergeRow(b, a, detached), "detached")).toEqual([`A:3:{"detached_tags": ["x"], "detached_note_id": "D"}`]);
  });
  it("without the declaration, or two different ids, or another column that differs: still refused", () => {
    expect(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: s, value: null }]))).toEqual({ rejected: "same-stamp-different-content", unit: "task" });
    expect(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: s, value: "U" }]), task)).toEqual({ rejected: "same-stamp-different-content", unit: "task" });
    expect(mergeRow(side("detached", [{ stamp: s, value: `{"detached_tags": ["x"], "detached_note_id": "D"}` }]), side("detached", [{ stamp: s, value: `{"detached_tags": ["y"], "detached_note_id": null}` }]), detached))
      .toEqual({ rejected: "same-stamp-different-content", unit: "detached" });
  });
  it("a NULL that is a write of its own (another stamp) is a write like any other: the later wins", () => {
    expect((shown(mergeRow(side("task", [{ stamp: s, value: "T" }]), side("task", [{ stamp: t, value: null }]), task), "task") as string[])[0]).toBe("B:4:null");
  });
});

