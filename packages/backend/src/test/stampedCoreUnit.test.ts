// What two devices end up showing for one value (spine/stampedMerge/unit.ts): which writes are one write, which values differ, which head a table shows and
// what a merge reports as new. The cases mutation testing found no other pure test telling apart. No database.
import { describe, expect, it } from "vitest";
import {
  type Cell, type ConflictRule, type Json, type Stamp, GENESIS_STAMP_ORIGIN, conflictsOf, describeUnitChange, genesisName, keepsEveryHead, keptHeads, mergeUnit,
  rejectReason, ruleOfField, sameContent, settleHeads, writeUnit,
} from "../spine/stampedMerge/unit.js";

const st = (origin: string, seq: number, wall = seq): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const write = (origin: string, wall: number, value: Json, extra: Partial<Cell> = {}): Cell => ({ stamp: st(origin, wall), saw: {}, deleted: false, value, ...extra });
const gone = (origin: string, wall: number, extra: Partial<Cell> = {}): Cell => write(origin, wall, null, { deleted: true, ...extra });
const genesis = (value: Json): Cell => ({ stamp: st(GENESIS_STAMP_ORIGIN, 0, 0), saw: {}, deleted: false, value });
const values = (u: readonly Cell[]) => u.map((c) => c.value);

describe("which values are the same value", () => {
  it("values that only read alike are different: both are kept for a person", () => {
    for (const [a, b] of [[[1, 2], [12]], [[1], { "0": 1 }], ["null", null], ["1", 1]] as [Json, Json][]) {
      expect(sameContent(write("a", 1, a), write("b", 2, b)), JSON.stringify([a, b])).toBe(false);
    }
    // a value from before stamps is named by what it says: the string "1", the number 1 and the number 2 are three values
    expect(new Set(["1", 1, 2].map((v) => genesisName(genesis(v)))).size).toBe(3);
    const merged = mergeUnit([genesis("1")], [genesis(1)]).unit;
    expect(new Set(values(merged))).toEqual(new Set(["1", 1]));
  });

  it("a write sent again is the same write, however its object was built; one stamp with other content is refused", () => {
    const sent = write("a", 1, { x: 1 });
    const again = write("a", 1, { x: 1, y: undefined } as never);
    expect(mergeUnit([sent], [again]).outcome).toBe("same");
    // a copy that does not say its value agrees with the one that does, but not when the two disagree about anything else
    const bare = write("a", 1, null, { valueless: true });
    expect(mergeUnit([sent], [bare]).outcome).toBe("same");
    expect(mergeUnit([sent], [{ ...bare, saw: { b: 3 } }])).toMatchObject({ outcome: "rejected", reason: "same-stamp-different-content" });
  });

  it("a malformed write is never taken", () => {
    const bad: Cell[] = [
      { ...gone("a", 1), value: "x" },
      write("a", 1, "x", { gen: 0 }), write("a", 1, "x", { gen: 1.5 }), write("a", 1, "x", { genOther: 0 }), write("a", 1, "x", { genOther: 1.5 }),
    ];
    for (const c of bad) expect(rejectReason(c), JSON.stringify(c)).toBe("malformed");
    for (const c of [gone("a", 1), write("a", 1, "x", { gen: 1, genOther: 1 })]) expect(rejectReason(c)).toBeNull();
  });
});

