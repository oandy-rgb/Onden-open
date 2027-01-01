// Where a record of typing starts from: it must draw what the room drew, on a text the note holds, however much was typed.
import { describe, expect, it } from "vitest";
import { Replica, REPLICA_LIMITS, type LiveEdit } from "./replica.js";
import { StoredWindow } from "./storedWindow.js";

const edit = (id: string, parents: string[], at: number, text: string): LiveEdit => ({ id, parents, ops: [[at, 0, text]] });
const empty = () => new StoredWindow({ base: "", heads: [], edits: [] });

/** One writer types `count` characters, each on the one before; every `savedEvery` of them the note holds the text. */
function type(window: StoredWindow, count: number, savedEvery: number): string {
  let text = "";
  for (let n = 1; n <= count; n++) {
    window.took(n, edit(`w:${n}`, n > 1 ? [`w:${n - 1}`] : [], n - 1, "x"));
    text += "x";
    if (n % savedEvery === 0) window.saved(n, text);
  }
  return text;
}
const draws = ({ base, heads, edits }: NonNullable<ReturnType<StoredWindow["kept"]>>) => {
  const drawn = new Replica({ base, heads, edits: [] }, { follower: true, moves: false });
  expect(drawn.add(edits).ok).toBe(true);
  return drawn.snapshot().base.length + edits.length;
};

describe("the window a record of typing starts from", () => {
  it("keeps the newest edits the room may still build on, from a stored text, and draws the same", () => {
    const window = empty();
    const text = type(window, 3 * REPLICA_LIMITS.recent, 50);
    const kept = window.kept()!;
    expect(kept.edits.length).toBeGreaterThanOrEqual(REPLICA_LIMITS.recent);
    expect(kept.edits.length).toBeLessThan(REPLICA_LIMITS.recent + 2 * StoredWindow.SPACING);
    expect(kept.base.length % 50, "a text the note was told to hold").toBe(0);
    expect(draws(kept)).toBe(text.length);
  });

  it("records from the newest stored text, and from further back once an edit made there arrives", () => {
    const window = empty();
    type(window, 200, 100);
    expect(window.snapshot()).toEqual({ base: "x".repeat(200), heads: ["w:200"], edits: [] });
    // (made by someone who had seen the first 100 only)
    window.took(201, edit("v:1", ["w:100"], 100, "y"));
    expect(window.snapshot()).toMatchObject({ base: "x".repeat(100), heads: ["w:100"] });
    expect(draws(window.snapshot()!)).toBe(201);
  });

  it("does not move past an edit made beside a later one", () => {
    const window = empty();
    type(window, 10, 1);
    window.took(11, edit("v:1", [], 0, "y"));
    for (let n = 12; n <= 2 * REPLICA_LIMITS.recent; n++) {
      window.took(n, edit(`w:${n - 1}`, [n === 12 ? "w:10" : `w:${n - 2}`], 0, "z"));
      window.saved(n, "z");
    }
    // (`v:1` was never built on: every cut after it would lose what it was made on)
    expect(window.kept()!.edits.map((e) => e.id)).toContain("v:1");
  });

  it("says nothing, once grown past what a record may hold, until the note holds its newest text", () => {
    const window = empty();
    for (let n = 1; n <= REPLICA_LIMITS.maxWindow + 1; n++) window.took(n, edit(`w:${n}`, n > 1 ? [`w:${n - 1}`] : [], 0, "x"));
    expect([window.kept(), window.snapshot()]).toEqual([undefined, undefined]);
    const newest = REPLICA_LIMITS.maxWindow + 1;
    window.saved(newest, "text");
    expect(window.snapshot()).toEqual({ base: "text", heads: [`w:${newest}`], edits: [] });
  });

  it("begins with what it was handed, and records from the stored text that ends it", () => {
    const edits = [edit("c:1", [], 1, "b"), edit("c:2", ["c:1"], 2, "c")];
    const window = new StoredWindow({ base: "a", heads: [], edits }, { version: 2, text: "abc" });
    expect(window.snapshot()).toEqual({ base: "abc", heads: ["c:2"], edits: [] });
    expect(window.kept()!.edits).toHaveLength(2);
  });

  it("records from far enough back for what the caller has still to add, without putting it in the record", () => {
    const window = empty();
    type(window, 200, 100);
    // (made when the 100th edit was the newest one this caller had)
    const unsent = [edit("u:1", ["w:100"], 100, "y"), edit("u:2", ["u:1"], 101, "y")];
    expect(window.snapshot(unsent)).toMatchObject({ base: "x".repeat(100), heads: ["w:100"] });
    expect(window.snapshot(unsent)!.edits).toHaveLength(100);
    expect(draws(window.snapshot(unsent)!)).toBe(200);
  });
});
