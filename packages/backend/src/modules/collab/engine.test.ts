import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { EditOp, LiveEdit } from "@onden/markdown/replay";
import { createRoomEngine, EXTERNAL_CLIENT } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";
import { TIMING_SLACK } from "../../test/helpers/timingSlack.js";

const insert = (len: number, at: number, text: string) => ChangeSet.of({ from: at, insert: text }, len);
const edit = (id: string, parents: string[], ...ops: EditOp[]): LiveEdit => ({ id, parents, ops });
/** The `n`th edit of `who`, made on the one before it. */
const nth = (who: string, n: number, ...ops: EditOp[]): LiveEdit => edit(`${who}:${n}`, n === 1 ? [] : [`${who}:${n - 1}`], ...ops);

describe("room engine", () => {
  it("keeps both of two edits made on the same text, whichever lands first", () => {
    const e = createRoomEngine("hello world", { maxLength: 1000 });
    const a = e.receive(0, "a", [nth("a", 1, [0, 0, "A "])]);
    const b = e.receive(0, "b", [nth("b", 1, [11, 0, "!"])]); // made on the text the room opened on, lands after a's
    expect(a.ok && b.ok).toBe(true);
    expect(e.version).toBe(2);
    expect(e.doc.toString()).toBe("A hello world!");
  });

  it("a text already over the limit takes a batch that does not make it longer, and refuses a longer one", () => {
    const e = createRoomEngine("abcdefgh", { maxLength: 5 });
    expect(e.receive(0, "a", [nth("a", 1, [0, 0, "x"])])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.receive(0, "a", [nth("a", 1, [0, 1, "A"])])).toMatchObject({ ok: true });
    expect(e.receive(1, "a", [nth("a", 2, [7, 1, ""])])).toMatchObject({ ok: true });
    expect(e.doc.toString()).toBe("Abcdefg");
  });

  it("a batch that fails halfway leaves nothing of it in the room", () => {
    const e = createRoomEngine("abc", { maxLength: 5 });
    // the first fits, the second grows the text from 4 to 8
    expect(e.receive(0, "a", [nth("a", 1, [0, 0, "x"]), nth("a", 2, [0, 0, "yyyy"])])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
    expect(e.doc.toString()).toBe("abc");
  });

  it("takes a change nobody in the room made, and says which updates a late client missed", () => {
    const e = createRoomEngine("abc", { maxLength: 100 });
    e.receive(0, "a", [nth("a", 1, [3, 0, "d"])]);
    const x = e.external(insert(4, 0, ">"));
    expect(x.clientID).toBe(EXTERNAL_CLIENT);
    expect(e.doc.toString()).toBe(">abcd");
    expect(e.since(1)?.length).toBe(1);
    expect(e.since(0)?.length).toBe(2);
    expect(() => e.external(insert(99, 0, "x"))).toThrow(RangeError);
  });

  it("forgets updates beyond what it keeps: a client that old must join again", () => {
    const e = createRoomEngine("", { maxLength: 1e9 });
    for (let i = 0; i < ROOM_LIMITS.keptUpdates + 10; i++) expect(e.receive(e.version, "a", [nth("a", i + 1, [i, 0, "x"])]).ok).toBe(true);
    expect(e.since(0)).toBeNull();
    expect(e.receive(0, "b", [nth("b", 1, [0, 0, "y"])])).toMatchObject({ ok: false, reason: "too_old" });
    expect(e.since(e.version - 3)?.length).toBe(3);
    expect(Text.of([e.doc.toString()]).length).toBe(ROOM_LIMITS.keptUpdates + 10);
  });

  it("keeps only so much inserted text: pasting a large block and deleting it again and again does not pile copies up", () => {
    const e = createRoomEngine("", { maxLength: 1e9 });
    // a quarter of the budget, less what the kept updates weigh as sections (each a section or two)
    const block = "z".repeat(Math.ceil(ROOM_LIMITS.keptChars / 4) - 8 * ROOM_LIMITS.charsPerSection);
    // (seven rounds: more than eight would fill what the engine itself can hold of one stretch of typing, REPLICA_LIMITS.maxCharacters)
    for (let i = 0; i < 7; i++) {
      expect(e.receive(e.version, "a", [nth("a", 2 * i + 1, [0, 0, block])]).ok).toBe(true);
      expect(e.receive(e.version, "a", [nth("a", 2 * i + 2, [0, block.length, ""])]).ok).toBe(true);
    }
    expect(e.doc.toString()).toBe("");
    // 14 updates, far under the count limit, but only the last four pastes (and the deletes after them) are kept.
    expect(e.since(0)).toBeNull();
    expect(e.since(e.version - 9)?.length).toBe(9);
    expect(e.since(e.version - 10)).toBeNull();
  });

  it("refuses several edits that together pass the entries a batch may have", () => {
    const e = createRoomEngine("a\n".repeat(ROOM_LIMITS.batchSections), { maxLength: 10_000_000 });
    const third = (n: number) => Array.from({ length: Math.ceil(ROOM_LIMITS.batchSections / 3) }, (_, i): EditOp => [(n * 10_000 + i) * 2, 0, ""]);
    const batch = [0, 1, 2, 3].map((k) => nth("a", k + 1, ...third(k)));
    expect(e.receive(0, "a", batch)).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
  });

  it("changes that insert nothing still fill the room's budget: the oldest are let go, so what the room keeps stays bounded", () => {
    const cuts = 1_000, sent = 150;
    const e = createRoomEngine("ab\n".repeat(cuts * sent), { maxLength: 10_000_000 }); // short lines: cheap to apply
    for (let v = 0; v < sent; v++) {
      // the first letter of `cuts` lines not touched yet: as many places of their own, and nothing inserted
      const ops = Array.from({ length: cuts }, (_, i): EditOp => [v * cuts * 2 + i * 3, 1, ""]);
      expect(e.receive(v, "a", [nth("a", v + 1, ...ops)]).ok).toBe(true);
    }
    expect(e.version).toBe(sent);
    // what is still kept weighs at most the budget (and one update more: the newest always stays)
    const kept = sent - [...Array(sent).keys()].find((v) => e.since(v) !== null)!;
    const weight = 2 * cuts * ROOM_LIMITS.charsPerSection;
    expect(kept * weight).toBeLessThanOrEqual(ROOM_LIMITS.keptChars + weight);
    expect(kept).toBeLessThan(sent);
  });

  it("a batch is refused when the lines its changes rewrite pass what a batch may cost: a note with a very long line takes few changes to it at once", () => {
    const e = createRoomEngine("a".repeat(1_000_000) + "\n" + "short line\n".repeat(1_000), { maxLength: 10_000_000 }); // one line of a million characters
    const inLongLine = Array.from({ length: 40 }, (_, i) => nth("a", i + 1, [10 + i * 3, 0, "x"]));
    const started = performance.now();
    expect(e.receive(0, "a", inLongLine)).toMatchObject({ ok: false, reason: "too_large" }); // 40 rewrites of a million characters
    expect(performance.now() - started).toBeLessThan(500 * TIMING_SLACK);
    expect(e.version).toBe(0);
    // ordinary typing in that line is placed, and so is any amount of typing in the note's other lines
    expect(e.receive(0, "a", [nth("a", 1, [500_000, 0, "typed"])]).ok).toBe(true);
    const elsewhere = Array.from({ length: 200 }, (_, i) => nth("a", i + 2, [1_000_006 + 5 + i * 12, 0, "y"]));
    expect(e.receive(1, "a", elsewhere).ok).toBe(true);
  });

  it("placing a small change costs the same whatever the note's size: nothing reads the whole text", () => {
    const timeOf = (lines: number) => {
      const e = createRoomEngine("\n".repeat(lines), { maxLength: 10_000_000 });
      const started = performance.now();
      for (let v = 0; v < 50; v++) expect(e.receive(v, "a", [nth("a", v + 1, [5, 0, "x"])]).ok).toBe(true);
      return performance.now() - started;
    };
    timeOf(1_000);
    expect(timeOf(1_900_000)).toBeLessThan(100 * TIMING_SLACK); // 50 changes; reading the text for each took 33 ms a change
  });

  it("the most a batch may ask and still be placed is placed in a bounded time (applying and keeping it, not only placing it)", () => {
    // a million characters in lines of 80, and a batch of 200 edits with as many entries and parents as a batch may have
    const e = createRoomEngine(("a".repeat(80) + "\n").repeat(12_500), { maxLength: 10_000_000 });
    const per = Math.floor(ROOM_LIMITS.batchSections / 200) - 1;
    const batch = Array.from({ length: 200 }, (_, k) => nth("a", k + 1, ...Array.from({ length: per }, (_, i): EditOp => [i * 2, 0, "x"])));
    const started = performance.now();
    expect(e.receive(0, "a", batch).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_500 * TIMING_SLACK);
  });
});
