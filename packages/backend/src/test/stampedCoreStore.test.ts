// What happens to a person's words in the set of units two devices merge (spine/stampedMerge/store.ts): what keeping a rescued write leaves behind, what a
// system write may not do, what a permanent delete says it held, and what a merge reports and refuses. The cases mutation testing found no other pure test
// telling apart. No database.
import { describe, expect, it } from "vitest";
import {
  STAR, addressKey, createRow, deleteRow, dismiss, effectiveUnit, jsonObjectOf, keyField, mergeStore, putRescueBack, recover, rescue, rowKeys, rowOf, writeField,
  writeRemade, type Store,
} from "../spine/stampedMerge/store.js";
import type { Cell, Stamp, Unit } from "../spine/stampedMerge/unit.js";

const st = (origin: string, seq: number, wall = seq): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const note = { table: "note", row: "n" };
const other = { table: "note", row: "o" };
const title = { ...note, field: "title" };
const made = (): Store => createRow(new Map(), note, st("s", 1), { title: "原題", body: "原文" });
const heads = (s: Store, field: string) => (effectiveUnit(s, { ...note, field }) ?? []).map((c) => c.value);
const merged = (a: Store, b: Store) => mergeStore(a, b).store;

/** A note one device deleted for good while two others had changed its title and removed a label, neither change seen by the delete. */
const deletedWithRescue = (): Store => {
  const base = writeField(made(), { ...note, field: keyField("tag") }, st("s", 2), { value: "舊標" });
  const gone = deleteRow(base, note, st("d", 3, 30));
  const early = writeField(base, title, st("a", 4, 40), { value: "先改的" });
  const late = writeField(base, title, st("b", 5, 50), { value: "後改的" });
  const unlabelled = writeField(base, { ...note, field: keyField("tag") }, st("a", 6, 60), { deleted: true });
  return merged(merged(merged(gone, early), late), unlabelled);
};

describe("keeping what a permanent delete had not seen", () => {
  it("saving it as a new note takes the later of two titles, leaves a removed label removed, and empties the list", () => {
    const s = deletedWithRescue();
    const list = rescue(s, note.table, note.row);
    expect(list.map((x) => x.cell.value)).toContain("先改的");
    for (const chosen of [list, [...list].reverse()]) {
      const kept = recover(s, note, st("p", 7, 70), chosen, other);
      expect(rowOf(kept, other.table, other.row).fields.get("title")!.map((c) => c.value)).toEqual(["後改的"]);
      expect([...rowOf(kept, other.table, other.row).fields.keys()]).toEqual(["title"]);
      expect(rescue(kept, note.table, note.row)).toEqual([]);
    }
  });

  it("nothing is set aside when it could not be saved: the target is a note that is there, or the note itself, or nothing on the list was chosen", () => {
    const s = createRow(deletedWithRescue(), other, st("o", 1, 65), { title: "別篇" });
    const list = rescue(s, note.table, note.row);
    expect(recover(s, note, st("p", 7, 70), list, other)).toBe(s);
    expect(recover(s, note, st("p", 7, 70), list, note)).toBe(s);
    expect(recover(s, note, st("p", 7, 70), [], { table: "note", row: "new" })).toBe(s);
    expect(dismiss(s, note, st("p", 7, 70), [])).toBe(s);
    expect(putRescueBack(s, note, st("p", 7, 70), [], { title: "不該寫" })).toBe(s);
  });
});

describe("a system write and a conflict", () => {
  it("never replaces two titles a person has not chosen between", () => {
    const s = merged(writeField(made(), title, st("a", 1, 10), { value: "甲" }), writeField(made(), title, st("b", 1, 11), { value: "乙" }));
    expect(writeField(s, title, st("x", 1, 20), { value: "系統" }, "system")).toBe(s);
    expect(heads(writeField(s, title, st("p", 1, 20), { value: "人選的" }), "title")).toEqual(["人選的"]);
    expect(heads(writeField(made(), title, st("x", 1, 20), { value: "系統" }, "system"), "title")).toEqual(["系統"]);
  });
});

