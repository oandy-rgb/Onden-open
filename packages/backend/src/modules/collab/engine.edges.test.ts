// The limits and refusals of the room's merge engines at their edges (engine.ts, limits.ts): what a note's editor is told, and
// that what is exactly as much as is allowed is still taken. engine.test.ts and egWalker.test.ts hold the ordinary behaviour.

import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { EditOp, LiveEdit } from "@onden/markdown/replay";
import { createCollabEngine, createRoomEngine, sectionsOf } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";

const insert = (len: number, at: number, text: string) => ChangeSet.of({ from: at, insert: text }, len);
const BIG = 100_000_000;
const edit = (id: string, parents: string[], ...ops: EditOp[]): LiveEdit => ({ id, parents, ops });
const live = (text: string, maxLength = BIG) => createRoomEngine("eg-walker", text, { maxLength });
/** `n` one-character inserts `gap` apart, from the text's start: 2n sections. */
const scattered = (len: number, n: number, gap = 2) => ChangeSet.of(Array.from({ length: n }, (_, i) => ({ from: i * gap, insert: "x" })), len);

describe("engine A: what a batch may cost to apply, to the character", () => {
  const L = ROOM_LIMITS.batchLineChars;
  // two lines whose lengths and a two-character insert add up to exactly what a batch may cost
  const half = (L - 2) / 2;
  const twoLines = () => createCollabEngine("a".repeat(half) + "\n" + "b".repeat(half), { maxLength: BIG });
  const across = (text: string) => ChangeSet.of({ from: half - 1, to: half + 2, insert: text }, 2 * half + 1);

  it("a change over a line break costs both lines and what it inserts: exactly the limit is taken, one more is not", () => {
    expect(twoLines().receive(0, "a", [across("xx")]).ok).toBe(true);
    const e = twoLines();
    expect(e.receive(0, "a", [across("xxx")])).toEqual({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
  });

  it("a change inside one line, up to its end, costs that line once", () => {
    const length = Math.floor(L * 0.6); // twice the line would be past the limit
    const e = createCollabEngine("a".repeat(length) + "\nb", { maxLength: BIG });
    expect(e.receive(0, "a", [ChangeSet.of({ from: length - 1, to: length, insert: "c" }, length + 2)]).ok).toBe(true);
  });
});

describe("engine A: the other limits, at their edge", () => {
  it("a text of exactly the longest a note may be is taken", () => {
    const e = createCollabEngine("abc", { maxLength: 5 });
    expect(e.receive(0, "a", [insert(3, 3, "de")]).ok).toBe(true);
    expect(e.receive(1, "a", [insert(5, 5, "f")])).toEqual({ ok: false, reason: "too_large" });
  });

  const emptyOps = (sections: number, len: number) => ChangeSet.fromJSON([...Array.from({ length: sections - 1 }, () => [0]), len]);

  it("a batch of exactly the sections a batch may have is taken", () => {
    const change = emptyOps(ROOM_LIMITS.batchSections, 3);
    expect(sectionsOf(change)).toBe(ROOM_LIMITS.batchSections);
    expect(createCollabEngine("abc", { maxLength: 100 }).receive(0, "a", [change]).ok).toBe(true);
  });

  it("a batch sent with too many sections is refused even if, moved over what others did, it would have few", () => {
    const len = 6_000;
    const e = createCollabEngine("a".repeat(len), { maxLength: BIG });
    const mine = scattered(len, ROOM_LIMITS.batchSections / 2 + 1);
    expect(sectionsOf(mine)).toBeGreaterThan(ROOM_LIMITS.batchSections);
    e.external(ChangeSet.of({ from: 0, to: len }, len)); // all the text is deleted: every insert lands at one place
    expect(e.receive(0, "a", [mine])).toEqual({ ok: false, reason: "too_large" });
    expect(e.doc.toString()).toBe("");
  });

  it("a batch that others' typing cut into too many sections is refused as placed", () => {
    const len = 12_000;
    const e = createCollabEngine("a\n".repeat(len / 2), { maxLength: BIG }) /* short lines: cheap to apply */;
    e.external(scattered(len, ROOM_LIMITS.batchSections / 2 + 10));
    const deleteAll = ChangeSet.of({ from: 0, to: len }, len); // two sections as sent
    expect(e.receive(0, "a", [deleteAll])).toEqual({ ok: false, reason: "too_large" });
    expect(e.version).toBe(1);
  });

  it("a batch whose moved changes have exactly the sections a batch may have is taken", () => {
    const len = 12_000;
    const e = createCollabEngine("a\n".repeat(len / 2), { maxLength: BIG }) /* short lines: cheap to apply */;
    e.external(scattered(len, ROOM_LIMITS.batchSections / 2, 4)); // each insert cuts the deletion below once
    const deleteAll = ChangeSet.of({ from: 0, to: len }, len);
    const placed = e.receive(0, "a", [deleteAll]);
    expect(placed.ok && sectionsOf(placed.accepted[0]!.changes)).toBe(ROOM_LIMITS.batchSections);
  });

  it("exactly as many changes times others' updates as a batch may ask is still placed", () => {
    const others = 200, mine = ROOM_LIMITS.rebasePairs / others;
    const e = createCollabEngine("", { maxLength: BIG });
    for (let v = 0; v < others; v++) e.receive(v, "other", [insert(v, v, "o")]);
    const batch = Array.from({ length: mine }, (_, i) => insert(i, i, "m"));
    expect(e.receive(0, "a", batch).ok).toBe(true);
    expect(e.doc.length).toBe(others + mine);
  });

  it("exactly the work a batch may ask, counted in sections, is still placed, and one more change is too much", () => {
    // 50 updates of 4,999 sections each (deletions spread over the text), and changes that change nothing (one section each):
    // moving one over one costs 5,000, so 50 × 4 of them are exactly the limit
    const updates = 50, cuts = 2_499, len = updates * cuts + 10_000;
    const e = createCollabEngine("a".repeat(len), { maxLength: BIG });
    let now = len;
    for (let v = 0; v < updates; v++) {
      e.external(ChangeSet.of(Array.from({ length: cuts }, (_, i) => ({ from: 1 + i * 2, to: 2 + i * 2 })), now));
      now -= cuts;
    }
    expect(sectionsOf(e.since(0)![0]!.changes)).toBe(4_999);
    const mine = (ROOM_LIMITS.rebaseSections / updates) / 5_000;
    expect(mine).toBe(4);
    const nothing = (n: number) => Array.from({ length: n }, () => ChangeSet.empty(len));
    // the refused one first: it places nothing, so the same room serves both
    expect(e.receive(0, "a", nothing(mine + 1))).toEqual({ ok: false, reason: "too_old" });
    expect(e.receive(0, "a", nothing(mine))).toMatchObject({ ok: true });
  });
});

describe("engine A: what a client is told when the room cannot take what it sent", () => {
  it.each([["a word", ["garbage"]], ["an object", [{}]], ["nothing", [null]]])("something that is not a change (%s) is bad changes, not a fault", (_name, sent) => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    expect(e.receive(0, "a", sent)).toEqual({ ok: false, reason: "bad_changes" });
    expect(e.version).toBe(0);
  });

  it("a change of the wrong length, made against a version behind, is bad changes, not a fault", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    e.receive(0, "other", [insert(3, 0, "o")]);
    expect(e.receive(0, "a", [insert(3, 0, "x"), insert(9, 0, "y")])).toEqual({ ok: false, reason: "bad_changes" });
    expect(e.receive(0, "a", [insert(4, 0, "x")])).toEqual({ ok: false, reason: "bad_changes" });
    expect(e.version).toBe(1);
  });

  it.each([-1, 0.5, 2, Number.NaN])("version %s, which the room never had, is refused and nothing is placed", (version) => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    e.receive(0, "other", [insert(3, 0, "o")]);
    expect(e.receive(version, "a", [insert(3, 0, "x")])).toEqual({ ok: false, reason: "ahead" });
    expect(e.version).toBe(1);
  });

  it("a reconnecting editor that names a version the room has not reached gets no replay (it joins again)", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    e.receive(0, "a", [insert(3, 0, "o")]);
    expect(e.since(1)).toEqual([]);
    expect(e.since(2)).toBeNull();
  });

  it("an old request that arrives again after the same editor has sent more is answered, and adds nothing", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    const first = insert(3, 3, "d"), second = insert(4, 4, "e");
    e.receive(0, "a", [first]);
    e.receive(1, "a", [second]);
    expect(e.receive(0, "a", [first])).toEqual({ ok: true, accepted: [], version: 2 });
    expect(e.doc.toString()).toBe("abcde");
  });

  it("an editor far ahead of its own confirmations sends everything again and is answered, however much it was", () => {
    const n = Math.ceil(Math.sqrt(ROOM_LIMITS.rebasePairs)) + 1;
    const e = createCollabEngine("", { maxLength: BIG });
    const batch = Array.from({ length: n }, (_, i) => insert(i, i, "x"));
    batch.forEach((change, v) => e.receive(v, "a", [change]));
    expect(e.receive(0, "a", batch)).toEqual({ ok: true, accepted: [], version: n });
    expect(e.doc.length).toBe(n);
  });
});

