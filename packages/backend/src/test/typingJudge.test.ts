// What a note's marks let a delivery of recorded typing do when the note has more of an editor's typing than the record shows
// (spine/typingMarks.ts judgeTyping; docs/architecture/proposals/offline-typing-one-record-2026-12-28.md §2). The sequences are the
// random model's (modules/collab/typingModel.test.ts); these are the three cases the rule names.
import { describe, expect, it } from "vitest";
import type { LiveEdit } from "@onden/markdown/replay";
import { judgeTyping, typingDay, typingMarksTogether, type TypingDelivery } from "../spine/typingMarks.js";
import { sha256Hex } from "../utils.js";

const base = "X";
const edits: LiveEdit[] = [
  { id: "ann:1", parents: [], ops: [[0, 0, "a1 "]] },
  { id: "bo:1", parents: [], ops: [[1, 0, " b1"]] },
  { id: "ann:2", parents: ["ann:1", "bo:1"], ops: [[2, 0, "!"]] },
];
const screen = "a1! X b1";
const day = typingDay();
const delivery = (after: string[]): TypingDelivery => ({
  writer: "ann",
  after,
  carry: true,
  room: { epoch: "e1", version: 3 },
  record: { base, heads: [], edits, born: Object.fromEntries(["ann", "bo", ...after].map((writer) => [writer, day])) },
});
const judge = (marks: Record<string, number>, after: string[] = []) =>
  judgeTyping(
    delivery(after),
    screen,
    "ann-actor",
    (writer) => (marks[writer] === undefined ? null : { n: marks[writer]!, by: writer === "bo" ? "bo-actor" : "ann-actor" }),
    (hash) => hash === sha256Hex(base),
    day,
  );

describe("judgeTyping: a mark past the record", () => {
  it("another editor's: saved, and only the delivering editor is marked", () => {
    expect(judge({ ann: 1, bo: 2 })).toEqual({
      kind: "save",
      base: "a1 X b1",
      text: screen,
      writes: [{ writer: "ann", n: 2, born: day, by: "ann-actor" }],
    });
  });

  it("the delivering editor's own: refused", () => {
    expect(judge({ ann: 3, bo: 1 })).toEqual({ kind: "unusable" });
  });

  it("one of an editor it takes over from: refused", () => {
    expect(judge({ ann: 1, bo: 1, old: 4 }, ["old"])).toEqual({ kind: "unusable" });
  });
});

it("a delivery with none of the editor's own edits leaves what was taken of it taken", () => {
  const carried = judgeTyping(
    { writer: "ann", after: [], carry: true, room: { epoch: "e1", version: 3 },
      record: { base: "a1 X", heads: ["ann:1"], edits: [{ id: "bo:1", parents: ["ann:1"], ops: [[4, 0, " b1"]] }], born: { ann: day, bo: day } } },
    "a1 X b1", "ann-actor", (writer) => (writer === "ann" ? { n: 1, by: "ann-actor" } : null), (hash) => hash === sha256Hex("a1 X"), day,
  );
  if (carried.kind !== "save") throw new Error(carried.kind);
  const versions = [[{ writer: "ann", n: 1, born: day, by: "ann-actor" }], carried.writes];
  const together = typingMarksTogether(versions.map((writes) => ({ to: "2000-01-01", of: writes.map((w) => ({ ...w, at: day })) })));
  expect(together?.of.map((m) => [m.writer, m.n])).toEqual([["ann", 1], ["bo", 1]]);
});