describe("what a permanent delete says it held", () => {
  const tag = { ...note, field: "child:tag:t:*" };
  const colour = { ...note, field: "child:tag:t:colour" };
  it("a tag that was only removed is not among what the delete held; a tag still applied is", () => {
    const applied = writeField(made(), tag, st("s", 2), { value: "on" });
    const removed = writeField(applied, tag, st("s", 3), { deleted: true });
    const painted = writeField(removed, colour, st("s", 4), { value: "紅" });
    const seenBy = (s: Store) => {
      const star = deleteRow(s, note, st("d", 9)).get(addressKey({ ...note, field: STAR }))!;
      return Object.keys((star.find((c) => c.deleted)!.meta as { seen: object }).seen);
    };
    expect(seenBy(painted)).toEqual(["body", "child:tag:t:colour", "title"]);
    expect(seenBy(applied)).toEqual(["body", "child:tag:t:*", "title"]);
  });
});

describe("applying again what was removed", () => {
  const tag = { ...note, field: "child:tag:t:*" };
  it("replaces what the removal had seen, and stays beside a value set apart from the removal", () => {
    const applied = writeField(made(), tag, st("s", 2), { value: "舊值" });
    const removed = writeField(applied, tag, st("s", 3), { deleted: true });
    const apart = writeField(applied, tag, st("b", 1, 40), { value: "另一台改的" });
    const both = merged(removed, apart);
    const removal = removed.get(addressKey(tag))!;
    const again = writeRemade(both, tag, st("s", 4, 50), "重新加", removal);
    expect(heads(again, tag.field)).toEqual(["重新加", "另一台改的"]);
    // the same when the other device's value arrives after
    expect(heads(merged(writeRemade(removed, tag, st("s", 4, 50), "重新加", removal), apart), tag.field)).toEqual(["重新加", "另一台改的"]);
    expect(writeRemade(deleteRow(both, note, st("d", 9)), tag, st("s", 10), "x", removal).get(addressKey(tag))).toBeUndefined();
  });
});

describe("what two devices read back", () => {
  it("a note's labels are its keys that were not removed, and nothing else of the note", () => {
    let s = writeField(made(), { ...note, field: keyField("a") }, st("s", 2), { value: 1 });
    s = writeField(writeField(s, { ...note, field: keyField("b") }, st("s", 3), { value: 2 }), { ...note, field: keyField("b") }, st("s", 4), { deleted: true });
    expect(jsonObjectOf(s, note.table, note.row)).toEqual({ a: 1 });
    expect(jsonObjectOf(new Map(), note.table, note.row)).toEqual({});
  });

  it("the rows of one table, or all of them, always in the same order", () => {
    let s = createRow(made(), { table: "tag", row: "z" }, st("s", 2), { name: "t" });
    s = createRow(s, { table: "note", row: "a" }, st("s", 3), { title: "t" });
    expect(rowKeys(s, "note")).toEqual([{ table: "note", row: "a" }, { table: "note", row: "n" }]);
    expect(rowKeys(s).map((r) => `${r.table}/${r.row}`)).toEqual(["note/a", "note/n", "tag/z"]);
  });

  it("a merge says which note appeared and which title now has two values", () => {
    const fromNothing = mergeStore(new Map(), made());
    expect(fromNothing.events.map((e) => [e.address.field, e.result.outcome])).toEqual([[STAR, "took"], ["body", "took"], ["title", "took"]]);
    const a = writeField(made(), title, st("a", 1, 10), { value: "甲" });
    const m = mergeStore(a, writeField(made(), title, st("b", 1, 11), { value: "乙" }));
    expect(m.events.map((e) => [e.address.field, e.result.outcome, e.result.losers.map((c) => c.value)])).toEqual([["title", "conflict", ["甲"]]]);
    expect(mergeStore(m.store, a).events).toEqual([]);
  });

  it("a unit with one malformed write is refused whole, and so is a write that says two counts of itself", () => {
    const good: Cell = { stamp: st("a", 2, 20), saw: {}, deleted: false, value: "好" };
    const bad: Cell = { stamp: st("b", 1, 10), saw: {}, deleted: false, value: "壞", gen: 0 };
    const unit: Unit = [good, bad];
    const r = mergeStore(made(), new Map([[addressKey(title), unit]]));
    expect(r.rejected.map((x) => x.reason)).toEqual(["malformed"]);
    expect(heads(r.store, "title")).toEqual(["原題"]);
    const counted = (field: string, parts: number): [string, Unit] => [addressKey({ ...note, field }), [{ ...good, parts }]];
    expect(mergeStore(made(), new Map([counted("title", 2), counted("body", 3)])).rejected.map((x) => x.reason)).toEqual(["malformed"]);
    expect(mergeStore(made(), new Map([counted("title", 2), counted("body", 2)])).rejected).toEqual([]);
  });
});