describe("which head a table shows", () => {
  const written = write("a", 1, "寫過", { saw: { z: 1 } });
  const createdLater = write("b", 2, "後來匯入");
  it("later-wins takes the later one; written-wins keeps what someone wrote over a later import", () => {
    expect(values(settleHeads([createdLater, written], "later-wins"))).toEqual(["後來匯入"]);
    expect(values(settleHeads([createdLater, written], "written-wins"))).toEqual(["寫過"]);
  });

  it("a link to a note made again is another generation: the later write of one never drops the other's", () => {
    const first = write("a", 1, "舊連結", { genOther: 1 }), second = write("b", 2, "新連結", { genOther: 2 });
    expect(values(settleHeads([second, first], "later-wins"))).toEqual(["新連結", "舊連結"]);
  });

  it("a furthest-forward value shows the further one among the current generation's values; removals and unranked values come after, nothing is dropped", () => {
    const rule: ConflictRule = { furthest: (c) => (typeof c.value === "number" ? c.value : c.deleted ? 999 : null) };
    const unit = [write("e", 9, "?", { gen: 2 }), gone("d", 8, { gen: 2 }), write("c", 7, 3, { gen: 2 }), write("b", 6, 5, { gen: 2 }), write("a", 5, 100, { gen: 1 })];
    expect(values(settleHeads(unit, rule))).toEqual([5, 3, "?", null, 100]);
    const copy = write("f", 1, null, { valueless: true, gen: 2 });
    expect(values(settleHeads([copy, write("b", 0, 5, { gen: 2 })], { furthest: (c) => (c.valueless ? 999 : 1) }))).toEqual([5, null]);
  });

  it("a table's rule by field: the named field keeps every head stored and shows the later, the others keep every head", () => {
    const table = { touched: "later-wins" } as const;
    expect([ruleOfField(table, "touched"), ruleOfField(table, "title"), ruleOfField("later-wins", "title"), ruleOfField(undefined, "title")])
      .toEqual(["later-wins", "keep", "later-wins", "keep"]);
    expect([keepsEveryHead(table, "touched"), keepsEveryHead(table, "title"), keepsEveryHead("later-wins", "touched")]).toEqual([true, false, false]);
    const two = [createdLater, written];
    expect(values(keptHeads(two, table, "touched"))).toEqual(["後來匯入", "寫過"]);
    expect(values(keptHeads(two, "later-wins", "title"))).toEqual(["後來匯入"]);
    // and a merge of such a field stores both, without calling the loser a conflict (also when this node had nothing yet)
    for (const local of [[written], undefined]) {
      const m = mergeUnit(local, local ? [createdLater] : two, undefined, "later-wins", true);
      expect(values(m.unit)).toEqual(["後來匯入", "寫過"]);
      expect(m.losers).toEqual([]);
      expect(m.outcome).not.toBe("conflict");
    }
  });
});

describe("what a merge reports", () => {
  const a = write("a", 1, "甲"), b = write("b", 2, "乙");
  it("a conflict is new once: meeting the same two again, or a third value, reports only what is new", () => {
    const first = mergeUnit([a], [b]);
    expect(first).toMatchObject({ outcome: "conflict", losers: [a] });
    expect(mergeUnit(first.unit, [a])).toMatchObject({ outcome: "same", losers: [] });
    const third = write("c", 3, "丙");
    expect(values(mergeUnit(first.unit, [third]).losers)).toEqual(["乙"]);
  });

  it("an older write that was already replaced changes nothing, also when it comes with the current one", () => {
    const newer = write("a", 2, "新", { saw: { a: 1 } });
    expect(mergeUnit([newer], [newer, a]).outcome).toBe("kept");
    expect(mergeUnit([newer], [newer]).outcome).toBe("same");
  });

  it("a unit that is new here is taken and written", () => {
    expect(describeUnitChange(undefined, [a])).toEqual({ unit: [a], outcome: "took", write: true, losers: [] });
    expect(mergeUnit(undefined, [a])).toMatchObject({ outcome: "took", write: true });
    expect(conflictsOf([])).toEqual([]);
  });

  it("what a write was told to carry travels with it", () => {
    expect(writeUnit([a], st("c", 9), { value: "丙", meta: { source: "ui" } })[0]!.meta).toEqual({ source: "ui" });
    expect(writeUnit([a], st("c", 9), { deleted: true, meta: { from: "p" } })[0]!.meta).toEqual({ from: "p" });
    expect(Object.hasOwn(writeUnit([a], st("c", 9), { value: "丙" })[0]!, "meta")).toBe(false);
  });
});
