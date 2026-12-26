// One row as two databases merge it (spine/stampedMerge/rows.ts mergeRow): what it reports as appeared or removed, what it refuses, and what of a row that
// hangs on a note (a tag, a link) is still shown once that note was deleted or made again. The cases mutation testing found no other pure test telling apart.
// No database.
import { describe, expect, it } from "vitest";
import { mergeRow, type HungGens, type RowState } from "../spine/stampedMerge/rows.js";
import { type Cell, type Stamp, type Unit, GENESIS_STAMP_ORIGIN } from "../spine/stampedMerge/unit.js";

const st = (origin: string, seq: number, wall = seq): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const cell = (origin: string, seq: number, value: string | null, extra: Partial<Cell> = {}): Cell => ({ stamp: st(origin, seq), saw: {}, deleted: false, value, ...extra });
const creation = (extra: Partial<Cell> = {}): Unit => [cell("m", 1, "{}", extra)];
const row = (star: Unit | undefined, own: [string, Unit][] = [], fields: [string, string][] = []): RowState => ({ star, own: new Map(own), creation: new Map(fields) });
const ok = (local: RowState | undefined, incoming: RowState, hung?: HungGens) => {
  const m = mergeRow(local, incoming, "keep", hung);
  if ("rejected" in m) throw new Error(m.rejected);
  return m;
};
const titles = (m: ReturnType<typeof ok>) => (m.fields.get("title") ?? []).map((c) => c.value);

describe("a row that appears, stays or goes", () => {
  const made = row(creation(), [], [["title", "原題"]]);
  const deleted = row([cell("d", 2, null, { deleted: true, saw: { m: 1 } })]);
  it("says so once", () => {
    expect(ok(undefined, made)).toMatchObject({ exists: true, created: true, removed: false });
    expect(ok(made, made)).toMatchObject({ exists: true, created: false, removed: false, starChanged: false, events: [] });
    expect(ok(made, deleted)).toMatchObject({ exists: false, created: false, removed: true, starChanged: true });
    expect(ok(deleted, deleted)).toMatchObject({ exists: false, created: false, removed: false });
    expect(ok(undefined, deleted)).toMatchObject({ exists: false, created: false, removed: false });
  });

  it("refuses a stamp that comes back with other content, and a removed field (only a label can be removed)", () => {
    const a = row(creation(), [["title", [cell("a", 1, "甲", { saw: { m: 1 } })]]]);
    const forged = row(creation(), [["title", [cell("a", 1, "乙", { saw: { m: 1 } })]]]);
    expect(mergeRow(a, forged)).toEqual({ rejected: "same-stamp-different-content", unit: "title" });
    expect(mergeRow(made, row([cell("m", 1, "{}", { deleted: true, value: null })]))).toMatchObject({ rejected: "same-stamp-different-content", unit: "*" });
    const half = [cell("b", 2, null, { deleted: true }), cell("a", 1, "甲")];
    expect(mergeRow(undefined, row(creation(), [["title", half]]))).toEqual({ rejected: "malformed", unit: "title" });
    expect(mergeRow(undefined, row(creation(), [["labels:x", half]]))).not.toHaveProperty("rejected");
  });

  it("two values from before stamps both stay for a person", () => {
    const genesis: Unit = [cell(GENESIS_STAMP_ORIGIN, 0, "{}")];
    const side = (title: string) => row(genesis, [], [["title", title]]);
    expect([...titles(ok(side("這台的"), side("那台的")))].sort()).toEqual(["那台的", "這台的"].sort());
    expect(titles(ok(side("一樣"), side("一樣")))).toEqual(["一樣"]);
  });
});

describe("a tag on a note that was deleted or made again", () => {
  const applied = row(creation(), [["colour", [cell("a", 3, "紅", { saw: { m: 1 } })]]]);
  const noteDelete = (seen: Record<string, Record<string, number>>, gen = 1): Cell => cell("d", 9, null, { deleted: true, gen, meta: { seen } });
  const hung = (deaths: Cell[], gen: number): HungGens => ({ gen, deaths: { first: deaths, child: "child:tag:t:" } });

  it("the delete ends what it had seen of the tag; an edit it had not seen is kept aside for the person", () => {
    const held = ok(applied, applied, hung([noteDelete({ "child:tag:t:colour": { a: 3 }, "child:tag:t:*": { m: 1 } })], 2));
    expect(held).toMatchObject({ exists: false, removed: false });
    expect([...held.earlier.keys()]).toEqual([]);
    expect(held.star).toEqual([]);
    const unseen = ok(applied, applied, hung([noteDelete({ "child:tag:t:*": { m: 1 } })], 2));
    expect(unseen.earlier.get("colour")!.map((c) => c.value)).toEqual(["紅"]);
    expect([...unseen.fields]).toEqual([]);
  });

  it("a person who set the unseen edit aside does not get it back", () => {
    const aside = cell("p", 1, null, { meta: { items: [{ gen: 1, field: "child:tag:t:colour", saw: { a: 3 } }], after: [] } });
    const after = ok(applied, applied, { ...hung([noteDelete({ "child:tag:t:*": { m: 1 } })], 2), setAsides: { cells: [aside] } });
    expect([...after.earlier.keys()]).toEqual([]);
  });

  it("a link shows only the writes made while both its notes were the ones there now", () => {
    const link = row(creation({ genOther: 2 }), [["label", [cell("a", 3, "舊", { saw: { m: 1 }, genOther: 1 }), cell("b", 4, "新", { saw: { m: 1 }, genOther: 2 })]]]);
    const m = ok(undefined, link, { gen: 1, genOther: 2 });
    expect(m.fields.get("label")!.map((c) => c.value)).toEqual(["新"]);
    expect(m.earlier.get("label")!.map((c) => c.value)).toEqual(["舊"]);
  });
});
