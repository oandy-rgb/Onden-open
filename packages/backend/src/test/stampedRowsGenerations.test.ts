// The database form of a row's merge (spine/stampedMerge/rows.ts mergeRow) against the pure store (store.ts) on what the earlier generations of a row made again
// leave behind (permanent-delete redesign §2.4, §2.11; the owner's Q1): a write of the first generation that its delete had NOT held is never shown and is the rescue
// list's (the store: `rescue`; rows.ts: `earlier`, which dbRows.ts reports and stores); one its delete held is ended, in both. stampedMergeAlgebra
// compares what the two show, which these writes never are, so it could not tell the two apart here. Each case with its control. No database.
import { describe, expect, it } from "vitest";
import { type Store, createRow, deleteRow, mergeStore, rescue, writeField } from "../spine/stampedMerge/store.js";
import { type Cell, type Stamp, stampKey } from "../spine/stampedMerge/unit.js";
import { type HungGens, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";

const T0 = 1_700_000_000_000;
const row = { table: "note", row: "n" };
const st = (origin: string, seq: number): Stamp => ({ origin, seq, wall: T0 + seq * 10 + (origin === "B" ? 5 : 0), counter: 0, author: origin, device: null });
const title = { ...row, field: "title" };

/** A makes N (title "t") and B takes it; A changes the title (A:2) and B changes it without seeing A's (B:1); A deletes N for good having held its own change only,
 *  then makes it again (generation 2, title "t2"). The store's history, and each node's database form of it. */
function history() {
  const made = createRow(new Map(), row, st("A", 1), { title: "t" });
  const onA = writeField(made, title, st("A", 2), { value: "A's" });
  const onB = writeField(made, title, st("B", 1), { value: "B's" });
  const again = createRow(deleteRow(onA, row, st("A", 3)), row, st("A", 4), { title: "t2" });
  const store: Store = mergeStore(again, onB).store;
  // the database forms: A holds the delete beside the new creation and no field unit of the first generation (its purge took them; the new title follows its
  // creation); B holds the first generation alive, with both changes as heads of the title. A delete says what it held per unit (migration 275's `meta.seen`).
  const c = (s: Stamp, gen: number, extra: Partial<Cell> = {}): Cell => ({ stamp: s, saw: {}, deleted: false, value: {}, gen, ...extra });
  const local: RowState = {
    star: [c(st("A", 4), 2), c(st("A", 3), 1, { deleted: true, value: null, saw: { A: 1 }, meta: { seen: { title: { A: 2 } } } })],
    own: new Map(), creation: new Map([["title", "t2"]]),
  };
  const incoming: RowState = {
    star: [c(st("A", 1), 1)],
    own: new Map([["title", [c(st("B", 1), 1, { value: "B's", saw: { A: 1 } }), c(st("A", 2), 1, { value: "A's", saw: { A: 1 } })]]]),
    creation: new Map(),
  };
  return { store, local, incoming };
}

describe("an earlier generation's writes, in the database form and the store", () => {
  it("the write the delete had not held is the rescue list's in both, never shown; the one it held is ended in both", () => {
    const { store, local, incoming } = history();
    const r = mergeRow(local, incoming);
    if ("rejected" in r) throw new Error(r.rejected);
    expect(r.exists).toBe(true);
    expect(r.fields.get("title")!.map((x) => x.value), "shown: the second generation's title").toEqual(["t2"]);
    const kept = (r.earlier.get("title") ?? []).map((x) => stampKey(x.stamp));
    const rescued = rescue(store, row.table, row.row).filter((x) => x.field === "title").map((x) => stampKey(x.cell.stamp));
    expect(kept, "rows.ts lists B's change (`earlier`)").toEqual(["B:1"]);
    expect(kept, "the same as the store's rescue list").toEqual(rescued);
  });
  it("either order of the two sides lists the same", () => {
    const { local, incoming } = history();
    const ab = mergeRow(local, incoming), ba = mergeRow(incoming, local);
    if ("rejected" in ab || "rejected" in ba) throw new Error("refused");
    expect((ba.earlier.get("title") ?? []).map((x) => stampKey(x.stamp))).toEqual((ab.earlier.get("title") ?? []).map((x) => stampKey(x.stamp)));
  });
  it("control: a delete that had held B's change too ends it, in both", () => {
    const { local, incoming } = history();
    const held: RowState = { ...local, star: local.star!.map((x) => (x.deleted ? { ...x, meta: { seen: { title: { A: 2, B: 1 } } } } : x)) };
    const r = mergeRow(held, incoming);
    if ("rejected" in r) throw new Error(r.rejected);
    expect(r.earlier.get("title") ?? [], "nothing listed").toEqual([]);
    // the store's delete holds what its node held: B's change merged before A deleted
    const made = createRow(new Map(), row, st("A", 1), { title: "t" });
    const both = mergeStore(writeField(made, title, st("A", 2), { value: "A's" }), writeField(made, title, st("B", 1), { value: "B's" })).store;
    const store = createRow(deleteRow(both, row, st("A", 3)), row, st("A", 4), { title: "t2" });
    expect(rescue(store, row.table, row.row), "the store: nothing to rescue").toEqual([]);
  });
});

// A write of a LATER generation than the row is in on this node: A deleted N for good, made it again and retitled it; this node holds N alive in its first
// generation and takes the retitle before the delete and the creation (a bundle in segments, a snapshot's pages). It is not shown, and it is not lost: rows.ts
// lists it in `pending` (the core's pending, §2.2 point 2), which dbRows.ts stores beside the shown heads; once the delete and the creation arrive it is the title.
describe("a later generation's write that arrives before its creation", () => {
  const c = (s: Stamp, gen: number, extra: Partial<Cell> = {}): Cell => ({ stamp: s, saw: {}, deleted: false, value: {}, gen, ...extra });
  const local: RowState = { star: [c(st("A", 1), 1)], own: new Map(), creation: new Map([["title", "t"]]) };
  const retitle = c(st("A", 5), 2, { value: "A's second title", saw: { A: 4 } });
  it("is pending, not shown; once its creation arrives it is the title shown", () => {
    const r = mergeRow(local, { star: [c(st("A", 1), 1)], own: new Map([["title", [retitle]]]), creation: new Map() });
    if ("rejected" in r) throw new Error(r.rejected);
    expect(r.fields.get("title")!.map((x) => x.value), "shown: the first generation's title").toEqual(["t"]);
    expect((r.pending.get("title") ?? []).map((x) => stampKey(x.stamp)), "kept for its generation").toEqual(["A:5"]);
    // what the database then holds of the row, with the delete and the creation arriving later
    const held: RowState = { star: r.star, own: new Map([["title", [...r.fields.get("title")!, ...r.pending.get("title")!]]]), creation: new Map([["title", "t"]]) };
    const later = mergeRow(held, {
      star: [c(st("A", 4), 2), c(st("A", 3), 1, { deleted: true, value: null, saw: { A: 1 }, meta: { seen: { title: { A: 2 } } } })], own: new Map(), creation: new Map([["title", "t2"]]),
    });
    if ("rejected" in later) throw new Error(later.rejected);
    expect(later.fields.get("title")!.map((x) => x.value), "the retitle of the second generation").toEqual(["A's second title"]);
    expect(later.pending.size, "nothing waits any more").toBe(0);
  });
  it("control: a write of the generation the row is in is shown, not pending", () => {
    const r = mergeRow(local, { star: [c(st("A", 1), 1)], own: new Map([["title", [{ ...retitle, gen: 1, saw: { A: 1 } }]]]), creation: new Map() });
    if ("rejected" in r) throw new Error(r.rejected);
    expect(r.fields.get("title")!.map((x) => x.value)).toEqual(["A's second title"]);
    expect(r.pending.size).toBe(0);
  });
});

// 掛著的列在它筆記的刪除裡叫 `child:<表>:<列>:<單位>`：有 `deaths` 卻沒給 `child`，單位會被當成筆記自己同名的單位去查（屬性的 `type` 撞筆記的 `type`），
// 判錯而且不報錯。所以型別讓 `deaths` 一定帶 `child`：把 rows.ts HungGens 的 `child` 改回選填，下面的 @ts-expect-error 就沒有錯可等，tsc 會失敗。
describe("HungGens: a row judged by its notes' deaths names itself among their units", () => {
  it("deaths need child (checked by tsc); a row that goes with its note has neither", () => {
    // @ts-expect-error — deaths without child
    const unnamed: HungGens = { gen: 1, deaths: { first: [] } };
    const named: HungGens = { gen: 1, deaths: { first: [], child: "child:node_attributes:x:" } };
    const goesWithNote: HungGens = { gen: 1 };
    expect([unnamed.gen, named.gen, goesWithNote.gen]).toEqual([1, 1, 1]);
  });
});
