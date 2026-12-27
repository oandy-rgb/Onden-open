import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { createCollabEngine, createRoomEngine, EXTERNAL_CLIENT } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";
import { TIMING_SLACK } from "../../test/helpers/timingSlack.js";

const insert = (len: number, at: number, text: string) => ChangeSet.of({ from: at, insert: text }, len);

describe("collab engine (engine A: @codemirror/collab)", () => {
  it("puts updates in one order and moves a late one over the ones that landed first", () => {
    const e = createCollabEngine("hello world", { maxLength: 1000 });
    const a = e.receive(0, "a", [insert(11, 0, "A ")]);
    const b = e.receive(0, "b", [insert(11, 11, "!")]); // made against version 0, lands after a's
    expect(a.ok && b.ok).toBe(true);
    expect(e.version).toBe(2);
    expect(e.doc.toString()).toBe("A hello world!");
  });

  it("does not take the same update twice (a resend)", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    const batch = [insert(3, 3, "d")];
    e.receive(0, "a", batch);
    const again = e.receive(0, "a", batch);
    expect(again).toMatchObject({ ok: true, accepted: [] });
    expect(e.doc.toString()).toBe("abcd");
    expect(e.version).toBe(1);
  });

  it("refuses changes that do not fit the text, a version it has not reached, and a text past the limit", () => {
    const e = createCollabEngine("abc", { maxLength: 5 });
    expect(e.receive(0, "a", [insert(4, 0, "x")])).toMatchObject({ ok: false, reason: "bad_changes" });
    expect(e.receive(3, "a", [insert(3, 0, "x")])).toMatchObject({ ok: false, reason: "ahead" });
    expect(e.receive(0, "a", [insert(3, 0, "xyzw")])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
    expect(e.doc.toString()).toBe("abc");
  });

  it("a text already over the limit takes a batch that does not make it longer, and refuses a longer one", () => {
    {
      const e = createRoomEngine("ot", "abcdefgh", { maxLength: 5 });
      expect(e.receive(0, "a", [insert(8, 0, "x")])).toMatchObject({ ok: false, reason: "too_large" });
      expect(e.receive(0, "a", [ChangeSet.of({ from: 0, to: 1, insert: "A" }, 8)])).toMatchObject({ ok: true });
      expect(e.receive(1, "a", [ChangeSet.of({ from: 7, to: 8 }, 8)])).toMatchObject({ ok: true });
      expect(e.doc.toString()).toBe("Abcdefg");
    }
  });

  it("a batch that fails halfway leaves nothing of it in the room", () => {
    const e = createCollabEngine("abc", { maxLength: 5 });
    const first = insert(3, 0, "x"); // fits
    const second = insert(4, 0, "yyyy"); // 4 -> 8: too large
    expect(e.receive(0, "a", [first, second])).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
    expect(e.doc.toString()).toBe("abc");
  });

  it("takes a change nobody in the room made, and says which updates a late client missed", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    e.receive(0, "a", [insert(3, 3, "d")]);
    const x = e.external(insert(4, 0, ">"));
    expect(x.clientID).toBe(EXTERNAL_CLIENT);
    expect(e.doc.toString()).toBe(">abcd");
    expect(e.since(1)?.length).toBe(1);
    expect(e.since(0)?.length).toBe(2);
    expect(() => e.external(insert(99, 0, "x"))).toThrow(RangeError);
  });

  it("forgets updates beyond what it keeps: a client that old must join again", () => {
    const e = createCollabEngine("", { maxLength: 1e9 });
    let len = 0;
    for (let i = 0; i < ROOM_LIMITS.keptUpdates + 10; i++) { e.receive(e.version, "a", [insert(len, len, "x")]); len++; }
    expect(e.since(0)).toBeNull();
    expect(e.receive(0, "b", [insert(0, 0, "y")])).toMatchObject({ ok: false, reason: "too_old" });
    expect(e.since(e.version - 3)?.length).toBe(3);
    expect(Text.of([e.doc.toString()]).length).toBe(ROOM_LIMITS.keptUpdates + 10);
  });

  it("keeps only so much inserted text: pasting a large block and deleting it again and again does not pile copies up", () => {
    const e = createCollabEngine("", { maxLength: 1e9 });
    // a quarter of the budget, less what the kept updates weigh as sections (each a section or two)
    const block = "z".repeat(Math.ceil(ROOM_LIMITS.keptChars / 4) - 8 * ROOM_LIMITS.charsPerSection);
    for (let i = 0; i < 20; i++) {
      e.receive(e.version, "a", [insert(0, 0, block)]);
      e.receive(e.version, "a", [ChangeSet.of({ from: 0, to: block.length }, block.length)]);
    }
    expect(e.doc.toString()).toBe("");
    // 40 updates, far under the count limit, but only the last four pastes (and the deletes after them) are kept.
    expect(e.since(0)).toBeNull();
    expect(e.since(e.version - 9)?.length).toBe(9);
    expect(e.since(e.version - 10)).toBeNull();
  });
  // A change is kept in the room as its sections, whatever it inserts: a change of many empty operations weighs what it holds.
  const emptyOps = (sections: number, len: number) => ChangeSet.fromJSON([...Array.from({ length: sections }, () => [0]), len]);

  it("refuses a batch of more sections than a batch may have, although it inserts nothing", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    expect(e.receive(0, "a", [emptyOps(ROOM_LIMITS.batchSections + 10, 3)])).toMatchObject({ ok: false, reason: "too_large" });
    // and so do several changes that pass it together
    expect(e.receive(0, "a", Array.from({ length: 4 }, () => emptyOps(ROOM_LIMITS.batchSections / 3, 3)))).toMatchObject({ ok: false, reason: "too_large" });
    expect(e.version).toBe(0);
  });

  it("changes that insert nothing still fill the room's budget: the oldest are let go, so what the room keeps stays bounded", () => {
    const e = createCollabEngine("abc", { maxLength: 100 });
    const sections = 4_000, sent = 120;
    for (let v = 0; v < sent; v++) expect(e.receive(v, "a", [emptyOps(sections, 3)]).ok).toBe(true);
    expect(e.version).toBe(sent);
    // what is still kept weighs at most the budget (and one update more: the newest always stays)
    const kept = sent - [...Array(sent).keys()].find((v) => e.since(v) !== null)!;
    expect(kept * sections * ROOM_LIMITS.charsPerSection).toBeLessThanOrEqual(ROOM_LIMITS.keptChars + sections * ROOM_LIMITS.charsPerSection);
    expect(kept).toBeLessThan(sent);
  });

  it("a batch that asks for more work than a batch may is answered as too far behind, before any of the work is done", () => {
    const e = createCollabEngine("", { maxLength: 1_000_000 });
    for (let v = 0; v < 1_000; v++) e.receive(v, "a", [insert(v, v, "x")]);
    const batch = Array.from({ length: 50 }, (_, i) => insert(i, i, "y")); // 50 changes made against the start: 50 × 1000 pairs
    expect(batch.length * 1_000).toBeGreaterThan(ROOM_LIMITS.rebasePairs);
    const started = performance.now();
    expect(e.receive(0, "b", batch)).toMatchObject({ ok: false, reason: "too_old" });
    expect(performance.now() - started).toBeLessThan(20 * TIMING_SLACK);
    // the same person a little behind is still placed
    expect(e.receive(990, "b", [insert(990, 0, "z")]).ok).toBe(true);
  });

  it("a batch whose changes have many sections is given up once its work passes what a batch may ask, however few pairs it is", () => {
    // the worst shape inside every other limit: the room's kept updates filled with many-sectioned changes by one editor, then one batch of
    // many-sectioned changes from another, made against the oldest version (pairs under rebasePairs, body under requestBytes)
    // spread over the whole text, so no line grows long (a long line is another bound's matter, below)
    const scattered = (len: number, inserts: number) => ChangeSet.of(Array.from({ length: inserts }, (_, i) => ({ from: i * Math.floor(len / inserts), insert: i % 40 === 0 ? "\n" : "x" })), len);
    let len = 6_000;
    const e = createCollabEngine(("a".repeat(59) + "\n").repeat(100), { maxLength: 10_000_000 });
    for (let v = 0; v < 95; v++) { expect(e.receive(v, "a", [scattered(len, 1_200)]).ok).toBe(true); len += 1_200; }
    expect(e.since(0)).not.toBeNull(); // all kept: the batch below is moved over every one of them
    let base = 6_000;
    const batch = Array.from({ length: 200 }, () => { const c = scattered(base, 6); base += 6; return c; }); // 2,400 sections: a batch may have them
    expect(batch.length * 95).toBeLessThanOrEqual(ROOM_LIMITS.rebasePairs);
    const text = e.doc.toString(), started = performance.now();
    expect(e.receive(0, "b", batch)).toMatchObject({ ok: false, reason: "too_old" });
    expect(performance.now() - started).toBeLessThan(2_000 * TIMING_SLACK); // without the bound every pair is done (19,000 of them, each over some 2,400 sections)
    expect(e.doc.toString()).toBe(text); // none of it placed
    expect(e.version).toBe(95);
  });
  it("a batch is refused when the lines its changes rewrite pass what a batch may cost: a note with a very long line takes few changes to it at once", () => {
    let len = 1_000_000;
    const e = createCollabEngine("a".repeat(len) + "\n" + "short line\n".repeat(1_000), { maxLength: 10_000_000 }); // one line of a million characters
    const total = len + 1 + 11 * 1_000;
    len = total;
    const inLongLine = Array.from({ length: 40 }, (_, i) => { const c = ChangeSet.of({ from: 10 + i * 3, insert: "x" }, len); len += 1; return c; });
    const started = performance.now();
    expect(e.receive(0, "a", inLongLine)).toMatchObject({ ok: false, reason: "too_large" }); // 40 rewrites of a million characters
    expect(performance.now() - started).toBeLessThan(500 * TIMING_SLACK);
    expect(e.version).toBe(0);
    // ordinary typing in that line is placed, and so is any amount of typing in the note's other lines
    expect(e.receive(0, "a", [ChangeSet.of({ from: 500_000, insert: "typed" }, total)]).ok).toBe(true);
    let at = total + 5;
    const elsewhere = Array.from({ length: 200 }, (_, i) => { const c = ChangeSet.of({ from: 1_000_006 + 5 + i * 12, insert: "y" }, at); at += 1; return c; });
    expect(e.receive(1, "a", elsewhere).ok).toBe(true);
  });

  it("placing a small change costs the same whatever the note's size: nothing reads the whole text", () => {
    const timeOf = (lines: number) => {
      const e = createCollabEngine("\n".repeat(lines), { maxLength: 10_000_000 });
      const started = performance.now();
      for (let v = 0; v < 50; v++) expect(e.receive(v, "a", [ChangeSet.of({ from: 5, insert: "x" }, lines + v)]).ok).toBe(true);
      return performance.now() - started;
    };
    timeOf(1_000);
    expect(timeOf(1_900_000)).toBeLessThan(100 * TIMING_SLACK); // 50 changes; reading the text for each took 33 ms a change
  });

  it("the most a batch may ask and still be placed is placed in a bounded time (applying and keeping it, not only moving it)", () => {
    // a million characters in lines of 80, and a batch of 200 changes with as many sections as a batch may have, made against the current text
    const scattered = (len: number, inserts: number) => ChangeSet.of(Array.from({ length: inserts }, (_, i) => ({ from: i * 2, insert: "x" })), len);
    let len = 81 * 12_500;
    const e = createCollabEngine(("a".repeat(80) + "\n").repeat(12_500), { maxLength: 10_000_000 });
    const per = Math.floor(ROOM_LIMITS.batchSections / 200 / 2) - 1;
    const batch = Array.from({ length: 200 }, () => { const c = scattered(len, per); len += per; return c; });
    const started = performance.now();
    expect(e.receive(0, "a", batch).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_500 * TIMING_SLACK);
  });
});
