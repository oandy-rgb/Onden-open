// The limits and refusals of the room's engine at their edges (engine.ts, limits.ts): what a note's editor is told, and
// that what is exactly as much as is allowed is still taken. engine.test.ts and egWalker.test.ts hold the ordinary behaviour.

import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { EditOp, LiveEdit } from "@onden/markdown/replay";
import { createRoomEngine } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";

const insert = (len: number, at: number, text: string) => ChangeSet.of({ from: at, insert: text }, len);
const BIG = 100_000_000;
const edit = (id: string, parents: string[], ...ops: EditOp[]): LiveEdit => ({ id, parents, ops });
const live = (text: string, maxLength = BIG) => createRoomEngine(text, { maxLength });
/** The `n`th edit of `who`, made on the one before it. */
const nth = (who: string, n: number, ...ops: EditOp[]): LiveEdit => edit(`${who}:${n}`, n === 1 ? [] : [`${who}:${n - 1}`], ...ops);

describe("what a batch may cost to apply, to the character", () => {
  const L = ROOM_LIMITS.batchLineChars;
  // two lines whose lengths and a two-character insert add up to exactly what a batch may cost
  const half = (L - 2) / 2;
  const twoLines = () => live("a".repeat(half) + "\n" + "b".repeat(half));
  const across = (text: string) => nth("a", 1, [half - 1, 3, text]);

  it("a change over a line break costs both lines and what it inserts: exactly the limit is taken, one more is not", () => {
    expect(twoLines().receive(0, "a", [across("xx")]).ok).toBe(true);
    const e = twoLines();
    expect(e.receive(0, "a", [across("xxx")])).toEqual({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
  });

  it("a change inside one line, up to its end, costs that line once", () => {
    const length = Math.floor(L * 0.6); // twice the line would be past the limit
    const e = live("a".repeat(length) + "\nb");
    expect(e.receive(0, "a", [nth("a", 1, [length - 1, 1, "c"])]).ok).toBe(true);
  });
});

describe("what a client is told when the room cannot take what it sent", () => {
  it.each([-1, 0.5, 2, Number.NaN])("version %s, which the room never had, is refused and nothing is placed", (version) => {
    const e = live("abc", 100);
    e.receive(0, "other", [nth("other", 1, [0, 0, "o"])]);
    expect(e.receive(version, "a", [nth("a", 1, [0, 0, "x"])])).toEqual({ ok: false, reason: "ahead" });
    expect(e.version).toBe(1);
  });

  it("a reconnecting editor that names a version the room has not reached gets no replay (it joins again)", () => {
    const e = live("abc", 100);
    e.receive(0, "a", [nth("a", 1, [0, 0, "o"])]);
    expect(e.since(1)).toEqual([]);
    expect(e.since(2)).toBeNull();
  });

  it("an old request that arrives again after the same editor has sent more is answered, and adds nothing", () => {
    const e = live("abc", 100);
    const first = nth("a", 1, [3, 0, "d"]), second = nth("a", 2, [4, 0, "e"]);
    e.receive(0, "a", [first]);
    e.receive(1, "a", [second]);
    expect(e.receive(0, "a", [first])).toEqual({ ok: true, accepted: [], version: 2 });
    expect(e.doc.toString()).toBe("abcde");
  });

  it("an editor far ahead of its own confirmations sends everything again and is answered, however much it was", () => {
    const n = 1_000;
    const e = live("");
    const batch = Array.from({ length: n }, (_, i) => nth("a", i + 1, [i, 0, "x"]));
    batch.forEach((one, v) => e.receive(v, "a", [one]));
    expect(e.receive(0, "a", batch)).toEqual({ ok: true, accepted: [], version: n });
    expect(e.doc.length).toBe(n);
  });
});

describe("what the room keeps for those behind", () => {
  it("keeps as many updates as it says, and lets the oldest go at one more", () => {
    const e = live("");
    for (let v = 0; v < ROOM_LIMITS.keptUpdates; v++) e.receive(v, "a", [nth("a", v + 1, [v, 0, "x"])]);
    expect(e.since(0)).toHaveLength(ROOM_LIMITS.keptUpdates);
    e.receive(ROOM_LIMITS.keptUpdates, "a", [nth("a", ROOM_LIMITS.keptUpdates + 1, [ROOM_LIMITS.keptUpdates, 0, "y"])]);
    expect(e.since(0)).toBeNull();
    expect(e.since(1)).toHaveLength(ROOM_LIMITS.keptUpdates);
  });

  it("keeps exactly the text it has room for, and the newest update however heavy", () => {
    const half = ROOM_LIMITS.keptChars / 2 - ROOM_LIMITS.charsPerSection; // one section each, weighing a half of the budget
    const e = live("");
    expect(e.receive(0, "a", [nth("a", 1, [0, 0, "x".repeat(half)])]).ok).toBe(true);
    expect(e.receive(1, "a", [nth("a", 2, [0, half, "y".repeat(half)])]).ok).toBe(true);
    expect(e.since(0)).toHaveLength(2);
    e.external(insert(half, 0, "y".repeat(ROOM_LIMITS.keptChars + 1)));
    expect(e.since(e.version - 1)).toHaveLength(1);
    expect(e.since(e.version - 2)).toBeNull();
  });

  it("after letting old updates go, a client a little behind is still placed over the right ones", () => {
    const e = live("");
    const n = ROOM_LIMITS.keptUpdates + 5;
    for (let v = 0; v < n; v++) e.receive(v, "a", [nth("a", v + 1, [v, 0, "x"])]);
    // made on the text two updates back: one insert at its start, one at its end
    const behind = [edit("b:1", [`a:${n - 2}`], [0, 0, "<"]), edit("b:2", ["b:1"], [n - 1, 0, ">"])];
    expect(e.receive(n - 2, "b", behind).ok).toBe(true);
    expect(e.doc.toString()).toBe("<" + "x".repeat(n) + ">");
  });
});

describe("the limits, at their edge", () => {
  const L = ROOM_LIMITS.batchLineChars;
  const long = "a".repeat(L / 2);
  const inLine = (id: string, parents: string[]) => edit(id, parents, [0, 1, "b"]);

  it("a batch may cost exactly what a batch may cost, over all its edits, and no more", () => {
    // each edit rewrites the one line: its length and one character
    const half = "a".repeat(L / 2 - 1);
    expect(live(half).receive(0, "c1", [inLine("c1:1", []), inLine("c1:2", ["c1:1"])]).ok).toBe(true);
    const e = live(long);
    expect(e.receive(0, "c1", [inLine("c1:1", []), inLine("c1:2", ["c1:1"])])).toEqual({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
    expect(e.doc.length).toBe(long.length);
  });

  it("a text of exactly the longest a note may be is taken", () => {
    const e = live("abc", 5);
    expect(e.receive(0, "c1", [edit("c1:1", [], [3, 0, "de"])]).ok).toBe(true);
    expect(e.receive(1, "c1", [edit("c1:2", ["c1:1"], [5, 0, "f"])])).toEqual({ ok: false, reason: "too_large" });
  });

  const n = ROOM_LIMITS.batchSections;
  const ops = (count: number) => Array.from({ length: count }, (_, i): EditOp => [i * 2, 0, "x"]); // one in each short line

  it("a batch of exactly as many entries and parents as a batch may have is read, one more is not", () => {
    const text = "a\n".repeat(n + 1);
    expect(live(text).receive(0, "c1", [edit("c1:1", [], ...ops(n))]).ok).toBe(true);
    expect(live(text).receive(0, "c1", [edit("c1:1", ["z:1"], ...ops(n))])).toEqual({ ok: false, reason: "too_large" });
  });

  it.each([["nothing", null], ["a word", "x"], ["an empty object", {}]])("something that is not an edit (%s) is bad changes, not a fault", (_name, raw) => {
    expect(live("abc").receive(0, "c1", [raw])).toEqual({ ok: false, reason: "bad_changes" });
  });

  it("an edit's number is written one way only, so one edit never goes under two names", () => {
    for (const id of ["c1:01", "c1:1.0", "c1:1e0", "c1: 1"]) {
      expect(live("abc").receive(0, "c1", [edit(id, [], [0, 0, "x"])]), id).toEqual({ ok: false, reason: "bad_changes" });
    }
  });

  it("says each accepted edit's number in its own editor's count, which is what the marks on a note are made of", () => {
    const e = live("abc");
    const first = e.receive(0, "page", [edit("page:1", [], [0, 0, "x"]), edit("page:2", ["page:1"], [1, 0, "y"])]);
    expect(first.ok && first.accepted.map((u) => u.n)).toEqual([1, 2]);
    const next = e.receive(2, "page", [edit("page:3", ["page:2"], [2, 0, "z"])]);
    expect(next.ok && next.accepted.map((u) => u.n)).toEqual([3]);
  });

  it("numbers saves from outside from 1 upwards under their writer's name, and gives them no place in an editor's count", () => {
    const e = live("abc");
    const saves = [e.external(insert(3, 3, "d"), "w"), e.external(insert(4, 4, "e"), "w")];
    expect(saves.map((u) => (u.wire as LiveEdit).id)).toEqual(["w:1", "w:2"]);
    expect(saves.map((u) => u.n)).toEqual([undefined, undefined]);
  });

  it("keeps, for whoever joins, the text it opened on and every edit since, an editor's or a save from outside", () => {
    const e = live("abc");
    expect(e.typing?.kept()).toEqual({ base: "abc", heads: [], edits: [] });
    const typed = edit("c1:1", [], [3, 0, "d"]);
    e.receive(0, "c1", [typed]);
    const outside = e.external(insert(4, 4, "e"), "w").wire;
    expect(e.typing?.kept()).toEqual({ base: "abc", heads: [], edits: [typed, outside] });
  });

  it("names and parents are taken up to their longest, and no further", () => {
    const who = (length: number) => "c".repeat(length - 2);
    expect(live("abc").receive(0, who(80), [edit(`${who(80)}:1`, [], [0, 0, "x"])]).ok).toBe(true);
    expect(live("abc").receive(0, who(81), [edit(`${who(81)}:1`, [], [0, 0, "x"])])).toEqual({ ok: false, reason: "bad_changes" });
    const names = (parents: unknown[]) => live("abc").receive(0, "c1", [{ id: "c1:1", parents, ops: [[0, 0, "x"]] }]);
    expect(names(Array.from({ length: 64 }, (_, i) => `z:${i}`)).ok).toBe(true);
    expect(names(["p".repeat(80)]).ok).toBe(true);
    expect(names(["p".repeat(81)])).toEqual({ ok: false, reason: "bad_changes" });
    expect(names([7])).toEqual({ ok: false, reason: "bad_changes" });
    expect(names([["z:1"]])).toEqual({ ok: false, reason: "bad_changes" });
  });

  it("a resend under a taken name is refused unless it is that very edit, down to the last entry and parent", () => {
    const first = edit("c1:1", ["z:1", "z:2"], [0, 0, "x"], [2, 1, ""]);
    for (const other of [
      edit("c1:1", ["z:1", "z:3"], ...first.ops),
      edit("c1:1", ["z:1"], ...first.ops),
      edit("c1:1", first.parents, first.ops[0]!),
      edit("c1:1", first.parents, ...first.ops, [3, 0, "more"]),
      edit("c1:1", first.parents, first.ops[0]!, [2, 2, ""]),
    ]) {
      const e = live("abcdef");
      expect(e.receive(0, "c1", [first]).ok).toBe(true);
      expect(e.receive(0, "c1", [other]), JSON.stringify(other)).toEqual({ ok: false, reason: "bad_changes" });
      expect(e.receive(0, "c1", [first])).toEqual({ ok: true, accepted: [], version: 1 });
    }
  });

  it("says when a version is ahead of the room, or older than what it keeps, and places nothing", () => {
    const e = live("");
    expect(e.receive(1, "c1", [edit("c1:1", [], [0, 0, "x"])])).toEqual({ ok: false, reason: "ahead" });
    for (let i = 0; i <= ROOM_LIMITS.keptUpdates; i++) expect(e.receive(i, "c1", [edit(`c1:${i + 1}`, i ? [`c1:${i}`] : [], [i, 0, "x"])]).ok).toBe(true);
    const length = e.doc.length;
    expect(e.receive(0, "c2", [edit("c2:1", ["c1:1"], [0, 0, "y"])])).toEqual({ ok: false, reason: "too_old" });
    expect(e.doc.length).toBe(length);
  });

  it("an outside save too large for the window starts a new one that people already in the room can go on from", () => {
    const e = live("abc");
    const text = "z".repeat(4_000_001);
    const outside = e.external(ChangeSet.of({ from: 0, to: 3, insert: Text.of([text]) }, 3));
    expect(e.version).toBe(1);
    const id = (outside.wire as LiveEdit).id;
    expect(e.history()).toEqual({ base: text, heads: [id], edits: [] });
    const next = e.receive(1, "c1", [edit("c1:1", [id], [0, 0, "after "])]);
    // what is told to the others still says it was made on the outside save: without that their copies would place it elsewhere
    expect(next.ok && (next.accepted[0]!.wire as LiveEdit).parents).toEqual([id]);
    expect(e.doc.sliceString(0, 7)).toBe("after z");
  });
});
