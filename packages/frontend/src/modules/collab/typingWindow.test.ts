// Where an Eg-walker room's editor starts its typing record from (engineEgWalker.ts `typingWindow`): it must draw what the room
// drew, on a text the note holds, however much was typed.
import { Text } from "@codemirror/state";
import { Replica, REPLICA_LIMITS, type LiveEdit } from "@onden/markdown/replay";
import { describe, expect, it } from "vitest";
import { collabEngineB } from "./engineEgWalker";

const open = (alone: boolean, history: { base: string; heads: string[]; edits: LiveEdit[] }, doc: string) =>
  collabEngineB.typingWindow!({ history, doc, version: history.edits.length }, alone);

/** One writer types `count` characters, each on the one before; `savedEvery` of them the note holds the text. */
function type(window: ReturnType<typeof open>, count: number, savedEvery: number): string {
  let text = "";
  for (let n = 1; n <= count; n++) {
    window.took(n, { id: `w:${n}`, parents: n > 1 ? [`w:${n - 1}`] : [], ops: [[n - 1, 0, "x"]] }, Text.of([text += "x"]));
    if (n % savedEvery === 0) window.saved(n);
  }
  return text;
}

describe("the window a typing record starts from", () => {
  it("starts at the joined text where no one else can be typing, and at the room's history otherwise", () => {
    const history = { base: "a", heads: [], edits: [{ id: "c1:1", parents: [], ops: [[1, 0, "b"]] as LiveEdit["ops"] }] };
    expect(open(true, history, "ab").snapshot()).toEqual({ base: "ab", heads: ["c1:1"], edits: [] });
    expect(open(false, history, "ab").snapshot()).toEqual(history);
  });

  it("moves up to a stored text, keeping the newest edits the room may still build on, and draws the same", () => {
    const window = open(true, { base: "", heads: [], edits: [] }, "");
    const text = type(window, 3 * REPLICA_LIMITS.recent, 50);
    const { base, heads, edits } = window.snapshot();
    expect(edits.length).toBeGreaterThanOrEqual(REPLICA_LIMITS.recent);
    expect(edits.length).toBeLessThan(REPLICA_LIMITS.recent + 100);
    expect(base.length % 50, "a text the note was told to hold").toBe(0);
    const drawn = new Replica({ base, heads, edits: [] });
    expect(drawn.add(edits).ok).toBe(true);
    expect(drawn.snapshot().base + "x".repeat(edits.length)).toBe(text);
  });

  it("does not move past an edit made beside a later one", () => {
    const window = open(true, { base: "", heads: [], edits: [] }, "");
    const beside = { id: "v:1", parents: [], ops: [[0, 0, "y"]] as LiveEdit["ops"] };
    type(window, 10, 1);
    window.took(11, beside, Text.of(["y"]));
    for (let n = 12; n <= 2 * REPLICA_LIMITS.recent; n++) {
      window.took(n, { id: `w:${n - 1}`, parents: [n === 12 ? "w:10" : `w:${n - 2}`], ops: [[0, 0, "z"]] }, Text.of(["z"]));
      window.saved(n);
    }
    // (`v:1` was never built on: every cut after it would lose what it was made on)
    expect(window.snapshot().edits.map((e) => e.id)).toContain("v:1");
  });
});