describe("engine A: what the room keeps for those behind", () => {
  it("keeps as many updates as it says, and lets the oldest go at one more", () => {
    const e = createCollabEngine("", { maxLength: BIG });
    for (let v = 0; v < ROOM_LIMITS.keptUpdates; v++) e.receive(v, "a", [insert(v, v, "x")]);
    expect(e.since(0)).toHaveLength(ROOM_LIMITS.keptUpdates);
    e.receive(ROOM_LIMITS.keptUpdates, "a", [insert(ROOM_LIMITS.keptUpdates, 0, "y")]);
    expect(e.since(0)).toBeNull();
    expect(e.since(1)).toHaveLength(ROOM_LIMITS.keptUpdates);
  });

  it("keeps exactly the text it has room for, and the newest update however heavy", () => {
    const half = ROOM_LIMITS.keptChars / 2 - ROOM_LIMITS.charsPerSection; // one section each, weighing a half of the budget
    const e = createCollabEngine("", { maxLength: BIG });
    e.receive(0, "a", [insert(0, 0, "x".repeat(half))]);
    e.receive(1, "a", [ChangeSet.of({ from: 0, to: half, insert: "y".repeat(half) }, half)]);
    expect(e.since(0)).toHaveLength(2);
    e.external(insert(half, 0, "y".repeat(ROOM_LIMITS.keptChars + 1)));
    expect(e.since(e.version - 1)).toHaveLength(1);
    expect(e.since(e.version - 2)).toBeNull();
  });

  it("after letting old updates go, a client a little behind is still placed over the right ones", () => {
    const e = createCollabEngine("", { maxLength: BIG });
    const n = ROOM_LIMITS.keptUpdates + 5;
    for (let v = 0; v < n; v++) e.receive(v, "a", [insert(v, v, "x")]);
    expect(e.receive(n - 2, "b", [insert(n - 2, 0, "<"), insert(n - 1, n - 1, ">")]).ok).toBe(true);
    expect(e.doc.toString()).toBe("<" + "x".repeat(n) + ">");
  });
});

describe("engine B: the limits, at their edge", () => {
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
