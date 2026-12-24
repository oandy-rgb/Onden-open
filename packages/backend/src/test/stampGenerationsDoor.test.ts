// The generation every stamp carries (migration 262), in pure code: the door's check of its form (spine/stampParts.ts genProblem, a snapshot page and a change
// bundle alike), and one answer for a system write beside a head of ANOTHER generation, which the core and the database used to give differently while a holder
// re-sent rows (the two cases of stampedResend.test.ts and stampedRowsOnRemadeNote, now one result): such a head is no conflict of this generation. Each with its
// control. No database.
import { describe, expect, it } from "vitest";
import { genProblem, madeBeforeSecondGeneration } from "../spine/stampParts.js";
import { type Cell, type Stamp, conflictsOf, writeUnit } from "../spine/stampedMerge/unit.js";
import type { WireStamp } from "../spine/snapshotSql.js";

const stamp = (label: string, over: Partial<WireStamp> = {}): WireStamp => ({
  label, rowKey: "a1a1a1a1-0000-4a1a-8a1a-a1a1a1a1a1a1/b2b2b2b2-0000-4b2b-8b2b-b2b2b2b2b2b2/related", field: "*", origin: "n1", seq: 1, wall: 1, counter: 0, author: null,
  device: null, deleted: false, saw: {}, meta: null, heads: [], parts: 1, gen: 1, gen_other: null, ...over,
});

describe("the door: every stamp says its generation", () => {
  it("a row of its own: a whole generation ≥ 1 and no second note", () => {
    expect(genProblem([stamp("content_nodes", { rowKey: "a1a1a1a1-0000-4a1a-8a1a-a1a1a1a1a1a1" })])).toBeNull();
    expect(genProblem([stamp("content_nodes", { gen: undefined })]), "control: none").toMatch(/which generation/);
    expect(genProblem([stamp("content_nodes", { gen: 0 })]), "control: zero").toMatch(/which generation/);
    expect(genProblem([stamp("content_nodes", { gen: 1.5 })]), "control: not whole").toMatch(/which generation/);
    expect(genProblem([stamp("content_nodes", { gen_other: 1 })]), "control: a second note it does not hang on").toMatch(/does not hang on/);
  });
  it("a row that hangs on two notes (a link): both generations; a JSON column's label is its row's", () => {
    expect(genProblem([stamp("node_edges", { gen: 1, gen_other: 2 })])).toBeNull();
    expect(genProblem([stamp("node_edges", { gen: 1, gen_other: null })]), "control: no second generation").toMatch(/second note's generation/);
    expect(genProblem([stamp("function_refs.config", { gen: 3 })])).toBeNull();
  });
  it("every head is checked too, a genesis stamp included", () => {
    const head = { origin: "n2", seq: 2, contentHash: "", wall: 2, counter: 0, author: null, device: null, deleted: true, saw: {}, meta: null, value: null, parts: 1 };
    expect(genProblem([stamp("node_attributes", { heads: [{ ...head, gen: 1 }] })])).toBeNull();
    expect(genProblem([stamp("node_attributes", { heads: [head] })]), "control: a head without one").toMatch(/which generation/);
    expect(genProblem([stamp("content_nodes", { origin: "genesis", seq: 0, parts: null, gen: 1 })])).toBeNull();
  });
});

describe("a file made before migration 324 is told apart from a damaged one", () => {
  const before = stamp("node_tags", { origin: "genesis", seq: 0, parts: null, gen_other: null });
  it("only a value from before stamps without the second note's generation, and nothing else wrong", () => {
    expect(madeBeforeSecondGeneration([before, stamp("content_nodes")])).toBe(true);
    expect(madeBeforeSecondGeneration([stamp("node_tags", { gen_other: null })]), "control: a write of a device").toBe(false);
    expect(madeBeforeSecondGeneration([before, stamp("content_nodes", { gen: 0 })]), "control: something else is wrong too").toBe(false);
    expect(madeBeforeSecondGeneration([stamp("content_nodes")]), "control: nothing wrong").toBe(false);
  });
});

const st = (origin: string, seq: number): Stamp => ({ origin, seq, wall: 1_700_000_000_000 + seq, counter: 0, author: null, device: null });
describe("a head of another generation is no conflict", () => {
  // a card's `*`: the creation of generation 2 shown, the first generation's tombstone beside it (a write covers only its own generation's heads)
  const unit: Cell[] = [{ stamp: st("A", 5), saw: {}, deleted: false, value: {}, gen: 2 }, { stamp: st("B", 3), saw: {}, deleted: true, value: null, gen: 1 }];
  it("the core counts no conflict, and a system write is written (the database answers the same: stampedRowsOnRemadeNote)", () => {
    expect(conflictsOf(unit)).toEqual([]);
    const after = writeUnit(unit, st("A", 6), { deleted: true }, "system");
    expect(after).not.toBe(unit);
    expect(after[0]!.deleted).toBe(true);
  });
  it("control: the same tombstone in the SAME generation is a conflict, and the system write waits", () => {
    const same: Cell[] = [unit[0]!, { ...unit[1]!, gen: 2 }];
    expect(conflictsOf(same)).toHaveLength(1);
    expect(writeUnit(same, st("A", 6), { deleted: true }, "system")).toBe(same);
  });
});
