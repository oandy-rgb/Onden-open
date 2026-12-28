// What a save records about the blocks it moved (services/blockMoves/records.ts, verified.ts): the record, its time, and an
// editor's claim checked against the two texts. The moves are the ones the research model tests
// (docs/research/eg-walker-bench/bench/src/blockModel, movedProto/cases.ts): a picture, a table, a list item, a whole section.
import { describe, expect, it } from "vitest";
import { dropPlaces, movableBlockAt, moveBlockTo } from "@onden/markdown/movable-blocks";
import { decodeMoves, movedAtReceipt } from "../services/blockMoves/records.js";
import { verifiedMoves } from "../services/blockMoves/verified.js";
import type { BlockMoveRecord } from "../spine/bodyEditMoves.js";

const record: BlockMoveRecord = { from: 7, len: 4, at: 0, kind: "block" };

/** The text after dragging the block at `needle` to the place `to` picks, with the record an editor would send. */
function drag(parent: string, needle: string, to: (places: number[]) => number) {
  const block = movableBlockAt(parent, parent.indexOf(needle))!;
  const moved = moveBlockTo(parent, block, { at: to(dropPlaces(parent, block).map((p) => p.at)) })!;
  let child = "", done = 0;
  for (const c of moved.changes) { child += parent.slice(done, c.from) + c.insert; done = c.to; }
  child += parent.slice(done);
  const kind: BlockMoveRecord["kind"] = block.kind === "heading" ? "section" : "block";
  return { child, claim: { from: block.from, len: block.to - block.from, at: moved.shifted[0]!.at, kind } };
}
const first = (places: number[]) => places[0]!;
const last = (places: number[]) => places.at(-1)!;

describe("the record", () => {
  it("is read back the same, with and without the device's move time", () => {
    const records = [record, { ...record, kind: "section" as const, movedAt: 1_798_200_000_000 }];
    expect(decodeMoves(JSON.parse(JSON.stringify(records)))).toEqual(records);
  });

  it("drops what is not a record and keeps the rest", () => {
    const bad = [null, "x", {}, { ...record, from: -1 }, { ...record, len: 0 }, { ...record, at: 1.5 }, { ...record, kind: "page" }, { ...record, movedAt: "now" }];
    expect(decodeMoves([...bad, { ...record, extra: 1 }])).toEqual([record]);
    expect(decodeMoves({ from: 0 })).toEqual([]);
    expect(decodeMoves(undefined)).toEqual([]);
  });

  it("reads at most 100 records of one save", () => {
    expect(decodeMoves(Array.from({ length: 101 }, () => record))).toHaveLength(100);
  });

  it("never holds a move time later than the server received it", () => {
    const at = (movedAt?: number) => movedAtReceipt([{ ...record, ...(movedAt === undefined ? {} : { movedAt }) }], 1000)[0]!.movedAt;
    expect([at(999), at(1001), at(1000 + 11 * 60_000), at(undefined)]).toEqual([999, 1000, 1000, undefined]);
  });
});

const NOTE = "intro\n\n![p](u)\n\n|x|\n|y|\n\n- one\n- two\n\n## A\n\nbody a\n\n## B\n\nbody b";

describe("an editor's claim", () => {
  it.each([
    ["a picture", "![p]", "block", last],
    ["a table", "|x|", "block", first],
    ["a list item", "- two", "block", first],
    ["a whole section", "## B", "section", first],
  ] as const)("holds for %s that was dragged", (_name, needle, kind, to) => {
    const { child, claim } = drag(NOTE, needle, to);
    expect(child).not.toBe(NOTE);
    expect(claim.kind).toBe(kind);
    expect(verifiedMoves(NOTE, child, [claim], 0)).toEqual([claim]);
  });

  it("is dropped when a place, the length or the kind is not true", () => {
    const { child, claim } = drag(NOTE, "## B", first);
    for (const lie of [{ from: claim.from + 1 }, { at: claim.at + 1 }, { len: claim.len - 1 }, { kind: "block" }]) {
      expect(verifiedMoves(NOTE, child, [{ ...claim, ...lie }], 0)).toEqual([]);
    }
    // Part of a block, the same characters on both sides.
    expect(verifiedMoves("one two", "one two", [{ from: 0, len: 3, at: 0, kind: "block" }], 0)).toEqual([]);
  });

  it("carries its move time no later than the receipt", () => {
    const { child, claim } = drag(NOTE, "|x|", first);
    expect(verifiedMoves(NOTE, child, [{ ...claim, movedAt: 50 }], 20)).toEqual([{ ...claim, movedAt: 20 }]);
    // which text the places are on is not the client's to say
    expect(verifiedMoves(NOTE, child, [{ ...claim, on: "a".repeat(64) }], 0)).toEqual([claim]);
  });

  it("holds for every single drag of every block", () => {
    for (let pos = 0; pos < NOTE.length; pos++) {
      const block = movableBlockAt(NOTE, pos);
      if (!block) continue;
      for (const place of dropPlaces(NOTE, block)) {
        if (!moveBlockTo(NOTE, block, place)) continue;
        const { child, claim } = drag(NOTE, NOTE.slice(block.from, block.to), () => place.at);
        expect(verifiedMoves(NOTE, child, [claim], 0)).toEqual([claim]);
      }
    }
  });
});
